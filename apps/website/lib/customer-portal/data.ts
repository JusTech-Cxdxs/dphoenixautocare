import { cache } from 'react';
import { goAheadHow, wentAhead } from '@ejo/utils/go-ahead';
import { lineQuantity, shownToCustomer } from '@ejo/utils/billing';
import { prisma, vehiclesAsKnownBy, type Prisma } from '@ejo/database';
import { serviceCycleFrom } from '@ejo/utils';
import { depositFractionFor, vatSettingFor } from '@ejo/utils';
import {
  DIRECT_INVOICE_STATUS, jobCardPhase, jobCardStatusFor, jobCardStep, servicePhase, serviceStatus, serviceStep,
  JOB_CARD_STEPS, SERVICE_STEPS, goAheadOf, warrantyState, type Phase, type StatusInfo, type WarrantyState,
} from './status';
import {
  addWorkingDays, daysBetween, moneyFor, naira, num, round2, vehicleLabel,
  APPROVAL_DEADLINE_WORKING_DAYS, READY_FOR_COLLECTION_GRACE_WORKING_DAYS, type Money,
} from './format';

/**
 * Every read the customer portal makes. Each query is fenced to one
 * customer, the signed-in customer's id from the session (never an id from
 * the URL without that fence), and selects only what a customer may see:
 * no internal notes, technician findings, costs, staff names or anything of
 * another customer.
 *
 * Estimates are shown only once the customer has been notified
 * (customerNotifiedAt), and on a Job Card only lines billed to the customer
 * count; warranty, goodwill and internal lines never reach this view.
 */

const vehicleSelect = { id: true, make: true, model: true, year: true, plateNumber: true, workshopNumber: true } as const;
const paySelect = { id: true, amount: true, method: true, recordedAt: true, receiptNumber: true } as const;
const refundSelect = { id: true, amount: true, method: true, recordedAt: true, referenceNumber: true } as const;

/** receipt: the RCT-number (Job Card payments from phase 3 on; null on older ones and on services). */
export type PaymentRow = { id: string; amount: number; method: string; recordedAt: Date; receipt: string | null };
/** The Job Card's invoice, once issued. */
export type InvoiceRow = { id: string; number: string; issuedAt: Date; total: number; /** Stage 4: approved credit notes, each with its number. */ credits: { number: string; amount: number }[] };
export type RefundRow = { id: string; amount: number; method: string; recordedAt: Date; reference: string };

export type ServiceItem = {
  kind: 'jc' | 'vs';
  id: string;
  number: string;
  status: string;
  info: StatusInfo;
  phase: Phase;
  step: number;
  steps: readonly string[];
  vehicle: { id: string; label: string; plate: string | null };
  branchName: string | null;
  href: string;
  createdAt: Date;
  checkedInAt: Date | null;
  workStartedAt: Date | null;
  completedAt: Date | null;
  readyAt: Date | null;
  closedAt: Date | null;
  collectedAt: Date | null;
  cancelledAt: Date | null;
  escalatedAt: Date | null;
  lastUpdate: Date;
  estimateNotifiedAt: Date | null;
  /** The total (and any deposit) the estimate had when it was sent; null when it was not recorded (the amount is then left out). */
  estimateSent: SentEstimate | null;
  money: Money;
  payments: PaymentRow[];
  refunds: RefundRow[];
  awaitingApproval: boolean;
  approvalDeadline: Date | null;
  waitingForCollection: boolean;
  collectBy: Date | null;
  waitingDays: number | null;
  inCustody: boolean;
  linked: { kind: 'jc' | 'vs'; id: string; number: string; relation: 'continued-as' | 'started-as' } | null;
  /** Row 16 (flexible steps): the work went on with the quality check not passed: exactly what was not checked or Not OK. */
  qcNote?: string | null;
  nextServiceDueDate: Date | null;
  nextServiceDueOdometer: number | null;
  /** When the visit that set the next-service point was done (the latest one wins). */
  nextServiceFrom: Date | null;
  /** A Job Card opened as a routine service (shown to the customer as "Service"). */
  isServiceJobCard: boolean;
  /** Phase 5: a direct invoice (billed without a visit): shown as an invoice, never as a visit or a vehicle with us. */
  direct: boolean;
  invoice: InvoiceRow | null;
  /** The customer's own answer to a Job Card estimate (null on a Vehicle Service, or before they answer). */
  answer: { approvedAt: Date | null; via: string | null; declinedAt: Date | null; declineNote: string | null } | null;
};

function latest(...dates: (Date | null | undefined)[]): Date {
  return new Date(Math.max(...dates.filter((d): d is Date => Boolean(d)).map((d) => d.getTime())));
}
const toPay = (p: { id: string; amount: unknown; method: unknown; recordedAt: Date; receiptNumber?: string | null }): PaymentRow => ({ id: p.id, amount: num(p.amount), method: String(p.method), recordedAt: p.recordedAt, receipt: p.receiptNumber ?? null });
const toRefund = (r: { id: string; amount: unknown; method: unknown; recordedAt: Date; referenceNumber: string }): RefundRow => ({ id: r.id, amount: num(r.amount), method: String(r.method), recordedAt: r.recordedAt, reference: r.referenceNumber });

