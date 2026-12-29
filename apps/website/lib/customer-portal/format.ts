/**
 * Money, dates and small calculations for the customer portal. Pure — no
 * database — so the same rules apply on every page.
 */
import { billingTotals, depositOf, invoiceFigures, type VatSetting } from '@ejo/utils/billing';

export function naira(value: number): string {
  return `₦${value.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
/** Compact money for charts and tiles: ₦1.2m, ₦85k. */
export function nairaShort(value: number): string {
  const v = Math.abs(value);
  if (v >= 1_000_000) return `₦${(value / 1_000_000).toFixed(v >= 10_000_000 ? 0 : 1)}m`;
  if (v >= 1_000) return `₦${Math.round(value / 1_000)}k`;
  return `₦${Math.round(value)}`;
}

export const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
export const round2 = (n: number): number => Math.round(n * 100) / 100;

const TZ = 'Africa/Lagos';
export function fmtDate(d: Date | null | undefined): string {
  if (!d) return '—';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: TZ });
}
export function fmtDateTime(d: Date | null | undefined): string {
  if (!d) return '—';
  return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: TZ });
}
export function fmtShortDate(d: Date): string {
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: TZ });
}

/** "just now", "5 min ago", "3 h ago", "yesterday", "2 days ago", else the
 * date. Whole units rounded down, so 59 minutes never reads "1 h ago". */
export function timeAgo(d: Date, now = new Date()): string {
  const s = Math.floor((now.getTime() - new Date(d).getTime()) / 1000);
  if (!Number.isFinite(s) || s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  const days = Math.floor(h / 24);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return fmtDate(new Date(d));
}

export const DAY_MS = 86_400_000;
export function daysBetween(a: Date, b: Date): number {
  return Math.floor((b.getTime() - a.getTime()) / DAY_MS);
}

function isWeekend(d: Date): boolean {
  const day = d.getUTCDay();
  return day === 0 || day === 6;
}
/** The calendar date `n` working days (Mon–Fri) after `from` — the same rule
 * as the staff portal's lib/utils/working-days.ts. */
export function addWorkingDays(from: Date, n: number): Date {
  const cursor = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  let added = 0;
  while (added < n) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    if (!isWeekend(cursor)) added += 1;
  }
  return cursor;
}

/** Mirrors apps/portal/lib/workshop-constants.ts — keep in step. */
export const APPROVAL_DEADLINE_WORKING_DAYS = 5;
export const READY_FOR_COLLECTION_GRACE_WORKING_DAYS = 7;
/** After this many days waiting at the workshop, a ready vehicle shows a
 * gentle reminder about collection and possible storage charges. */
export const COLLECTION_FRIENDLY_NOTICE_DAYS = 3;

export type Money = {
  /** null until the customer has been sent an estimate. */
  estimateTotal: number | null;
  paid: number;
  refunded: number;
  netPaid: number;
  /** What is still owed (never negative); null with no estimate. */
  balance: number | null;
  /** Stage 4: approved credit notes on the invoice, added up (0 when none); shown as their own line. */
  credited: number;
  /** Row 18: paid over the balance: the customer's credit, used on their next job or refunded (0 when none). */
  overpaid: number;
  /** The deposit due before work starts (0 when none applies). */
  minDeposit: number | null;
  /** How much more is needed to reach the deposit. */
  depositDue: number | null;
  /** The deposit as a whole percentage of the total (0 when none applies). */
  depositPercent: number;
  /** Line and whole-estimate discounts together (0 when none). */
  discount: number;
  /** The VAT rate charged (0 when VAT is off) and its amount. */
  vatRate: number;
  vatAmount: number;
};

/**
 * One job's money picture. `lines` must already be only what the CUSTOMER
 * pays (billTo CUSTOMER on Job Cards) and only from an estimate the
 * customer has been notified of — the callers enforce both. The total is
 * the staff portal's own calculation (@ejo/utils billingTotals): line
 * discounts, the estimate's discount, then VAT when the organisation
 * charges it. A Vehicle Service has neither, so its lines simply add up.
 * `depositFraction` is the one deposit rule's answer for this customer
 * (@ejo/utils depositFractionFor): 0 when the deposit is off and always 0
 * for an organisation customer.
 */
export function moneyFor(o: { notified: boolean; lines: { amount: unknown; discountAmount?: unknown }[]; discountAmount?: unknown; vat?: VatSetting | null; depositFraction?: number; payments: { amount: unknown }[]; refunds: { amount: unknown }[]; /** Stage 4: approved credit notes on the invoice, which lower what is owed. */ credited?: number }): Money {
  const paid = round2(o.payments.reduce((s, p) => s + num(p.amount), 0));
  const refunded = round2(o.refunds.reduce((s, r) => s + num(r.amount), 0));
  const netPaid = round2(paid - refunded);
  if (!o.notified) return { estimateTotal: null, paid, refunded, netPaid, balance: null, credited: 0, overpaid: 0, minDeposit: null, depositDue: null, depositPercent: 0, discount: 0, vatRate: 0, vatAmount: 0 };
  const t = billingTotals({ lines: o.lines, discountAmount: o.discountAmount, vat: o.vat });
  const total = t.total;
  const fraction = o.depositFraction ?? 0;
  const minDeposit = depositOf(total, fraction);
  return {
    estimateTotal: total,
    paid,
    refunded,
    netPaid,
    // The one rule every invoice and receipt reads (@ejo/utils/billing): total − credit notes − paid.
    balance: invoiceFigures({ total, creditNotes: [{ amount: o.credited ?? 0 }], payments: o.payments, refunds: o.refunds }).balance,
    credited: round2(o.credited ?? 0),
    overpaid: Math.max(0, round2(netPaid - Math.max(0, total - (o.credited ?? 0)))),
    minDeposit,
    depositDue: Math.max(0, round2(minDeposit - netPaid)),
    depositPercent: minDeposit > 0 ? Math.round(fraction * 100) : 0,
    discount: round2(t.lineDiscounts + t.discountAmount),
    vatRate: t.vatRate,
    vatAmount: t.vatAmount,
  };
}

export function vehicleLabel(v: { make: string | null; model: string | null; year?: number | null }): string {
  return [v.year, v.make, v.model].filter(Boolean).join(' ') || 'Your vehicle';
}

/** How the portal addresses a person: "Chief Okafor" with a title, "Tolani" without. */
export function addressedAs(fullName: string, title: string | null | undefined): string {
  const t = (title ?? '').trim();
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  return t && parts.length ? `${t} ${parts[parts.length - 1]}` : firstName(fullName);
}
export function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] ?? fullName;
}
export function initials(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1]![0] : '')).toUpperCase() || '•';
}

/** What the customer sees a visit called: a Job Card opened as a service is a "Service". */
export function itemKindLabel(i: { kind: 'jc' | 'vs'; isServiceJobCard: boolean; direct?: boolean }): string {
  if (i.direct) return 'Direct invoice';
  return i.kind === 'vs' ? 'Vehicle service' : i.isServiceJobCard ? 'Service' : 'Job card';
}
