import 'server-only';
import { prisma } from '@ejo/database';
import { allows, orgWhere } from '@/lib/authz/server';
import { mayBeReworkOf } from '@/lib/money-rules';
import { customerName } from '@ejo/utils/customer-name';
import { canRevealPrivate } from '@/lib/private-customers';
import { ESTIMATE_TOTALS_SELECT, JOB_CARD_BILLING_SELECT, billingOf, jobCardTotals } from '@/lib/estimate-billing';
import type { CheckedJobCardPrefill } from '@/lib/enyo/prefill-server';

/**
 * Stage 5: rework (a comeback). A new Job Card opened for a problem with
 * work we already did, linked to the original job: same vehicle, and the
 * original finished and collected. Whether it is free or charged is the
 * MD's decision (lib/actions/rework). When the original is not fully paid,
 * the MD is told when the rework is opened, and the job card says so.
 * Server only, not actions.
 */

const r2 = (n: number) => Math.round(n * 100) / 100;
const net = (rows: { amount: unknown }[]) => rows.reduce((s, r) => s + Number(r.amount), 0);

export type ReworkOriginal = { id: string; jobNumber: string; vehicleId: string; status: string; owed: number };

/** What is still owed on a Job Card: its invoice less credit notes and payments; with no invoice (an older job), its estimate's total less payments. */
export async function owedOnJob(jobCardId: string): Promise<number> {
  const j = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      payments: { select: { amount: true } }, refunds: { select: { amount: true } },
      invoice: { select: { total: true, creditNotes: { where: { status: 'APPROVED' }, select: { amount: true } } } },
      estimate: { select: ESTIMATE_TOTALS_SELECT }, ...JOB_CARD_BILLING_SELECT,
    },
  });
  if (!j) return 0;
  const paid = Math.max(0, net(j.payments) - net(j.refunds));
  const owed = j.invoice ? Number(j.invoice.total) - net(j.invoice.creditNotes) : jobCardTotals(j.estimate, billingOf(j)).total;
  return Math.max(0, r2(owed - paid));
}

/**
 * The original Job Card for a rework, by its number, in this organisation
 * and checked against the vehicle: an error in plain words when it cannot
 * be the original.
 */
export async function findReworkOriginal(jobNumberRaw: string, vehicleId: string): Promise<{ ok: true; original: ReworkOriginal } | { ok: false; error: string }> {
  const jobNumber = String(jobNumberRaw ?? '').trim().toUpperCase().slice(0, 40);
  if (!jobNumber) return { ok: false, error: 'Enter the number of the original job card.' };
  const o = await prisma.jobCard.findFirst({ where: { jobNumber, customer: await orgWhere() }, select: { id: true, jobNumber: true, vehicleId: true, status: true, directInvoice: true } });
  const refusal = mayBeReworkOf(o ? { vehicleId: o.vehicleId, status: String(o.status), directInvoice: o.directInvoice } : null, vehicleId);
  if (refusal || !o) return { ok: false, error: refusal ?? 'No job card with that number was found.' };
  return { ok: true, original: { id: o.id, jobNumber: o.jobNumber, vehicleId: o.vehicleId, status: String(o.status), owed: await owedOnJob(o.id) } };
}

/** "Open a rework" from a finished job (?rework=<id>): the form filled in with its customer, vehicle and number. */
export async function reworkPrefill(originalId: string | undefined): Promise<(CheckedJobCardPrefill & { reworkOf: string }) | null> {
  if (!originalId || !/^[A-Za-z0-9_-]{10,64}$/.test(originalId)) return null;
  if (!(await allows('workshop.job_card.create'))) return null;
  const o = await prisma.jobCard.findFirst({
    where: { id: originalId, customer: await orgWhere(), status: { in: ['CHECKED_OUT', 'CLOSED'] }, directInvoice: false },
    select: { jobNumber: true, vehicleId: true, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, fullName: true } } },
  });
  if (!o) return null;
  // Phase 2: a private client reads as "Private client P-0007" for someone who may not see them.
  return { customer: { id: o.customer.id, label: customerName(o.customer, await canRevealPrivate()) }, vehicleId: o.vehicleId, complaints: [`Comeback after job card ${o.jobNumber}: `], mileage: null, reworkOf: o.jobNumber };
}

/** The roles told when a rework is opened: the MD's (the rework decision is the MD's alone in this edition). */
export const REWORK_NOTICE_ROLES = ['owner'] as const;

/** The MD people of an organisation, for the rework notice and its "original unpaid" flag. */
export async function mdPeopleOf(organisationId: string): Promise<string[]> {
  const rows = await prisma.user.findMany({ where: { organisationId, isActive: true, accountType: 'EMPLOYEE', roles: { some: { role: { slug: { in: [...REWORK_NOTICE_ROLES] } } } } }, select: { id: true }, take: 25 });
  return rows.map((r) => r.id);
}
