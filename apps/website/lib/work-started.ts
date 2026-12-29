import 'server-only';
import { prisma, vehicleAsKnownBy } from '@ejo/database';
import { sendEmail, websiteBaseUrl } from '@/lib/email';
import { whatsAppToCustomer } from '@/lib/whatsapp';
import { renderCustomerJobInProgressEmail } from '@/lib/email-templates/customer-job-in-progress';

/**
 * "Work on your vehicle has started", when the customer's own approval (by
 * the link or in the client portal) starts the work: the same email and
 * WhatsApp message the staff portal sends when the work starts there
 * (apps/portal/lib/workshop/work-started.ts). The caller sends it only when
 * its own compare-and-set moved the Job Card to In Progress for the first
 * time (no work start recorded before), so it goes once per job, whichever
 * step started the work. WhatsApp only when the customer agreed to it.
 */
export async function tellCustomerWorkStarted(jobCardId: string): Promise<void> {
  const jc = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      id: true, jobNumber: true, customerId: true,
      customer: { select: { fullName: true, email: true } },
      vehicle: { select: { id: true, make: true, model: true, plateNumber: true, workshopNumber: true } },
      branch: { select: { name: true, businessUnit: { select: { organisation: { select: { name: true } } } } } },
    },
  });
  if (!jc) return;
  // Extra A: a car the customer has since sold, as they knew it.
  jc.vehicle = await vehicleAsKnownBy(prisma, jc.customerId, jc.vehicle);
  const base = websiteBaseUrl();
  const link = `${base}/customer-portal/dashboard/services/jc/${encodeURIComponent(jc.id)}`;
  const name = [jc.vehicle.make, jc.vehicle.model].filter(Boolean).join(' ');
  await whatsAppToCustomer({
    customerId: jc.customerId, key: 'job_work_started', related: { type: 'JobCard', id: jc.id },
    values: { vehicle: jc.vehicle.plateNumber ?? jc.vehicle.workshopNumber ? `${name || 'vehicle'} (${jc.vehicle.plateNumber ?? jc.vehicle.workshopNumber})` : name || 'vehicle', record: `job card ${jc.jobNumber}`, link },
  });
  const to = jc.customer.email?.trim();
  if (!to || /\.invalid$/i.test(to)) return;
  await sendEmail(to, `Work on your vehicle has started: job card ${jc.jobNumber}`, renderCustomerJobInProgressEmail({
    customerName: jc.customer.fullName, jobNumber: jc.jobNumber, vehicleDescription: name || 'Vehicle', dashboardUrl: link,
    logoUrl: `${base}/images/logo/email-logo.png`, companyName: jc.branch.businessUnit.organisation.name, branchName: jc.branch.name,
  }));
}
