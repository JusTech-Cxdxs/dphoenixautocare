'use server';

import { wentAhead } from '@ejo/utils/go-ahead';
import { prisma, JobCardStatus, keepApprovedPrice } from '@ejo/database';
import { estimatePrice, shownMatches, shownTermsMatch } from '@ejo/utils/billing';
import { customerNameForStaffText, typedText } from '@ejo/utils/customer-name';
import { ESTIMATE_CHANGED_STAFF } from '@/lib/approved-price-core';
import { authorize, authorizeOnJobCard, refuseDuringAssist } from '@/lib/authz/server';
import { CONTINUE_WITHOUT_APPROVAL } from '@/lib/authz/catalogue';
import { claimed, lockExisting } from '@/lib/integrity';
import { writeAuditLog } from '@/lib/workshop-core';
import { emailColleaguesLater } from '@/lib/workflow-notify';
import { revokeApprovalLinks, startWorkIfReady } from '@/lib/customer-approval';
import { tellCustomerWorkStartedLater } from '@/lib/workshop/work-started';
import { agreedTermsVersion } from '@/lib/document-terms';
import { CONTINUE_CHOICE_WORDS, IN_PERSON_VIA, continueRefusal, type ContinueChoice } from '@/lib/continue-without-approval-core';
import { syncJobPartsStatusQuietly } from '@/lib/job-parts-status';
import { requireUser } from './workshop';

/**
 * Stage 5 (the owner's decision): the MD and the Front Desk (and any role the MD switches on) continue a job without
 * waiting for the customer, in one tap, choosing one of two:
 *
 *  - "Customer agreed by phone or in person": an approval of the total on the screen, recorded by the colleague
 *    (the staff-recorded approval, with the shown-total check). Never charged above it without a new approval.
 *  - "MD's instruction": not a customer approval. No approved price is stored, so there is no price limit; the
 *    invoice is prepared from the work actually done ("Prepare the invoice"), and the MD sees "No customer approval".
 *
 * A note is optional. Who, when and which choice are kept in the job's history. Technicians never do this, on
 * screen or by a forged request. Safe against a double tap and two people at once (the Job Card's lock).
 */

class ContinueError extends Error {}

const BEFORE_WORK: string[] = [JobCardStatus.CHECKED_IN, JobCardStatus.AWAITING_CUSTOMER_APPROVAL];

