import { estimateForPrice, type Prisma } from '@ejo/database';
import { estimatePrice, toKobo } from '@ejo/utils/billing';
import { revokeApprovalLinks, CLEARED_CUSTOMER_ANSWER } from '@/lib/customer-approval';
import { priceNotKept, priceVerdict, type PriceChange, type PriceState } from '@/lib/approved-price-core';

/**
 * Stage 5: the server side of "never charge more than the customer agreed
 * to" (lib/approved-price-core.ts has the rule). The caller holds the Job
 * Card's row lock and passes its transaction; the change is made inside
 * `apply`, the totals are read before and after it the same way the invoice
 * reads them, and a refusal throws, so the change rolls back with it.
 */

type Tx = Prisma.TransactionClient;

export class PriceAboveApproved extends Error {}

export async function priceStateOf(tx: Tx, jobCardId: string): Promise<(PriceState & { estimateId: string | null }) | null> {
  const j = await tx.jobCard.findUnique({
    where: { id: jobCardId },
    select: { status: true, workStartedAt: true, reworkOfId: true, reworkCharge: true, continuedWithoutCustomerHow: true, estimate: { select: { id: true, customerApprovedAt: true, customerApprovedVia: true, customerApprovedTotal: true } } },
  });
  if (!j) return null;
  return {
    rework: Boolean(j.reworkOfId), free: j.reworkCharge === 'FREE', mdInstruction: j.continuedWithoutCustomerHow === 'MD_INSTRUCTION', status: String(j.status), workStartedAt: j.workStartedAt,
    approvedAt: j.estimate?.customerApprovedAt ?? null, approvedVia: j.estimate?.customerApprovedVia ?? null, approvedTotal: j.estimate?.customerApprovedTotal ?? null,
    estimateId: j.estimate?.id ?? null,
  };
}

/** The estimate's total now, in kobo (the invoice's figure). */
export async function priceKoboOf(tx: Tx, estimateId: string | null): Promise<number> {
  if (!estimateId) return 0;
  const e = await estimateForPrice(tx, estimateId);
  return e ? toKobo(estimatePrice(e)) : 0;
}

/**
 * Makes a change that can raise what the customer pays, and keeps it only
 * if the rule allows it. Returns whether an approval given at a lower price
 * was set aside (the caller writes that into the history).
 */
export async function withinApprovedPrice(tx: Tx, jobCardId: string, change: PriceChange, apply: () => Promise<void>): Promise<{ setAside: boolean }> {
  const s = await priceStateOf(tx, jobCardId);
  if (!s) throw new PriceAboveApproved('This Job Card no longer exists — refresh the page.');
  const beforeKobo = await priceKoboOf(tx, s.estimateId);
  // An approval recorded before the price was kept, on an ordinary job: the total now is what the customer agreed to, from now on.
  if (!s.rework && s.estimateId && priceNotKept(s)) {
    await tx.estimate.update({ where: { id: s.estimateId }, data: { customerApprovedTotal: beforeKobo / 100 } });
    s.approvedTotal = beforeKobo / 100;
  }
  await apply();
  const afterKobo = await priceKoboOf(tx, s.estimateId);
  const verdict = priceVerdict(s, { beforeKobo, afterKobo, change });
  if (!verdict.ok) throw new PriceAboveApproved(verdict.reason);
  if (verdict.clearApproval && s.estimateId) {
    await tx.estimate.update({ where: { id: s.estimateId }, data: { ...CLEARED_CUSTOMER_ANSWER, customerApprovedTermsVersion: null } });
    await revokeApprovalLinks(tx, s.estimateId);
    return { setAside: true };
  }
  return { setAside: false };
}
