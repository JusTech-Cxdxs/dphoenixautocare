import { renderEmailLayout, html, greeting, para, details, highlight, termsSection } from './layout';
import type { DocumentTerms } from '@ejo/utils/document-terms';

export type CustomerPaymentReceivedEmailOptions = {
  customerName: string;
  customerTitle?: string | null;
  customerOrganisation?: boolean;
  jobNumber: string;
  /** RCT-2026-000001; older callers may leave it out. */
  receiptNumber?: string;
  amountReceived: string;
  totalPaidSoFar: string;
  /** The job's total when the payment was recorded (lib/receipt-money). */
  totalEstimate: string;
  /** "Invoice total" once the invoice is issued; "Estimate total" before (the default). */
  totalLabel?: string;
  /** Stage 4: each credit note approved by then, as its own line ("Credit note CN-2026-000001", "−₦2,500.00"). */
  credits?: { label: string; amount: string }[];
  /** What is still to pay; left out when it is paid in full (the email then reads ₦0.00). */
  balanceRemaining?: string;
  dashboardUrl: string;
  logoUrl: string;
  companyName: string;
  branchName: string;
  /** Phase 3: the Terms of the version the receipt was issued with. */
  terms?: DocumentTerms | null;
};

/** A receipt-style confirmation each time the branch records a payment. */
export function renderCustomerPaymentReceivedEmail(o: CustomerPaymentReceivedEmailOptions): string {
  const bodyHtml = html`
    ${greeting(o.customerName, o.customerTitle, o.customerOrganisation)}
    ${para(`Thank you. We have received your payment towards job card ${o.jobNumber}.`)}
    ${highlight('Amount received', o.amountReceived, o.balanceRemaining ? `Balance still due: ${o.balanceRemaining}` : 'This job card is now paid in full.', 'success')}
    ${details([
      ['Receipt number', o.receiptNumber ?? null],
      ['Job card', o.jobNumber],
      [o.totalLabel ?? 'Estimate total', o.totalEstimate],
      ...(o.credits ?? []).map((c): [string, string] => [c.label, c.amount]),
      ['Paid so far', o.totalPaidSoFar],
      ['Balance due', o.balanceRemaining ?? '₦0.00'],
    ])}
    ${para(`${o.receiptNumber ? `Keep this email as your receipt (${o.receiptNumber}).` : 'Keep this email as your confirmation.'} Your full payment history is in your client portal.`, 'small')}
    ${termsSection(o.terms, { agreeLine: false })}`;
  return renderEmailLayout({
    previewText: `Payment of ${o.amountReceived} received for job card ${o.jobNumber}.`,
    companyName: o.companyName,
    logoUrl: o.logoUrl,
    orgContext: [o.branchName],
    status: { label: o.balanceRemaining ? 'Payment received' : 'Paid in full', tone: 'success' },
    heading: 'Payment received',
    bodyHtml,
    ctaLabel: 'View payments',
    ctaUrl: o.dashboardUrl,
    audience: 'customer',
  });
}
