'use server';

import { customerApproved, goAheadHow, wentAhead } from '@ejo/utils/go-ahead';
import { privateContactRefusal, type ContactRefused } from '@/lib/private-customers';
import { addressee } from '@/lib/addressee';
import { customerNameForStaffText } from '@ejo/utils/customer-name';
import { prisma, JobCardStatus, keepApprovedPrice } from '@ejo/database';
import { estimatePrice, shownMatches, shownTermsMatch } from '@ejo/utils/billing';
import { ESTIMATE_CHANGED_STAFF } from '@/lib/approved-price-core';
import { allows, authorizeOnJobCard, refuse, refuseDuringAssist } from '@/lib/authz/server';
import { claimed, lockExisting } from '@/lib/integrity';
import { writeAuditLog, getWorkshopOrgContext } from '@/lib/workshop-core';
import { emailColleaguesLater } from '@/lib/workflow-notify';
import { sendEmail } from '@/lib/email';
import { logFailure } from '@/lib/log';
import { websiteBaseUrl } from '@/lib/portal-url';
import { customerLinks } from '@/lib/customer-links-core';
import { billingOf, BILLING_SETTINGS_SELECT, depositDueOn, ESTIMATE_TOTALS_SELECT, jobCardTotals } from '@/lib/estimate-billing';
import { syncJobPartsStatusQuietly } from '@/lib/job-parts-status';
import { issueApprovalLink, revokeApprovalLinks, startWorkIfReady } from '@/lib/customer-approval';
import { tellCustomerWorkStartedLater } from '@/lib/workshop/work-started';
import { sameStaffApproval } from '@/lib/approval-repeat';
import { approvalLinkUrl } from '@ejo/utils/approval-link';
import { whatsAppShareUrlFor } from '@ejo/utils/whatsapp';
import { estimateShareUrl } from '@/lib/whatsapp/estimate-share';
import { renderCustomerEstimateApprovalLinkEmail } from '@/lib/email-templates/customer-estimate-approval-link';
import { whatsAppToCustomer, customerWhatsAppRefusal } from '@/lib/whatsapp/send';
import { whatsAppEstimate } from '@/lib/whatsapp/documents';
import { jobRecord, vehicleText } from '@/lib/whatsapp/words';
import { requireUser, currentUserIsMasterAdmin } from './workshop';
import { agreedTermsVersion } from '@/lib/document-terms';

/**
 * The customer's answer to a Job Card estimate, taken by staff: "Customer
 * approved by phone", and "Send approval link" (email it again, and a
 * WhatsApp message the colleague sends from their own phone). The customer
 * answers by themselves on the customer website (the link, or their portal).
 *
 * Who: the front desk (workshop.customer.notify — the people who tell
 * customers about their estimate), this Job Card's own supervisor or
 * opener, and the branch's Managers (final approval of estimates).
 */

class CustomerApprovalError extends Error {}

const naira = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

async function waitingJobCard(jobCardId: string) {
  return prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      id: true, branchId: true, status: true, jobNumber: true, createdById: true, supervisorId: true, assignedTechnicianId: true, customerId: true,
      branch: { select: { businessUnit: { select: { organisationId: true, organisation: { select: BILLING_SETTINGS_SELECT } } } } },
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, fullName: true, email: true, phone: true, altPhone: true, customerType: true } },
      vehicle: { select: { workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true } },
      estimate: { select: { id: true, status: true, customerNotifiedAt: true, customerApprovedAt: true, customerApprovedVia: true, customerApprovedByStaffId: true, ...ESTIMATE_TOTALS_SELECT } },
    },
  });
}
type WaitingJobCard = NonNullable<Awaited<ReturnType<typeof waitingJobCard>>>;