/**
 * Stage 5: the estimate kept as the customer was last sent it, before "Prepare the invoice" first changed it. Until
 * the invoice is issued the customer sees only that (shownToCustomer), never the half-prepared lines and total.
 */
const keptOriginalSelect = { where: { kind: 'ORIGINAL' as const }, select: { kind: true, lines: true, discountAmount: true, vatRate: true } };

export const jobCardItemSelect = {
  id: true, jobNumber: true, status: true, createdAt: true, updatedAt: true,
  workStartedAt: true, completedAt: true, readyForCollectionAt: true, closedAt: true, checkedOutAt: true,
  isService: true, mileageAtCheckIn: true, directInvoice: true,
  // The service interval (the vehicle's own, else the organisation's), for a service Job Card's next-service point.
  vehicle: { select: { ...vehicleSelect, serviceIntervalKm: true, serviceIntervalDays: true } },
  // …and the organisation's VAT switch and rate, for the total.
  // …and its deposit switch (the one rule, depositFractionFor), with the customer's type.
  branch: { select: { name: true, businessUnit: { select: { organisation: { select: { primaryServiceIntervalKm: true, primaryServiceIntervalDays: true, vatEnabled: true, vatRate: true, depositRequired: true, depositPercent: true } } } } } },
  customer: { select: { customerType: true } },
  estimate: { select: { customerNotifiedAt: true, discountAmount: true, vatRate: true, customerApprovedAt: true, customerApprovedVia: true, customerDeclinedAt: true, customerDeclineNote: true, lineItems: { where: { billTo: 'CUSTOMER' as const }, select: { amount: true, discountAmount: true } }, snapshots: keptOriginalSelect } },
  invoice: { select: { id: true, invoiceNumber: true, issuedAt: true, total: true, creditNotes: { where: { status: 'APPROVED' as const }, orderBy: { decidedAt: 'asc' as const }, select: { amount: true, creditNoteNumber: true } } } },
  payments: { select: paySelect, orderBy: { recordedAt: 'asc' as const } },
  refunds: { select: refundSelect, orderBy: { recordedAt: 'asc' as const } },
  cancellationRequests: { where: { status: 'APPROVED' as const }, select: { decidedAt: true }, orderBy: { decidedAt: 'desc' as const }, take: 1 },
  escalatedFromVehicleService: { select: { id: true, serviceNumber: true } },
} satisfies Prisma.JobCardSelect;

export const serviceItemSelect = {
  id: true, serviceNumber: true, status: true, createdAt: true,
  checkedInAt: true, workStartedAt: true, completedAt: true, readyForCollectionAt: true, closedAt: true,
  collectedAt: true, cancelledAt: true, escalatedAt: true,
  nextServiceDueDate: true, nextServiceDueOdometer: true, primaryServiceDate: true,
  vehicle: { select: vehicleSelect },
  branch: { select: { name: true, businessUnit: { select: { organisation: { select: { depositRequired: true, depositPercent: true } } } } } },
  customer: { select: { customerType: true } },
  serviceEstimate: { select: { customerNotifiedAt: true, lineItems: { select: { amount: true } } } },
  payments: { select: paySelect, orderBy: { recordedAt: 'asc' as const } },
  refunds: { select: refundSelect, orderBy: { recordedAt: 'asc' as const } },
  escalatedToJobCard: { select: { id: true, jobNumber: true } },
} satisfies Prisma.VehicleServiceSelect;

type JobCardRow = Prisma.JobCardGetPayload<{ select: typeof jobCardItemSelect }>;
type ServiceRow = Prisma.VehicleServiceGetPayload<{ select: typeof serviceItemSelect }>;

/**
 * The next-service point a Job Card opened as a service sets: checked out
 * (not a cancelled hand-back), never one that continues a Vehicle Service
 * (that service carries the point). Same maths as the staff portal.
 */
export function serviceJobCardDue(jc: Pick<JobCardRow, 'isService' | 'status' | 'checkedOutAt' | 'mileageAtCheckIn' | 'cancellationRequests' | 'escalatedFromVehicleService' | 'vehicle' | 'branch'>): { date: Date | null; odometer: number | null; from: Date } | null {
  const status = String(jc.status);
  if (!jc.isService || !jc.checkedOutAt || (status !== 'CHECKED_OUT' && status !== 'CLOSED') || jc.cancellationRequests.length > 0 || jc.escalatedFromVehicleService) return null;
  const org = jc.branch?.businessUnit.organisation;
  if (!org) return null;
  const cycle = serviceCycleFrom(jc.mileageAtCheckIn, jc.checkedOutAt, { vehicle: jc.vehicle, organisation: org });
  if (cycle.nextServiceDueOdometer === null && cycle.nextServiceDueDate === null) return null;
  return { date: cycle.nextServiceDueDate, odometer: cycle.nextServiceDueOdometer, from: jc.checkedOutAt };
}

