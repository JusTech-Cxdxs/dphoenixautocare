import { renderEmailLayout, html, greeting, para, details, highlight, sectionTitle, formatNaira } from './layout';

export type CustomerInvoiceEmailOptions = {
  customerName: string;
  invoiceNumber: string;
  jobNumber: string;
  vehicleDescription: string;
  issuedOn: string;
  /** For an organisation on credit: "Payment due by …". Null = due before collection. */
  dueOn?: string | null;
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
};

/** The customer's invoice, sent when the work on their Job Card is completed (the PDF is attached). */
export function renderCustomerInvoiceEmail(o: CustomerInvoiceEmailOptions): string {
  const bodyHtml = html`
    ${greeting(o.customerName)}
    ${para(`Here is your invoice for the work on your ${o.vehicleDescription} (job card ${o.jobNumber}). The invoice is attached to this email as a PDF.`)}
    ${highlight(o.balanceDue ? 'Balance due' : 'Invoice total', o.balanceDue ?? o.totalAmount, o.balanceDue ? (o.dueOn ? `Payment due by ${o.dueOn}.` : 'Please pay the balance before collecting your vehicle.') : 'Thank you. This invoice is paid in full.', o.balanceDue ? 'warning' : 'success')}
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
    ${para(`Thank you for choosing ${o.companyName}. Keep this email and the attached invoice for your records.`, 'small')}`;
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