/** The front desk, this Job Card's supervisor or opener, or a Manager of its branch. */
async function requireAnswerTaker(jc: WaitingJobCard, where: string): Promise<{ id: string }> {
  await authorizeOnJobCard('workshop.job_card.view', jc.id, where);
  const user = await requireUser();
  if (user.id === jc.supervisorId || user.id === jc.createdById) return user;
  if (await allows('workshop.customer.notify', { branchId: jc.branchId })) return user;
  if (await allows('workshop.estimate.final_approve', { branchId: jc.branchId })) return user;
  if (await currentUserIsMasterAdmin()) return user;
  return refuse('workshop.customer.notify', where, "Only the front desk, this Job Card's supervisor or a Manager can do this.");
}

/** The estimate is with the customer and they have not approved it yet. */
function assertAwaitingAnswer(jc: WaitingJobCard): asserts jc is WaitingJobCard & { estimate: NonNullable<WaitingJobCard['estimate']> } {
  if (jc.status !== JobCardStatus.AWAITING_CUSTOMER_APPROVAL || jc.estimate?.status !== 'MANAGER_APPROVED' || !jc.estimate.customerNotifiedAt) {
    throw new CustomerApprovalError('This Job Card is not waiting for the customer to approve its estimate.');
  }
  if (wentAhead(jc.estimate)) {
    throw new CustomerApprovalError(customerApproved(jc.estimate) ? 'The customer has already approved this estimate.' : goAheadHow(jc.estimate) === 'payment' ? 'The work already started on the customer’s payment: there is nothing to approve now.' : 'The work on this estimate has already gone ahead.');
  }
}

/**
 * The customer said yes on the phone: who took the call is recorded, with
 * the person they spoke with. Work starts at once when no deposit applies
 * (or it is already paid); otherwise it waits for the deposit.
 */
