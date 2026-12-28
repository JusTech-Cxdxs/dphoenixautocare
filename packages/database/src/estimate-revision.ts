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
 *  - Yes is counted only for the figures the customer was shown: the change
 *    and the new total (`revisionPrices`), sent back by the form that showed
 *    them, in kobo. If either differs from the figures now (who pays for a
 *    line, the discount or VAT changed after the page was opened), or is
 *    missing, the answer is refused ('changed') and nothing is stored.
 *  - Yes then keeps exactly that new total as the price the customer agreed
 *    to (`customerApprovedTotal`), never a sum of differences.
 *
 * The caller holds the Job Card's row lock.
 */
import type { Prisma } from '@prisma/client';
import { estimateForPrice, type EstimateForPrice, type PriceOf } from './approved-price';

type Tx = Prisma.TransactionClient;

export type RevisionAnswerVia = 'LINK' | 'PORTAL' | 'PHONE' | 'WHATSAPP';

export class RevisionAnswerRefused extends Error {
  constructor(
    readonly reason: 'not-found' | 'not-waiting' | 'answered' | 'line-in-use' | 'changed',
    /** 'changed': the figures that apply now (read under the lock), so the page can show them at once. */
    readonly now?: { change: number; after: number },
  ) {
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

/** What a revision does to the customer's total, in naira: the estimate now, after the revision, and the change. */
export type RevisionPrices = { before: number; after: number; change: number };

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The figures the customer is shown for a revision, worked out from the estimate as it stands now: its total,
 * and its total with the revision's new lines added and the lines it takes off removed (the same calculation as
 * the invoice, discount and VAT included). Null when the revision is not found.
 */
export async function revisionPrices(tx: Tx, revisionId: string, priceOf: PriceOf): Promise<RevisionPrices | null> {
  const rev = await tx.estimateRevision.findUnique({ where: { id: revisionId }, select: { removals: true, estimateId: true, lines: { select: { amount: true } } } });
  if (!rev) return null;
  const e = await estimateForPrice(tx, rev.estimateId);
  if (!e) return null;
  const off = new Set(revisionRemovals(rev.removals).map((r) => r.id));
  const afterLines: EstimateForPrice['lineItems'] = [
    ...e.lineItems.filter((l) => !off.has(l.id)),
    ...rev.lines.map((l, i) => ({ id: `new-${i}`, amount: l.amount, discountAmount: null, billTo: 'CUSTOMER' as const })),
  ] as EstimateForPrice['lineItems'];
  const before = r2(Math.max(0, priceOf(e)));
  const after = r2(Math.max(0, priceOf({ ...e, lineItems: afterLines })));
  return { before, after, change: r2(after - before) };
}

export async function answerEstimateRevision(
  tx: Tx,
  o: {
    revisionId: string; answer: 'approve' | 'decline'; via: RevisionAnswerVia; byStaffId?: string | null; note?: string | null; now?: Date; priceOf: PriceOf;
    /** Yes only: the figures the form showed, as it sent them (whole kobo as digits); checked against revisionPrices. */
    shown?: { changeKobo: unknown; newTotalKobo: unknown } | null;
    /** Whole kobo as digits, to the kobo (shared with @ejo/utils/billing shownMatches, passed in to keep this package free of billing rules). */
    matches: (shown: unknown, naira: number) => boolean;
  },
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
    // Only for the figures on the screen of the person approving: the change and the new total, to the kobo.
    const prices = await revisionPrices(tx, rev.id, o.priceOf);
    if (!prices || !o.shown || !o.matches(o.shown.changeKobo, prices.change) || !o.matches(o.shown.newTotalKobo, prices.after)) throw new RevisionAnswerRefused('changed', prices ? { change: prices.change, after: prices.after } : undefined);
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
    // The price the customer agreed to is now exactly the new total they were shown (checked above, under the lock).
    const priceAfter = await estimateForPrice(tx, rev.estimate.id);
    const agreed = r2(Math.max(0, priceAfter ? o.priceOf(priceAfter) : 0));
    if (Math.round(agreed * 100) !== Math.round(prices.after * 100)) throw new RevisionAnswerRefused('changed');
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
