/**
 * Stage 5: the price the customer agreed to, kept on the estimate
 * (`customerApprovedTotal`) by every approval route, inside the caller's
 * transaction (the caller holds the Job Card's row lock). The total itself
 * is worked out by the caller with the one shared calculation
 * (@ejo/utils/billing estimatePrice), passed in as `priceOf`, so this
 * package needs no billing rules of its own.
 */
import type { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

/** What the estimate's total is worked out from: its customer lines, discount and VAT. */
export const ESTIMATE_PRICE_SELECT = {
  id: true, discountAmount: true, vatRate: true, customerApprovedAt: true, customerApprovedVia: true, customerApprovedTotal: true,
  lineItems: { select: { id: true, amount: true, discountAmount: true, billTo: true } },
  jobCard: { select: { branch: { select: { businessUnit: { select: { organisation: { select: { vatEnabled: true, vatRate: true } } } } } } } },
} satisfies Prisma.EstimateSelect;

export type EstimateForPrice = Prisma.EstimateGetPayload<{ select: typeof ESTIMATE_PRICE_SELECT }>;
/** The estimate's total now, in naira (the invoice's figure). */
export type PriceOf = (e: EstimateForPrice) => number;

export async function estimateForPrice(tx: Tx, estimateId: string): Promise<EstimateForPrice | null> {
  return tx.estimate.findUnique({ where: { id: estimateId }, select: ESTIMATE_PRICE_SELECT });
}

/** The customer approved the estimate as it stands: its total now is what they agreed to. */
export async function keepApprovedPrice(tx: Tx, estimateId: string, priceOf: PriceOf): Promise<number> {
  const e = await estimateForPrice(tx, estimateId);
  const total = e ? Math.max(0, Math.round(priceOf(e) * 100) / 100) : 0;
  await tx.estimate.update({ where: { id: estimateId }, data: { customerApprovedTotal: total } });
  return total;
}