export async function recordCustomerApprovalByPhone(
  jobCardId: string, spokeWith: string, note?: string, viaRaw: 'PHONE' | 'WHATSAPP' = 'PHONE',
  /** Stage 5: what the page showed when the colleague read the estimate to the customer (the total in whole kobo, the Terms version or ''). */
  shown?: { totalKobo: unknown; termsVersion: unknown } | null,
): Promise<{ workStarted: boolean }> {
  // Stage 4: the approval came by phone, or as a WhatsApp message to the workshop.
  const via = viaRaw === 'WHATSAPP' ? 'WHATSAPP' : 'PHONE';
  const how = via === 'WHATSAPP' ? 'on WhatsApp' : 'by phone';
  // Recorded as the person who took the call — never by an assistant.
  await refuseDuringAssist('recordCustomerApprovalByPhone');
  await authorizeOnJobCard('workshop.job_card.view', jobCardId, 'recordCustomerApprovalByPhone');
  const jc = await waitingJobCard(jobCardId);
  if (!jc) throw new CustomerApprovalError('Job Card not found.');
  const user = await requireAnswerTaker(jc, 'recordCustomerApprovalByPhone');
  // The same press again (this colleague's own approval, moments ago): the same result, nothing recorded twice.
  if (sameStaffApproval(jc.estimate, via, user.id)) return { workStarted: jc.status !== JobCardStatus.AWAITING_CUSTOMER_APPROVAL };
  assertAwaitingAnswer(jc);
  const who = spokeWith.replace(/\s+/g, ' ').trim().slice(0, 120);
  // Who you spoke with is optional (flexible but documented): who recorded it and when are always kept, and a name
  // that was not given is never printed.
  const extra = note?.replace(/\r\n?/g, '\n').trim().slice(0, 500) || null;
  const estimateId = jc.estimate.id;

  // Phase 3: the record notes the Terms version the customer agreed to (the estimate's, else the one in force).
  const termsVersion = await agreedTermsVersion(estimateId);
  const { workStarted, firstStart, repeat } = await prisma.$transaction(async (tx) => {
    // Under the Job Card's lock, like a payment: the deposit and the answer are decided together.
    await lockExisting(tx, 'jobCard', [jobCardId], 'This Job Card no longer exists — refresh the page.');
    // No work start recorded before: the customer hears "work has started" (once per job).
    const before = await tx.jobCard.findUnique({ where: { id: jobCardId }, select: { workStartedAt: true } });
    const won = await tx.estimate.updateMany({
      where: { id: estimateId, status: 'MANAGER_APPROVED', customerApprovedAt: null },
      data: {
        customerApprovedAt: new Date(), customerApprovedVia: via, customerApprovedByStaffId: user.id, customerApprovedTermsVersion: termsVersion,
        customerApprovalNote: [who ? `Spoke with ${who}.` : 'Name not written.', extra].filter(Boolean).join(' '),
        customerDeclinedAt: null, customerDeclineNote: null,
      },
    });
    if (won.count === 0) {
      // Two presses at the same moment: the first was recorded while this one waited for the lock.
      const est = await tx.estimate.findUnique({ where: { id: estimateId }, select: { customerApprovedAt: true, customerApprovedVia: true, customerApprovedByStaffId: true } });
      if (sameStaffApproval(est, via, user.id)) {
        const now = await tx.jobCard.findUnique({ where: { id: jobCardId }, select: { status: true } });
        return { workStarted: now?.status !== JobCardStatus.AWAITING_CUSTOMER_APPROVAL, firstStart: false, repeat: true };
      }
    }
    claimed(won, 'The customer has just approved this estimate another way — refresh the page.');
    // Stage 5: the approval counts only for the figures on the colleague's screen when the customer agreed: the
    // total (to the kobo) and the Terms version. Anything else (the estimate changed since the page opened, or a
    // page from before this check) is refused and nothing is stored: the page shows the new figures to read out again.
    const kept = await keepApprovedPrice(tx, estimateId, estimatePrice);
    if (!shown || !shownMatches(shown.totalKobo, kept) || !shownTermsMatch(shown.termsVersion, await agreedTermsVersion(estimateId, tx))) throw new CustomerApprovalError(ESTIMATE_CHANGED_STAFF);
    await revokeApprovalLinks(tx, estimateId);
    const started = await startWorkIfReady(tx, jobCardId);
    return { workStarted: started, firstStart: started && !before?.workStartedAt, repeat: false };
  });
  if (repeat) return { workStarted };

  await writeAuditLog({ userId: user.id, action: 'estimate.customer_approved', entityType: 'JobCard', entityId: jobCardId, metadata: { via, spokeWith: who, note: extra ?? undefined, workStarted, termsVersion: termsVersion ?? undefined } });
  if (workStarted) await writeAuditLog({ userId: user.id, action: 'job_card.status_updated', entityType: 'JobCard', entityId: jobCardId, metadata: { from: 'AWAITING_CUSTOMER_APPROVAL', to: 'IN_PROGRESS', reason: `The customer approved ${how}` } });
  // The work started at once: the customer hears it, as when a colleague starts it.
  if (firstStart) tellCustomerWorkStartedLater(jobCardId);
  // A part already being bought (the MD's request before this approval): the job waits for it.
  if (workStarted) await syncJobPartsStatusQuietly(jobCardId, 'estimate.customer_approved.parts_status');
  emailColleaguesLater({
    branchId: jc.branchId,
    userIds: [jc.createdById, jc.supervisorId, jc.assignedTechnicianId],
    exceptUserId: user.id,
    path: `/workshop/job-cards/${jobCardId}`,
    where: 'estimate.customer_approved',
    notice: {
      subject: `Customer approved the estimate — Job Card ${jc.jobNumber}`,
      heading: 'The customer approved the estimate',
      intro: `${customerNameForStaffText(jc.customer)} approved the estimate on Job Card ${jc.jobNumber} ${how}.`,
      facts: [['Job Card', jc.jobNumber], ['Spoke with', who]],
      next: workStarted ? 'The Job Card is In Progress: the work can start.' : 'The work starts once the deposit is recorded under Payments.',
      status: { label: 'Approved', tone: 'success' },
      ctaLabel: 'Open the Job Card',
    },
  });
  return { workStarted };
}

export type ApprovalLinkSent = { emailed: boolean; whatsAppUrl: string | null; expiresAt: Date };

/**
 * A fresh approval link for the customer (any older unused one stops
 * working): emailed when they have an email address, and returned as a
 * WhatsApp message for the colleague to send from their own phone. The link
 * is never stored or recorded in the audit trail.
 */