/** What the estimate said when it was sent to the customer: kept with "estimate.customer_notified" by the staff portal. */
export type SentEstimate = { total: number; deposit: number };

/**
 * The total and deposit each Job Card's estimate was sent with (the staff
 * portal keeps them on the "estimate.customer_notified" history entry).
 * Callers pass only the signed-in customer's own Job Card ids. A Job Card
 * sent before the figure was kept is missing: its timeline leaves the
 * amount out rather than show today's total after extra work.
 */
export async function estimateSentFigures(jobCardIds: string[]): Promise<Map<string, SentEstimate>> {
  const out = new Map<string, SentEstimate>();
  if (!jobCardIds.length) return out;
  const rows = await prisma.auditLog.findMany({
    where: { entityType: 'JobCard', entityId: { in: jobCardIds }, action: 'estimate.customer_notified' },
    orderBy: { createdAt: 'asc' },
    select: { entityId: true, metadata: true },
  });
  for (const r of rows) {
    const m = (r.metadata ?? {}) as { total?: unknown; deposit?: unknown };
    // The first sending is what the customer was sent; there is only one per estimate.
    if (r.entityId && typeof m.total === 'number' && !out.has(r.entityId)) out.set(r.entityId, { total: m.total, deposit: typeof m.deposit === 'number' ? m.deposit : 0 });
  }
  return out;
}

export function jobCardItem(jc: JobCardRow, now = new Date(), sent: SentEstimate | null = null): ServiceItem {
  const status = String(jc.status);
  const due = serviceJobCardDue(jc);
  const notifiedAt = jc.estimate?.customerNotifiedAt ?? null;
  // Stage 5: until the invoice is issued, the estimate the customer was sent (never the half-prepared invoice).
  const shown = jc.estimate ? shownToCustomer(jc.estimate, { snapshots: jc.estimate.snapshots, invoiced: Boolean(jc.invoice), customerOnly: true }) : null;
  // Once the work has started the deposit question is over: extra work approved later never asks for a fresh deposit on the new total.
  const money = moneyFor({ notified: Boolean(notifiedAt), lines: shown?.lineItems ?? [], discountAmount: shown?.discountAmount, vat: vatSettingFor(shown, jc.branch?.businessUnit.organisation), depositFraction: jc.workStartedAt ? 0 : depositFractionFor(jc.branch?.businessUnit.organisation, String(jc.customer.customerType)), payments: jc.payments, refunds: jc.refunds, credited: round2((jc.invoice?.creditNotes ?? []).reduce((s, c) => s + num(c.amount), 0)) });
  const cancelledAt = status === 'CANCELLED' ? (jc.cancellationRequests[0]?.decidedAt ?? jc.updatedAt) : null;
  const awaitingApproval = status === 'AWAITING_CUSTOMER_APPROVAL' && Boolean(notifiedAt);
  const direct = Boolean(jc.directInvoice);
  const waitingForCollection = !direct && (status === 'READY_FOR_COLLECTION' || status === 'CLOSED') && !jc.checkedOutAt;
  const readyAt = jc.readyForCollectionAt;
  return {
    kind: 'jc', id: jc.id, number: direct && jc.invoice ? jc.invoice.invoiceNumber : jc.jobNumber, status,
    info: direct ? DIRECT_INVOICE_STATUS : jobCardStatusFor(status, wentAhead(jc.estimate), jc.estimate?.customerApprovedVia), phase: direct ? 'completed' : jobCardPhase(status),
    step: jobCardStep(status), steps: JOB_CARD_STEPS, direct,
    vehicle: { id: jc.vehicle.id, label: vehicleLabel(jc.vehicle), plate: jc.vehicle.plateNumber ?? jc.vehicle.workshopNumber },
    branchName: jc.branch?.name ?? null,
    href: `/customer-portal/dashboard/services/jc/${jc.id}`,
    createdAt: jc.createdAt, checkedInAt: jc.createdAt, workStartedAt: jc.workStartedAt, completedAt: jc.completedAt,
    readyAt, closedAt: jc.closedAt, collectedAt: jc.checkedOutAt, cancelledAt, escalatedAt: null,
    lastUpdate: latest(jc.createdAt, jc.workStartedAt, jc.completedAt, readyAt, jc.closedAt, jc.checkedOutAt, cancelledAt, notifiedAt, ...jc.payments.map((p) => p.recordedAt), ...jc.refunds.map((r) => r.recordedAt)),
    estimateNotifiedAt: notifiedAt,
    estimateSent: notifiedAt ? sent : null,
    money,
    payments: jc.payments.map(toPay),
    refunds: jc.refunds.map(toRefund),
    awaitingApproval,
    approvalDeadline: awaitingApproval && notifiedAt ? addWorkingDays(notifiedAt, APPROVAL_DEADLINE_WORKING_DAYS) : null,
    waitingForCollection,
    collectBy: waitingForCollection && readyAt ? addWorkingDays(readyAt, READY_FOR_COLLECTION_GRACE_WORKING_DAYS) : null,
    waitingDays: waitingForCollection && readyAt ? Math.max(0, daysBetween(readyAt, now)) : null,
    // A cancelled Job Card's vehicle stays with us until it is checked out.
    inCustody: !direct && status !== 'CHECKED_OUT' && !jc.checkedOutAt,
    linked: jc.escalatedFromVehicleService ? { kind: 'vs', id: jc.escalatedFromVehicleService.id, number: jc.escalatedFromVehicleService.serviceNumber, relation: 'started-as' } : null,
    nextServiceDueDate: due?.date ?? null,
    nextServiceDueOdometer: due?.odometer ?? null,
    nextServiceFrom: due?.from ?? null,
    isServiceJobCard: jc.isService,
    // Stage 5: a free rework started without the customer's approval (nothing to approve) is not shown as their answer.
    answer: jc.estimate && goAheadHow(jc.estimate) !== 'free' && (wentAhead(jc.estimate) || jc.estimate.customerDeclinedAt) ? { approvedAt: jc.estimate.customerApprovedAt, via: jc.estimate.customerApprovedVia, declinedAt: jc.estimate.customerDeclinedAt, declineNote: jc.estimate.customerDeclineNote } : null,
    invoice: jc.invoice ? { id: jc.invoice.id, number: jc.invoice.invoiceNumber, issuedAt: jc.invoice.issuedAt, total: num(jc.invoice.total), credits: jc.invoice.creditNotes.map((c) => ({ number: c.creditNoteNumber ?? 'Credit note', amount: num(c.amount) })) } : null,
  };
}

