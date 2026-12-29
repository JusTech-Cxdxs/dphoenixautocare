import { renderEmailLayout, html, greeting, para, details, highlight, sectionTitle, formatNaira, termsSection } from './layout';
import type { DocumentTerms } from '@ejo/utils/document-terms';

export type CustomerInvoiceEmailOptions = {
  customerName: string;
  customerTitle?: string | null;
  customerOrganisation?: boolean;
  invoiceNumber: string;
  jobNumber: string;
  vehicleDescription: string;
  issuedOn: string;
  /** For an organisation on credit: "Payment due by …". Null = due before collection. */
  dueOn?: string | null;
  /** A company or fleet customer (whose drivers collect; on credit it pays by the due date). */
  organisation?: boolean;
  totalAmount: string;
  amountPaid: string;
  /** Approved credit notes against the invoice, added up ("₦5,000.00"); null or left out when there are none. */
  credited?: string | null;
  /** Null when nothing is left to pay. */
  balanceDue: string | null;
  bankName: string;
  accountName: string;
  accountNumber: string;
  dashboardUrl: string;
  logoUrl: string;
  companyName: string;
  branchName: string;
  /** Phase 3: the Terms of the version the invoice was issued with: "By approving you agree…" and the Terms underneath. */
  terms?: DocumentTerms | null;
  /** Stage 5: false on a job done on the MD's instruction (no "By approving you agree"). Default true. */
  agreeLine?: boolean;
};

/**
 * When the balance is due: an organisation on credit pays by the invoice's
 * due date; any other organisation before its vehicle leaves; a person
 * before collecting their vehicle.
 */
export function whenToPay(o: { dueOn?: string | null; organisation?: boolean }): string {
  if (o.dueOn) return `Please pay the balance by ${o.dueOn}, the due date on this invoice.`;
  return o.organisation ? 'Please pay the balance before the vehicle leaves our workshop.' : 'Please pay the balance before collecting your vehicle.';
}

/** The customer's invoice, sent when the work on their Job Card is completed (the PDF is attached). */
export function renderCustomerInvoiceEmail(o: CustomerInvoiceEmailOptions): string {
  const bodyHtml = html`
    ${greeting(o.customerName, o.customerTitle, o.customerOrganisation)}
    ${para(`Here is your invoice for the work on your ${o.vehicleDescription} (job card ${o.jobNumber}). The invoice is attached to this email as a PDF.`)}
    ${highlight(o.balanceDue ? 'Balance due' : 'Invoice total', o.balanceDue ?? o.totalAmount, o.balanceDue ? whenToPay(o) : 'Thank you. This invoice is paid in full.', o.balanceDue ? 'warning' : 'success')}
    ${details([
      ['Invoice', o.invoiceNumber],
      ['Date', o.issuedOn],
      o.dueOn ? ['Payment due by', o.dueOn] : null,
      ['Job card', o.jobNumber],
      ['Invoice total', o.totalAmount],
      o.credited ? ['Credit notes', `−${o.credited}`] : null,
      ['Paid so far', o.amountPaid],
      ['Balance due', o.balanceDue ?? `${formatNaira(0)} (paid in full)`],
    ])}
    ${o.balanceDue ? sectionTitle('How to pay') : ''}
    ${o.balanceDue ? details([
      ['Bank', o.bankName],
      ['Account name', o.accountName],
      ['Account number', o.accountNumber],
      ['Payment reference', `${o.invoiceNumber} ${o.jobNumber}`],
    ]) : ''}
    ${para(`Thank you for choosing ${o.companyName}. Keep this email and the attached invoice for your records.`, 'small')}
    ${termsSection(o.terms, { agreeLine: o.agreeLine !== false })}`;
  return renderEmailLayout({
    previewText: `Invoice ${o.invoiceNumber} for job card ${o.jobNumber}: ${o.totalAmount}.`,
    companyName: o.companyName,
    logoUrl: o.logoUrl,
    orgContext: [o.branchName],
    status: { label: o.balanceDue ? 'Balance due' : 'Paid in full', tone: o.balanceDue ? 'warning' : 'success' },
    heading: 'Your invoice',
    bodyHtml,
    ctaLabel: 'Open your client portal',
    ctaUrl: o.dashboardUrl,
    audience: 'customer',
  });
}

export type CustomerCreditNoteEmailOptions = {
  customerName: string;
  customerTitle?: string | null;
  customerOrganisation?: boolean;
  creditNoteNumber: string;
  invoiceNumber: string;
  jobNumber: string;
  /** The credit note's amount ("₦2,500.00"). */
  amount: string;
  /** What is still to pay on the invoice now; null when nothing is left. */
  balanceDue: string | null;
  dashboardUrl: string;
  logoUrl: string;
  companyName: string;
  branchName: string;
};

/**
 * Stage 4: a credit note against the customer's invoice was approved. Short
 * and plain: its number, the amount taken off and the new balance. The
 * invoice itself never changes; the client portal shows both.
 */
export function renderCustomerCreditNoteEmail(o: CustomerCreditNoteEmailOptions): { subject: string; html: string } {
  const bodyHtml = html`
    ${greeting(o.customerName, o.customerTitle, o.customerOrganisation)}
    ${para(`We have taken ${o.amount} off your invoice ${o.invoiceNumber} (job card ${o.jobNumber}) with credit note ${o.creditNoteNumber}.`)}
    ${details([
      ['Credit note', o.creditNoteNumber],
      ['Invoice', o.invoiceNumber],
      ['Amount', `−${o.amount}`],
      ['Balance due now', o.balanceDue ?? formatNaira(0)],
    ])}
    ${para(o.balanceDue ? 'Your invoice and its balance are in your client portal.' : 'Nothing more is owed on this invoice. Thank you.', 'small')}`;
  return {
    subject: `Credit note ${o.creditNoteNumber} on your invoice ${o.invoiceNumber}`,
    html: renderEmailLayout({
      previewText: `Credit note ${o.creditNoteNumber}: ${o.amount} off invoice ${o.invoiceNumber}.`,
      companyName: o.companyName,
      logoUrl: o.logoUrl,
      orgContext: [o.branchName],
      status: { label: 'Credit note', tone: 'success' },
      heading: 'A credit note on your invoice',
      bodyHtml,
      ctaLabel: 'Open your client portal',
      ctaUrl: o.dashboardUrl,
      audience: 'customer',
    }),
  };
}
