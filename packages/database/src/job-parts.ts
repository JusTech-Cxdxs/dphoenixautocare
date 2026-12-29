/**
 * EJO 100's rule for a job waiting on parts, shared by the staff portal
 * (Store parts requests, Purchase Requests, the customer's answer taken by
 * phone, a payment at the counter, work starting) and the customer website
 * (the customer approving by link or in the portal), so every path that can
 * change it applies the same rule:
 *
 *  - While the job is In progress (or Awaiting parts) and any request on it
 *    is still open, it reads Awaiting parts; once none is, it goes back to
 *    In progress.
 *  - A job anywhere else (waiting for the customer, at the quality check,
 *    ready, collected, closed, cancelled) is never moved.
 *
 * A Purchase Request (it has a type) is open until it is turned down or
 * retired: the cash given is not yet the part bought. A request from the
 * older outside-purchase steps (no type) stays open only until its cash is
 * given. A Store parts request is open until released or rejected.
 */
import type { Prisma, PrismaClient } from '@prisma/client';

type Db = Prisma.TransactionClient | PrismaClient;

export type PartsStatusMove = { from: 'IN_PROGRESS' | 'AWAITING_PARTS'; to: 'IN_PROGRESS' | 'AWAITING_PARTS'; jobNumber: string };

/** Where a job should be, given its status and whether a request on it is open; null when it stays put. */
export function partsStatusTarget(status: string, open: boolean): 'IN_PROGRESS' | 'AWAITING_PARTS' | null {
  if (status !== 'IN_PROGRESS' && status !== 'AWAITING_PARTS') return null;
  if (open && status === 'IN_PROGRESS') return 'AWAITING_PARTS';
  if (!open && status === 'AWAITING_PARTS') return 'IN_PROGRESS';
  return null;
}

/** Is any parts request or Purchase Request on this job still open? */
export async function jobHasOpenPartsRequests(db: Db, jobCardId: string): Promise<boolean> {
  const [slips, requests] = await Promise.all([
    db.partRequestSlip.count({ where: { jobCardId, status: { notIn: ['RELEASED', 'REJECTED'] } } }),
    db.externalProcurementRequest.count({
      where: { jobCardId, OR: [{ status: { notIn: ['DISBURSED', 'REJECTED'] } }, { status: 'DISBURSED', purchaseType: { not: null }, actualCost: null }] },
    }),
  ]);
  return slips > 0 || requests > 0;
}

/**
 * Applies the rule to one job (compare-and-set: a status someone changed in
 * the meantime wins). Returns the move made, or null. The caller records it
 * in the job's history.
 */
export async function settleJobPartsStatus(db: Db, jobCardId: string): Promise<PartsStatusMove | null> {
  const job = await db.jobCard.findUnique({ where: { id: jobCardId }, select: { status: true, jobNumber: true } });
  if (!job || (job.status !== 'IN_PROGRESS' && job.status !== 'AWAITING_PARTS')) return null;
  const to = partsStatusTarget(job.status, await jobHasOpenPartsRequests(db, jobCardId));
  if (!to) return null;
  const moved = await db.jobCard.updateMany({ where: { id: jobCardId, status: job.status }, data: { status: to } });
  if (moved.count === 0) return null;
  return { from: job.status, to, jobNumber: job.jobNumber };
}

/** The reason written in the job's history for an automatic move. */
export const partsStatusReason = (to: 'IN_PROGRESS' | 'AWAITING_PARTS'): string =>
  to === 'AWAITING_PARTS' ? 'Parts requested and not yet received' : 'All requested parts received';
