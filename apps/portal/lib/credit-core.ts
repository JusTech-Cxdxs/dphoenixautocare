/**
 * Credit terms for organisation (company / fleet) customers — the pure rules,
 * shared by the Job Card, the customer's page and the tests.
 *
 *  - On credit: the company has payment terms above 0 days AND a credit
 *    limit, set by the MD (Stage 5). Only organisation customers can be.
 *    No terms, or days with no limit (rows from before the MD-only rule):
 *    no credit, it pays in full before release.
 *  - A Job Card on credit can leave with a balance once its invoice is
 *    issued, while the organisation's unpaid invoices (this one included)
 *    stay within the credit limit. Over it only by the MD's own tick at release.
 *  - The invoice is due on the issue date plus the payment terms.
 */
import { toKobo } from '@ejo/utils/billing';

export type CreditTerms = { creditLimit?: unknown; paymentTermsDays?: number | null; creditApprovedAt?: Date | null } | null | undefined;
/** The terms as read to decide credit: every field selected (a query that leaves out creditLimit would read as "no limit", so no credit). */
export type CreditTermsRead = { creditLimit: unknown; paymentTermsDays: number | null; creditApprovedAt: Date | null } | null | undefined;

export function isOnCredit(customerType: string | null | undefined, terms: CreditTermsRead): boolean {
  return customerType === 'ORGANIZATION' && Boolean(terms?.creditApprovedAt) && (terms?.paymentTermsDays ?? 0) > 0 && creditLimitOf(terms) !== null;
}

/** Days set but no limit (a row from before the MD-only rule): no credit until the MD enters a limit. */
export function awaitingCreditLimit(customerType: string | null | undefined, terms: CreditTermsRead): boolean {
  return customerType === 'ORGANIZATION' && (terms?.paymentTermsDays ?? 0) > 0 && creditLimitOf(terms) === null;
}

/** The limit in naira, or null when there is none. */
export function creditLimitOf(terms: CreditTerms): number | null {
  const v = terms?.creditLimit;
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Do the unpaid invoices, this one included, fit within the limit? Compared in whole kobo; no limit never fits. */
export function withinCreditLimit(owedIncludingThis: number, limit: number | null): boolean {
  // No limit means no credit (isOnCredit), never "no ceiling".
  return limit !== null && toKobo(owedIncludingThis) <= toKobo(limit);
}

/** Issued date + the payment terms. */
export function invoiceDueDate(issuedAt: Date, paymentTermsDays: number): Date {
  return new Date(issuedAt.getTime() + paymentTermsDays * 86_400_000);
}

/** Unpaid and past its due date. */
const LAGOS_DAY = 86_400_000;

/** Whole days past the due date on the Lagos calendar (UTC+1): 0 on the due date itself, 1 from the next day. Negative: still to go. */
export function daysOverdue(dueDate: Date, now = new Date()): number {
  const day = (d: Date) => Math.floor((d.getTime() + 3_600_000) / LAGOS_DAY); // Lagos is UTC+1
  return day(now) - day(dueDate);
}

/** Overdue from the day after the due date (the Lagos calendar day, as on Owed and overdue), while something is owed. */
export function isOverdue(inv: { dueDate: Date | null; balance: number }, now = new Date()): boolean {
  return Boolean(inv.dueDate) && daysOverdue(inv.dueDate!, now) > 0 && toKobo(inv.balance) > 0;
}