export function serviceItem(vs: ServiceRow, now = new Date()): ServiceItem {
  const status = String(vs.status);
  const notifiedAt = vs.serviceEstimate?.customerNotifiedAt ?? null;
  const money = moneyFor({ notified: Boolean(notifiedAt), lines: vs.serviceEstimate?.lineItems ?? [], depositFraction: depositFractionFor(vs.branch?.businessUnit.organisation, String(vs.customer.customerType)), payments: vs.payments, refunds: vs.refunds });
  // Waiting for the deposit; with no deposit, for the first payment (which starts the service).
  const awaitingApproval = status === 'CHECKED_IN' && Boolean(notifiedAt) && ((money.minDeposit ?? 0) > 0 ? (money.depositDue ?? 0) > 0 : money.netPaid <= 0);
  const waitingForCollection = (status === 'READY_FOR_COLLECTION' || status === 'CLOSED') && !vs.collectedAt;
  const readyAt = vs.readyForCollectionAt;
  return {
    kind: 'vs', id: vs.id, number: vs.serviceNumber, status, info: serviceStatus(status), phase: servicePhase(status),
    step: serviceStep(status), steps: SERVICE_STEPS,
    vehicle: { id: vs.vehicle.id, label: vehicleLabel(vs.vehicle), plate: vs.vehicle.plateNumber ?? vs.vehicle.workshopNumber },
    branchName: vs.branch?.name ?? null,
    href: `/customer-portal/dashboard/services/vs/${vs.id}`,
    createdAt: vs.createdAt, checkedInAt: vs.checkedInAt, workStartedAt: vs.workStartedAt, completedAt: vs.completedAt,
    readyAt, closedAt: vs.closedAt, collectedAt: vs.collectedAt, cancelledAt: vs.cancelledAt, escalatedAt: vs.escalatedAt,
    lastUpdate: latest(vs.createdAt, vs.checkedInAt, vs.workStartedAt, vs.completedAt, readyAt, vs.closedAt, vs.collectedAt, vs.cancelledAt, vs.escalatedAt, notifiedAt, ...vs.payments.map((p) => p.recordedAt), ...vs.refunds.map((r) => r.recordedAt)),
    estimateNotifiedAt: notifiedAt,
    // A Vehicle Service's estimate never changes once sent.
    estimateSent: money.estimateTotal !== null ? { total: money.estimateTotal, deposit: money.minDeposit ?? 0 } : null,
    money,
    payments: vs.payments.map(toPay),
    refunds: vs.refunds.map(toRefund),
    awaitingApproval,
    approvalDeadline: awaitingApproval && notifiedAt ? addWorkingDays(notifiedAt, APPROVAL_DEADLINE_WORKING_DAYS) : null,
    waitingForCollection,
    collectBy: waitingForCollection && readyAt ? addWorkingDays(readyAt, READY_FOR_COLLECTION_GRACE_WORKING_DAYS) : null,
    waitingDays: waitingForCollection && readyAt ? Math.max(0, daysBetween(readyAt, now)) : null,
    inCustody: ['CHECKED_IN', 'IN_SERVICE', 'COMPLETED', 'READY_FOR_COLLECTION', 'CLOSED'].includes(status) && !vs.collectedAt,
    linked: vs.escalatedToJobCard ? { kind: 'jc', id: vs.escalatedToJobCard.id, number: vs.escalatedToJobCard.jobNumber, relation: 'continued-as' } : null,
    nextServiceDueDate: vs.nextServiceDueDate,
    nextServiceDueOdometer: vs.nextServiceDueOdometer,
    nextServiceFrom: vs.primaryServiceDate,
    isServiceJobCard: false,
    direct: false,
    invoice: null,
    answer: null,
  };
}