export async function sendEstimateApprovalLink(jobCardId: string): Promise<ApprovalLinkSent | ContactRefused> {
  await authorizeOnJobCard('workshop.job_card.view', jobCardId, 'sendEstimateApprovalLink');
  const jc = await waitingJobCard(jobCardId);
  if (!jc) throw new CustomerApprovalError('Job Card not found.');
  const user = await requireAnswerTaker(jc, 'sendEstimateApprovalLink');
  const refused = await privateContactRefusal(jc.customerId);
  if (refused) return refused;
  assertAwaitingAnswer(jc);
  const total = jobCardTotals(jc.estimate, billingOf(jc)).total;
  const deposit = depositDueOn(total, billingOf(jc), String(jc.customer.customerType));
  const { token, expiresAt } = await issueApprovalLink(jc.estimate.id, user.id);
  const websiteUrl = websiteBaseUrl();
  const url = approvalLinkUrl(websiteUrl, token);
  const vehicle = [jc.vehicle.make, jc.vehicle.model].filter(Boolean).join(' ') || 'Vehicle';
  const expiresOn = expiresAt.toLocaleDateString('en-NG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Africa/Lagos' });
  const orgContext = await getWorkshopOrgContext();

  // On WhatsApp too, when the customer agreed (whether or not they have an email): the same link and date.
  const sentOnWhatsApp = await whatsAppToCustomer({
    customerId: jc.customerId, key: 'estimate_approval_link', related: { type: 'JobCard', id: jobCardId },
    values: { vehicle: vehicleText(jc.vehicle), record: jobRecord(jc.jobNumber), link: url, total: naira(total), expiresOn },
  });
  let emailed = false;
  if (jc.customer.email) {
    try {
      await sendEmail(
        jc.customer.email,
        `Approve your estimate online: job card ${jc.jobNumber}`,
        renderCustomerEstimateApprovalLinkEmail({
          ...(await addressee(jc.customer)),
          jobNumber: jc.jobNumber,
          vehicleDescription: vehicle,
          plateNumber: jc.vehicle.plateNumber ?? jc.vehicle.workshopNumber,
          totalAmount: naira(total),
          minimumDepositAmount: deposit.amount > 0 ? naira(deposit.amount) : null,
          depositPercent: Math.round(deposit.fraction * 100),
          approvalUrl: url,
          expiresOn,
          dashboardUrl: customerLinks(websiteUrl).jobCard(jobCardId),
          logoUrl: `${websiteUrl}/images/logo/email-logo.png`,
          companyName: orgContext.companyName,
          branchName: orgContext.branchName,
        }),
      );
      emailed = true;
    } catch (err) {
      logFailure('Failed to email the estimate approval link', jobCardId, err);
    }
  }
  // The same approval link as the email, with the estimate's PDF (a document link).
  const whatsAppUrl = await estimateWhatsApp(jc, user.id, { url, expiresAt, total, deposit: deposit.amount });
  // Never the link itself in the audit trail.
  await writeAuditLog({ userId: user.id, action: 'estimate.approval_link_sent', entityType: 'JobCard', entityId: jobCardId, metadata: { emailed, whatsApp: Boolean(whatsAppUrl), whatsAppSent: sentOnWhatsApp.status === 'SENT', expiresAt: expiresAt.toISOString() } });
  return { emailed, whatsAppUrl, expiresAt };
}

/**
 * The estimate's WhatsApp message (lib/whatsapp-messages estimateMessage):
 * the approval link, and the estimate PDF as a secure document link (30
 * days) — as the email carries the PDF. Null, and no document link made,
 * when the customer has no phone WhatsApp can take.
 */
async function estimateWhatsApp(jc: WaitingJobCard, userId: string, a: { url: string; expiresAt: Date; total: number; deposit: number }): Promise<string | null> {
  return estimateShareUrl({ id: jc.id, branchId: jc.branchId, jobNumber: jc.jobNumber, organisationId: jc.branch.businessUnit.organisationId, customer: jc.customer, vehicle: jc.vehicle }, userId, a);
}

