import { NextResponse, type NextRequest } from 'next/server';
import { getPrincipal, orgWhere, reachWhere } from '@/lib/authz/server';
import { decide } from '@/lib/authz/catalogue';
import { openFleet } from '@/lib/fleet-access';
import { fleetReportPdf, fleetReportXlsx, reportOf } from '@/lib/fleet-report';
import { reportPeriod } from '@/lib/fleet';
import { writeAuditLog } from '@/lib/workshop-core';
import { logError } from '@/lib/errors';

export const dynamic = 'force-dynamic';
// The PDF renderer and its fonts need Node.js, not the edge.
export const runtime = 'nodejs';
export const maxDuration = 60;

const NO_STORE = { 'Cache-Control': 'private, no-store, max-age=0', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow' } as const;
const refuse = (status: number, error: string) => NextResponse.json({ error }, { status, headers: NO_STORE });

/**
 * GET /api/fleet/<customer id>/report?format=pdf|xlsx&preset=…|from=YYYY-MM-DD&to=YYYY-MM-DD[&download=1]
 *
 * The fleet report for a chosen period, as a PDF on the letterhead or an
 * Excel workbook: the file behind "Download PDF", "Download Excel" and
 * "Share PDF on WhatsApp" on the fleet's page.
 *
 * Who: the people who see customers, their spend and history (crm.view),
 * for a client company of their own organisation, within the branches they
 * reach. The report shows money, so it is refused while money totals are
 * switched off for this person. Each download is recorded.
 */
export async function GET(request: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const { id } = await ctx.params;
    const p = await getPrincipal().catch(() => null);
    if (!p?.userId) return refuse(401, 'Sign in first.');
    if (!decide(p, 'crm.view').allowed) return refuse(403, 'You do not have permission to see fleets.');
    if ((p.withheld ?? []).includes('analytics.business.view')) return refuse(403, 'The fleet report shows money totals, which are switched off for the Front Desk.');
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) return refuse(404, 'This fleet is not available.');
    const reach = await reachWhere('crm.view', { lens: false });
    const fleet = await openFleet(id, await orgWhere(), reach);
    if (!fleet) return refuse(404, 'This fleet is not available.');

    const q = request.nextUrl.searchParams;
    const period = reportPeriod({ preset: q.get('preset'), from: q.get('from'), to: q.get('to') });
    const report = reportOf(fleet, period, true);
    const xlsx = q.get('format') === 'xlsx';
    const file = xlsx ? await fleetReportXlsx(fleet, report, reach) : await fleetReportPdf(fleet, report, reach);
    // A download is recorded; the copy a phone fetches ahead of "Share PDF on WhatsApp" is not (it may never be sent).
    if (xlsx || q.get('download') === '1') await writeAuditLog({ userId: p.userId, organisationId: fleet.organisationId, action: 'fleet.report_downloaded', entityType: 'Customer', entityId: fleet.id, metadata: { format: xlsx ? 'xlsx' : 'pdf', from: period.fromDay, to: period.toDay } });
    return new Response(new Uint8Array(file.content), {
      status: 200,
      headers: {
        ...NO_STORE,
        'Content-Type': file.contentType,
        'Content-Disposition': `${xlsx || q.get('download') === '1' ? 'attachment' : 'inline'}; filename="${file.fileName}"`,
        'Content-Length': String(file.content.length),
      },
    });
  } catch (err) {
    const ref = logError('fleet.report', err);
    return refuse(500, `The report could not be made. Reference ${ref}.`);
  }
}
