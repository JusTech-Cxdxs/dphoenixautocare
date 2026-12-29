'use server';

import { customerApproved, wentAhead } from '@ejo/utils/go-ahead';
import { revalidatePath } from 'next/cache';
import { OPEN_REVISION_STATUSES, revisionFreezesWhoPays } from '@/lib/workshop/revisions';
import { redirect } from 'next/navigation';
import { prisma, JobCardStatus, ESTIMATE_PRICE_SELECT } from '@ejo/database';
import { claimed, lockExisting } from '@/lib/integrity';
import { revokeApprovalLinks } from '@/lib/customer-approval';
import { ESTIMATE_TOTALS_SELECT, JOB_CARD_BILLING_SELECT, billingOf, jobCardTotals } from '@/lib/estimate-billing';
import { estimatePrice, toKobo } from '@ejo/utils/billing';
import { allows, authorize, refuseDuringAssist, seeJobCard } from '@/lib/authz/server';
import { writeAuditLog } from '@/lib/workshop-core';
import { friendlyError } from '@/lib/errors';
import { logFailure } from '@/lib/log';
import { gateJobOf, issueAfterStep, reworkFreeNote, INVOICEABLE_STATUSES } from '@/lib/invoices';
import { invoiceIssuesItself } from '@/lib/invoice-gate-core';
import { owedOnJob } from '@/lib/workshop/rework';
import { FREE_REWORK_VIA, REWORK_CHARGE_LABEL } from '@/lib/money-rules';
import { PriceAboveApproved, withinApprovedPrice } from '@/lib/approved-price';
import { APPROVAL_SET_ASIDE, priceVerdict } from '@/lib/approved-price-core';
import { requireUser } from './workshop';

/**
 * Stage 5: rework (a comeback), on the job card. The link both ways (this
 * job is a rework of …; this job came back as …), the MD's decision (free
 * or charged, with a note, audited) and a flag when the original job is not
 * fully paid. A rework's invoice waits for the decision; "Free" makes every
 * line "Covered by us (no charge)".
 */

class ReworkError extends Error {}

export type ReworkView = {
  /** owed: the amount still owed on the original, or null for someone who does not handle money (a technician): they see only that it is unpaid. */
  original: { id: string; jobNumber: string; owed: number | null; unpaid: boolean } | null;
  comebacks: { id: string; jobNumber: string; status: string; charge: string | null }[];
  charge: string | null; chargeLabel: string | null; decidedBy: string | null; decidedAt: Date | null; note: string | null;
  mayDecide: boolean; invoiced: boolean; mayOpenRework: boolean;
  /** A free rework whose estimate is approved: the work starts without the customer's approval (nothing is charged). */
  mayStartFree: boolean;
  /** The work on this free rework started without the customer's approval. */
  startedFree: boolean;
  /** Charged may be chosen now: the server would accept it (never above what the customer agreed to, lib/approved-price-core). */
  mayCharge: boolean;
  /** Why Charged is not offered, when it is not (shown to the MD in its place). */
  chargeRefusal: string | null;
  /** Charged now would set aside an approval given at a lower price (said beside the choice). */
  chargeAsksAgain: boolean;
};

/** A free rework needs no customer approval: who may start it (the MD, the one-person Front Desk, or whoever sends estimates to customers). */
async function mayStartFreeRework(branchId: string): Promise<boolean> {
  return (await allows('workshop.rework.decide', { branchId })) || (await allows('workshop.job.run_alone', { branchId })) || (await allows('workshop.customer.notify', { branchId }));
}


/** The statuses a free rework can start from: before the work, with or without the estimate sent. */
const FREE_START_FROM: JobCardStatus[] = [JobCardStatus.CHECKED_IN, JobCardStatus.AWAITING_CUSTOMER_APPROVAL];

