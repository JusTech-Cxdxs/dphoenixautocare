import { renderEmailLayout, html, greeting, para, details } from './layout';

export type CustomerJobCardCancelledEmailOptions = {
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

export function renderCustomerJobCardCancelledEmail(o: CustomerJobCardCancelledEmailOptions): string {
  const bodyHtml = html`
    ${greeting(o.customerName, o.customerTitle, o.customerOrganisation)}
    ${para(`As requested, job card ${o.jobNumber} for your ${o.vehicleDescription} has been cancelled. No further work will be carried out under it.`)}
    ${details([
      ['Job card', o.jobNumber],
      ['Vehicle', o.vehicleDescription],
      ['Status', 'Cancelled'],
    ])}
    ${para('If your vehicle is still with us, please arrange to collect it. If you paid anything towards this job, the branch will contact you about it. Whenever you need us again, we will be glad to help.')}`;
  return renderEmailLayout({
    previewText: `Job card ${o.jobNumber} for your ${o.vehicleDescription} has been cancelled.`,
    companyName: o.companyName,
    logoUrl: o.logoUrl,
    orgContext: [o.branchName],
    status: { label: 'Cancelled', tone: 'neutral' },
    heading: 'Your job card has been cancelled',
    bodyHtml,
    ctaLabel: 'Open your client portal',
    ctaUrl: o.dashboardUrl,
    audience: 'customer',
  });
}
