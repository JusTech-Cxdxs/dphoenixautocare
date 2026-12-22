import 'server-only';
import { addressee } from '@/lib/addressee';
import { prisma } from '@ejo/database';
import { sendEmail } from '@/lib/email';
import { hasEmail } from '@/lib/customer-email';
import { websiteBaseUrl } from '@/lib/portal-url';
import { logFailure } from '@/lib/log';
import { whatsAppToCustomer } from '@/lib/whatsapp/send';
import { jobRecord, vehicleText } from '@/lib/whatsapp/words';
import { renderCustomerFeedbackRequestEmail } from '@/lib/email-templates/customer-feedback-request';
import { feedbackUrl } from '@/lib/workshop/feedback-link';
import { demoOrganisationIds } from '@/lib/demo/demo-organisations';

export { feedbackUrl };

/**
 * The daily run: a day after release, each customer is asked how we did
 * (email, and WhatsApp for those who chose it). Each request is claimed
 * before it is sent, so it is sent once even if two runs overlap.
 */
export async function sendDueFeedbackRequests(now = new Date()): Promise<{ sent: number; failed: number }> {
  // Never the demo's releases (it never sends real messages, lib/mail/withhold-rule.ts): left out
  // here, they never crowd the real ones out of the 50 a run takes.
  const demo = await demoOrganisationIds().catch(() => [] as string[]);
  const due = await prisma.jobCardRelease.findMany({
    where: { feedbackDueAt: { lte: now }, feedbackSentAt: null, feedbackToken: { not: null }, feedbackAt: null, jobCard: { status: { in: ['CHECKED_OUT', 'CLOSED'] }, ...(demo.length ? { customer: { organisationId: { notIn: demo } } } : {}) } },
    orderBy: { feedbackDueAt: 'asc' },
    take: 50,
    select: {
      id: true, feedbackToken: true,
      jobCard: { select: { id: true, jobNumber: true, customerId: true, branch: { select: { name: true, businessUnit: { select: { organisation: { select: { name: true } } } } } }, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, email: true } }, vehicle: { select: { workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true } } } },
    },
  });
  let sent = 0;
  let failed = 0;
  const website = websiteBaseUrl();
  for (const r of due) {
    if (!r.feedbackToken) continue;
    const claimed = await prisma.jobCardRelease.updateMany({ where: { id: r.id, feedbackSentAt: null }, data: { feedbackSentAt: now } });
    if (!claimed.count) continue;
    const j = r.jobCard;
    const link = feedbackUrl(website, r.feedbackToken);
    try {
      if (hasEmail(j.customer.email)) {
        await sendEmail(
          j.customer.email,
          `How did we do? Job card ${j.jobNumber}${j.vehicle.plateNumber || j.vehicle.workshopNumber ? ` (${j.vehicle.plateNumber || j.vehicle.workshopNumber})` : ''}`,
          renderCustomerFeedbackRequestEmail({
            ...(await addressee(j.customer)),
            jobNumber: j.jobNumber,
            vehicleDescription: [j.vehicle.make, j.vehicle.model].filter(Boolean).join(' ') || 'vehicle',
            plateNumber: j.vehicle.plateNumber ?? j.vehicle.workshopNumber ?? 'no plate',
            feedbackUrl: link,
            logoUrl: `${website}/images/logo/email-logo.png`,
            // The job's own branch: the daily run has nobody signed in.
            companyName: j.branch.businessUnit.organisation.name,
            branchName: j.branch.name,
          }),
        );
      }
      // The WhatsApp after the email: it never throws, so a retry never sends it twice.
      await whatsAppToCustomer({ customerId: j.customerId, key: 'feedback_request', related: { type: 'JobCard', id: j.id }, values: { vehicle: vehicleText(j.vehicle), record: jobRecord(j.jobNumber), link } });
      sent++;
    } catch (err) {
      failed++;
      logFailure('Failed to send the feedback request for Job Card', j.jobNumber, err);
      // Nothing went out: release the claim so the next daily run tries again.
      await prisma.jobCardRelease.updateMany({ where: { id: r.id, feedbackSentAt: now }, data: { feedbackSentAt: null } }).catch(() => undefined);
    }
  }
  return { sent, failed };
}
