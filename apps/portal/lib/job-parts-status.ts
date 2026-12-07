import 'server-only';
import { prisma, getAuditActor, partsStatusReason, settleJobPartsStatus } from '@ejo/database';
import { writeAuditLog } from '@/lib/workshop-core';
import { logError } from '@/lib/errors';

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
  // Parts arrived: nothing goes to the customer (Stage 4: waiting for parts
  // is an internal step; the customer heard "work started" once).
}

/** The same, after the main work is saved: a failure here is only logged. */
export async function syncJobPartsStatusQuietly(jobCardId: string, where: string): Promise<void> {
  await syncJobPartsStatus(jobCardId).catch((err) => { logError(where, err); });
}
