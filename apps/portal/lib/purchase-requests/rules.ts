/**
 * Stage 6: Purchase Requests (cash for a part bought outside or an outside
 * job) and profit. The rules, pure, so the actions, the screens, the reports
 * and the tests all use the same arithmetic.
 *
 *  - A Purchase Request is raised from one estimate line the customer has
 *    approved. Before that, only the MD may raise one, with a reason.
 *  - The line's selling price is locked while a request on it is open.
 *  - One approval, by the MD (a Finance review first only when that setting
 *    is switched on).
 *  - The cash given is the approved amount; whoever collects it holds it
 *    until the purchase is retired: what was spent, and the change brought
 *    back. A cost above the cash given waits for the MD.
 *  - Staff only: none of this is ever shown to a customer.
 */

import { customerGroupOf, type CustomerGroup } from '../estimate-line-types';

export type PurchaseType = 'PART' | 'OUTSIDE_JOB';
export const PURCHASE_TYPES: readonly PurchaseType[] = ['PART', 'OUTSIDE_JOB'];
export const PURCHASE_TYPE_LABEL: Record<PurchaseType, string> = { PART: 'Part (bought outside)', OUTSIDE_JOB: 'Outside job' };
export const isPurchaseType = (v: unknown): v is PurchaseType => v === 'PART' || v === 'OUTSIDE_JOB';
export const purchaseTypeLabel = (v: unknown): string => (isPurchaseType(v) ? PURCHASE_TYPE_LABEL[v] : 'Purchase');

/** An outside job on the estimate is bought as an outside job; anything else as a part. */
export function defaultPurchaseType(lineType: unknown): PurchaseType {
  return lineType === 'EXTERNAL_JOB' ? 'OUTSIDE_JOB' : 'PART';
}

/** Money to the kobo. */
export const round2 = (n: number): number => Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
const kobo = (n: number): number => Math.round((Number.isFinite(n) ? n : 0) * 100);

/** What the customer is charged for a line: its amount less its own discount. */
export function lineSellingPrice(line: { amount: unknown; discountAmount?: unknown }): number {
  const amount = Number(line.amount ?? 0);
  const discount = Number(line.discountAmount ?? 0);
  return round2(Math.max(0, (Number.isFinite(amount) ? amount : 0) - (Number.isFinite(discount) ? discount : 0)));
}

// ── Raising ───────────────────────────────────────────────────────────

export const OVERRIDE_REASON_MIN = 5;
export type RaiseCheck = { ok: true; override: boolean } | { ok: false; reason: string };

/**
 * May a Purchase Request be raised on this line now? Yes once the customer
 * has approved it. Before that, only with the MD's override and a reason.
 */
export function raiseCheck(o: { customerApproved: boolean; mayOverride: boolean; overrideReason?: string | null; priced: boolean }): RaiseCheck {
  if (!o.priced) return { ok: false, reason: 'Price this line on the estimate first.' };
  if (o.customerApproved) return { ok: true, override: false };
  if (!o.mayOverride) return { ok: false, reason: 'The customer has not approved this line yet. Only the MD can raise a Purchase Request before then, with a reason.' };
  const why = (o.overrideReason ?? '').trim();
  if (why.length < OVERRIDE_REASON_MIN) return { ok: false, reason: 'Give the reason for raising it before the customer has approved.' };
  return { ok: true, override: true };
}

/** The amount asked for: more than zero, to the kobo. */
export function cleanAmount(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v.replace(/[₦,\s]/g, '')) : Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return round2(n);
}

/** Zero or more, to the kobo (actual cost, change returned). */
export function cleanMoney(v: unknown): number | null {
  if (v === '' || v === null || v === undefined) return null;
  const n = typeof v === 'string' ? Number(v.replace(/[₦,\s]/g, '')) : Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return round2(n);
}

export type PurchaseStatus = 'PENDING_FINANCE_REVIEW' | 'PENDING_MANAGER_APPROVAL' | 'APPROVED' | 'DISBURSED' | 'REJECTED';

