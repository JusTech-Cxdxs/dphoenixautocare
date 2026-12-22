import { renderEmailLayout, html, greeting, para, details, list, sectionTitle, termsSection } from './layout';
import type { DocumentTerms } from '@ejo/utils/document-terms';

export type CustomerCheckInSummaryEmailOptions = {
  customerName: string;
  customerTitle?: string | null;
  customerOrganisation?: boolean;
  jobNumber: string;
  vehicleDescription: string;
  plateNumber: string;
  odometer: string | null;
  fuel: string;
  warningLights: string[];
  serviceRequested: string | null;
  complaints: string[];
  inventoryNotes: string[];
  observations: string | null;
  photoCount: number;
  signedBy: string | null;
  dashboardUrl: string;
  logoUrl: string;
  companyName: string;
  branchName: string;
  /** Phase 3: the Terms of the version the Job Order was issued with. */
  terms?: DocumentTerms | null;
};

/** The customer's copy of the signed check-in Job Order: what we recorded about the vehicle as it came in. */
export function renderCustomerCheckInSummaryEmail(o: CustomerCheckInSummaryEmailOptions): string {
  const bodyHtml = html`
    ${greeting(o.customerName, o.customerTitle, o.customerOrganisation)}
    ${para(`This is your copy of the check-in for your ${o.vehicleDescription} (${o.plateNumber}), job card ${o.jobNumber}. It records the vehicle as you left it with us.`)}
    ${details([
      ['Job card', o.jobNumber],
      ['Vehicle', `${o.vehicleDescription} (${o.plateNumber})`],
      ['Odometer', o.odometer ?? 'Not recorded'],
      ['Fuel level', o.fuel],
      ['Warning lights on', o.warningLights.length ? o.warningLights.join(', ') : 'None'],
      ['Photos taken', String(o.photoCount)],
      ...(o.signedBy ? [['Signed by', o.signedBy] as [string, string]] : []),
    ])}
    ${sectionTitle('What you asked for')}
    ${o.serviceRequested ? para(o.serviceRequested) : ''}
    ${o.complaints.length ? list(o.complaints, true) : o.serviceRequested ? '' : para('Nothing specific recorded.', 'small')}
    ${sectionTitle('Items not present or damaged')}
    ${o.inventoryNotes.length ? list(o.inventoryNotes) : para('Everything on the inventory was present.', 'small')}
    ${o.observations ? html`${sectionTitle('Scratches, dents and other observations')}${para(o.observations)}` : ''}
    ${para('You can see this check-in and its photos at any time on your dashboard.', 'small')}
    ${termsSection(o.terms)}`;
  return renderEmailLayout({
    previewText: `Your check-in record for job card ${o.jobNumber}: fuel, warning lights, inventory and photos.`,
    companyName: o.companyName,
    logoUrl: o.logoUrl,
    orgContext: [o.branchName],
    status: { label: 'Checked in', tone: 'success' },
    heading: 'Your vehicle check-in record',
    bodyHtml,
    ctaLabel: 'See the check-in and photos',
    ctaUrl: o.dashboardUrl,
    audience: 'customer',
  });
}
