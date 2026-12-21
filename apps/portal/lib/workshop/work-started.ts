import 'server-only';
import { after } from 'next/server';
import { prisma } from '@ejo/database';
import { getWorkshopOrgContext } from '@/lib/workshop-core';
import { websiteBaseUrl } from '@/lib/portal-url';
import { customerLinks } from '@/lib/customer-links-core';
import { sendEmail } from '@/lib/email';
import { logFailure } from '@/lib/log';
import { whatsAppToCustomer } from '@/lib/whatsapp/send';
import { jobRecord, vehicleText } from '@/lib/whatsapp/words';
import { renderCustomerJobInProgressEmail } from '@/lib/email-templates/customer-job-in-progress';

/**
 * "Work on your vehicle has started": the customer's email and WhatsApp
 * message (WhatsApp only when they agreed to it). One sender for every step
 * that starts the work: a colleague moving the Job Card to In Progress
 * (updateJobCardStatus), the customer's approval taken by phone or on
 * WhatsApp, and the deposit recorded at the counter. The customer's own
 * approval by link or in the client portal sends the same message from the
 * website (apps/website/lib/work-started.ts).
 *
 * The caller sends it only when its own move started the work for the
 * first time on this Job Card (no work start recorded before: Job Card
 * workStartedAt was empty), so it goes once per job, never again on a
 * return from Awaiting parts or rework (customerStatusMessage).
 */
export async function tellCustomerWorkStarted(jobCardId: string): Promise<void> {
  const jc = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      id: true, jobNumber: true, customerId: true,
      customer: { select: { title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, email: true } },
      vehicle: { select: { workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true } },
      department: { select: { name: true } },
    },
  });
  if (!jc) return;
  const orgContext = await getWorkshopOrgContext(jc.department?.name);
  const websiteUrl = websiteBaseUrl();
  const dashboardUrl = customerLinks(websiteUrl).jobCard(jc.id);
  await whatsAppToCustomer({
    customerId: jc.customerId, related: { type: 'JobCard', id: jc.id }, key: 'job_work_started',
    values: { vehicle: vehicleText(jc.vehicle), record: jobRecord(jc.jobNumber), link: dashboardUrl },
  });
  await sendEmail(
    jc.customer.email,
    `Work on your vehicle has started: job card ${jc.jobNumber}`,
    renderCustomerJobInProgressEmail({
      customerName: jc.customer.fullName, customerTitle: jc.customer.title, customerOrganisation: jc.customer.customerType === 'ORGANIZATION',
      jobNumber: jc.jobNumber,
      vehicleDescription: [jc.vehicle.make, jc.vehicle.model].filter(Boolean).join(' ') || 'Vehicle',
      dashboardUrl,
      logoUrl: `${websiteUrl}/images/logo/email-logo.png`,
      companyName: orgContext.companyName,
      branchName: orgContext.branchName,
    }),
  );
}

/**
 * The same, sent once the colleague's step has answered (never slowing it
 * down or undoing it): a failure is logged, never thrown.
 */
export function tellCustomerWorkStartedLater(jobCardId: string): void {
  const run = () => tellCustomerWorkStarted(jobCardId).catch((err) => logFailure('Failed to tell the customer the work has started', jobCardId, err));
  try { after(run); } catch { void run(); }
}
