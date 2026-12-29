import { searchRowMatches } from './private-mask';
/**
 * Stage 5 money rules (pure, shared by the release page, the actions, the
 * daily reminder run and the tests).
 *
 * Release:
 *  - Paid in full (after credit notes): released.
 *  - An organisation on credit: released within its credit limit (over it
 *    only with the MD's tick), as before.
 *  - An individual: released once at least the set share of the invoice is
 *    paid (default 80%); the rest stays owed on the invoice, due at once.
 *  - Anyone else (an organisation not on credit) pays in full.
 *  - The MD can release with less, giving a reason.
 *
 * Reminders, for every invoice with a balance and a due date:
 *  - BEFORE: from 3 days before the due date;
 *  - DUE: on the due date;
 *  - AFTER_<n>: 3 days overdue, then every 7 days (10, 17, 24 …).
 * The daily run emails the newest stage reached, once per stage.
 */
import { toKobo } from '@ejo/utils/billing';
import { daysOverdue } from './credit-core';

export const DEFAULT_RELEASE_MIN_PAID_PERCENT = 80;
export const REMIND_DAYS_BEFORE = 3;
export const FIRST_OVERDUE_REMINDER_DAYS = 3;
export const OVERDUE_REMINDER_EVERY_DAYS = 7;

export type ReleasePaymentKind = 'FULL' | 'CREDIT' | 'MIN_PAID' | 'BLOCKED';

export type ReleasePaymentInput = {
  customerType: string | null | undefined;
  total: number;
  credited?: number;
  paid: number;
  minPaidPercent: number;
  onCredit: boolean;
  withinLimit: boolean;
};

export type ReleasePayment = { kind: ReleasePaymentKind; met: boolean; owed: number; balance: number; needed: number; percentPaid: number; minPercent: number };

const r2 = (n: number) => Math.round(n * 100) / 100;

/** The share an individual must pay, kept to 1–100 (a bad value means "in full"). */
export function releaseMinPercent(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 1 && n <= 100 ? n : 100;
}

export function releasePayment(i: ReleasePaymentInput): ReleasePayment {
  const owed = Math.max(0, r2(i.total - (i.credited ?? 0)));
  const paid = Math.max(0, r2(i.paid));
  const balance = Math.max(0, r2(owed - paid));
  const minPercent = releaseMinPercent(i.minPaidPercent);
  const percentPaid = owed > 0 ? Math.floor((paid / owed) * 100) : 100;
  if (toKobo(balance) <= 0) return { kind: 'FULL', met: true, owed, balance: 0, needed: 0, percentPaid: 100, minPercent };
  if (i.customerType === 'ORGANIZATION') {
    // Over the limit is never met here, whoever approved the close: it is the MD's own tick at release (CREDIT_OVER_LIMIT).
    const met = i.onCredit && i.withinLimit;
    // An organisation never goes by the individual's share: off credit it pays in full (minPercent 100, so the words say so).
    return { kind: i.onCredit ? (met ? 'CREDIT' : 'BLOCKED') : 'BLOCKED', met, owed, balance, needed: i.onCredit ? 0 : balance, percentPaid, minPercent: 100 };
  }
  // Compared in whole kobo: 80% of ₦100,000.00 is exactly ₦80,000.00.
  const mustPay = Math.ceil((toKobo(owed) * minPercent) / 100);
  const met = toKobo(paid) >= mustPay;
  return { kind: met ? 'MIN_PAID' : 'BLOCKED', met, owed, balance, needed: met ? 0 : Math.max(0, r2((mustPay - toKobo(paid)) / 100)), percentPaid, minPercent };
}

/** In words, for the release page and the job card. */
export function releasePaymentText(p: ReleasePayment, naira: (n: number) => string, companyName?: string | null): string {
  if (p.kind === 'FULL') return `Paid in full (${naira(p.owed)})`;
  if (p.kind === 'CREDIT') return `${naira(p.balance)} on credit to ${companyName ?? 'the organisation'}`;
  if (p.kind === 'MIN_PAID') return `${p.percentPaid}% paid; ${naira(p.balance)} stays owed on the invoice`;
  return p.needed > 0 && p.minPercent < 100
    ? `${p.percentPaid}% paid. At least ${p.minPercent}% is needed before release: ${naira(p.needed)} more.`
    : `${naira(p.balance)} still to pay`;
}