/**
 * Where a new request starts: with Finance when that review is switched on;
 * otherwise with the MD, or approved at once when the MD raised it (the MD's
 * own request is the MD's approval).
 */
export function firstStatus(o: { financeReview: boolean; raisedByApprover: boolean }): PurchaseStatus {
  if (o.financeReview) return 'PENDING_FINANCE_REVIEW';
  return o.raisedByApprover ? 'APPROVED' : 'PENDING_MANAGER_APPROVAL';
}

/** The approval is the MD's alone: the permission, and the request waiting for it. */
export function approveRefusal(o: { mayApprove: boolean; status: string }): string | null {
  if (!o.mayApprove) return 'Only the MD approves a Purchase Request.';
  if (o.status !== 'PENDING_MANAGER_APPROVAL') return o.status === 'PENDING_FINANCE_REVIEW' ? 'This request is still with Finance for review.' : 'This request is not waiting for approval any more. Refresh the page.';
  return null;
}

// ── Profit ────────────────────────────────────────────────────────────

/** Profit and margin (profit ÷ what was charged; null when nothing was charged). */
export function profitOf(charged: number, cost: number): { profit: number; margin: number | null } {
  const profit = (kobo(charged) - kobo(cost)) / 100;
  return { profit, margin: kobo(charged) > 0 ? profit / round2(charged) : null };
}

/** The margin as people read it: "25.0%", or "—" when nothing was charged. */
export function marginText(margin: number | null): string {
  if (margin === null || !Number.isFinite(margin)) return '—';
  return `${(Math.round(margin * 1000) / 10).toFixed(1)}%`;
}

/** What the request is expected to make: the line's selling price less the cash asked for. */
export function expectedProfit(o: { sellingPrice: number; amount: number }): { profit: number; margin: number | null } {
  return profitOf(o.sellingPrice, o.amount);
}

export type RequestProfit = { kind: 'expected' | 'actual'; profit: number; margin: number | null };

/**
 * The profit on one Purchase Request as it stands: while it is open, the
 * expected profit (the line's selling price less the cash asked for, or
 * given); once retired, the actual profit (the selling price less what the
 * purchase cost the business); none for a request turned down. Profit is the
 * MD's to see (finance.profit.view), checked by the caller on the server.
 */
export function requestProfit(q: { status: string; sellingPrice: number | null; amount: number; cashGiven: number | null; actualCost: number | null; retiredAt?: Date | null; excessStatus?: string | null }): RequestProfit | null {
  if (q.status === 'REJECTED' || q.sellingPrice === null) return null;
  if (q.retiredAt && q.actualCost !== null) {
    return { kind: 'actual', ...profitOf(q.sellingPrice, purchaseCost({ cashGiven: q.cashGiven ?? q.actualCost, actualCost: q.actualCost, excessStatus: q.excessStatus })) };
  }
  return { kind: 'expected', ...expectedProfit({ sellingPrice: q.sellingPrice, amount: q.cashGiven ?? q.amount }) };
}

/** "Expected profit" while the request is open; "Profit" once retired. */
export const requestProfitLabel = (p: RequestProfit): string => (p.kind === 'actual' ? 'Profit' : 'Expected profit');

// ── The selling price lock ────────────────────────────────────────────

export const PRICE_LOCKED = 'A Purchase Request has been raised on this line, so its selling price is locked. Reject or finish the request first.';

/** Statuses of a request that still holds its line's price. Only a rejected one lets go. */
export const holdsPrice = (status: string): boolean => status !== 'REJECTED';

/**
 * Does this estimate save break the lock? A locked line may not be removed,
 * nor its quantity, price or kind changed. Its description and place may.
 */
export function priceLockRefusal(
  changed: readonly { before: { id: string; quantity: number; unitPrice: number | null; type: string }; after: { quantity: number; unitPrice: number | null; type: string } }[],
  removed: readonly { id: string }[],
  locked: ReadonlySet<string>,
): string | null {
  if (removed.some((l) => locked.has(l.id))) return PRICE_LOCKED;
  for (const c of changed) {
    if (!locked.has(c.before.id)) continue;
    if (c.before.quantity !== c.after.quantity || (c.before.unitPrice ?? null) !== (c.after.unitPrice ?? null) || c.before.type !== c.after.type) return PRICE_LOCKED;
  }
  return null;
}