export async function getReworkView(jobCardId: string): Promise<ReworkView | null> {
  await seeJobCard(jobCardId, 'getReworkView');
  const j = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      branchId: true, status: true, workStartedAt: true, reworkCharge: true, reworkDecidedAt: true, reworkNote: true, reworkDecidedById: true,
      reworkOf: { select: { id: true, jobNumber: true } },
      reworks: { orderBy: { createdAt: 'asc' }, select: { id: true, jobNumber: true, status: true, reworkCharge: true } },
      invoice: { select: { id: true } },
      estimate: { select: { ...ESTIMATE_PRICE_SELECT, status: true, lineItems: { select: { amount: true, discountAmount: true, billTo: true, billToNote: true } } } },
    },
  });
  if (!j) return null;
  // What Charged would make the price (the lines Free covered go back to the customer), asked of the same rule as the server.
  const charged = (() => {
    if (!j.reworkOf || !j.estimate) return { ok: true as const, asksAgain: false, reason: null };
    const freeNote = reworkFreeNote(j.reworkOf.jobNumber);
    const now = toKobo(estimatePrice(j.estimate));
    const back = toKobo(estimatePrice({ ...j.estimate, lineItems: j.estimate.lineItems.map((l) => (l.billTo === 'INTERNAL' && l.billToNote === freeNote ? { ...l, billTo: 'CUSTOMER' } : l)) }));
    const v = priceVerdict(
      { rework: true, status: String(j.status), workStartedAt: j.workStartedAt, approvedAt: j.estimate.customerApprovedAt, approvedVia: j.estimate.customerApprovedVia, approvedTotal: j.estimate.customerApprovedTotal },
      { beforeKobo: now, afterKobo: back, change: 'charge' },
    );
    return v.ok ? { ok: true as const, asksAgain: v.clearApproval, reason: null } : { ok: false as const, asksAgain: false, reason: v.reason };
  })();
  const freeReady = Boolean(j.reworkOf) && j.reworkCharge === 'FREE' && j.estimate?.status === 'MANAGER_APPROVED' && !j.estimate.customerApprovedAt && FREE_START_FROM.includes(j.status);
  const decidedBy = j.reworkDecidedById ? (await prisma.user.findUnique({ where: { id: j.reworkDecidedById }, select: { fullName: true } }))?.fullName ?? 'Former staff member' : null;
  const finished = ['CHECKED_OUT', 'CLOSED'].includes(String(j.status));
  return {
    original: j.reworkOf ? await (async () => {
      const owed = await owedOnJob(j.reworkOf!.id);
      const handlesMoney = (await allows('workshop.payment.record', { branchId: j.branchId })) || (await allows('workshop.rework.decide', { branchId: j.branchId }));
      return { ...j.reworkOf!, owed: handlesMoney ? owed : null, unpaid: owed > 0 };
    })() : null,
    comebacks: j.reworks.map((r) => ({ id: r.id, jobNumber: r.jobNumber, status: String(r.status), charge: r.reworkCharge })),
    charge: j.reworkCharge, chargeLabel: j.reworkCharge ? REWORK_CHARGE_LABEL[j.reworkCharge] ?? j.reworkCharge : null,
    decidedBy, decidedAt: j.reworkDecidedAt, note: j.reworkNote,
    mayDecide: Boolean(j.reworkOf) && !j.invoice && String(j.status) !== 'CANCELLED' && (await allows('workshop.rework.decide', { branchId: j.branchId })),
    invoiced: Boolean(j.invoice),
    mayOpenRework: finished && (await allows('workshop.job_card.create')),
    mayStartFree: freeReady && (await mayStartFreeRework(j.branchId)),
    startedFree: j.estimate?.customerApprovedVia === FREE_REWORK_VIA,
    mayCharge: charged.ok,
    chargeRefusal: charged.reason,
    chargeAsksAgain: charged.asksAgain,
  };
}

/**
 * The MD decides: FREE (our workmanship: every line covered by us, no
 * charge) or CHARGED (the customer pays as usual). It can be changed until
 * the invoice is issued. Charged never takes the price above what the
 * customer agreed to once the work has started; before it starts, an
 * approval at a lower price is set aside and the customer is asked again
 * (lib/approved-price-core).
 * When the work is already complete, the invoice is issued at once.
 */
