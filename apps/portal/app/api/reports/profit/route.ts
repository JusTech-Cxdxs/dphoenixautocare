import { NextResponse, type NextRequest } from 'next/server';
import { renderToBuffer } from '@react-pdf/renderer';
import { prisma } from '@ejo/database';
import { getPrincipal, orgWhere } from '@/lib/authz/server';
import { decide } from '@/lib/authz/catalogue';
import { dailyCashReportFor, outstandingReportFor, profitReportFor } from '@/lib/purchase-requests/server';
import { marginText, monthLabel } from '@/lib/purchase-requests/rules';
import { CUSTOMER_GROUP_LABEL } from '@/lib/estimate-line-types';
import { letterhead } from '@/lib/pdf/document-props';
import { MoneyReportPdf, type MoneyReportPdfProps } from '@/lib/pdf/money-report-pdf';
import { portalBaseUrl } from '@/lib/portal-url';
import { formatDateOnly, formatDateTime } from '@/lib/utils/format-date';
import { nairaText } from '@/lib/whatsapp-messages';
import { writeAuditLog } from '@/lib/workshop-core';
import { logError } from '@/lib/errors';

export const dynamic = 'force-dynamic';
// The PDF renderer and its fonts need Node.js, not the edge.
export const runtime = 'nodejs';
export const maxDuration = 60;