// ── Retiring ──────────────────────────────────────────────────────────

export type RetireCheck =
  | { ok: true; excess: number; leftOver: number; shortChange: number; needsMd: boolean }
  | { ok: false; reason: string };

/**
 * Retiring a purchase: what was actually spent and the change brought back.
 * The change is never more than what was left of the cash. A cost above the
 * cash given brings no change and waits for the MD (the excess).
 */
export function retireCheck(o: { cashGiven: number; actualCost: number | null; changeReturned: number | null }): RetireCheck {
  if (o.actualCost === null) return { ok: false, reason: 'Enter what was actually spent.' };
  const change = o.changeReturned ?? 0;
  const cash = kobo(o.cashGiven), cost = kobo(o.actualCost), back = kobo(change);
  if (cost > cash) {
    if (back > 0) return { ok: false, reason: 'It cost more than the cash given, so there is no change to bring back.' };
    return { ok: true, excess: (cost - cash) / 100, leftOver: 0, shortChange: 0, needsMd: true };
  }
  const left = cash - cost;
  if (back > left) return { ok: false, reason: `The change can't be more than what was left of the cash (${(left / 100).toFixed(2)}).` };
  return { ok: true, excess: 0, leftOver: left / 100, shortChange: (left - back) / 100, needsMd: false };
}

/** A further amount of change brought back later: more than zero, never above what is still out. */
export function changeTopUpRefusal(o: { amount: number | null; outstanding: number }): string | null {
  if (o.amount === null || o.amount <= 0) return 'Enter the change brought back.';
  if (kobo(o.amount) > kobo(o.outstanding)) return 'That is more than the cash still out on this purchase.';
  return null;
}

/** A cost above the cash given: the MD's decision, never anyone else's. */
export function excessRefusal(o: { mayDecide: boolean; excessStatus: string | null | undefined }): string | null {
  if (!o.mayDecide) return 'Only the MD approves a purchase that cost more than the cash given.';
  if (o.excessStatus !== 'PENDING') return 'This purchase is not waiting for a decision on its cost. Refresh the page.';
  return null;
}

// ── How the cash moved ────────────────────────────────────────────────

export type PurchasePayMethod = 'CASH' | 'TRANSFER';
export const PURCHASE_PAY_METHODS: readonly (readonly [PurchasePayMethod, string])[] = [['CASH', 'Cash'], ['TRANSFER', 'Transfer']];

/** How the cash for a request was given ('CASH' or 'TRANSFER'), from its movements or its recorded method; cash when unknown. */
export function givenMethodOf(r: { method?: string | null; movements?: readonly { kind: string; method: string | null }[] }): PurchasePayMethod {
  const m = r.movements?.find((x) => x.kind === 'CASH_GIVEN')?.method ?? r.method ?? '';
  return /^transfer$/i.test(m) || m === 'BANK_TRANSFER' ? 'TRANSFER' : 'CASH';
}

/**
 * How the extra (a cost above the cash given, approved by the MD) was or will
 * be paid: the MD's choice, else the way the cash was given. Only "Cash"
 * counts in the cash-only daily figures.
 */
export function excessPaymentMethod(chosen: unknown, given: PurchasePayMethod): PurchasePayMethod {
  const c = String(chosen ?? '').toUpperCase();
  return c === 'CASH' || c === 'TRANSFER' ? c : given;
}

/**
 * The cost the line carries once the purchase is retired: what was spent,
 * or, when the MD declined the excess, only the cash given (the business
 * does not stand the rest).
 */
export function purchaseCost(o: { cashGiven: number; actualCost: number; excessStatus?: string | null }): number {
  if (o.excessStatus === 'DECLINED') return round2(Math.min(o.actualCost, o.cashGiven));
  return round2(o.actualCost);
}