/**
 * Row 16: the customer's own jobs that went on with the quality check not passed, in the words the workshop's papers
 * use: what was kept at the release, or (before it) what was recorded when the job went on. Never "passed".
 */
async function qcNotesFor(jobCardIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!jobCardIds.length) return out;
  const [releases, skips, checks] = await Promise.all([
    prisma.jobCardRelease.findMany({ where: { jobCardId: { in: jobCardIds }, qcOverrideReason: { not: null } }, select: { jobCardId: true, qcExceptions: true } }),
    prisma.auditLog.findMany({
      where: { action: 'step.skipped', entityType: 'JobCard', entityId: { in: jobCardIds }, OR: [{ metadata: { path: ['kind'], equals: 'qc-unfinished' } }, { metadata: { path: ['kind'], equals: 'qc-not-ok' } }] },
      orderBy: { createdAt: 'desc' }, select: { entityId: true, metadata: true }, take: 500,
    }),
    prisma.jobCardQualityCheck.findMany({ where: { jobCardId: { in: jobCardIds }, passedAt: { not: null } }, select: { jobCardId: true, answers: true } }),
  ]);
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 40) : []);
  const words = (e: unknown) => {
    const r = (e ?? {}) as { notChecked?: unknown; notOk?: unknown };
    const parts = [list(r.notChecked).length ? `Not checked: ${list(r.notChecked).join(', ')}` : '', list(r.notOk).length ? `Not OK: ${list(r.notOk).join(', ')}` : ''].filter(Boolean);
    return `Quality check not passed.${parts.length ? ` ${parts.join('. ')}.` : ''}`;
  };
  // Passed later (after rework), with nothing Not OK now: no note.
  const passed = new Set(checks.filter((c) => !Object.values((c.answers ?? {}) as Record<string, { answer?: string }>).some((a) => a?.answer === 'NOT_OK')).map((c) => c.jobCardId));
  for (const s of skips) {
    const id = s.entityId;
    if (id && !out.has(id) && !passed.has(id)) out.set(id, words(s.metadata));
  }
  for (const r of releases) out.set(r.jobCardId, words(r.qcExceptions));
  return out;
}

/** Extra A: a car the customer sold shows on their own old records as they knew it (never its new owner's plate). */
async function asKnown<J extends { vehicle: { id: string } }, V extends { vehicle: { id: string } }>(customerId: string, jcs: J[], vss: V[]): Promise<[J[], V[]]> {
  const known = new Map((await vehiclesAsKnownBy(prisma, customerId, [...jcs, ...vss].map((x) => x.vehicle))).map((v) => [v.id, v]));
  return [jcs.map((j) => ({ ...j, vehicle: known.get(j.vehicle.id) ?? j.vehicle })), vss.map((v) => ({ ...v, vehicle: known.get(v.vehicle.id) ?? v.vehicle }))];
}

/** All of a customer's Job Cards and Vehicle Services, newest first, in one shape. */
export const loadServices = cache(async (customerId: string, take = 100): Promise<ServiceItem[]> => {
  const now = new Date();
  const [jobCards, services] = await Promise.all([
    prisma.jobCard.findMany({ where: { customerId }, orderBy: { createdAt: 'desc' }, take, select: jobCardItemSelect }),
    prisma.vehicleService.findMany({ where: { customerId }, orderBy: { createdAt: 'desc' }, take, select: serviceItemSelect }),
  ]).then(([jcs, vss]) => asKnown(customerId, jcs, vss));
  const sent = await estimateSentFigures(jobCards.filter((jc) => jc.estimate?.customerNotifiedAt).map((jc) => jc.id));
  const qc = await qcNotesFor(jobCards.map((jc) => jc.id));
  const items = [...jobCards.map((jc) => ({ ...jobCardItem(jc, now, sent.get(jc.id) ?? null), qcNote: qc.get(jc.id) ?? null })), ...services.map((vs) => serviceItem(vs, now))];
  items.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  return items;
});

/** What the customer still owes on a job (0 for cancelled / escalated ones). */
export function outstanding(i: ServiceItem): number {
  if (i.phase === 'cancelled' || i.status === 'ESCALATED') return 0;
  return i.money.balance ?? 0;
}

/**
 * What a visit with something to pay is waiting for, in words: the
 * customer's approval (and the deposit with it), the deposit alone once they
 * have approved, or the rest of the bill, with any credit note as its own
 * figure so the numbers add up.
 */
