import 'server-only';
import { prisma, getAuditActor, partsStatusReason, settleJobPartsStatus, type PartsStatusMove } from '@ejo/database';
import { writeAuditLog, getWorkshopOrgContext } from '@/lib/workshop-core';
import { logError } from '@/lib/errors';
import { logFailure } from '@/lib/log';
import { sendEmail } from '@/lib/email';
import { addressee } from '@/lib/addressee';
import { websiteBaseUrl } from '@/lib/portal-url';
import { renderCustomerJobWorkUpdateEmail } from '@/lib/email-templates/customer-job-work-update';
import { customerLinks } from '@/lib/customer-links-core';
import { whatsAppToCustomer } from '@/lib/whatsapp/send';
import { jobRecord, vehicleText } from '@/lib/whatsapp/words';
import { customerStatusMessage } from '@/lib/workshop/customer-status-messages';

/**
 * EJO 100's rule for a job waiting on a part, shared by the Store parts
 * requests and the Purchase Requests: while a request is still open the job
 * reads "Awaiting parts"; once none is, it goes back to "In progress".
 * The rule itself is @ejo/database settleJobPartsStatus (the customer
 * website applies the same one when the customer approves).
 *
 * Only changes JobCard.status when it is IN_PROGRESS or AWAITING_PARTS; never
 * overrides a status that has moved on (e.g. Quality Check).
 *
 * A Purchase Request (Stage 6, it has a type) is open until it is turned down
 * or retired: the cash given is not yet the part bought. A request from the
 * older outside-purchase steps (no type) stays open only until its cash is given.
 *
 * Called at every point that can change it: a request raised, approved,
 * turned down, its cash given, retired; the customer approving the estimate
 * (by phone or WhatsApp, or by paying at the counter); and the job moving to
 * In progress.
 */
export async function syncJobPartsStatus(jobCardId: string): Promise<void> {
  const move = await settleJobPartsStatus(prisma, jobCardId);
  if (!move) return;
  // Logged on the Job Card, attributed to whoever's action caused it.
  await writeAuditLog({
    userId: getAuditActor()?.userId ?? null,
    action: 'job_card.status_updated',
    entityType: 'JobCard',
    entityId: jobCardId,
    metadata: { jobNumber: move.jobNumber, from: move.from, to: move.to, automatic: true, reason: partsStatusReason(move.to) },
  });
  await tellCustomerWorkResumed(jobCardId, move);
}

/**
 * Parts arrived: in this edition nothing goes to the customer (Stage 4:
 * waiting for parts is an internal step; the customer heard "work started"
 * once). Only when the organisation tells customers about internal steps
 * (Organisation.customerHearsInternalSteps, off by default) do they get the
 * "work resumed" message a manual resume sends, not "work has started" again.
 */
async function tellCustomerWorkResumed(jobCardId: string, move: PartsStatusMove): Promise<void> {
  if (move.to !== 'IN_PROGRESS') return;
  const jobCard = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      jobNumber: true,
      customerId: true,
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, email: true } },
      vehicle: { select: { workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true } },
      department: { select: { name: true } },
      branch: { select: { businessUnit: { select: { organisation: { select: { customerHearsInternalSteps: true } } } } } },
    },
  });
  if (!jobCard) return;
  const internalSteps = jobCard.branch?.businessUnit.organisation.customerHearsInternalSteps === true;
  if (customerStatusMessage({ status: move.to, priorStatus: move.from, rework: false, firstStart: false, reworkedBefore: false, internalSteps }) !== 'work_resumed') return;
  try {
    const orgContext = await getWorkshopOrgContext(jobCard.department?.name);
    const websiteUrl = websiteBaseUrl();
    await whatsAppToCustomer({ customerId: jobCard.customerId, key: 'job_work_update', related: { type: 'JobCard', id: jobCardId }, values: { vehicle: vehicleText(jobCard.vehicle), record: jobRecord(jobCard.jobNumber), update: 'the parts we were waiting for have arrived, and work has started again.', link: customerLinks(websiteUrl).jobCard(jobCardId) } });
    await sendEmail(
      jobCard.customer.email,
      `Work on your vehicle has resumed: job card ${jobCard.jobNumber}`,
      renderCustomerJobWorkUpdateEmail({
        kind: 'RESUMED',
        ...(await addressee(jobCard.customer)),
        jobNumber: jobCard.jobNumber,
        vehicleDescription: [jobCard.vehicle.make, jobCard.vehicle.model].filter(Boolean).join(' ') || 'Vehicle',
        dashboardUrl: `${customerLinks(websiteUrl).jobCard(jobCardId)}`,
        logoUrl: `${websiteUrl}/images/logo/email-logo.png`,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
      }),
    );
  } catch (err) {
    logFailure('Failed to send work-resumed email', jobCardId, err);
  }
}

/** The same, after the main work is saved: a failure here is only logged. */
export async function syncJobPartsStatusQuietly(jobCardId: string, where: string): Promise<void> {
  await syncJobPartsStatus(jobCardId).catch((err) => { logError(where, err); });
}