/**
 * Cash still out with the collector on one request: the cash given, less what
 * was spent from it once retired, less the change brought back. Never below
 * zero (the excess is paid to them separately, once the MD approves it).
 */
export function outstandingOf(o: { cashGiven: number | null | undefined; retired: boolean; actualCost?: number | null; changeReturned?: number | null }): number {
  const cash = kobo(Number(o.cashGiven ?? 0));
  if (cash <= 0) return 0;
  const spent = o.retired ? Math.min(kobo(Number(o.actualCost ?? 0)), cash) : 0;
  const back = kobo(Number(o.changeReturned ?? 0));
  return Math.max(0, cash - spent - back) / 100;
}

export type OutstandingRow = { personId: string; personName: string; amount: number; requests: number; oldest: Date | null };

/** Cash outstanding per person: each collector's unretired cash and missing change, largest first. */
export function outstandingByPerson(rows: readonly { personId: string | null; personName: string | null; cashGiven: number | null; retired: boolean; actualCost?: number | null; changeReturned?: number | null; givenAt?: Date | null }[]): OutstandingRow[] {
  const by = new Map<string, { personName: string; kobo: number; requests: number; oldest: Date | null }>();
  for (const r of rows) {
    const out = kobo(outstandingOf(r));
    if (out <= 0) continue;
    const id = r.personId ?? '—';
    const cur = by.get(id) ?? { personName: r.personName ?? 'Not recorded', kobo: 0, requests: 0, oldest: null };
    cur.kobo += out;
    cur.requests += 1;
    if (r.givenAt && (!cur.oldest || r.givenAt < cur.oldest)) cur.oldest = r.givenAt;
    by.set(id, cur);
  }
  return [...by.entries()]
    .map(([personId, v]) => ({ personId, personName: v.personName, amount: v.kobo / 100, requests: v.requests, oldest: v.oldest }))
    .sort((a, b) => b.amount - a.amount || a.personName.localeCompare(b.personName));
}

// ── Reconciliation and profit per job ─────────────────────────────────

export type CostSource = 'ENTERED' | 'PURCHASE' | 'CASH_GIVEN' | 'NONE';

/**
 * A line's cost for the profit figures: the cost price on the line (typed,
 * or filled from a retired purchase); else the cash given on a purchase not
 * yet retired (provisional); else none (shown as "cost not entered").
 */
export function lineCostFor(o: { costAmount?: number | null; costSource?: string | null; openCashGiven?: number | null }): { cost: number; source: CostSource } {
  if (o.costAmount !== null && o.costAmount !== undefined && Number.isFinite(o.costAmount)) return { cost: round2(o.costAmount), source: o.costSource === 'PURCHASE' ? 'PURCHASE' : 'ENTERED' };
  if (o.openCashGiven) return { cost: round2(o.openCashGiven), source: 'CASH_GIVEN' };
  return { cost: 0, source: 'NONE' };
}

export type ProfitLineIn = { type: unknown; charged: number; cost: number; costSource: CostSource };
export type GroupTotals = { charged: number; cost: number; profit: number; margin: number | null };
export type JobProfit = {
  groups: Record<CustomerGroup, GroupTotals>;
  /** The whole-estimate discount and approved credit notes, taken off what was charged. */
  deductions: number;
  charged: number;
  cost: number;
  profit: number;
  margin: number | null;
  /** Lines with no cost price yet (labour usually has none). */
  missingCost: number;
  /** Lines whose cost is still the cash given (purchase not retired). */
  provisional: number;
};

/**
 * Profit on one job: per group (Parts & Services, Labour, Sundry) what was
 * charged against what it cost, less the whole-estimate discount and credit
 * notes. VAT is not income, so it is left out.
 */
