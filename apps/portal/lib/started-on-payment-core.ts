/**
 * Stage 5: a payment recorded while the estimate waits for the customer (pure, no database).
 *
 * It is NOT the customer's approval and is never worded as one. The owner's rule (28 December, "the full deposit"):
 *  - A deposit is required and the payments received (net of refunds, all of them) now cover it in full: the job
 *    starts by itself, kept as "Started on a payment: ₦X received, recorded by [name]". The price the customer was
 *    sent stays the limit (they paid the deposit asked on that estimate).
 *  - A smaller payment, or no deposit required: the payment is recorded and nothing else. The job keeps waiting,
 *    no price is kept, no one is told it was approved; the MD or the Front Desk can continue it in one tap.
 *  - The price changed since the estimate was sent (or what was sent is not known): recorded only.
 *  - Only the deposit changed (the price is the same): the job starts once the payments cover both the deposit asked
 *    and the one required now, so the higher of the two. The job page shows that amount (depositThatStarts).
 */

/** How the estimate keeps it (customerApprovedVia): the stored value is unchanged from before. */
export const STARTED_ON_PAYMENT_VIA = 'DEPOSIT';

/** Why a payment while the estimate waits did or did not start the job (the words on the job page follow it). */
export type PaymentWhileWaiting = 'started' | 'no-deposit' | 'short' | 'changed' | 'not-waiting';

/** The payment in full that starts the job, in kobo: the higher of the deposit asked and the one required now (0: none starts it). */
export function depositThatStarts(o: { depositKobo: number; totalKobo: number; sent: { totalKobo: number; depositKobo: number } | null }): number {
  return o.sent && o.sent.totalKobo === o.totalKobo ? Math.max(o.depositKobo, o.sent.depositKobo) : o.depositKobo;
}

/**
 * Does this payment, recorded while the estimate waits for the customer, start the job (and keep the price sent)?
 * All figures in whole kobo. `sent`: the total and deposit on the estimate as it was sent (null when not known).
 */
export function paymentGoesAhead(o: { waiting: boolean; depositKobo: number; paidAfterKobo: number; totalKobo: number; sent: { totalKobo: number; depositKobo: number } | null }): { goesAhead: boolean; holdsPrice: boolean; why: PaymentWhileWaiting } {
  const no = (why: PaymentWhileWaiting) => ({ goesAhead: false, holdsPrice: false, why });
  if (!o.waiting) return no('not-waiting');
  const required = depositThatStarts(o);
  if (required <= 0) return no('no-deposit');
  if (o.paidAfterKobo < required) return no('short');
  if (!o.sent || o.sent.totalKobo !== o.totalKobo) return no('changed');
  return { goesAhead: true, holdsPrice: true, why: 'started' };
}

/** What the person who recorded it is told when the job keeps waiting. */
export const PAYMENT_RECORDED_STILL_WAITING = 'Payment recorded. The job is still waiting for the customer.';
/** The same, for the MD and the Front Desk, who can continue it in one tap. */
export const PAYMENT_RECORDED_CONTINUE = 'Payment recorded. The job is still waiting for the customer: to start it now, choose below how the customer agreed (Continue the job).';

/** The figures the estimate was sent with, from its "estimate.customer_notified" history entry (whole kobo), or null. */
export function sentFigures(metadata: unknown): { totalKobo: number; depositKobo: number } | null {
  const m = metadata as { total?: unknown; deposit?: unknown } | null | undefined;
  const total = Number(m?.total);
  const deposit = Number(m?.deposit ?? 0);
  if (!m || m.total === undefined || m.total === null || !Number.isFinite(total) || !Number.isFinite(deposit)) return null;
  return { totalKobo: Math.round(total * 100), depositKobo: Math.round(deposit * 100) };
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
