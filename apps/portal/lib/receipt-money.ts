import { invoiceFigures, jobTotalAt, receiptFigures, shownToCustomer, type KeptOriginal, type ReceiptFigures, type VatSetting } from '@ejo/utils/billing';

/**
 * Stage 4: the money on a Job Card receipt, as it stood when the payment was
 * recorded (a receipt is a record of one moment). Every copy reads it from
 * here: the receipt PDF (WhatsApp link, Download PDF, the email
 * attachment), the printed receipt, the "payment received" email and the
 * WhatsApp receipt message. The client portal's receipt page reads the
 * same @ejo/utils/billing rule. Pure: the callers fetch with the selects
 * below.
 *
 * An invoice is read as it stands today (invoiceMoney): its total, less the
 * approved credit notes, less what has been paid. Every copy of the invoice
 * (PDF, print, email, WhatsApp) reads it from here.
 */

/** Stage 5: the estimate the customer was last sent, kept when "Prepare the invoice" first changed it (shownToCustomer). */
export const KEPT_ORIGINAL_SELECT = { where: { kind: 'ORIGINAL' }, select: { kind: true, lines: true, discountAmount: true, vatRate: true } } as const;

/** The estimate as the receipt needs it: its lines, and the lines each approved revision replaced. */
export const ESTIMATE_RECEIPT_SELECT = {
  discountAmount: true, vatRate: true,
  lineItems: { select: { amount: true, billTo: true, discountAmount: true } },
  revisions: { where: { status: 'APPROVED' }, select: { customerApprovedAt: true, before: true } },
  // Stage 5: before the invoice, a job whose invoice was being prepared reads the estimate the customer was sent.
  snapshots: KEPT_ORIGINAL_SELECT,
} as const;

/** The invoice as the receipt needs it: its frozen total and its approved credit notes. */
export const INVOICE_RECEIPT_SELECT = {
  invoiceNumber: true, total: true, issuedAt: true,
  creditNotes: { where: { status: 'APPROVED' }, orderBy: { decidedAt: 'asc' }, select: { creditNoteNumber: true, amount: true, decidedAt: true } },
} as const;

export type ReceiptJob = {
  vat: VatSetting | null;
  estimate: { discountAmount: unknown; vatRate: unknown; lineItems: { amount: unknown; billTo: string | null; discountAmount: unknown }[]; revisions: { customerApprovedAt: Date | null; before: unknown }[]; snapshots?: KeptOriginal[] } | null;
  invoice: { invoiceNumber: string; total: unknown; issuedAt: Date; creditNotes: { creditNoteNumber: string | null; amount: unknown; decidedAt: Date | null }[] } | null;
  payments: { amount: unknown; recordedAt: Date }[];
  refunds: { amount: unknown; recordedAt: Date }[];
};

export type ReceiptMoney = ReceiptFigures & {
  /** "Invoice total" once the invoice had been issued, otherwise "Estimate total". */
  totalLabel: 'Invoice total' | 'Estimate total';
  /** The credit notes approved by then, each with its number. */
  credits: { number: string; amount: number }[];
};

export function receiptMoney(jc: ReceiptJob, at: Date): ReceiptMoney {
  const t = at.getTime();
  const invoiced = Boolean(jc.invoice && jc.invoice.issuedAt.getTime() <= t);
  // Stage 5: before the invoice was issued the customer had been told only the estimate they were sent.
  const shown = jc.estimate && !invoiced ? shownToCustomer(jc.estimate, { snapshots: jc.estimate.snapshots, invoiced: false }) : null;
  const estimate = shown ?? jc.estimate;
  const total = jobTotalAt({ at, estimate, vat: jc.vat, revisions: shown?.kept ? [] : (jc.estimate?.revisions ?? []), invoice: jc.invoice });
  const notes = (jc.invoice?.creditNotes ?? []).filter((c) => c.decidedAt && c.decidedAt.getTime() <= t);
  const figures = receiptFigures({ at, total, payments: jc.payments, refunds: jc.refunds, creditNotes: notes });
  return {
    ...figures,
    totalLabel: invoiced ? 'Invoice total' : 'Estimate total',
    credits: notes.map((c) => ({ number: c.creditNoteNumber ?? 'Credit note', amount: Math.round(Number(c.amount) * 100) / 100 })),
  };
}

/** The invoice as the customer's copies need it: the total, approved credit notes and the Job Card's payments and refunds. */
export type InvoiceMoneyInput = {
  total: unknown;
  creditNotes: { amount: unknown }[];
  jobCard: { payments: { amount: unknown }[]; refunds: { amount: unknown }[] };
};

/** What an invoice reads today: total − approved credit notes − paid (payments less refunds), never below ₦0. */
export function invoiceMoney(inv: InvoiceMoneyInput): ReceiptFigures {
  return invoiceFigures({ total: inv.total, creditNotes: inv.creditNotes, payments: inv.jobCard.payments, refunds: inv.jobCard.refunds });
}