export function jobProfit(lines: readonly ProfitLineIn[], deductions = 0): JobProfit {
  const g: Record<CustomerGroup, { c: number; k: number }> = { services: { c: 0, k: 0 }, labour: { c: 0, k: 0 }, sundry: { c: 0, k: 0 } };
  let missing = 0, provisional = 0;
  for (const l of lines) {
    const grp = g[customerGroupOf(l.type)];
    grp.c += kobo(l.charged);
    grp.k += kobo(l.cost);
    if (l.costSource === 'NONE') missing += 1;
    if (l.costSource === 'CASH_GIVEN') provisional += 1;
  }
  const groups = Object.fromEntries((Object.keys(g) as CustomerGroup[]).map((k) => {
    const p = profitOf(g[k].c / 100, g[k].k / 100);
    return [k, { charged: g[k].c / 100, cost: g[k].k / 100, ...p }];
  })) as Record<CustomerGroup, GroupTotals>;
  const grossKobo = g.services.c + g.labour.c + g.sundry.c;
  const charged = (grossKobo - kobo(deductions)) / 100;
  const cost = (g.services.k + g.labour.k + g.sundry.k) / 100;
  return { groups, deductions: round2(deductions), charged, cost, ...profitOf(charged, cost), missingCost: missing, provisional };
}

/** Adds jobs' profits together (per vehicle, customer or month). */
export function sumProfits(items: readonly JobProfit[]): JobProfit {
  const groups: Record<CustomerGroup, { c: number; k: number }> = { services: { c: 0, k: 0 }, labour: { c: 0, k: 0 }, sundry: { c: 0, k: 0 } };
  let ded = 0, missing = 0, provisional = 0;
  for (const p of items) {
    for (const k of Object.keys(groups) as CustomerGroup[]) { groups[k].c += kobo(p.groups[k].charged); groups[k].k += kobo(p.groups[k].cost); }
    ded += kobo(p.deductions); missing += p.missingCost; provisional += p.provisional;
  }
  const out = Object.fromEntries((Object.keys(groups) as CustomerGroup[]).map((k) => [k, { charged: groups[k].c / 100, cost: groups[k].k / 100, ...profitOf(groups[k].c / 100, groups[k].k / 100) }])) as Record<CustomerGroup, GroupTotals>;
  const charged = (groups.services.c + groups.labour.c + groups.sundry.c - ded) / 100;
  const cost = (groups.services.k + groups.labour.k + groups.sundry.k) / 100;
  return { groups: out, deductions: ded / 100, charged, cost, ...profitOf(charged, cost), missingCost: missing, provisional };
}

/** One row of the reconciliation on a job card (MD only). */
export type ReconRow = { lineId: string; description: string; type: unknown; customerPrice: number; cashGiven: number | null; actualCost: number | null; changeReturned: number | null; cost: number; costSource: CostSource; profit: number; margin: number | null };

export function reconRow(o: { lineId: string; description: string; type: unknown; customerPrice: number; cashGiven?: number | null; actualCost?: number | null; changeReturned?: number | null; cost: number; costSource: CostSource }): ReconRow {
  return { ...o, cashGiven: o.cashGiven ?? null, actualCost: o.actualCost ?? null, changeReturned: o.changeReturned ?? null, ...profitOf(o.customerPrice, o.cost) };
}

// ── Daily cash ────────────────────────────────────────────────────────

export type CashKind = 'FROM_CUSTOMER' | 'REFUND' | 'CASH_GIVEN' | 'CHANGE_RETURNED' | 'EXTRA_PAID';
export type CashDay = { day: string; fromCustomers: number; refunds: number; cashGiven: number; changeReturned: number; extraPaid: number; balance: number };

/**
 * The daily cash summary: money in from customers, cash out on purchases
 * (given, and extra paid on an approved excess), change brought back,
 * refunds paid, and the day's balance. Days are Lagos days (the caller
 * passes each entry's day key).
 */