export async function decideRework(jobCardId: string, charge: 'FREE' | 'CHARGED', noteRaw: string): Promise<void> {
  await refuseDuringAssist('decideRework');
  const j = await prisma.jobCard.findUnique({
    where: { id: String(jobCardId ?? '') },
    select: { id: true, jobNumber: true, branchId: true, status: true, reworkOfId: true, reworkCharge: true, reworkOf: { select: { id: true, jobNumber: true } }, invoice: { select: { id: true } } },
  });
  if (!j) throw new ReworkError('Job card not found.');
  await seeJobCard(j.id, 'decideRework');
  await authorize('workshop.rework.decide', { branchId: j.branchId }, 'decideRework', 'Only the MD decides whether a rework is free or charged.');
  const user = await requireUser();
  if (!j.reworkOfId || !j.reworkOf) throw new ReworkError('This job card is not a rework.');
  if (!['FREE', 'CHARGED'].includes(charge)) throw new ReworkError('Choose Free or Charged.');
  if (j.invoice) throw new ReworkError('The invoice is already issued: a change now is made with a credit note.');
  if (String(j.status) === 'CANCELLED') throw new ReworkError('This job card is cancelled.');
  const note = String(noteRaw ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || null;
  const freeNote = reworkFreeNote(j.reworkOf.jobNumber);
  const { setAside } = await prisma.$transaction(async (tx) => {
    // The job card and its estimate locked, the same order as startFreeRework (job card first): the two never cross.
    await lockExisting(tx, 'jobCard', [j.id], 'This Job Card no longer exists — refresh the page.');
    await tx.$queryRaw`SELECT "id" FROM "estimates" WHERE "jobCardId" = ${j.id} FOR UPDATE`;
    // Stage 5: free or charged moves who pays for the lines, so not while extra work found (a revision) is open.
    const openRevision = await tx.estimateRevision.findFirst({ where: { estimate: { jobCardId: j.id }, status: { in: [...OPEN_REVISION_STATUSES] } }, orderBy: { number: 'desc' }, select: { number: true } });
    if (openRevision) throw new ReworkError(revisionFreezesWhoPays(openRevision.number));
    const moved = await tx.jobCard.updateMany({ where: { id: j.id, reworkCharge: j.reworkCharge }, data: { reworkCharge: charge, reworkDecidedById: user.id, reworkDecidedAt: new Date(), reworkNote: note } });
    if (moved.count !== 1) throw new ReworkError('This was decided by someone else just now. Refresh the page.');
    // Free: every line the customer would pay is covered by us (the price only goes down).
    if (charge === 'FREE') {
      await tx.estimateLineItem.updateMany({ where: { estimate: { jobCardId: j.id }, billTo: 'CUSTOMER' }, data: { billTo: 'INTERNAL', billToNote: freeNote } });
      return { setAside: false };
    }
    // Back to Charged: those lines (only) return to the customer, never above the price the customer agreed to (lib/approved-price-core).
    return withinApprovedPrice(tx, j.id, 'charge', async () => {
      await tx.estimateLineItem.updateMany({ where: { estimate: { jobCardId: j.id }, billTo: 'INTERNAL', billToNote: freeNote }, data: { billTo: 'CUSTOMER', billToNote: null } });
    });
  }).catch((err: unknown) => { throw err instanceof PriceAboveApproved ? new ReworkError(err.message) : err; });
  const originalOwed = await owedOnJob(j.reworkOf.id);
  await writeAuditLog({ userId: user.id, action: 'job_card.rework_decided', entityType: 'JobCard', entityId: j.id, metadata: { jobNumber: j.jobNumber, reworkOf: j.reworkOf.jobNumber, charge: REWORK_CHARGE_LABEL[charge], from: j.reworkCharge ? REWORK_CHARGE_LABEL[j.reworkCharge] : null, note, originalOwed } });
  // Charged before the work started, above what the customer had approved: their approval was set aside, and they are asked again.
  if (setAside) await writeAuditLog({ userId: user.id, action: 'estimate.customer_approval_set_aside', entityType: 'JobCard', entityId: j.id, metadata: { jobNumber: j.jobNumber, reason: APPROVAL_SET_ASIDE } });
  // The work already finished: its invoice was waiting for this decision.
  // Stage 5: issued here only where it issues itself (lib/invoice-gate-core): free, or charged with the customer's approval.
  const gate = await gateJobOf(j.id);
  if ((INVOICEABLE_STATUSES as readonly string[]).includes(String(j.status)) && gate && invoiceIssuesItself(gate)) {
    // Stage 5 (N3): the decision is saved either way; the invoice follows the MD's invoice switch (lib/invoices issueAfterStep).
    try {
      await issueAfterStep(j.id, user.id, 'REWORK_DECIDED');
    } catch (err) {
      logFailure('Failed to issue the rework invoice after the decision', j.jobNumber, err);
    }
  }
}

/**
 * A free rework (the MD's decision) needs no customer approval: nothing is charged. Once its estimate is
 * approved, one press starts the work. The estimate records that no approval was needed (with who and
 * when), any approval link sent is withdrawn, and the job moves to In progress. Every line the customer
 * would pay is covered by us first, so the total is nil.
 */
export async function startFreeRework(jobCardId: string): Promise<void> {
  await refuseDuringAssist('startFreeRework');
  const j = await prisma.jobCard.findUnique({
    where: { id: String(jobCardId ?? '') },
    select: { id: true, jobNumber: true, branchId: true, status: true, reworkCharge: true, reworkOf: { select: { jobNumber: true } }, estimate: { select: { id: true, status: true, customerApprovedAt: true, customerApprovedVia: true } } },
  });
  if (!j) throw new ReworkError('Job card not found.');
  await seeJobCard(j.id, 'startFreeRework');
  if (!(await mayStartFreeRework(j.branchId))) await authorize('workshop.rework.decide', { branchId: j.branchId }, 'startFreeRework', 'Only the MD or the front desk starts a free rework.');
  const user = await requireUser();
  // The same press again (a double tap, a resent form): already started, nothing more to do.
  if (j.estimate?.customerApprovedVia === FREE_REWORK_VIA) return;
  if (!j.reworkOf || j.reworkCharge !== 'FREE') throw new ReworkError('Only a rework the MD made free starts without the customer’s approval.');
  if (!j.estimate || j.estimate.status !== 'MANAGER_APPROVED') throw new ReworkError('Approve the estimate first.');
  if (wentAhead(j.estimate)) throw new ReworkError(customerApproved(j.estimate) ? 'The customer has already approved this estimate.' : 'The work on this estimate has already gone ahead.');
  if (!FREE_START_FROM.includes(j.status)) throw new ReworkError('The work on this job has already started.');
  const estimateId = j.estimate.id;
  const freeNote = reworkFreeNote(j.reworkOf.jobNumber);
  await prisma.$transaction(async (tx) => {
    await lockExisting(tx, 'jobCard', [j.id], 'This Job Card no longer exists — refresh the page.');
    // Lines added after the decision are covered by us too: a free rework charges nothing.
    await tx.estimateLineItem.updateMany({ where: { estimate: { jobCardId: j.id }, billTo: 'CUSTOMER' }, data: { billTo: 'INTERNAL', billToNote: freeNote } });
    const money = await tx.jobCard.findUnique({ where: { id: j.id }, select: { estimate: { select: ESTIMATE_TOTALS_SELECT }, ...JOB_CARD_BILLING_SELECT } });
    if (!money || toKobo(jobCardTotals(money.estimate, billingOf(money)).total) > 0) throw new ReworkError('Something on this estimate is still charged to the customer. Ask the MD to check the rework decision.');
    claimed(await tx.estimate.updateMany({
      where: { id: estimateId, status: 'MANAGER_APPROVED', customerApprovedAt: null },
      data: { customerApprovedAt: new Date(), customerApprovedVia: FREE_REWORK_VIA, customerApprovedTotal: 0, customerApprovedByStaffId: user.id, customerApprovalNote: `No customer approval needed: a free rework of job card ${j.reworkOf!.jobNumber} (the MD's decision).`, customerDeclinedAt: null, customerDeclineNote: null },
    }), 'The estimate was just changed by someone else — refresh the page.');
    await revokeApprovalLinks(tx, estimateId);
    claimed(await tx.jobCard.updateMany({
      where: { id: j.id, status: { in: FREE_START_FROM } },
      data: { status: JobCardStatus.IN_PROGRESS, workStartedAt: new Date() },
    }), 'This Job Card was just moved by someone else — refresh the page.');
  });
  await writeAuditLog({ userId: user.id, action: 'estimate.customer_approval_not_needed', entityType: 'JobCard', entityId: j.id, metadata: { jobNumber: j.jobNumber, reworkOf: j.reworkOf.jobNumber, reason: 'Free rework (the MD’s decision)' } });
  await writeAuditLog({ userId: user.id, action: 'job_card.status_updated', entityType: 'JobCard', entityId: j.id, metadata: { from: String(j.status), to: 'IN_PROGRESS', reason: 'Free rework: no customer approval needed' } });
}

export async function startFreeReworkFormAction(f: FormData): Promise<void> {
  const id = String(f.get('jobCardId') ?? '');
  let error = '';
  try {
    await startFreeRework(id);
  } catch (err) {
    error = friendlyError(err, 'Could not start the work.', 'rework');
  }
  revalidatePath(`/workshop/job-cards/${id}`);
  redirect(`/workshop/job-cards/${encodeURIComponent(id)}?${error ? `error=${encodeURIComponent(error)}` : 'status=rework_started'}#rework`);
}

export async function decideReworkFormAction(f: FormData): Promise<void> {
  const id = String(f.get('jobCardId') ?? '');
  const charge = String(f.get('charge') ?? '') === 'FREE' ? 'FREE' : 'CHARGED';
  let error = '';
  try {
    await decideRework(id, charge, String(f.get('note') ?? ''));
  } catch (err) {
    error = friendlyError(err, 'Could not save the decision.', 'rework');
  }
  revalidatePath(`/workshop/job-cards/${id}`);
  redirect(`/workshop/job-cards/${encodeURIComponent(id)}?${error ? `error=${encodeURIComponent(error)}` : 'status=rework_decided'}#rework`);
}
