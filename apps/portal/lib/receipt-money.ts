import { jobTotalAt, receiptFigures, type ReceiptFigures, type VatSetting } from '@ejo/utils/billing';

/**
 * Stage 4: the money on a Job Card receipt, as it stood when the payment was
 * recorded (a receipt is a record of one moment). Every copy reads it from
 * here: the receipt PDF (WhatsApp link, Download PDF, the email
 * attachment), the printed receipt, the "payment received" email and the
 * WhatsApp receipt message. The client portal's receipt page reads the
 * same @ejo/utils/billing rule. Pure: the callers fetch with the selects
 * below.
 */

/** The estimate as the receipt needs it: its lines, and the lines each approved revision replaced. */
export const ESTIMATE_RECEIPT_SELECT = {
  discountAmount: true, vatRate: true,
  lineItems: { select: { amount: true, billTo: true, discountAmount: true } },
  revisions: { where: { status: 'APPROVED' }, select: { customerApprovedAt: true, before: true } },
} as const;

/** The invoice as the receipt needs it: its frozen total and its approved credit notes. */
export const INVOICE_RECEIPT_SELECT = {
  invoiceNumber: true, total: true, issuedAt: true,
  creditNotes: { where: { status: 'APPROVED' }, orderBy: { decidedAt: 'asc' }, select: { creditNoteNumber: true, amount: true, decidedAt: true } },
} as const;

export type ReceiptJob = {
  vat: VatSetting | null;
  estimate: { discountAmount: unknown; vatRate: unknown; lineItems: { amount: unknown; billTo: string | null; discountAmount: unknown }[]; revisions: { customerApprovedAt: Date | null; before: unknown }[] } | null;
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
  const total = jobTotalAt({ at, estimate: jc.estimate, vat: jc.vat, revisions: jc.estimate?.revisions ?? [], invoice: jc.invoice });
  const notes = (jc.invoice?.creditNotes ?? []).filter((c) => c.decidedAt && c.decidedAt.getTime() <= t);
  const figures = receiptFigures({ at, total, payments: jc.payments, refunds: jc.refunds, creditNotes: notes });
  return {
    ...figures,
    totalLabel: invoiced ? 'Invoice total' : 'Estimate total',
    credits: notes.map((c) => ({ number: c.creditNoteNumber ?? 'Credit note', amount: Math.round(Number(c.amount) * 100) / 100 })),
  };
}