export function dailyCash(entries: readonly { day: string; kind: CashKind; amount: number }[]): { days: CashDay[]; total: CashDay } {
  const by = new Map<string, Record<CashKind, number>>();
  const zero = (): Record<CashKind, number> => ({ FROM_CUSTOMER: 0, REFUND: 0, CASH_GIVEN: 0, CHANGE_RETURNED: 0, EXTRA_PAID: 0 });
  const all = zero();
  for (const e of entries) {
    const d = by.get(e.day) ?? zero();
    d[e.kind] += kobo(e.amount);
    all[e.kind] += kobo(e.amount);
    by.set(e.day, d);
  }
  const row = (day: string, d: Record<CashKind, number>): CashDay => ({
    day,
    fromCustomers: d.FROM_CUSTOMER / 100, refunds: d.REFUND / 100, cashGiven: d.CASH_GIVEN / 100, changeReturned: d.CHANGE_RETURNED / 100, extraPaid: d.EXTRA_PAID / 100,
    balance: (d.FROM_CUSTOMER - d.REFUND - d.CASH_GIVEN + d.CHANGE_RETURNED - d.EXTRA_PAID) / 100,
  });
  const days = [...by.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([day, d]) => row(day, d));
  return { days, total: row('Total', all) };
}

// ── Inventory, next year ──────────────────────────────────────────────

/**
 * A part bought outside goes into stock through a goods receipt once
 * Inventory is switched on; an outside job never does. While Inventory is
 * off (this edition) nothing is received into stock.
 */
export function feedsStock(o: { purchaseType: unknown; inventoryOn: boolean }): boolean {
  return o.inventoryOn && o.purchaseType === 'PART';
}

// ── Words ─────────────────────────────────────────────────────────────

/** The request's state in plain words (staff only). */
export function purchaseStatusLabel(o: { status: string; retiredAt?: Date | null; excessStatus?: string | null; outstanding?: number }): string {
  if (o.status === 'REJECTED') return 'Rejected';
  if (o.status === 'PENDING_FINANCE_REVIEW') return 'With Finance for review';
  if (o.status === 'PENDING_MANAGER_APPROVAL') return 'Waiting for the MD';
  if (o.status === 'APPROVED') return 'Approved: give the cash';
  if (o.excessStatus === 'PENDING') return 'Cost above the cash: waiting for the MD';
  if (o.retiredAt) return (o.outstanding ?? 0) > 0 ? 'Retired: change still to come back' : 'Retired';
  return 'Cash given: to be retired';
}

export function purchaseStatusTone(o: { status: string; retiredAt?: Date | null; excessStatus?: string | null; outstanding?: number }): 'neutral' | 'warning' | 'success' | 'danger' | 'info' {
  if (o.status === 'REJECTED') return 'danger';
  if (o.status === 'PENDING_FINANCE_REVIEW' || o.status === 'PENDING_MANAGER_APPROVAL' || o.excessStatus === 'PENDING') return 'warning';
  if (o.status === 'APPROVED') return 'info';
  if (o.retiredAt && !(o.outstanding ?? 0)) return 'success';
  return 'info';
}

// ── Report periods (Lagos days) ───────────────────────────────────────

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const lagosDay = (d: Date): string => new Date(d.getTime() + 3_600_000).toISOString().slice(0, 10);

/**
 * A report's period from the page's address: from and to as Lagos days
 * (YYYY-MM-DD), this month so far when not given. `gte`/`lt` are the
 * moments to query between (Lagos is UTC+1 all year).
 */
export function reportPeriod(p: { from?: string | null; to?: string | null }, now: Date = new Date()): { from: string; to: string; gte: Date; lt: Date } {
  const today = lagosDay(now);
  let from = p.from && DAY.test(p.from) ? p.from : `${today.slice(0, 7)}-01`;
  let to = p.to && DAY.test(p.to) ? p.to : today;
  if (from > to) [from, to] = [to, from];
  const gte = new Date(`${from}T00:00:00+01:00`);
  const lt = new Date(new Date(`${to}T00:00:00+01:00`).getTime() + 86_400_000);
  return { from, to, gte, lt };
}

/** The Lagos month of a moment, as YYYY-MM. */
export const lagosMonth = (d: Date): string => lagosDay(d).slice(0, 7);
/** The Lagos day of a moment, as YYYY-MM-DD. */
export const lagosDayOf = lagosDay;

/** "November 2026" for a YYYY-MM key. */
export function monthLabel(key: string): string {
  const [y, m] = key.split('-').map(Number);
  if (!y || !m) return key;
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}
