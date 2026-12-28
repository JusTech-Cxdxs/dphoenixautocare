/**
 * Phase 5: the direct invoice's pure rules and words (lib/actions/direct-invoice.ts is the action). Shared by the
 * page, the action and the tests.
 */

/** The Job Card's externalSource for a direct invoice; externalId is the page's one-time token (a repeat finds it). */
export const DIRECT_SOURCE = 'DIRECT_INVOICE';

export const DIRECT_CHANGED = 'The total has changed since this page worked it out. Check the items and the total, then issue it again.';

export const DIRECT_LABEL = 'Direct invoice';

/** How a job is named in money lists: a direct invoice by its invoice number, every other job by its Job Card number. */
/** "Job Card JC-…", or "Direct invoice INV-…": how a purchase or a message names the job. */
export function jobLabel(j: { jobNumber: string; directInvoice?: boolean | null; invoice?: { invoiceNumber: string } | null }): string {
  return j.directInvoice && j.invoice?.invoiceNumber ? `${DIRECT_LABEL} ${j.invoice.invoiceNumber}` : `Job Card ${j.jobNumber}`;
}

export function jobRef(j: { jobNumber: string; directInvoice?: boolean | null; invoice?: { invoiceNumber: string } | null }): string {
  return j.directInvoice && j.invoice?.invoiceNumber ? j.invoice.invoiceNumber : j.jobNumber;
}

/** The page's token: 16 to 64 letters, digits, - or _ (a random id made when the page opened). */
export function directInvoiceToken(raw: unknown): string | null {
  const t = typeof raw === 'string' ? raw.trim() : '';
  return /^[A-Za-z0-9_-]{16,64}$/.test(t) ? t : null;
}

const naira = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Over a company's credit limit: said before it is issued (never refused: the invoice records a debt). */
export function overLimitWords(c: { companyName: string | null; owedIncludingThis: number; limit: number | null }): string {
  return `With this invoice ${c.companyName ?? 'the company'} would owe ${naira(c.owedIncludingThis)} on its unpaid invoices, over its credit limit of ${naira(c.limit ?? 0)}. `
    + 'The invoice is still issued if you go on (it records the debt), and the next vehicle release counts it in the limit. Tick “Issue it over the credit limit” to go on.';
}

/** Where a direct invoice is never counted: it has no vehicle in the workshop and no workshop steps. */
export const NOT_DIRECT = { directInvoice: false } as const;

/** Any workshop step asked of a direct invoice (status, QC, release, the gate, a rework of it). */
export const DIRECT_NO_STEPS = 'This is a direct invoice: it has no vehicle in the workshop and no workshop steps. A mistake on it is put right with a credit note.';