export async function continueWithoutCustomer(
  jobCardId: string,
  choiceRaw: string,
  noteRaw?: string,
  /** "Customer agreed": what the page showed (the total in whole kobo, the Terms version or ''). */
  shown?: { totalKobo: unknown; termsVersion: unknown } | null,
): Promise<{ choice: ContinueChoice; workStarted: boolean; repeat: boolean }> {
  const choice: ContinueChoice | null = choiceRaw === 'CUSTOMER_AGREED' || choiceRaw === 'MD_INSTRUCTION' ? choiceRaw : null;
  if (!choice) throw new ContinueError('Choose one: “Customer agreed by phone or in person” or “MD’s instruction”.');
  // A decision is never taken during an assisted session.
  await refuseDuringAssist('continueWithoutCustomer');
  await authorizeOnJobCard('workshop.job_card.view', jobCardId, 'continueWithoutCustomer');
  const job = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { branchId: true, jobNumber: true, createdById: true, supervisorId: true, assignedTechnicianId: true, customer: { select: { title: true, fullName: true, isPrivate: true, privateNumber: true, customerType: true } } } });
  if (!job) throw new ContinueError('Job Card not found.');
  // The permission (never a technician's): switched off for a role, it stops here as well as on the screen.
  await authorize(CONTINUE_WITHOUT_APPROVAL, { branchId: job.branchId }, 'continueWithoutCustomer', 'Only the MD, the Front Desk or a role the MD has switched on can continue a job without the customer.');
  const user = await requireUser();
  const note = typedText(noteRaw ?? '', 500) || null;
  const termsVersion = choice === 'CUSTOMER_AGREED' ? await agreedTermsVersion((await prisma.estimate.findUnique({ where: { jobCardId }, select: { id: true } }))?.id ?? '') : null;

  const out = await prisma.$transaction(async (tx) => {
    await lockExisting(tx, 'jobCard', [jobCardId], 'This Job Card no longer exists — refresh the page.');
    const jc = await tx.jobCard.findUnique({
      where: { id: jobCardId },
      select: {
        status: true, workStartedAt: true, reworkOfId: true, reworkCharge: true, continuedWithoutCustomerHow: true, continuedWithoutCustomerById: true, continuedWithoutCustomerAt: true,
        estimate: { select: { id: true, status: true, customerApprovedAt: true, customerApprovedVia: true, customerApprovedByStaffId: true, lineItems: { select: { id: true }, take: 1 } } },
      },
    });
    if (!jc) throw new ContinueError('Job Card not found.');
    // A double tap, or a colleague a moment before: the same answer, nothing recorded twice.
    if (jc.continuedWithoutCustomerHow === choice && jc.continuedWithoutCustomerById === user.id && jc.continuedWithoutCustomerAt && Date.now() - jc.continuedWithoutCustomerAt.getTime() < 10 * 60_000) {
      return { workStarted: String(jc.status) !== JobCardStatus.AWAITING_CUSTOMER_APPROVAL, repeat: true, firstStart: false };
    }
    if (jc.continuedWithoutCustomerHow) throw new ContinueError(`${jc.continuedWithoutCustomerHow === 'MD_INSTRUCTION' ? 'This job already continues on the MD’s instruction' : 'The customer’s agreement is already recorded on this job'} — refresh the page.`);
    if (!BEFORE_WORK.includes(String(jc.status))) throw new ContinueError('This job has already moved on (the work has started) — refresh the page.');
    const refusal = continueRefusal({ choice, status: String(jc.status), reworkOfId: jc.reworkOfId, reworkCharge: jc.reworkCharge ? String(jc.reworkCharge) : null, estimate: jc.estimate ? { status: String(jc.estimate.status), approved: wentAhead(jc.estimate), lines: jc.estimate.lineItems.length } : null });
    if (refusal) throw new ContinueError(refusal);
    const firstStart = !jc.workStartedAt;
    const marked = { continuedWithoutCustomerAt: new Date(), continuedWithoutCustomerHow: choice, continuedWithoutCustomerById: user.id };

    if (choice === 'CUSTOMER_AGREED') {
      const estimateId = jc.estimate!.id;
      claimed(await tx.estimate.updateMany({
        where: { id: estimateId, status: 'MANAGER_APPROVED', customerApprovedAt: null },
        data: {
          customerApprovedAt: new Date(), customerApprovedVia: IN_PERSON_VIA, customerApprovedByStaffId: user.id, customerApprovedTermsVersion: termsVersion,
          customerApprovalNote: note, customerDeclinedAt: null, customerDeclineNote: null,
        },
      }), 'The customer has just approved this estimate another way — refresh the page.');
      // Only for the figures on the colleague's screen (the total to the kobo, the Terms version).
      const kept = await keepApprovedPrice(tx, estimateId, estimatePrice);
      if (!shown || !shownMatches(shown.totalKobo, kept) || !shownTermsMatch(shown.termsVersion, await agreedTermsVersion(estimateId, tx))) throw new ContinueError(ESTIMATE_CHANGED_STAFF);
      await revokeApprovalLinks(tx, estimateId);
      // Waiting for the customer (the estimate sent, or not yet): the work starts by the usual rule (a deposit where one applies).
      claimed(await tx.jobCard.updateMany({ where: { id: jobCardId, status: jc.status, continuedWithoutCustomerHow: null }, data: { ...marked, ...(jc.status === JobCardStatus.CHECKED_IN ? { status: JobCardStatus.AWAITING_CUSTOMER_APPROVAL } : {}) } }), 'This job has just moved on — refresh the page.');
      const started = await startWorkIfReady(tx, jobCardId);
      return { workStarted: started, repeat: false, firstStart: started && firstStart };
    }

    // The MD's instruction: no approval and no price stored. Any approval link or portal answer still open stops
    // working, so a half-prepared invoice is never approved by an old page.
    if (jc.estimate) await revokeApprovalLinks(tx, jc.estimate.id);
    claimed(await tx.jobCard.updateMany({
      where: { id: jobCardId, status: { in: BEFORE_WORK as JobCardStatus[] }, continuedWithoutCustomerHow: null },
      data: { ...marked, status: JobCardStatus.IN_PROGRESS, workStartedAt: jc.workStartedAt ?? new Date() },
    }), 'This job has just moved on — refresh the page.');
    return { workStarted: true, repeat: false, firstStart };
  });
  if (out.repeat) return { choice, workStarted: out.workStarted, repeat: true };

  await writeAuditLog({ userId: user.id, action: 'job_card.continued_without_customer', entityType: 'JobCard', entityId: jobCardId, metadata: { choice, words: CONTINUE_CHOICE_WORDS[choice], note: note ?? undefined, workStarted: out.workStarted, ...(choice === 'CUSTOMER_AGREED' ? { via: IN_PERSON_VIA, termsVersion: termsVersion ?? undefined } : {}) } });
  if (out.workStarted) await writeAuditLog({ userId: user.id, action: 'job_card.status_updated', entityType: 'JobCard', entityId: jobCardId, metadata: { to: 'IN_PROGRESS', reason: CONTINUE_CHOICE_WORDS[choice] } });
  // Stage 6 (EJO 100's rule): work started while a Purchase Request is open reads "Awaiting parts", as when the customer approves.
  if (out.workStarted) await syncJobPartsStatusQuietly(jobCardId, 'continueWithoutCustomer.parts_status');
  if (out.firstStart) tellCustomerWorkStartedLater(jobCardId);
  emailColleaguesLater({
    branchId: job.branchId,
    userIds: [job.createdById, job.supervisorId, job.assignedTechnicianId],
    exceptUserId: user.id,
    path: `/workshop/job-cards/${jobCardId}`,
    where: 'job_card.continued_without_customer',
    notice: {
      subject: `Work can start — Job Card ${job.jobNumber}`,
      heading: 'The job continues',
      intro: `Job Card ${job.jobNumber} for ${customerNameForStaffText(job.customer)}: ${CONTINUE_CHOICE_WORDS[choice].toLowerCase()}.`,
      facts: [['Job Card', job.jobNumber], ['How', CONTINUE_CHOICE_WORDS[choice]]],
      next: out.workStarted ? 'The Job Card is In Progress: the work can start.' : 'The work starts once the deposit is recorded under Payments.',
      status: { label: 'In progress', tone: 'success' },
      ctaLabel: 'Open the Job Card',
    },
  });
  return { choice, workStarted: out.workStarted, repeat: false };
}