export function balanceLine(i: ServiceItem): string {
  const deposit = i.money.depositDue ?? 0;
  if (i.awaitingApproval) {
    if (i.answer?.approvedAt) {
      const g = goAheadOf(i.answer.via);
      const said = g === 'payment' ? 'The work went ahead on your payment.' : g === 'recorded' ? 'You agreed to the estimate (recorded by the workshop).' : 'You approved the estimate.';
      return deposit > 0 ? `${said} Waiting for your deposit of ${naira(deposit)}` : `${said} Work starts soon`;
    }
    return deposit > 0 ? `Waiting for your approval and the deposit of ${naira(deposit)}` : 'Waiting for your approval';
  }
  const total = i.invoice ? i.invoice.total : (i.money.estimateTotal ?? 0);
  if (i.money.credited > 0) return `${i.invoice ? 'Invoice total' : 'Estimate'} ${naira(total)} · Credit note −${naira(i.money.credited)} · Paid ${naira(i.money.netPaid)}`;
  return `Paid ${naira(i.money.netPaid)} of ${naira(total)}`;
}

// ------------------------------------------------------------------ Vehicles

export type VehicleCard = {
  id: string; label: string; plate: string | null; chassis: string | null; mileage: number | null; vehicleType: string | null;
  year: number | null; make: string | null; model: string | null; addedAt: Date;
};

export const loadVehicles = cache(async (customerId: string): Promise<VehicleCard[]> => {
  const rows = await prisma.customerVehicle.findMany({
    where: { customerId },
    orderBy: { createdAt: 'desc' },
    select: { id: true, make: true, model: true, year: true, plateNumber: true, workshopNumber: true, chassisNumber: true, mileage: true, vehicleType: true, createdAt: true },
  });
  return rows.map((v) => ({
    id: v.id, label: vehicleLabel(v), plate: v.plateNumber ?? v.workshopNumber, chassis: v.chassisNumber, mileage: v.mileage,
    vehicleType: v.vehicleType ? String(v.vehicleType) : null, year: v.year, make: v.make, model: v.model, addedAt: v.createdAt,
  }));
});

/** Next service due for a vehicle: the latest service's own prediction (a Vehicle Service or a Job Card opened as a service; the later one wins). */
export function nextServiceFor(vehicleId: string, items: ServiceItem[]): { date: Date | null; odometer: number | null; from: ServiceItem } | null {
  const when = (i: ServiceItem) => (i.nextServiceFrom ?? i.createdAt).getTime();
  const done = items
    .filter((i) => i.vehicle.id === vehicleId && (i.nextServiceDueDate || i.nextServiceDueOdometer))
    .reduce<ServiceItem | null>((best, i) => (!best || when(i) > when(best) ? i : best), null);
  return done ? { date: done.nextServiceDueDate, odometer: done.nextServiceDueOdometer, from: done } : null;
}

// ---------------------------------------------------------------- Warranties

export type WarrantyItem = {
  id: string; number: string; kind: string; status: string; state: WarrantyState; subject: string;
  startsAt: Date; endsAt: Date; issuedAt: Date; distanceLimit: number | null; startReading: number | null;
  coverage: string; exclusions: string | null; conditions: string | null;
  policyName: string; coversParts: boolean; coversLabour: boolean; providerName: string;
  vehicle: { id: string; label: string; plate: string | null } | null;
  source: { kind: 'jc' | 'vs'; id: string; number: string } | null;
  claims: { id: string; number: string; status: string; complaint: string; failureDate: Date; resolution: string | null; createdAt: Date; decidedAt: Date | null; settledAt: Date | null }[];
};

export const loadWarranties = cache(async (customerId: string): Promise<WarrantyItem[]> => {
  const now = new Date();
  const rows = await prisma.warranty.findMany({
    where: { customerId },
    orderBy: { endsAt: 'desc' },
    take: 200,
    select: {
      id: true, warrantyNumber: true, kind: true, status: true, subjectDescription: true, startsAt: true, endsAt: true, issuedAt: true,
      distanceLimit: true, startReading: true, coverageSnapshot: true, exclusionsSnapshot: true, conditionsSnapshot: true,
      policy: { select: { name: true, coversParts: true, coversLabour: true } },
      provider: { select: { name: true } },
      vehicle: { select: vehicleSelect },
      jobCard: { select: { id: true, jobNumber: true } },
      vehicleService: { select: { id: true, serviceNumber: true } },
      claims: {
        where: { customerId },
        orderBy: { createdAt: 'desc' },
        select: { id: true, claimNumber: true, status: true, complaint: true, failureDate: true, customerResolution: true, createdAt: true, decidedAt: true, settledAt: true },
      },
    },
  });
  const known = new Map((await vehiclesAsKnownBy(prisma, customerId, rows.flatMap((w) => (w.vehicle ? [w.vehicle] : [])))).map((v) => [v.id, v]));
  return rows.map((w) => ({ ...w, vehicle: w.vehicle ? known.get(w.vehicle.id) ?? w.vehicle : null })).map((w) => ({
    id: w.id, number: w.warrantyNumber, kind: String(w.kind), status: String(w.status), state: warrantyState({ status: String(w.status), endsAt: w.endsAt }, now),
    subject: w.subjectDescription, startsAt: w.startsAt, endsAt: w.endsAt, issuedAt: w.issuedAt, distanceLimit: w.distanceLimit, startReading: w.startReading,
    coverage: w.coverageSnapshot, exclusions: w.exclusionsSnapshot, conditions: w.conditionsSnapshot,
    policyName: w.policy.name, coversParts: w.policy.coversParts, coversLabour: w.policy.coversLabour, providerName: w.provider.name,
    vehicle: w.vehicle ? { id: w.vehicle.id, label: vehicleLabel(w.vehicle), plate: w.vehicle.plateNumber ?? w.vehicle.workshopNumber ?? null } : null,
    source: w.jobCard ? { kind: 'jc', id: w.jobCard.id, number: w.jobCard.jobNumber } : w.vehicleService ? { kind: 'vs', id: w.vehicleService.id, number: w.vehicleService.serviceNumber } : null,
    claims: w.claims.map((c) => ({ id: c.id, number: c.claimNumber, status: String(c.status), complaint: c.complaint, failureDate: c.failureDate, resolution: c.customerResolution ? String(c.customerResolution) : null, createdAt: c.createdAt, decidedAt: c.decidedAt, settledAt: c.settledAt })),
  }));
});