/** Whole days from the due date to now (negative = days still to go), counted on Lagos calendar days. */
// The one Lagos calendar-day rule, kept with the credit rules (lib/credit-core) so every page reads "overdue" the same way.
export { daysOverdue };

/** The reminder stage reached today, or null when none is due yet. */
export function reminderStage(dueDate: Date, now = new Date()): string | null {
  const d = daysOverdue(dueDate, now);
  if (d < -REMIND_DAYS_BEFORE) return null;
  if (d < 0) return 'BEFORE';
  if (d < FIRST_OVERDUE_REMINDER_DAYS) return 'DUE';
  const steps = Math.floor((d - FIRST_OVERDUE_REMINDER_DAYS) / OVERDUE_REMINDER_EVERY_DAYS);
  return `AFTER_${FIRST_OVERDUE_REMINDER_DAYS + steps * OVERDUE_REMINDER_EVERY_DAYS}`;
}

/** The stage in words, for the reminder history. */
export function reminderStageLabel(stage: string): string {
  if (stage === 'BEFORE') return 'Before the due date';
  if (stage === 'DUE') return 'On the due date';
  const m = /^AFTER_(\d+)$/.exec(stage);
  if (m) return `${m[1]} days overdue`;
  if (stage === 'MANUAL') return 'Sent by staff';
  return stage;
}

/** An address a payment reminder can really go to: present, and not a reserved placeholder (".invalid", which is never sent to), so a reminder is never logged as sent when nothing went. */
export function reminderEmailable(email: string | null | undefined): email is string {
  if (typeof email !== 'string' || !email.trim()) return false;
  return !email.split(',').every((t) => /\.invalid$/i.test(t.trim()));
}

/** The ages the Owed and overdue list groups by. */
export function ageBand(days: number): 'Not yet due' | '1–30 days' | '31–60 days' | '61–90 days' | 'Over 90 days' {
  if (days <= 0) return 'Not yet due';
  if (days <= 30) return '1–30 days';
  if (days <= 60) return '31–60 days';
  if (days <= 90) return '61–90 days';
  return 'Over 90 days';
}

/** Rework: may this earlier job be the original of a comeback? Only a finished, collected job on the same vehicle. */
export function mayBeReworkOf(original: { vehicleId: string; status: string; directInvoice?: boolean } | null, vehicleId: string): string | null {
  if (!original) return 'No job card with that number was found.';
  // Phase 5: a direct invoice had no work in the workshop to come back for.
  if (original.directInvoice) return 'That number is a direct invoice, not work done in the workshop: open a new job card for the vehicle.';
  if (original.vehicleId !== vehicleId) return 'That job card is for another vehicle. Rework is opened on the same vehicle.';
  if (!['CHECKED_OUT', 'CLOSED'].includes(original.status)) return 'That job is still open. Send it back for rework on the job itself instead of opening a new one.';
  return null;
}

export const REWORK_CHARGE_LABEL: Record<string, string> = { FREE: 'Free (our workmanship)', CHARGED: 'Charged to the customer' };

/** How a free rework's estimate is marked when the work starts without the customer's approval (nothing is charged). */
export const FREE_REWORK_VIA = 'FREE_REWORK';

/** What the Owed and overdue search reads of a row (lib/receivables Receivable). */
export type OwedSearchRow = {
  invoiceNumber: string; jobNumber: string; customerName: string; companyName: string | null; plate: string | null;
  isPrivate: boolean; privateRef: { privateNumber: number | null; workshopNumber: string | null } | null;
};

/**
 * A search over the owed list: the invoice or job card number, the customer or company name, or the plate.
 * A private client is found only by the Job Card number, their P-number or the workshop number by anyone who
 * may not find private customers (the Phase 4 search rule), never by a name or plate they happen to see.
 */
export function owedRowMatches(r: OwedSearchRow, q: string, find: boolean): boolean {
  // The shared rule for a search done in code (lib/private-mask searchRowMatches): the invoice and job numbers and the
  // workshop number are the record's own; the name, company and plate only for those who may find the client.
  return searchRowMatches(q, {
    isPrivate: r.isPrivate, privateNumber: r.privateRef?.privateNumber ?? null,
    own: [r.jobNumber, r.privateRef?.workshopNumber ?? null, ...(r.isPrivate ? [] : [r.invoiceNumber])],
    open: [r.invoiceNumber, r.customerName, r.companyName, r.plate],
  }, find);
}
