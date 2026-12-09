import { renderToBuffer } from '@react-pdf/renderer';
import { prisma } from '@ejo/database';
import { writeXlsx } from '@/lib/data-exchange/xlsx-writer';
import { letterhead } from '@/lib/pdf/document-props';
import { FleetReportPdf } from '@/lib/pdf/fleet-report-pdf';
import { portalBaseUrl } from '@/lib/portal-url';
import { fleetReport, fleetReportFileName, fleetReportSheets, type FleetJob, type FleetReport, type Period } from '@/lib/fleet';
import type { FleetOpened, Reach } from '@/lib/fleet-access';

/**
 * The fleet report as files: the PDF on the letterhead and the Excel
 * workbook, both drawn from the one reading of the fleet (lib/fleet
 * fleetReport), so they always agree. The caller has opened the fleet for
 * someone allowed to see it (lib/fleet-access).
 */
const BRANCH_SELECT = {
  id: true, name: true, address: true, hotlines: true, email: true,
  businessUnit: { select: { organisation: { select: { name: true, legalName: true, hqAddress: true, poBox: true, rcNumber: true, hotlines: true, website: true, email: true } } } },
} as const;

/** The workshop the report comes from: the person's own branch when they have one, else the organisation's first. */
async function reportBranch(organisationId: string, reach: Reach) {
  const own = typeof reach.branchId === 'string' ? reach.branchId : null;
  return (
    (own ? await prisma.branch.findFirst({ where: { id: own, businessUnit: { organisationId } }, select: BRANCH_SELECT }) : null) ??
    (await prisma.branch.findFirst({ where: { businessUnit: { organisationId } }, orderBy: { createdAt: 'asc' }, select: BRANCH_SELECT }))
  );
}

/**
 * The report goes to the client company, so a job reads as the customer sees
 * it: the workshop's own steps (waiting for parts, the quality check) are
 * simply "Work in progress".
 */
export const FLEET_STATUS_LABEL: Record<string, string> = {
  CHECKED_IN: 'Checked in', AWAITING_CUSTOMER_APPROVAL: 'Waiting for your approval', IN_PROGRESS: 'Work in progress', AWAITING_PARTS: 'Work in progress',
  QUALITY_CHECK: 'Work in progress', COMPLETED: 'Work finished', READY_FOR_COLLECTION: 'Ready for collection', CLOSED: 'Ready to leave', CHECKED_OUT: 'Collected', CANCELLED: 'Cancelled',
};

const statusLabel = (j: FleetJob) => (j.source === 'PAST' ? 'Closed (earlier system)' : j.cancelled ? 'Cancelled' : FLEET_STATUS_LABEL[j.status] ?? 'Work in progress');

export function reportOf(fleet: FleetOpened, period: Period, money: boolean, now: Date = new Date()): FleetReport {
  return fleetReport({ fleetName: fleet.name, rows: fleet.rows, jobs: fleet.data.jobs, past: fleet.data.past, period, now, money, statusLabel });
}

export type FleetReportFile = { content: Buffer; fileName: string; contentType: string };

export async function fleetReportPdf(fleet: FleetOpened, report: FleetReport, reach: Reach): Promise<FleetReportFile> {
  const branch = await reportBranch(fleet.organisationId, reach);
  if (!branch) throw new Error('This organisation has no branch to put on the report.');
  const head = letterhead(branch.businessUnit.organisation, branch, portalBaseUrl());
  const content = await renderToBuffer(FleetReportPdf({ ...head, report, contactName: fleet.contact.name === fleet.name ? null : fleet.contact.name }));
  return { content, fileName: fleetReportFileName(fleet.name, report.period, 'pdf'), contentType: 'application/pdf' };
}

export async function fleetReportXlsx(fleet: FleetOpened, report: FleetReport, reach: Reach): Promise<FleetReportFile> {
  const branch = await reportBranch(fleet.organisationId, reach);
  const content = Buffer.from(writeXlsx(fleetReportSheets(report, branch?.businessUnit.organisation.name ?? 'The workshop')));
  return { content, fileName: fleetReportFileName(fleet.name, report.period, 'xlsx'), contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
}