/**
 * "Send on WhatsApp" beside "Send approval link", for the same people: the
 * estimate with its PDF and a fresh approval link, for the colleague to send
 * from their own phone (nothing is emailed or sent by the server). The new
 * approval link replaces the one in any earlier email or message. Audited
 * without either link.
 */
export async function prepareEstimateWhatsApp(jobCardId: string): Promise<{ whatsAppUrl: string; expiresAt: Date } | ContactRefused> {
  await refuseDuringAssist('prepareEstimateWhatsApp');
  await authorizeOnJobCard('workshop.job_card.view', jobCardId, 'prepareEstimateWhatsApp');
  const jc = await waitingJobCard(jobCardId);
  if (!jc) throw new CustomerApprovalError('Job Card not found.');
  const user = await requireAnswerTaker(jc, 'prepareEstimateWhatsApp');
  const refused = await privateContactRefusal(jc.customerId);
  if (refused) return refused;
  assertAwaitingAnswer(jc);
  // Checked before any link is made, so the emailed link keeps working.
  if (!whatsAppShareUrlFor([jc.customer.phone, jc.customer.altPhone], 'x')) throw new CustomerApprovalError('There is no mobile number WhatsApp can take on file for this customer.');
  const total = jobCardTotals(jc.estimate, billingOf(jc)).total;
  const deposit = depositDueOn(total, billingOf(jc), String(jc.customer.customerType));
  const { token, expiresAt } = await issueApprovalLink(jc.estimate.id, user.id);
  const whatsAppUrl = await estimateWhatsApp(jc, user.id, { url: approvalLinkUrl(websiteBaseUrl(), token), expiresAt, total, deposit: deposit.amount });
  if (!whatsAppUrl) throw new CustomerApprovalError('There is no mobile number WhatsApp can take on file for this customer.');
  await writeAuditLog({ userId: user.id, action: 'whatsapp.prepared', entityType: 'JobCard', entityId: jobCardId, metadata: { kind: 'ESTIMATE', jobNumber: jc.jobNumber, approvalLinkReplaced: true, expiresAt: expiresAt.toISOString() } });
  return { whatsAppUrl, expiresAt };
}

/**
 * "Send now on WhatsApp" for the estimate (automatic sending set up): the
 * same people as "Send approval link"; the customer must have agreed to
 * WhatsApp and have a usable number, checked before a new approval link is
 * made (so the emailed one keeps working otherwise). The server sends the
 * estimate template with the PDF and a fresh approval link, which replaces
 * the earlier one. Audited without either link.
 */
export async function sendEstimateOnWhatsAppNow(jobCardId: string): Promise<{ sent: boolean; message: string } | ContactRefused> {
  await refuseDuringAssist('sendEstimateOnWhatsAppNow');
  await authorizeOnJobCard('workshop.job_card.view', jobCardId, 'sendEstimateOnWhatsAppNow');
  const jc = await waitingJobCard(jobCardId);
  if (!jc) throw new CustomerApprovalError('Job Card not found.');
  const user = await requireAnswerTaker(jc, 'sendEstimateOnWhatsAppNow');
  const refused = await privateContactRefusal(jc.customerId);
  if (refused) return refused;
  assertAwaitingAnswer(jc);
  const refusal = await customerWhatsAppRefusal(jc.customerId);
  if (refusal) throw new CustomerApprovalError(refusal);
  const { token, expiresAt } = await issueApprovalLink(jc.estimate.id, user.id);
  const sent = await whatsAppEstimate(jc.id, user.id, approvalLinkUrl(websiteBaseUrl(), token));
  await writeAuditLog({ userId: user.id, action: sent.status === 'SENT' ? 'whatsapp.sent' : 'whatsapp.failed', entityType: 'JobCard', entityId: jobCardId, metadata: { kind: 'ESTIMATE', jobNumber: jc.jobNumber, approvalLinkReplaced: true, expiresAt: expiresAt.toISOString(), ...(sent.status === 'SENT' ? {} : { reason: sent.message }) } });
  return { sent: sent.status === 'SENT', message: sent.message };
}
