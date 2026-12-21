import { renderEmailLayout, html, greeting, para, details } from './layout';

export type CustomerFeedbackRequestEmailOptions = {
  customerName: string;
  customerTitle?: string | null;
  customerOrganisation?: boolean;
  jobNumber: string;
  vehicleDescription: string;
  plateNumber: string;
  feedbackUrl: string;
  logoUrl: string;
  companyName: string;
  branchName: string;
};

/** The day after release: how did we do? (1 to 5 stars, with an optional comment, on one page.) */
export function renderCustomerFeedbackRequestEmail(o: CustomerFeedbackRequestEmailOptions): string {
  const bodyHtml = html`
    ${greeting(o.customerName, o.customerTitle, o.customerOrganisation)}
    ${para(`Thank you for bringing your ${o.vehicleDescription} (${o.plateNumber}) to us. How did we do? It takes less than a minute: choose 1 to 5 stars and add a comment if you like.`)}
    ${details([
      ['Job card', o.jobNumber],
      ['Vehicle', `${o.vehicleDescription} (${o.plateNumber})`],
    ])}
    ${para('Your answer goes straight to the workshop’s management.', 'small')}`;
  return renderEmailLayout({
    previewText: `How did we do with your ${o.vehicleDescription}? Rate your visit from 1 to 5 stars.`,
    companyName: o.companyName,
    logoUrl: o.logoUrl,
    orgContext: [o.branchName],
    status: { label: 'Collected', tone: 'success' },
    heading: 'How did we do?',
    bodyHtml,
    ctaLabel: 'Rate your visit',
    ctaUrl: o.feedbackUrl,
    audience: 'customer',
  });
}
