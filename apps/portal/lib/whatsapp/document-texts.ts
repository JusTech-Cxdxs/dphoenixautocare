import { BILLING_SETTINGS_SELECT, billingOf, type BillingSettings } from '../estimate-billing';
import { ESTIMATE_RECEIPT_SELECT, INVOICE_RECEIPT_SELECT, invoiceMoney, receiptMoney, type ReceiptJob } from '../receipt-money';
import { invoiceMessage, receiptMessage, type WorkshopContact } from '../whatsapp-messages';

/**
 * The words of "Send on WhatsApp" for an invoice and a receipt (pure; the
 * action in lib/actions/whatsapp.ts loads the records with the selects
 * below and makes the PDF link). The money comes from lib/receipt-money,
 * the same reading as the PDF, the printed copy, the email and the client
 * portal:
 *   invoice  total − approved credit notes − paid, today (invoiceMoney);
 *   receipt  the balance as it stood when the payment was recorded,
 *            credit notes approved by then included (receiptMoney).
 */

type Customer = { fullName: string; title: string | null; phone: string | null; altPhone: string | null; customerType: unknown };
const CUSTOMER_SELECT = { fullName: true, title: true, phone: true, altPhone: true, customerType: true } as const;

export const INVOICE_WHATSAPP_SELECT = {
  id: true, invoiceNumber: true, organisationId: true, branchId: true, jobCardId: true, total: true, dueDate: true,
  customer: { select: CUSTOMER_SELECT },
  jobCard: { select: { jobNumber: true, payments: { select: { amount: true } }, refunds: { select: { amount: true } } } },
  creditNotes: { where: { status: 'APPROVED' }, select: { amount: true } },
} as const;

export type InvoiceForWhatsApp = {
  invoiceNumber: string;
  jobCardId: string;
  total: unknown;
  dueDate: Date | null;
  customer: Customer;
  jobCard: { jobNumber: string; payments: { amount: unknown }[]; refunds: { amount: unknown }[] };
  creditNotes: { amount: unknown }[];
};

/** The invoice message: its total, any approved credit notes, and what is left to pay today. */
export function invoiceWhatsAppText(inv: InvoiceForWhatsApp, o: { portalUrl: string | null; pdfUrl: string | null; workshop: WorkshopContact }): string {
  const m = invoiceMoney(inv);
  return invoiceMessage({
    customerName: inv.customer.fullName, customerTitle: inv.customer.title, customerOrganisation: inv.customer.customerType === 'ORGANIZATION',
    organisation: String(inv.customer.customerType) === 'ORGANIZATION',
    invoiceNumber: inv.invoiceNumber,
    jobNumber: inv.jobCard.jobNumber,
    total: m.total,
    credited: m.credited,
    balance: m.balance,
    dueOn: inv.dueDate,
    portalUrl: o.portalUrl,
    pdfUrl: o.pdfUrl,
    workshop: o.workshop,
  });
}

export const RECEIPT_WHATSAPP_SELECT = {
  receiptNumber: true, amount: true, recordedAt: true, jobCardId: true,
  jobCard: {
    select: {
      id: true, jobNumber: true, branchId: true,
      branch: { select: { businessUnit: { select: { organisationId: true, organisation: { select: BILLING_SETTINGS_SELECT } } } } },
      estimate: { select: ESTIMATE_RECEIPT_SELECT },
      invoice: { select: INVOICE_RECEIPT_SELECT },
      customer: { select: CUSTOMER_SELECT },
      payments: { select: { amount: true, recordedAt: true } },
      refunds: { select: { amount: true, recordedAt: true } },
    },
  },
} as const;

export type ReceiptForWhatsApp = {
  receiptNumber: string;
  amount: unknown;
  recordedAt: Date;
  jobCard: Omit<ReceiptJob, 'vat'> & {
    jobNumber: string;
    customer: Customer;
    branch: { businessUnit: { organisation: BillingSettings } };
  };
};

/** The receipt message: the amount, the date, and the balance as the receipt reads it (as at that payment). */
export function receiptWhatsAppText(p: ReceiptForWhatsApp, o: { pdfUrl: string | null; workshop: WorkshopContact }): string {
  const jc = p.jobCard;
  const m = receiptMoney({ ...jc, vat: billingOf(jc) }, new Date(p.recordedAt));
  return receiptMessage({
    customerName: jc.customer.fullName, customerTitle: jc.customer.title, customerOrganisation: jc.customer.customerType === 'ORGANIZATION',
    organisation: String(jc.customer.customerType) === 'ORGANIZATION',
    receiptNumber: p.receiptNumber,
    amount: Number(p.amount ?? 0),
    jobNumber: jc.jobNumber,
    paidAt: new Date(p.recordedAt),
    balance: m.balance,
    pdfUrl: o.pdfUrl,
    workshop: o.workshop,
  });
}
