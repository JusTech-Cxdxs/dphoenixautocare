import 'server-only';
import { prisma, type Prisma } from '@ejo/database';
import { lineQuantity } from '@ejo/utils/billing';
import { isCustomerLine } from '@/lib/estimate-billing';
import { jobOrServiceReach, jobReach, type JobReach } from '@/lib/authz/server';
import { canRevealPrivate } from '@/lib/private-customers';
import { everyRow, inGroups } from '@/lib/every-row';
import type { SearchRow } from '@/lib/private-mask';
import { customerName } from '@ejo/utils/customer-name';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { DIRECT_LABEL, jobLabel, jobRef } from '@/lib/direct-invoice-core';
import {
  dailyCash, holdsPrice, jobProfit, lagosDayOf, lagosMonth, lineCostFor, lineSellingPrice, outstandingByPerson, outstandingOf,
  purchaseStatusLabel, purchaseStatusTone, reconRow, reportPeriod, sumProfits, type CashKind, type JobProfit, type ReconRow,
} from './rules';
import { wentAhead } from '@ejo/utils/go-ahead';

/**
 * Stage 6: reading Purchase Requests, cost prices and profit (server only,
 * never a 'use server' file: callers check who is asking first). Nothing
 * here is ever sent to a customer.
 */

// ── The selling price lock ────────────────────────────────────────────

/** The estimate lines (of these) that a Purchase Request still holds: their selling price is locked. */
export async function lockedLineIds(lineIds: readonly string[], db: Pick<typeof prisma, 'externalProcurementRequestLine'> = prisma): Promise<Set<string>> {
  const ids = [...new Set(lineIds.filter(Boolean))];
  if (!ids.length) return new Set();
  const rows = await db.externalProcurementRequestLine.findMany({
    where: { estimateLineItemId: { in: ids }, request: { status: { not: 'REJECTED' } } },
    select: { estimateLineItemId: true, request: { select: { status: true } } },
  });
  return new Set(rows.filter((r) => r.estimateLineItemId && holdsPrice(r.request.status)).map((r) => r.estimateLineItemId!));
}

// ── One request ───────────────────────────────────────────────────────

