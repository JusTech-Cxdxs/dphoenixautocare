import { renderEmailLayout, html, greeting, para, details, highlight, sectionTitle } from './layout';

export type CustomerPaymentReminderEmailOptions = {
  customerName: string;
  customerTitle?: string | null;
  customerOrganisation?: boolean;
  invoiceNumber: string;
  jobNumber: string;
  vehicleDescription: string;
  issuedOn: string;
  dueOn: string;
  /** Whole days past the due date (negative: days still to go; 0: due today). */
  daysOverdue: number;
  totalAmount: string;
  balanceDue: string;
  bankName: string;
  accountName: string;
  accountNumber: string;
  dashboardUrl: string;
  logoUrl: string;
  companyName: string;
  branchName: string;
};

/** "Due in 3 days", "Due today", "3 days overdue": the reminder's headline in words. */
export function paymentReminderWhen(daysOverdue: number, dueOn: string): { title: string; line: string; tone: 'warning' | 'danger' } {
  if (daysOverdue < 0) {
    const n = -daysOverdue;
    return { title: `Due in ${n} ${n === 1 ? 'day' : 'days'}`, line: `Payment is due on ${dueOn}, in ${n} ${n === 1 ? 'day' : 'days'}.`, tone: 'warning' };
  }
  if (daysOverdue === 0) return { title: 'Due today', line: `Payment is due today, ${dueOn}.`, tone: 'warning' };
  return { title: `${daysOverdue} ${daysOverdue === 1 ? 'day' : 'days'} overdue`, line: `Payment was due on ${dueOn}: it is now ${daysOverdue} ${daysOverdue === 1 ? 'day' : 'days'} overdue.`, tone: 'danger' };
}

/**
 * Stage 5: a reminder that an invoice is due soon, due today or overdue,
 * with what is left to pay and how to pay it. Sent by the daily run before,
 * on and after the due date, or by the MD from Owed and overdue. Each one
 * is logged on the invoice.
 */
export function renderCustomerPaymentReminderEmail(o: CustomerPaymentReminderEmailOptions): string {
  const when = paymentReminderWhen(o.daysOverdue, o.dueOn);
  const bodyHtml = html`
    ${greeting(o.customerName, o.customerTitle, o.customerOrganisation)}
    ${para(`This is a reminder about invoice ${o.invoiceNumber} for the work on your ${o.vehicleDescription} (job card ${o.jobNumber}).`)}
    ${highlight('Balance to pay', o.balanceDue, when.line, when.tone)}
    ${details([
      ['Invoice', o.invoiceNumber],
      ['Invoice date', o.issuedOn],
      ['Payment due by', o.dueOn],
      ['Job card', o.jobNumber],
      ['Invoice total', o.totalAmount],
      ['Balance to pay', o.balanceDue],
    ])}
    ${sectionTitle('How to pay')}
    ${details([
      ['Bank', o.bankName],
      ['Account name', o.accountName],
      ['Account number', o.accountNumber],
      ['Payment reference', `${o.invoiceNumber} ${o.jobNumber}`],
    ])}
    ${para('If you have already paid, thank you. Please send us the transfer details so we can record it.', 'small')}`;
  return renderEmailLayout({
    previewText: `Invoice ${o.invoiceNumber}: ${o.balanceDue} to pay. ${when.title}.`,
    companyName: o.companyName,
    logoUrl: o.logoUrl,
    orgContext: [o.branchName],
    status: { label: when.title, tone: when.tone },
    heading: 'Payment reminder',
    bodyHtml,
    ctaLabel: 'Open your client portal',
    ctaUrl: o.dashboardUrl,
    audience: 'customer',
  });
}