// ---------------------------------------------------------------- Broadcasts

export type BroadcastItem = { id: string; title: string; message: string; category: string; startsAt: Date };

/** Live customer broadcasts for this customer (contract 4). */
export const loadBroadcasts = cache(async (customerId: string, organisationId: string): Promise<BroadcastItem[]> => {
  const now = new Date();
  const rows = await prisma.broadcast.findMany({
    where: {
      organisationId,
      isActive: true,
      startsAt: { lte: now },
      AND: [
        { OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
        { OR: [{ audience: 'CUSTOMERS_ALL' }, { audience: 'CUSTOMERS_SELECTED', audienceIds: { has: customerId } }] },
      ],
    },
    orderBy: { startsAt: 'desc' },
    take: 20,
    select: { id: true, title: true, message: true, category: true, startsAt: true },
  });
  return rows.map((b) => ({ id: b.id, title: b.title, message: b.message, category: String(b.category), startsAt: b.startsAt }));
});

// ------------------------------------------------------------------ Contacts

export type BranchContact = { name: string; address: string | null; hotlines: string[]; email: string | null; bank: { bankName: string | null; accountName: string | null; accountNumber: string | null } | null; organisation: string; orgHotlines: string[]; orgEmail: string | null; orgAddress: string | null };

/**
 * Who to call: the branch of the customer's latest visit (Job Card or
 * service), with the organisation's own lines as the fallback.
 */
export const loadContact = cache(async (customerId: string, organisationId: string): Promise<BranchContact | null> => {
  const branchSelect = { name: true, address: true, hotlines: true, email: true, bankName: true, bankAccountName: true, bankAccountNumber: true } as const;
  const [jc, vs, org] = await Promise.all([
    prisma.jobCard.findFirst({ where: { customerId }, orderBy: { createdAt: 'desc' }, select: { createdAt: true, branch: { select: branchSelect } } }),
    prisma.vehicleService.findFirst({ where: { customerId }, orderBy: { createdAt: 'desc' }, select: { createdAt: true, branch: { select: branchSelect } } }),
    prisma.organisation.findUnique({ where: { id: organisationId }, select: { name: true, hotlines: true, email: true, hqAddress: true } }),
  ]);
  const pick = jc && vs ? (jc.createdAt > vs.createdAt ? jc : vs) : (jc ?? vs);
  if (!pick && !org) return null;
  return {
    name: pick?.branch?.name ?? org?.name ?? 'Our team',
    address: pick?.branch?.address ?? null,
    hotlines: pick?.branch?.hotlines ?? [],
    email: pick?.branch?.email ?? null,
    bank: pick?.branch ? { bankName: pick.branch.bankName, accountName: pick.branch.bankAccountName, accountNumber: pick.branch.bankAccountNumber } : null,
    organisation: org?.name ?? '',
    orgHotlines: org?.hotlines ?? [],
    orgEmail: org?.email ?? null,
    orgAddress: org?.hqAddress ?? null,
  };
});

// ----------------------------------------------------------------- Estimates

/**
 * The estimate lines a customer may see — the SAME selects the Job Card and
 * Vehicle Service pages use (and Enyo's my_estimate tool): on a Job Card only
 * the lines billed to the customer; on either, nothing until the customer has
 * been notified (customerEstimateLines returns null before that).
 */
const estimateLineFields = { id: true, type: true, description: true, quantity: true, unitPrice: true, amount: true, unitOfMeasure: true } as const;
// A Job Card line may carry a discount (Vehicle Service lines never do).
export const jobCardEstimateSelect = {
  customerNotifiedAt: true,
  discountAmount: true,
  vatRate: true,
  // The customer's own answer (approved or declined), never who took it.
  customerApprovedAt: true,
  customerApprovedVia: true,
  customerDeclinedAt: true,
  customerDeclineNote: true,
  // In the order shown on the estimate (lines saved before that existed: the order they were added).
  lineItems: { where: { billTo: 'CUSTOMER' as const }, orderBy: [{ position: { sort: 'asc' as const, nulls: 'last' as const } }, { createdAt: 'asc' as const }], select: { ...estimateLineFields, exactQuantity: true, discountAmount: true } },
  snapshots: keptOriginalSelect,
  // Whether the invoice is issued: until then a job whose invoice is being prepared shows the estimate the customer was sent.
  jobCard: { select: { invoice: { select: { id: true } } } },
} satisfies Prisma.EstimateSelect;
export const serviceEstimateSelect = {
  customerNotifiedAt: true,
  lineItems: { orderBy: { createdAt: 'asc' as const }, select: estimateLineFields },
} satisfies Prisma.ServiceEstimateSelect;

export type CustomerEstimateLine = { id: string; type: string; description: string; quantity: number; unitPrice: number | null; amount: number | null; unit: string | null; discount: number };

type RawLine = { id: string; type: unknown; description: string; quantity: unknown; exactQuantity?: unknown; unitPrice: unknown; amount: unknown; unitOfMeasure: string | null; discountAmount?: unknown };

type KeptSelected = { kind: string; lines: unknown; discountAmount: unknown; vatRate: unknown };
export function customerEstimateLines(est: { customerNotifiedAt: Date | null; lineItems: RawLine[]; snapshots?: KeptSelected[]; jobCard?: { invoice: { id: string } | null } | null } | null | undefined): CustomerEstimateLine[] | null {
  if (!est?.customerNotifiedAt) return null;
  // Stage 5: until the invoice is issued, what the customer was sent (a Vehicle Service estimate has no kept original).
  const lines = est.snapshots ? shownToCustomer(est, { snapshots: est.snapshots, invoiced: Boolean(est.jobCard?.invoice), customerOnly: true }).lineItems : est.lineItems;
  return lines.map((l) => ({
    id: l.id, type: String(l.type), description: l.description, quantity: lineQuantity(l),
    unitPrice: l.unitPrice === null || l.unitPrice === undefined ? null : num(l.unitPrice),
    amount: l.amount === null || l.amount === undefined ? null : num(l.amount),
    unit: l.unitOfMeasure,
    discount: Math.min(num(l.discountAmount), num(l.amount)),
  }));
}

/** One of the customer's own jobs with its customer-visible estimate (null lines = not sent yet), found by its number. */
export async function loadOwnEstimate(customerId: string, item: { kind: 'jc' | 'vs'; id: string }): Promise<CustomerEstimateLine[] | null> {
  if (item.kind === 'jc') {
    const jc = await prisma.jobCard.findFirst({ where: { id: item.id, customerId }, select: { estimate: { select: jobCardEstimateSelect } } });
    return customerEstimateLines(jc?.estimate);
  }
  const vs = await prisma.vehicleService.findFirst({ where: { id: item.id, customerId }, select: { serviceEstimate: { select: serviceEstimateSelect } } });
  return customerEstimateLines(vs?.serviceEstimate);
}

// ------------------------------------------------------------------- Support

export type SupportTicketView = {
  id: string; number: string; subject: string; status: string; createdAt: Date; updatedAt: Date;
  /** A colleague has it (never their name). */
  withTeam: boolean;
  replies: { id: string; fromCustomer: boolean; body: string; createdAt: Date; kind: string }[];
};

/**
 * The customer's own support requests (hand-overs from the assistant) with
 * every reply, newest first. Staff replies carry no staff names here — they
 * read as "Customer care". Enyo's internal summary is never shown.
 */
export const loadSupportTickets = cache(async (customerId: string, organisationId: string, email?: string | null): Promise<SupportTicketView[]> => {
  // Their own requests, and requests left on the website (not signed in) with their account's own email address.
  const e = (email ?? '').trim();
  const rows = await prisma.supportTicket.findMany({
    where: { organisationId, OR: [{ customerId }, ...(e ? [{ customerId: null, channel: 'WEBSITE' as const, contactEmail: { equals: e, mode: 'insensitive' as const } }] : [])] },
    orderBy: { updatedAt: 'desc' },
    take: 30,
    select: {
      id: true, number: true, subject: true, status: true, createdAt: true, updatedAt: true, assignedToId: true,
      // Only what the customer may see: never a colleague's internal note or Enyo's draft.
      replies: { where: { visibility: 'PUBLIC', kind: { in: ['CUSTOMER', 'AGENT', 'AI'] } }, orderBy: { createdAt: 'asc' }, take: 100, select: { id: true, fromCustomer: true, body: true, createdAt: true, kind: true } },
    },
  });
  return rows.map(({ assignedToId, ...t }) => ({ ...t, status: String(t.status), withTeam: Boolean(assignedToId) }));
});