const name = { select: { fullName: true } } as const;
export const PURCHASE_SELECT = {
  id: true, referenceNumber: true, jobCardId: true, branchId: true, status: true, purchaseType: true, description: true,
  estimatedAmount: true, approvedTotal: true, sellingPrice: true, overrideReason: true, overrideAt: true, requestedById: true, createdAt: true,
  requestedBy: name, financeReviewedAt: true, financeReviewedBy: name,
  managerApprovedAt: true, managerApprovedById: true, managerApprovedBy: name, managerNotes: true,
  rejectedAt: true, rejectionReason: true, rejectedBy: name,
  disbursedAt: true, disbursedAmount: true, paymentMethod: true, paymentReference: true, disbursedBy: name,
  collectedById: true, collectedByName: true,
  actualCost: true, changeReturned: true, receiptPhotoId: true, retirementNote: true, retiredAt: true, retiredBy: name,
  excessStatus: true, excessDecidedAt: true, excessDecidedById: true, excessNote: true,
  goodsReceivedAt: true,
  lines: { select: { estimateLineItemId: true, description: true, quantity: true, unitOfMeasure: true, amount: true }, take: 1 },
  jobCard: { select: { id: true, jobNumber: true, status: true, branchId: true, directInvoice: true, invoice: { select: { invoiceNumber: true } }, vehicle: { select: { plateNumber: true, workshopNumber: true, isPrivate: true, make: true, model: true } }, customer: { select: { title: true, isPrivate: true, privateNumber: true, fullName: true } } } },
  cashMovements: { orderBy: { at: 'asc' }, select: { id: true, kind: true, amount: true, personName: true, method: true, at: true, note: true } },
} satisfies Prisma.ExternalProcurementRequestSelect;
type Row = Prisma.ExternalProcurementRequestGetPayload<{ select: typeof PURCHASE_SELECT }>;

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export type PurchaseView = ReturnType<typeof toPurchaseView>;
/** Phase 2: a private customer's name and a private vehicle's plate read as "Private client P-…" for someone who may not see them. */
export function toPurchaseView(r: Row, reveal: boolean) {
  const cashGiven = num(r.disbursedAmount);
  const actualCost = num(r.actualCost);
  const changeReturned = num(r.changeReturned);
  const amount = num(r.approvedTotal) ?? Number(r.estimatedAmount);
  const outstanding = outstandingOf({ cashGiven, retired: Boolean(r.retiredAt), actualCost, changeReturned });
  const state = { status: r.status, retiredAt: r.retiredAt, excessStatus: r.excessStatus, outstanding };
  return {
    id: r.id, referenceNumber: r.referenceNumber, jobCardId: r.jobCardId, branchId: r.branchId, status: r.status as string,
    purchaseType: r.purchaseType, description: r.description, amount, sellingPrice: num(r.sellingPrice),
    overrideReason: r.overrideReason, overrideAt: r.overrideAt,
    requestedById: r.requestedById, requestedBy: r.requestedBy.fullName, createdAt: r.createdAt,
    financeReviewedAt: r.financeReviewedAt, financeReviewedBy: r.financeReviewedBy?.fullName ?? null,
    approvedAt: r.managerApprovedAt, approvedBy: r.managerApprovedBy?.fullName ?? null, approvalNote: r.managerNotes,
    rejectedAt: r.rejectedAt, rejectionReason: r.rejectionReason, rejectedBy: r.rejectedBy?.fullName ?? null,
    cashGiven, givenAt: r.disbursedAt, givenBy: r.disbursedBy?.fullName ?? null, method: r.paymentMethod, reference: r.paymentReference,
    collectedById: r.collectedById, collectedByName: r.collectedByName,
    actualCost, changeReturned, receiptPhotoId: r.receiptPhotoId, retirementNote: r.retirementNote, retiredAt: r.retiredAt, retiredBy: r.retiredBy?.fullName ?? null,
    excess: cashGiven !== null && actualCost !== null && actualCost > cashGiven ? Math.round((actualCost - cashGiven) * 100) / 100 : 0,
    excessStatus: r.excessStatus, excessDecidedAt: r.excessDecidedAt, excessNote: r.excessNote,
    lineId: r.lines[0]?.estimateLineItemId ?? null,
    quantity: r.lines[0] ? Number(r.lines[0].quantity) : null, unitOfMeasure: r.lines[0]?.unitOfMeasure ?? null,
    job: { id: r.jobCard.id, jobNumber: r.jobCard.jobNumber, direct: r.jobCard.directInvoice, ref: jobRef(r.jobCard), label: jobLabel(r.jobCard), status: r.jobCard.status as string, plate: vehicleTag(r.jobCard.vehicle, reveal), vehicle: [r.jobCard.vehicle.make, r.jobCard.vehicle.model].filter(Boolean).join(' '), customer: customerName(r.jobCard.customer, reveal), private: r.jobCard.customer.isPrivate || r.jobCard.vehicle.isPrivate, privateNumber: r.jobCard.customer.privateNumber ?? null, workshopNumber: r.jobCard.vehicle.workshopNumber ?? null },
    movements: r.cashMovements.map((m) => ({ id: m.id, kind: m.kind, amount: Number(m.amount), personName: m.personName, method: m.method, at: m.at, note: m.note })),
    outstanding,
    statusLabel: purchaseStatusLabel(state),
    tone: purchaseStatusTone(state),
  };
}

export async function purchaseById(id: string): Promise<PurchaseView | null> {
  const r = typeof id === 'string' && id ? await prisma.externalProcurementRequest.findUnique({ where: { id }, select: PURCHASE_SELECT }) : null;
  return r ? toPurchaseView(r, await canRevealPrivate()) : null;
}

export async function purchasesWhere(where: Prisma.ExternalProcurementRequestWhereInput, take = 200): Promise<PurchaseView[]> {
  const rows = await prisma.externalProcurementRequest.findMany({ where, orderBy: { createdAt: 'desc' }, take, select: PURCHASE_SELECT });
  const reveal = await canRevealPrivate();
  return rows.map((r) => toPurchaseView(r, reveal));
}

/** Every Purchase Request that matches, newest first: for lists whose counts and pages must be complete. */
export async function purchasesAll(where: Prisma.ExternalProcurementRequestWhereInput): Promise<PurchaseView[]> {
  const rows = await everyRow((page) => prisma.externalProcurementRequest.findMany({ where, ...page, select: PURCHASE_SELECT }));
  rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1));
  const reveal = await canRevealPrivate();
  return rows.map((r) => toPurchaseView(r, reveal));
}

// ── A job's lines, with cost (staff only) ─────────────────────────────

