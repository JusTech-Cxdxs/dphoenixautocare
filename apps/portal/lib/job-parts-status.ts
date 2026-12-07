import 'server-only';
import { prisma, getAuditActor } from '@ejo/database';
import { writeAuditLog } from '@/lib/workshop-core';

/**
 * EJO 100's rule for a job waiting on a part, shared by the Store parts
 * requests and the Purchase Requests: while a request is still open the job
 * reads "Awaiting parts"; once none is, it goes back to "In progress".
 *
 * Only changes JobCard.status when it is IN_PROGRESS or AWAITING_PARTS; never
 * overrides a status that has moved on (e.g. Quality Check).
 *
 * A Purchase Request (Stage 6, it has a type) is open until it is turned down
 * or retired: the cash given is not yet the part bought. A request from the
 * older outside-purchase steps (no type) stays open only until its cash is given.
 */
export async function syncJobPartsStatus(jobCardId: string): Promise<void> {
  const jobCard = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { status: true, jobNumber: true } });
  if (!jobCard) return;
  if (jobCard.status !== 'IN_PROGRESS' && jobCard.status !== 'AWAITING_PARTS') return;

  const [outstandingSlips, outstandingRequests] = await Promise.all([
    prisma.partRequestSlip.count({ where: { jobCardId, status: { notIn: ['RELEASED', 'REJECTED'] } } }),
    prisma.externalProcurementRequest.count({
      where: { jobCardId, OR: [{ status: { notIn: ['DISBURSED', 'REJECTED'] } }, { status: 'DISBURSED', purchaseType: { not: null }, actualCost: null }] },
    }),
  ]);
  const hasOutstanding = outstandingSlips > 0 || outstandingRequests > 0;

  const to = hasOutstanding && jobCard.status !== 'AWAITING_PARTS' ? 'AWAITING_PARTS' : !hasOutstanding && jobCard.status === 'AWAITING_PARTS' ? 'IN_PROGRESS' : null;
  if (!to) return;
  // Only if the Job Card is still where we read it; a status someone changed
  // in the meantime wins.
  const moved = await prisma.jobCard.updateMany({ where: { id: jobCardId, status: jobCard.status }, data: { status: to } });
  if (moved.count === 0) return;
  // Logged on the Job Card, attributed to whoever's action caused it.
  await writeAuditLog({
    userId: getAuditActor()?.userId ?? null,
    action: 'job_card.status_updated',
    entityType: 'JobCard',
    entityId: jobCardId,
    metadata: {
      jobNumber: jobCard.jobNumber,
      from: jobCard.status,
      to,
      automatic: true,
      reason: to === 'AWAITING_PARTS' ? 'Parts requested and not yet received' : 'All requested parts received',
    },
  });
  // Parts arrived: nothing goes to the customer (Stage 4: waiting for parts
  // is an internal step; the customer heard "work started" once).
}
