/**
 * The customer's answer to an estimate revision (extra work found), shared
 * by the staff portal (answer taken by phone or WhatsApp) and the customer
 * website (the secure link, or the customer portal), so both apply the same
 * rule inside the caller's transaction:
 *
 *  - Only a revision the MD approved, that the customer has not answered.
 *  - Yes: the estimate as it stood is kept on the revision (`before`), the
 *    revision's new lines join the estimate (revisionNumber = its number),
 *    and the approved lines it asked to remove are taken off. Lines the
 *    customer approved earlier are never changed.
 *  - No: the revision is marked declined; the estimate stays as it was.
 *  - Either way, the revision's other unused links stop working.
 *  - Yes also adds what the revision changed to the price the customer
 *    agreed to (`customerApprovedTotal`): what they agreed before, plus the
 *    revision's difference. Never the whole new total: they did not agree
 *    to lines they were never asked about.
 *
 * The caller holds the Job Card's row lock.
 */
import type { Prisma } from '@prisma/client';
import { estimateForPrice, type PriceOf } from './approved-price';

type Tx = Prisma.TransactionClient;

export type RevisionAnswerVia = 'LINK' | 'PORTAL' | 'PHONE' | 'WHATSAPP';

export class RevisionAnswerRefused extends Error {
  constructor(readonly reason: 'not-found' | 'not-waiting' | 'answered' | 'line-in-use') {
    super(reason);
  }
}

export type RevisionRemoval = { id: string; description: string; amount: number; reason: string };

/** The removals a revision holds (its JSON column), read defensively. */
export function revisionRemovals(raw: unknown): RevisionRemoval[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object' && typeof (r as { id?: unknown }).id === 'string')
    .map((r) => ({ id: String(r.id), description: String(r.description ?? ''), amount: Number(r.amount ?? 0) || 0, reason: String(r.reason ?? '') }));
}

export async function answerEstimateRevision(
  tx: Tx,
  o: { revisionId: string; answer: 'approve' | 'decline'; via: RevisionAnswerVia; byStaffId?: string | null; note?: string | null; now?: Date; priceOf: PriceOf },
): Promise<{ jobCardId: string; number: number; added: number; removed: number }> {
  const now = o.now ?? new Date();
  const rev = await tx.estimateRevision.findUnique({
    where: { id: o.revisionId },
    select: {
      id: true, number: true, status: true, removals: true, customerApprovedAt: true, customerDeclinedAt: true, estimateId: true,
      lines: { orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] },
      estimate: {
        select: {
          id: true, jobCardId: true,
          lineItems: { select: { id: true, type: true, description: true, quantity: true, exactQuantity: true, unitPrice: true, amount: true, unitOfMeasure: true, section: true, position: true, billTo: true, discountAmount: true, revisionNumber: true } },
        },
      },
    },
  });
  if (!rev) throw new RevisionAnswerRefused('not-found');
  if (rev.customerApprovedAt || rev.customerDeclinedAt || rev.status === 'APPROVED' || rev.status === 'DECLINED') throw new RevisionAnswerRefused('answered');
  if (rev.status !== 'MD_APPROVED') throw new RevisionAnswerRefused('not-waiting');

  const removals = revisionRemovals(rev.removals);
  let added = 0;
  let removed = 0;
  if (o.answer === 'approve') {
    const removeIds = removals.map((r) => r.id).filter((id) => rev.estimate.lineItems.some((l) => l.id === id));
    if (removeIds.length) {
      // A line a purchase or the Store already acts on cannot simply go: the staff sort that out first.
      const inUse = await tx.estimateLineItem.count({
        where: { id: { in: removeIds }, OR: [{ requestSlipLines: { some: {} } }, { externalProcurementRequests: { some: {} } }, { externalProcurementRequestLines: { some: {} } }] },
      });
      if (inUse) throw new RevisionAnswerRefused('line-in-use');
    }
    const claimed = await tx.estimateRevision.updateMany({
      where: { id: rev.id, status: 'MD_APPROVED', customerApprovedAt: null, customerDeclinedAt: null },
      data: {
        status: 'APPROVED', customerApprovedAt: now, customerApprovedVia: o.via, customerApprovedByStaffId: o.byStaffId ?? null, customerApprovalNote: o.note ?? null,
        before: rev.estimate.lineItems.map((l) => ({ ...l, quantity: Number(l.quantity), exactQuantity: l.exactQuantity == null ? null : Number(l.exactQuantity), unitPrice: l.unitPrice == null ? null : Number(l.unitPrice), amount: l.amount == null ? null : Number(l.amount), discountAmount: l.discountAmount == null ? null : Number(l.discountAmount) })) as unknown as Prisma.InputJsonValue,
      },
    });
    if (claimed.count !== 1) throw new RevisionAnswerRefused('answered');
    const priceBefore = await estimateForPrice(tx, rev.estimate.id);
    const lastPosition = rev.estimate.lineItems.reduce((m, l) => Math.max(m, l.position ?? -1), -1);
    for (const [i, l] of rev.lines.entries()) {
      await tx.estimateLineItem.create({
        data: {
          estimateId: rev.estimate.id, type: l.type, description: l.description,
          quantity: Math.max(1, Math.ceil(Number(l.exactQuantity))), exactQuantity: l.exactQuantity,
          unitPrice: l.unitPrice, amount: l.amount, unitOfMeasure: l.unitOfMeasure, section: l.section,
          position: lastPosition + 1 + i, enteredById: l.enteredById, revisionNumber: rev.number,
        },
      });
      added += 1;
    }
    if (removeIds.length) removed = (await tx.estimateLineItem.deleteMany({ where: { id: { in: removeIds }, estimateId: rev.estimate.id } })).count;
    const priceAfter = await estimateForPrice(tx, rev.estimate.id);
    const totalBefore = priceBefore ? o.priceOf(priceBefore) : 0;
    // No price kept (an approval from before it was kept): a rework counts it as ₦0 agreed; an ordinary job as its total
    // just before this revision (what the customer was billed for until now), the same reading as the portal's rule.
    const rework = priceBefore?.customerApprovedTotal == null
      ? Boolean((await tx.estimate.findUnique({ where: { id: rev.estimate.id }, select: { jobCard: { select: { reworkOfId: true } } } }))?.jobCard?.reworkOfId)
      : false;
    const agreedBefore = priceBefore?.customerApprovedTotal == null ? (rework ? 0 : totalBefore) : Number(priceBefore.customerApprovedTotal);
    const change = (priceAfter ? o.priceOf(priceAfter) : 0) - totalBefore;
    const agreed = Math.max(0, Math.round((agreedBefore + change) * 100) / 100);
    await tx.estimate.update({ where: { id: rev.estimate.id }, data: { version: rev.number, customerApprovedTotal: agreed } });
  } else {
    const claimed = await tx.estimateRevision.updateMany({
      where: { id: rev.id, status: 'MD_APPROVED', customerApprovedAt: null, customerDeclinedAt: null },
      data: { status: 'DECLINED', customerDeclinedAt: now, customerDeclineNote: o.note ?? null, customerApprovedVia: o.via, customerApprovedByStaffId: o.byStaffId ?? null },
    });
    if (claimed.count !== 1) throw new RevisionAnswerRefused('answered');
  }
  await tx.estimateApprovalLink.updateMany({ where: { revisionId: rev.id, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
  return { jobCardId: rev.estimate.jobCardId, number: rev.number, added, removed };
}
