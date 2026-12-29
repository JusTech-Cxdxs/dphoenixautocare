'use server';

import { prisma } from '@ejo/database';
import { CUSTOMER_CREDIT_METHOD } from '@ejo/utils/billing';
import { authorize, refuseDuringAssist, seeJobCard } from '@/lib/authz/server';
import { writeAuditLog } from '@/lib/workshop-core';
import { lockExisting } from '@/lib/integrity';
import { retryOnNumberClash } from '@/lib/integrity-core';
import { highestSequence } from '@/lib/recycle-bin/numbers';
import { lagosYear } from '@/lib/utils/format-date';
import { startWorkIfReady } from '@/lib/customer-approval';
import { CREDIT_JOB_SELECT, heldOnJob, owedOnJob } from '@/lib/customer-credit';
import { requireEligibleFinanceOfficer } from '@/lib/actions/workshop';

/**
 * Row 18 (flexible steps): use the customer's credit (money paid over the balance of one of their jobs) on another of
 * their jobs that still owes, in one tap. Kept as a refund on the job it came from and a payment on the job it goes to,
 * both "Customer’s credit" (not cash: never in the day's cash, the cash postings or sales; the money was counted once,
 * the day it was received). Both jobs are locked and the credit read again under the lock, so the same credit can never
 * be used twice, nor used and refunded, not even at the same moment (a refund locks the job it is on too).
 */
export async function applyCustomerCredit(toJobCardId: string, fromJobCardId: string): Promise<{ ok: true; amount: number } | { ok: false; message: string }> {
  await authorize('workshop.payment.record', undefined, 'applyCustomerCredit');
  await refuseDuringAssist('applyCustomerCredit');
  if (!toJobCardId || !fromJobCardId || toJobCardId === fromJobCardId) return { ok: false, message: 'Choose another job of the same customer.' };
  await seeJobCard(toJobCardId, 'applyCustomerCredit');
  await seeJobCard(fromJobCardId, 'applyCustomerCredit');
  const [to, from] = await Promise.all([
    prisma.jobCard.findUnique({ where: { id: toJobCardId }, select: { branchId: true, customerId: true, jobNumber: true } }),
    prisma.jobCard.findUnique({ where: { id: fromJobCardId }, select: { branchId: true, customerId: true, jobNumber: true } }),
  ]);
  if (!to || !from) return { ok: false, message: 'Job Card not found.' };
  // One customer's money is never used on another customer's job.
  if (to.customerId !== from.customerId) return { ok: false, message: 'The credit can only be used on a job of the same customer.' };
  const user = await requireEligibleFinanceOfficer(to.branchId, 'workshop.payment.record');
  if (from.branchId !== to.branchId) await requireEligibleFinanceOfficer(from.branchId, 'workshop.payment.record');

  // Two numbers are given (a refund and a receipt): a clash on either is tried again.
  const moved = await retryOnNumberClash('referenceNumber', () => retryOnNumberClash('receiptNumber', () => prisma.$transaction(async (tx) => {
    // Both rows, always in the same order (two colleagues moving credit both ways never wait on each other).
    await lockExisting(tx, 'jobCard', [toJobCardId, fromJobCardId].sort(), 'This Job Card no longer exists — refresh the page.');
    const [toNow, fromNow] = await Promise.all([
      tx.jobCard.findUnique({ where: { id: toJobCardId }, select: CREDIT_JOB_SELECT }),
      tx.jobCard.findUnique({ where: { id: fromJobCardId }, select: CREDIT_JOB_SELECT }),
    ]);
    if (!toNow || !fromNow || toNow.customerId !== fromNow.customerId) return { ok: false as const, message: 'This changed a moment ago — refresh the page.' };
    const { credit, advance } = await heldOnJob(tx, fromNow);
    const owed = await owedOnJob(tx, toNow);
    // Money on a job whose price is not settled is an advance held for that job: never moved (it can be refunded).
    if (advance > 0) return { ok: false as const, message: `The money on ${fromNow.jobNumber} is an advance held for that job until its estimate goes ahead. It can be refunded, not used elsewhere.` };
    if (credit <= 0) return { ok: false as const, message: `There is no credit left on ${fromNow.jobNumber} (it was used or refunded a moment ago).` };
    if (owed <= 0) return { ok: false as const, message: `${toNow.jobNumber} owes nothing.` };
    const amount = Math.min(credit, owed);
    const year = lagosYear();
    const rf = `RF-${year}-`;
    const lastRefund = await tx.refund.findFirst({ where: { referenceNumber: { startsWith: rf } }, orderBy: { referenceNumber: 'desc' }, select: { referenceNumber: true } });
    const refund = await tx.refund.create({
      data: {
        referenceNumber: `${rf}${String(highestSequence(rf, [lastRefund?.referenceNumber]) + 1).padStart(6, '0')}`,
        jobCardId: fromJobCardId, amount, method: CUSTOMER_CREDIT_METHOD,
        paidToName: `Used on ${toNow.jobNumber}`, reason: 'The customer’s credit, used on another of their jobs', recordedById: user.id,
      },
      select: { id: true, referenceNumber: true },
    });
    const rc = `RCT-${year}-`;
    const lastReceipt = await tx.payment.findFirst({ where: { receiptNumber: { startsWith: rc } }, orderBy: { receiptNumber: 'desc' }, select: { receiptNumber: true } });
    const payment = await tx.payment.create({
      data: {
        jobCardId: toJobCardId, amount, method: CUSTOMER_CREDIT_METHOD, recordedById: user.id,
        notes: `The customer’s credit from ${fromNow.jobNumber}`,
        receiptNumber: `${rc}${String(highestSequence(rc, [lastReceipt?.receiptNumber]) + 1).padStart(6, '0')}`,
      },
      select: { id: true, receiptNumber: true },
    });
    // Approved already and the deposit now covered: the job starts, as with any payment (never an approval by itself).
    await startWorkIfReady(tx, toJobCardId);
    return { ok: true as const, amount, refund, payment, fromNumber: fromNow.jobNumber, toNumber: toNow.jobNumber };
  })));
  if (!moved.ok) return moved;
  await writeAuditLog({ userId: user.id, action: 'customer_credit.used', entityType: 'JobCard', entityId: toJobCardId, metadata: { amount: moved.amount, from: moved.fromNumber, fromJobCardId, receiptNumber: moved.payment.receiptNumber } });
  await writeAuditLog({ userId: user.id, action: 'customer_credit.used', entityType: 'JobCard', entityId: fromJobCardId, metadata: { amount: moved.amount, to: moved.toNumber, toJobCardId, refundNumber: moved.refund.referenceNumber } });
  return { ok: true, amount: moved.amount };
}
