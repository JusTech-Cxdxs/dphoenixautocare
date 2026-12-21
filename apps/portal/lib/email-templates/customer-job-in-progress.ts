import { renderEmailLayout, html, greeting, para, details } from './layout';

export type CustomerJobInProgressEmailOptions = {
  customerName: string;
  customerTitle?: string | null;
  customerOrganisation?: boolean;
  jobNumber: string;
  vehicleDescription: string;
  dashboardUrl: string;
  logoUrl: string;
  companyName: string;
  branchName: string;
};

/** Sent once, when work on a Job Card starts. */
export function renderCustomerJobInProgressEmail(o: CustomerJobInProgressEmailOptions): string {
  const bodyHtml = html`
    ${greeting(o.customerName, o.customerTitle, o.customerOrganisation)}
    ${para(`Work on your ${o.vehicleDescription} has started. We will tell you when it is ready for collection. If we find anything else that needs attention, we will ask you before doing it.`)}
    ${details([
      ['Job card', o.jobNumber],
      ['Vehicle', o.vehicleDescription],
      ['Status', 'Work in progress'],
    ])}
    ${para('There is nothing you need to do for now. You can follow each step in your client portal.', 'small')}`;
  return renderEmailLayout({
    previewText: `Work on your ${o.vehicleDescription} has started.`,
    companyName: o.companyName,
    logoUrl: o.logoUrl,
    orgContext: [o.branchName],
    status: { label: 'In progress', tone: 'info' },
    heading: 'Work on your vehicle has started',
    bodyHtml,
    ctaLabel: 'Follow progress',
    ctaUrl: o.dashboardUrl,
    audience: 'customer',
  });
}
