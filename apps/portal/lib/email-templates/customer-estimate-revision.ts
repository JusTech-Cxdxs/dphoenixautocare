import { renderEmailLayout, html, greeting, para, details, highlight, moneyTable, primaryButton, sectionTitle, vehicleLabel } from './layout';

export type CustomerEstimateRevisionEmailOptions = {
  customerName: string;
  customerTitle?: string | null;
  customerOrganisation?: boolean;
  organisation?: boolean;
  companyName: string;
  jobNumber: string;
  vehicleDescription: string;
  plateNumber?: string | null;
  /** What was found, in the staff's words ("Front brake discs worn out"). */
  reason: string;
  /** "₦45,000.00": what the extra work adds. */
  added: string;
  /** The new items, in the customer's three groups (Parts & Services, Labour, Sundry); amounts formatted. */
  items?: { description: string; group: string; amount: string }[];
  /** What comes off the estimate, when the revision removes approved lines. */
  removed?: string | null;
  /** Each approved line coming off, named (amounts formatted). */
  removals?: { description: string; amount: string }[];
  /** The branch, in the header like the other customer emails. */
  branchName?: string | null;
  /** The secure link (works once, for 7 days). */
  approvalUrl: string;
  expiresOn: string;
  portalUrl: string;
  logoUrl: string;
};

/**
 * "Extra work found": a revised estimate for the customer to approve. They
 * approve only the new lines; the rest of the work stays as it is. Never
 * "the work you approved before": a payment may have started this job, not
 * their approval (Stage 5).
 */
export function renderCustomerEstimateRevisionEmail(o: CustomerEstimateRevisionEmailOptions): { subject: string; html: string } {
  const vehicle = vehicleLabel(o.vehicleDescription, o.plateNumber);
  // The staff's words end the sentence here: no doubled full stop.
  const reason = o.reason.trim().replace(/[.!\s]+$/, '');
  const bodyHtml = html`
    ${greeting(o.customerName, o.customerTitle, o.customerOrganisation)}
    ${para(`While working on your ${vehicle}, we found something else that needs attention: ${reason}.`)}
    ${para(o.removed ? 'Please look at the extra work and approve it or decline it. You are approving the new items and the lines taken off below. The rest of the work stays as it is.' : 'Please look at the extra work and approve it or decline it. You are only approving the new items. The rest of the work stays as it is.')}
    ${o.items?.length ? html`${sectionTitle('The extra work')}${moneyTable(o.items.map((i) => ({ label: i.description, meta: i.group, amount: i.amount })), [{ label: 'Extra work', amount: o.added, emphasis: true }])}` : ''}
    ${primaryButton('See and approve the extra work', o.approvalUrl)}
    ${highlight('Extra work', o.added, `The link works once and stops working on ${o.expiresOn}.`, 'warning')}
    ${o.removed && o.removals?.length ? html`${sectionTitle('Taken off the estimate')}${moneyTable(o.removals.map((r) => ({ label: r.description, amount: `−${r.amount}` })), [{ label: 'Taken off', amount: `−${o.removed}`, emphasis: true }])}` : ''}
    ${details([
      ['Job card', o.jobNumber],
      ['Vehicle', vehicle],
      o.removed && !o.removals?.length ? ['Taken off the estimate', o.removed] : null,
    ])}
    ${para('If you have any questions, call or WhatsApp us before you answer.', 'small')}`;
  return {
    subject: `Extra work found on your vehicle: job card ${o.jobNumber}`,
    html: renderEmailLayout({
      previewText: `We found extra work on your ${vehicle}. Please approve or decline it.`,
      companyName: o.companyName,
      logoUrl: o.logoUrl,
      ...(o.branchName ? { orgContext: [o.branchName] } : {}),
      status: { label: 'Please answer', tone: 'warning' },
      heading: 'Extra work found',
      bodyHtml,
      ctaLabel: 'Open your client portal',
      ctaUrl: o.portalUrl,
      audience: 'customer',
    }),
  };
}