const NO_STORE = { 'Cache-Control': 'private, no-store, max-age=0', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow' } as const;
const refuse = (status: number, error: string) => NextResponse.json({ error }, { status, headers: NO_STORE });
const day = (key: string) => (key === 'Total' ? 'Total' : formatDateOnly(new Date(`${key}T12:00:00+01:00`)));

/**
 * GET /api/reports/profit?tab=profit|cash|outstanding&from=…&to=…&by=…&cash=only[&download=1]
 *
 * The MD's money reports as a PDF on the letterhead, the same figures as the
 * Profit and cash page. Who: finance.profit.view (the MD alone), checked
 * here; each download is recorded.
 */
export async function GET(request: NextRequest): Promise<Response> {
  try {
    const p = await getPrincipal().catch(() => null);
    if (!p?.userId) return refuse(401, 'Sign in first.');
    if (!decide(p, 'finance.profit.view').allowed) return refuse(403, 'Only the MD sees the profit and cash reports.');
    const q = Object.fromEntries(request.nextUrl.searchParams.entries());
    const tab = q.tab === 'cash' || q.tab === 'outstanding' ? q.tab : 'profit';
    const org = await orgWhere();
    const branch = await prisma.branch.findFirst({
      where: org.organisationId ? { businessUnit: { organisationId: org.organisationId } } : {},
      orderBy: { createdAt: 'asc' },
      select: { name: true, address: true, hotlines: true, email: true, businessUnit: { select: { organisation: { select: { name: true, legalName: true, hqAddress: true, poBox: true, rcNumber: true, hotlines: true, website: true, email: true } } } } },
    });
    if (!branch) return refuse(404, 'This organisation has no branch to put on the report.');
    const head = letterhead(branch.businessUnit.organisation, branch, portalBaseUrl());
    const printedAt = formatDateTime(new Date());
    let props: MoneyReportPdfProps;

    if (tab === 'profit') {
      const r = await profitReportFor(q);
      const t = r.total;
      const per = { job: 'Job Card', vehicle: 'Vehicle', customer: 'Customer', month: 'Month' }[r.by];
      props = {
        ...head, printedAt, title: `Profit per ${per.toLowerCase()}`,
        period: `Jobs invoiced ${formatDateOnly(r.period.gte)} to ${formatDateOnly(new Date(r.period.lt.getTime() - 1))}`,
        tiles: [['Charged', nairaText(t.charged)], ['Cost', nairaText(t.cost)], ['Profit', nairaText(t.profit)], ['Margin', marginText(t.margin)]],
        note: `${r.jobs} ${r.jobs === 1 ? 'job' : 'jobs'}. Charged is after discounts and credit notes; VAT is left out.${t.missingCost ? ` ${t.missingCost} line${t.missingCost === 1 ? ' has' : 's have'} no cost price (₦0.00).` : ''}`,
        // The name column is the widest: names wrap at spaces only (money-report-pdf wholeWords).
        columns: [{ header: per, width: 23 }, { header: CUSTOMER_GROUP_LABEL.services, width: 13, right: true }, { header: CUSTOMER_GROUP_LABEL.labour, width: 11, right: true }, { header: CUSTOMER_GROUP_LABEL.sundry, width: 11, right: true }, { header: 'Charged', width: 13, right: true }, { header: 'Cost', width: 12, right: true }, { header: 'Profit (margin)', width: 17, right: true }],
        rows: r.rows.map((row) => [
          r.by === 'month' ? monthLabel(row.label) : `${row.label}${row.sub ? `\n${row.sub}` : ''}`,
          ...(['services', 'labour', 'sundry'] as const).map((g) => `${nairaText(row.profit.groups[g].charged)}\ncost ${nairaText(row.profit.groups[g].cost)}`),
          nairaText(row.profit.charged), nairaText(row.profit.cost), `${nairaText(row.profit.profit)} (${marginText(row.profit.margin)})`,
        ]),
        total: ['Total', ...(['services', 'labour', 'sundry'] as const).map((g) => nairaText(t.groups[g].charged)), nairaText(t.charged), nairaText(t.cost), `${nairaText(t.profit)} (${marginText(t.margin)})`],
      };
    } else if (tab === 'cash') {
      const r = await dailyCashReportFor(q);
      const t = r.total;
      props = {
        ...head, printedAt, title: r.cashOnly ? 'Daily cash summary (cash only)' : 'Daily cash summary',
        period: `${formatDateOnly(r.period.gte)} to ${formatDateOnly(new Date(r.period.lt.getTime() - 1))}`,
        tiles: [['In from customers', nairaText(t.fromCustomers)], ['Out on purchases', nairaText(t.cashGiven + t.extraPaid)], ['Change back', nairaText(t.changeReturned)], ['Balance', nairaText(t.balance)]],
        columns: [{ header: 'Day', width: 18 }, { header: 'From customers', width: 14, right: true }, { header: 'Refunds', width: 12, right: true }, { header: 'Cash out on purchases', width: 15, right: true }, { header: 'Change back', width: 13, right: true }, { header: 'Extra paid', width: 13, right: true }, { header: 'Balance', width: 15, right: true }],
        rows: r.days.map((d) => [day(d.day), nairaText(d.fromCustomers), nairaText(d.refunds), nairaText(d.cashGiven), nairaText(d.changeReturned), nairaText(d.extraPaid), nairaText(d.balance)]),
        total: ['Total', nairaText(t.fromCustomers), nairaText(t.refunds), nairaText(t.cashGiven), nairaText(t.changeReturned), nairaText(t.extraPaid), nairaText(t.balance)],
      };
    } else {
      const r = await outstandingReportFor();
      props = {
        ...head, printedAt, title: 'Cash outstanding per person', period: `As at ${printedAt}`,
        tiles: [['Cash still out', nairaText(r.total)], ['People holding cash', String(r.people.length)]],
        columns: [{ header: 'Person', width: 40 }, { header: 'Requests', width: 15, right: true }, { header: 'Still out', width: 25, right: true }, { header: 'Given since', width: 20, right: true }],
        rows: r.people.map((x) => [x.personName, String(x.requests), nairaText(x.amount), x.oldest ? formatDateOnly(x.oldest) : '—']),
        total: ['Total', String(r.people.reduce((s, x) => s + x.requests, 0)), nairaText(r.total), ''],
      };
    }

    const content = await renderToBuffer(MoneyReportPdf(props));
    const fileName = `${tab === 'profit' ? 'profit' : tab === 'cash' ? 'daily-cash' : 'cash-outstanding'}-${new Date().toISOString().slice(0, 10)}.pdf`;
    if (q.download === '1') await writeAuditLog({ userId: p.userId, action: 'report.money_downloaded', entityType: 'Report', entityId: tab, metadata: { format: 'pdf', from: q.from ?? null, to: q.to ?? null, by: q.by ?? null } });
    return new Response(new Uint8Array(content), {
      status: 200,
      headers: { ...NO_STORE, 'Content-Type': 'application/pdf', 'Content-Disposition': `${q.download === '1' ? 'attachment' : 'inline'}; filename="${fileName}"`, 'Content-Length': String(content.length) },
    });
  } catch (err) {
    const ref = logError('report.money', err);
    return refuse(500, `The report could not be made. Reference ${ref}.`);
  }
}
