import 'server-only';
import { addressee } from '@/lib/addressee';
import { prisma } from '@ejo/database';
import { sendEmail } from '@/lib/email';
import { hasEmail } from '@/lib/customer-email';
import { websiteBaseUrl } from '@/lib/portal-url';
import { customerLinks } from '@/lib/customer-links-core';
import { logFailure } from '@/lib/log';
import { whatsAppToCustomer } from '@/lib/whatsapp/send';
import { jobRecord, vehicleText } from '@/lib/whatsapp/words';
import { getWorkshopOrgContext } from '@/lib/workshop-core';
import { renderCustomerCheckInSummaryEmail } from '@/lib/email-templates/customer-check-in-summary';
import { termsForVersion } from '@/lib/document-terms';
import { fuelLabel, inventoryExceptions, warningLightLabel, type InventoryState } from './job-order';

/**
 * Emails the customer their copy of the signed check-in (once): the fuel,
 * warning lights, items not present, observations and how many photos were
 * taken, with a link to see it all in the client portal; and the same news
 * on WhatsApp for a customer who chose it. Returns whether the email went. A
 * customer without an email address is simply not emailed: the check-in is
 * in their portal all the same.
 */
export async function sendCheckInSummary(jobCardId: string): Promise<boolean> {
  const j = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      id: true, jobNumber: true, mileageAtCheckIn: true, customerId: true,
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, email: true } },
      vehicle: { select: { workshopNumber: true, isPrivate: true, plateNumber: true, make: true, model: true } },
      complaints: { orderBy: { sequenceNumber: 'asc' }, select: { description: true } },
      checkIn: { select: { fuelLevel: true, warningLights: true, warningOther: true, serviceRequested: true, observations: true, customerSignedName: true, summarySentAt: true, termsVersion: true } },
      branch: { select: { businessUnit: { select: { organisationId: true } } } },
      inventoryItems: { where: { phase: 'CHECK_IN' }, select: { code: true, state: true, note: true } },
      _count: { select: { photos: { where: { removedAt: null, stage: 'CHECK_IN' } } } },
    },
  });
  if (!j?.checkIn || j.checkIn.summarySentAt) return false;
  const c = j.checkIn;
  const website = websiteBaseUrl();
  const link = `${customerLinks(website).jobCard(j.id)}#check-in`;
  await whatsAppToCustomer({
    customerId: j.customerId, key: 'check_in_record', related: { type: 'JobCard', id: j.id },
    values: { vehicle: vehicleText(j.vehicle), record: jobRecord(j.jobNumber), link },
  });
  if (!hasEmail(j.customer.email)) {
    await prisma.jobCardCheckIn.update({ where: { jobCardId }, data: { summarySentAt: new Date() } });
    return false;
  }
  const org = await getWorkshopOrgContext();
  const vehicle = [j.vehicle.make, j.vehicle.model].filter(Boolean).join(' ') || 'vehicle';
  try {
    await sendEmail(
      j.customer.email,
      `Your check-in record: job card ${j.jobNumber}${j.vehicle.plateNumber ?? j.vehicle.workshopNumber ? ` (${j.vehicle.plateNumber ?? j.vehicle.workshopNumber})` : ''}`,
      renderCustomerCheckInSummaryEmail({
        ...(await addressee(j.customer)),
        jobNumber: j.jobNumber,
        vehicleDescription: vehicle,
        plateNumber: j.vehicle.plateNumber ?? j.vehicle.workshopNumber ?? 'no plate',
        odometer: j.mileageAtCheckIn != null ? `${j.mileageAtCheckIn.toLocaleString('en-NG')} km` : null,
        fuel: fuelLabel(c.fuelLevel),
        warningLights: [...c.warningLights.map(warningLightLabel), ...(c.warningOther ? [c.warningOther] : [])],
        serviceRequested: c.serviceRequested,
        complaints: j.complaints.map((x) => x.description).filter((d) => !d.startsWith('[Inspection:')),
        inventoryNotes: inventoryExceptions(j.inventoryItems.map((i) => ({ code: i.code, state: i.state as InventoryState, note: i.note }))),
        observations: c.observations,
        photoCount: j._count.photos,
        signedBy: c.customerSignedName,
        dashboardUrl: link,
        logoUrl: `${website}/images/logo/email-logo.png`,
        companyName: org.companyName,
        branchName: org.branchName,
        terms: await termsForVersion(j.branch.businessUnit.organisationId, c.termsVersion),
      }),
    );
  } catch (err) {
    logFailure('Failed to send the check-in summary for Job Card', j.jobNumber, err);
    return false;
  }
  await prisma.jobCardCheckIn.update({ where: { jobCardId }, data: { summarySentAt: new Date() } });
  return true;
}
