/**
 * Stage 5: a payment recorded while the estimate waits for the customer (pure, no database).
 *
 * It is NOT the customer's approval and is never worded as one. It is kept as what happened: "Started on a payment:
 * ₦X received, recorded by [name]" (the job, its history, prints, exports, Enyo; the Client Portal in the customer's
 * words). Whether such a payment starts the work, and whether it holds the price, is the owner's decision (asked):
 * both answers live in PAYMENT_WHILE_WAITING and paymentGoesAhead, so either is a one-line change.
 */

/** How the estimate keeps it (customerApprovedVia): the stored value is unchanged from before. */
export const STARTED_ON_PAYMENT_VIA = 'DEPOSIT';

/** The owner's decision, in one place. Today, as before: the payment starts the work and holds the price shown. */
export const PAYMENT_WHILE_WAITING = { startsWork: true, holdsPrice: true } as const;

/**
 * Does this payment, recorded while the estimate waits for the customer, go ahead (start the work) and hold the price?
 * `qualifies`: the deposit when one applies, otherwise any payment (paymentApproves).
 */
export function paymentGoesAhead(o: { waiting: boolean; qualifies: boolean }, rule: { startsWork: boolean; holdsPrice: boolean } = PAYMENT_WHILE_WAITING): { goesAhead: boolean; holdsPrice: boolean } {
  const goesAhead = rule.startsWork && o.waiting && o.qualifies;
  return { goesAhead, holdsPrice: goesAhead && rule.holdsPrice };
}

/** True when the go-ahead on record is a payment, not the customer's approval. */
export function startedOnPayment(via: string | null | undefined): boolean {
  return via === STARTED_ON_PAYMENT_VIA;
}

const naira = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The staff words: "Started on a payment: ₦X received, recorded by [name]". */
export function startedOnPaymentWords(amount: number | null | undefined, by: string | null | undefined): string {
  return `Started on a payment${typeof amount === 'number' ? `: ${naira(amount)} received` : ''}${by ? `, recorded by ${by}` : ''}`;
}

/** The history entry written when a payment goes ahead (never "estimate.customer_approved"). */
export const STARTED_ON_PAYMENT_ACTION = 'estimate.started_on_payment';

/** A history entry as it reads: one written before this change ("estimate.customer_approved" by a payment) reads as started on a payment. */
export function historyActionOf(e: { action: string; metadata?: unknown }): string {
  const via = (e.metadata as { via?: unknown } | null | undefined)?.via;
  return e.action === 'estimate.customer_approved' && via === STARTED_ON_PAYMENT_VIA ? STARTED_ON_PAYMENT_ACTION : e.action;
}