export type JobLine = {
  id: string; type: string; description: string; quantity: number; unitOfMeasure: string | null; revisionNumber: number;
  amount: number | null; sellingPrice: number; customerLine: boolean;
  cost: number | null; costSource: string | null;
};

export async function jobLines(jobCardId: string): Promise<{ lines: JobLine[]; estimate: { id: string; status: string; customerApprovedAt: Date | null; customerApprovedVia: string | null; discountAmount: number } | null }> {
  const e = await prisma.estimate.findUnique({
    where: { jobCardId },
    select: {
      id: true, status: true, customerApprovedAt: true, customerApprovedVia: true, discountAmount: true,
      lineItems: {
        orderBy: [{ position: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
        select: { id: true, type: true, description: true, quantity: true, exactQuantity: true, unitOfMeasure: true, amount: true, discountAmount: true, billTo: true, revisionNumber: true, cost: { select: { costAmount: true, source: true } } },
      },
    },
  });
  if (!e) return { lines: [], estimate: null };
  return {
    estimate: { id: e.id, status: e.status, customerApprovedAt: e.customerApprovedAt, customerApprovedVia: e.customerApprovedVia, discountAmount: Number(e.discountAmount ?? 0) },
    lines: e.lineItems.map((l) => {
      const customerLine = isCustomerLine(l);
      return {
        id: l.id, type: l.type, description: l.description, quantity: lineQuantity(l), unitOfMeasure: l.unitOfMeasure, revisionNumber: l.revisionNumber,
        amount: num(l.amount), sellingPrice: customerLine ? lineSellingPrice(l) : 0, customerLine,
        cost: num(l.cost?.costAmount), costSource: l.cost?.source ?? null,
      };
    }),
  };
}

/**
 * Did the job go ahead on this estimate (its lines can be bought for)? The customer's approval, or a go-ahead recorded
 * without it (by phone or in person, the MD's instruction, a payment, a free rework: @ejo/utils/go-ahead). Never
 * stored or worded as the customer's approval.
 */
export const goneAhead = (e: { status: string; customerApprovedAt: Date | null; customerApprovedVia: string | null } | null): boolean => wentAhead(e) && e?.status === 'MANAGER_APPROVED';

// ── Reconciliation and profit on one job (the MD) ─────────────────────

/** Approved credit notes on an invoice, never more than its total: the rule Owed and the job card use (lib/unpaid-invoices). */
function creditedOn(total: number, notes: readonly { amount: unknown }[]): number {
  const k = notes.reduce((s, c) => s + Math.max(0, Math.round(Number(c.amount) * 100)), 0);
  return Math.min(Math.max(0, Math.round(total * 100)), k) / 100;
}

async function deductionsOf(jobCardIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!jobCardIds.length) return out;
  const invoices = await prisma.invoice.findMany({ where: { jobCardId: { in: jobCardIds } }, select: { jobCardId: true, discountAmount: true, total: true, creditNotes: { where: { status: 'APPROVED' }, select: { amount: true } } } });
  for (const i of invoices) out.set(i.jobCardId, Number(i.discountAmount) + creditedOn(Number(i.total), i.creditNotes));
  return out;
}

/** Cash given on purchases not yet retired, per line: the line's cost until the purchase is retired. */
async function openCashByLine(lineIds: string[]): Promise<Map<string, { cashGiven: number | null; actualCost: number | null; changeReturned: number | null }>> {
  const out = new Map<string, { cashGiven: number | null; actualCost: number | null; changeReturned: number | null }>();
  if (!lineIds.length) return out;
  const rows = (await Promise.all(inGroups([...new Set(lineIds)]).map((group) => prisma.externalProcurementRequestLine.findMany({
    where: { estimateLineItemId: { in: group }, request: { status: { not: 'REJECTED' } } },
    select: { estimateLineItemId: true, request: { select: { disbursedAmount: true, actualCost: true, changeReturned: true, retiredAt: true } } },
  })))).flat();
  for (const r of rows) {
    if (!r.estimateLineItemId) continue;
    const cur = out.get(r.estimateLineItemId) ?? { cashGiven: null, actualCost: null, changeReturned: null };
    const add = (a: number | null, b: unknown) => (b === null || b === undefined ? a : Math.round(((a ?? 0) + Number(b)) * 100) / 100);
    cur.cashGiven = add(cur.cashGiven, r.request.disbursedAmount);
    cur.actualCost = r.request.retiredAt ? add(cur.actualCost, r.request.actualCost) : cur.actualCost;
    cur.changeReturned = add(cur.changeReturned, r.request.changeReturned);
    out.set(r.estimateLineItemId, cur);
  }
  return out;
}

export type Reconciliation = { rows: ReconRow[]; profit: JobProfit; invoiced: boolean };

export async function reconciliationOf(jobCardId: string): Promise<Reconciliation> {
  const { lines } = await jobLines(jobCardId);
  const [cash, ded, invoice] = await Promise.all([
    openCashByLine(lines.map((l) => l.id)),
    deductionsOf([jobCardId]),
    prisma.invoice.findUnique({ where: { jobCardId }, select: { id: true } }),
  ]);
  const est = await prisma.estimate.findUnique({ where: { jobCardId }, select: { discountAmount: true } });
  const rows = lines.map((l) => {
    const c = cash.get(l.id);
    const k = lineCostFor({ costAmount: l.cost, costSource: l.costSource, openCashGiven: c && c.actualCost === null ? c.cashGiven : null });
    return reconRow({ lineId: l.id, description: l.description, type: l.type, customerPrice: l.sellingPrice, cashGiven: c?.cashGiven, actualCost: c?.actualCost, changeReturned: c?.changeReturned, cost: k.cost, costSource: k.source });
  });
  const deductions = invoice ? ded.get(jobCardId) ?? 0 : Number(est?.discountAmount ?? 0);
  return { rows, profit: jobProfit(rows.map((r) => ({ type: r.type, charged: r.customerPrice, cost: r.cost, costSource: r.costSource })), deductions), invoiced: Boolean(invoice) };
}

// ── Reports (the MD) ──────────────────────────────────────────────────

export type ProfitBy = 'job' | 'vehicle' | 'customer' | 'month';
export const PROFIT_BY: readonly ProfitBy[] = ['job', 'vehicle', 'customer', 'month'];
export const isProfitBy = (v: unknown): v is ProfitBy => typeof v === 'string' && (PROFIT_BY as readonly string[]).includes(v);

/** `search`: what the profit search may match (lib/private-mask searchRowMatches): a private client's row by its own numbers or P-number only for someone who may not find them. */
export type ProfitRow = { key: string; label: string; sub: string | null; href: string | null; jobs: number; profit: JobProfit; search: SearchRow };

/**
 * Profit on the jobs invoiced in the period (the invoice date, Lagos time):
 * per job, vehicle, customer or month. What each line was charged against
 * its cost, less the whole-estimate discount and approved credit notes.
 */
export async function profitReport(o: { gte: Date; lt: Date; reach: JobReach; by: ProfitBy }): Promise<{ rows: ProfitRow[]; total: JobProfit; jobs: number }> {
  const invoices = await everyRow((page) => prisma.invoice.findMany({
    where: { issuedAt: { gte: o.gte, lt: o.lt }, jobCard: o.reach },
    ...page,
    select: {
      id: true, jobCardId: true, issuedAt: true, invoiceNumber: true, discountAmount: true, total: true,
      creditNotes: { where: { status: 'APPROVED' }, select: { amount: true } },
      jobCard: {
        select: {
          jobNumber: true, vehicleId: true, customerId: true, directInvoice: true,
          vehicle: { select: { plateNumber: true, workshopNumber: true, isPrivate: true, make: true, model: true } },
          customer: { select: { title: true, isPrivate: true, privateNumber: true, fullName: true } },
          estimate: { select: { lineItems: { select: { id: true, type: true, amount: true, discountAmount: true, billTo: true, cost: { select: { costAmount: true, source: true } } } } } },
        },
      },
    },
  }));
  invoices.sort((a, b) => b.issuedAt.getTime() - a.issuedAt.getTime() || (a.id < b.id ? 1 : -1)); // newest first, as before
  const cash = await openCashByLine(invoices.flatMap((i) => i.jobCard.estimate?.lineItems.map((l) => l.id) ?? []));
  const perJob = invoices.map((i) => {
    const lines = (i.jobCard.estimate?.lineItems ?? []).map((l) => {
      const c = cash.get(l.id);
      const k = lineCostFor({ costAmount: num(l.cost?.costAmount), costSource: l.cost?.source, openCashGiven: c && c.actualCost === null ? c.cashGiven : null });
      return { type: l.type, charged: isCustomerLine(l) ? lineSellingPrice(l) : 0, cost: k.cost, costSource: k.source };
    });
    const deductions = Number(i.discountAmount) + creditedOn(Number(i.total), i.creditNotes);
    return { i, profit: jobProfit(lines, deductions) };
  });
  const groups = new Map<string, { label: string; sub: string | null; href: string | null; items: JobProfit[]; search: SearchRow }>();
  const reveal = await canRevealPrivate();
  for (const { i, profit } of perJob) {
    const v = i.jobCard.vehicle;
    const plate = vehicleTag(v, reveal);
    const who = customerName(i.jobCard.customer, reveal);
    const [key, label, sub, href]: [string, string, string | null, string | null] =
      // Phase 5: a direct invoice by its invoice number, said to be one.
      o.by === 'job' ? [i.jobCardId, i.jobCard.directInvoice ? i.invoiceNumber : i.jobCard.jobNumber, [i.jobCard.directInvoice ? DIRECT_LABEL : null, plate, who].filter(Boolean).join(' · '), `/workshop/job-cards/${i.jobCardId}/reconciliation`]
      : o.by === 'vehicle' ? [i.jobCard.vehicleId, plate ?? ([v.make, v.model].filter(Boolean).join(' ') || 'Vehicle'), [v.make, v.model].filter(Boolean).join(' ') || null, `/workshop/vehicles/${i.jobCard.vehicleId}`]
      : o.by === 'customer' ? [i.jobCard.customerId, who, null, `/crm/customers/${i.jobCard.customerId}`]
      : [lagosMonth(i.issuedAt), lagosMonth(i.issuedAt), null, null];
    const c = i.jobCard.customer;
    const search: SearchRow = o.by === 'month'
      ? { isPrivate: false, open: [label] }
      : { isPrivate: c.isPrivate || v.isPrivate, privateNumber: c.privateNumber ?? null, own: [o.by === 'job' ? i.jobCard.jobNumber : null, o.by === 'job' ? i.invoiceNumber : null, v.workshopNumber], open: [plate, who, v.make, v.model] };
    const g = groups.get(key) ?? { label, sub, href, items: [] as JobProfit[], search };
    g.items.push(profit);
    groups.set(key, g);
  }
  const rows = [...groups.entries()].map(([key, g]) => ({ key, label: g.label, sub: g.sub, href: g.href, jobs: g.items.length, profit: sumProfits(g.items), search: g.search }));
  if (o.by === 'month') rows.sort((a, b) => (a.key < b.key ? 1 : -1));
  else if (o.by !== 'job') rows.sort((a, b) => b.profit.profit - a.profit.profit);
  return { rows, total: sumProfits(perJob.map((p) => p.profit)), jobs: perJob.length };
}

/** Phase 5: how a job is named in the daily cash: "Payment on direct invoice INV-…"; any other job by its Job Card number. */
const JOB_REF_SELECT = { jobNumber: true, directInvoice: true, invoice: { select: { invoiceNumber: true } } } as const;
const cashRef = (j: { jobNumber: string; directInvoice: boolean; invoice: { invoiceNumber: string } | null }) => (j.directInvoice ? `${DIRECT_LABEL.toLowerCase()} ${jobRef(j)}` : j.jobNumber);

export type CashEntry = { day: string; kind: CashKind; amount: number; at: Date; what: string; who: string | null; method: string | null };

/**
 * The daily cash summary: payments from customers, refunds, and the cash
 * given, change brought back and extra paid on purchases, per Lagos day.
 * `cashOnly` keeps money that moved as cash (no transfers).
 */
export async function dailyCashReport(o: { gte: Date; lt: Date; jobs: JobReach; jobsOrServices: Prisma.PaymentWhereInput; cashOnly: boolean }) {
  const range = { gte: o.gte, lt: o.lt };
  // Row 18: the customer's credit moved between their jobs is no money in or out: left out (as every sum by date).
  const [payments, refunds, moves] = await Promise.all([
    everyRow((page) => prisma.payment.findMany({ ...page, where: { recordedAt: range, ...o.jobsOrServices, ...(o.cashOnly ? { method: 'CASH' } : { method: { not: 'CUSTOMER_CREDIT' } }) }, select: { id: true, amount: true, recordedAt: true, method: true, jobCard: { select: JOB_REF_SELECT }, vehicleService: { select: { serviceNumber: true } } } })),
    everyRow((page) => prisma.refund.findMany({ ...page, where: { recordedAt: range, ...(o.jobsOrServices as Prisma.RefundWhereInput), ...(o.cashOnly ? { method: 'CASH' } : { method: { not: 'CUSTOMER_CREDIT' } }) }, select: { id: true, amount: true, recordedAt: true, method: true, paidToName: true, jobCard: { select: JOB_REF_SELECT }, vehicleService: { select: { serviceNumber: true } } } })),
    everyRow((page) => prisma.purchaseCashMovement.findMany({ ...page, where: { at: range, request: { jobCard: o.jobs }, ...(o.cashOnly ? { method: 'CASH' } : {}) }, select: { id: true, kind: true, amount: true, at: true, method: true, personName: true, request: { select: { referenceNumber: true, jobCard: { select: JOB_REF_SELECT } } } } })),
  ]);
  const entries: CashEntry[] = [
    ...payments.map((p) => ({ day: lagosDayOf(p.recordedAt), kind: 'FROM_CUSTOMER' as const, amount: Number(p.amount), at: p.recordedAt, what: `Payment on ${p.jobCard ? cashRef(p.jobCard) : p.vehicleService?.serviceNumber ?? 'a job'}`, who: null, method: p.method })),
    ...refunds.map((r) => ({ day: lagosDayOf(r.recordedAt), kind: 'REFUND' as const, amount: Number(r.amount), at: r.recordedAt, what: `Refund on ${r.jobCard ? cashRef(r.jobCard) : r.vehicleService?.serviceNumber ?? 'a job'}`, who: r.paidToName, method: r.method })),
    ...moves.filter((m) => m.kind === 'CASH_GIVEN' || m.kind === 'CHANGE_RETURNED' || m.kind === 'EXTRA_PAID').map((m) => ({
      day: lagosDayOf(m.at), kind: m.kind as CashKind, amount: Number(m.amount), at: m.at,
      what: `${m.kind === 'CASH_GIVEN' ? 'Cash for' : m.kind === 'CHANGE_RETURNED' ? 'Change back on' : 'Extra paid on'} ${m.request.referenceNumber} (${cashRef(m.request.jobCard)})`,
      who: m.personName, method: m.method,
    })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());
  return { ...dailyCash(entries), entries };
}

/** Cash outstanding per person: cash given and not yet accounted for (retired, or change brought back). */
export async function outstandingReport(o: { jobs: JobReach }) {
  const rows = await everyRow((page) => prisma.externalProcurementRequest.findMany({ where: { status: 'DISBURSED', jobCard: o.jobs }, ...page, select: PURCHASE_SELECT }));
  rows.sort((a, b) => (a.disbursedAt?.getTime() ?? 0) - (b.disbursedAt?.getTime() ?? 0) || (a.id < b.id ? -1 : 1)); // oldest cash first, as before
  const reveal = await canRevealPrivate();
  const views = rows.map((r) => toPurchaseView(r, reveal)).filter((v) => v.outstanding > 0);
  const people = outstandingByPerson(views.map((v) => ({ personId: v.collectedById, personName: v.collectedByName, cashGiven: v.cashGiven, retired: Boolean(v.retiredAt), actualCost: v.actualCost, changeReturned: v.changeReturned, givenAt: v.givenAt })));
  return { people, requests: views, total: Math.round(people.reduce((s, p) => s + p.amount * 100, 0)) / 100 };
}

// ── The reports, from a page's address (after the caller checked finance.profit.view) ──

type Params = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

export async function profitReportFor(p: Params) {
  const period = reportPeriod({ from: one(p.from), to: one(p.to) });
  const by: ProfitBy = isProfitBy(one(p.by)) ? (one(p.by) as ProfitBy) : 'job';
  return { period, by, ...(await profitReport({ gte: period.gte, lt: period.lt, reach: await jobReach({ lens: false }), by })) };
}

export async function dailyCashReportFor(p: Params) {
  const period = reportPeriod({ from: one(p.from), to: one(p.to) });
  const cashOnly = one(p.cash) === 'only';
  const [jobs, jobsOrServices] = await Promise.all([jobReach({ lens: false }), jobOrServiceReach()]);
  return { period, cashOnly, ...(await dailyCashReport({ gte: period.gte, lt: period.lt, jobs, jobsOrServices: jobsOrServices as Prisma.PaymentWhereInput, cashOnly })) };
}

export async function outstandingReportFor() {
  return outstandingReport({ jobs: await jobReach({ lens: false }) });
}
