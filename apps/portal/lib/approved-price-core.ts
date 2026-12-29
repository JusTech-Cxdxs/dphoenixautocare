import { toKobo } from '@ejo/utils/billing';
import { goAheadHow } from '@ejo/utils/go-ahead';
import { FREE_REWORK_VIA } from './money-rules';

/**
 * Stage 5: never charge more than the customer agreed to. One rule, pure, for
 * every place the price a customer pays can go up after they said yes: the
 * MD's rework decision (Charged), a change of who pays for a line, and the
 * invoice of a rework. The server reads the state under the Job Card's lock
 * and asks this (lib/approved-price.ts); the screens ask it too, so they offer
 * only what the server would accept.
 *
 * The price agreed (in kobo, after discounts and VAT, as on the invoice):
 *  - What the customer approved, kept on the estimate with every approval
 *    (`customerApprovedTotal`; a revision adds what it changed).
 *  - A rework: no approval, an approval while it was free ("no approval
 *    needed"), or an approval recorded before the price was kept all count
 *    as ₦0. Nobody agreed to pay.
 *  - An ordinary job: no approval yet means no limit (changes before the
 *    customer says yes are part of writing the estimate; a job whose approval
 *    step was skipped stays as it is). An approval recorded before the price
 *    was kept reads as the job's total just before the change, and is kept
 *    from then on: it can go down or stay, never up by accident, and nothing
 *    gets stuck.
 */

export type PriceState = {
  /** A rework (reworkOfId set). */
  rework: boolean;
  status: string;
  workStartedAt: Date | null;
  approvedAt: Date | null;
  approvedVia: string | null;
  /** customerApprovedTotal as stored (a Decimal, a number, or null). */
  approvedTotal: unknown;
  /** A rework the MD made free (reworkCharge FREE): "Extra work found" is not offered on it. */
  free?: boolean;
  /**
   * Stage 5 (the owner's decision): the work went ahead on the MD's instruction (continuedWithoutCustomerHow
   * MD_INSTRUCTION) and the customer has not approved since: no price was agreed, so there is no limit; the invoice
   * is prepared from the work done ("Prepare the invoice"), a charged rework included.
   */
  mdInstruction?: boolean;
};

/** What the price agreed rests on, for the words: a real approval with its price, none, a free rework, or an approval whose price was not kept. */
export type Agreement = 'approved' | 'none' | 'free' | 'notKept';

export function agreementOf(s: PriceState): Agreement {
  if (!s.approvedAt) return 'none';
  if (s.approvedVia === FREE_REWORK_VIA) return 'free';
  if (s.approvedTotal === null || s.approvedTotal === undefined) return 'notKept';
  return 'approved';
}

/** Where the price can go up: the MD choosing Charged, a line moved to the customer, the invoice. */
export type PriceChange = 'charge' | 'line' | 'invoice';

export type PriceVerdict =
  | { ok: true; agreedKobo: number | null; clearApproval: boolean }
  | { ok: false; agreedKobo: number; reason: string };

/** The statuses before the work itself: anything later (however it got there, a skipped step included) is started. */
const BEFORE_WORK = ['CHECKED_IN', 'AWAITING_CUSTOMER_APPROVAL'];

export function workHasStarted(s: Pick<PriceState, 'status' | 'workStartedAt'>): boolean {
  return Boolean(s.workStartedAt) || !BEFORE_WORK.includes(String(s.status));
}

/** The approval on record was given (or stood in) at a price we no longer know: no value kept. */
export function priceNotKept(s: PriceState): boolean {
  return Boolean(s.approvedAt) && s.approvedVia !== FREE_REWORK_VIA && (s.approvedTotal === null || s.approvedTotal === undefined);
}

/** The price agreed, in kobo; null: no limit (an ordinary job the customer has not approved). `beforeKobo`: the total just before this change. */
export function agreedKobo(s: PriceState, beforeKobo: number): number | null {
  if (!s.approvedAt) return s.rework && !s.mdInstruction ? 0 : null;
  if (s.approvedVia === FREE_REWORK_VIA) return 0;
  if (priceNotKept(s)) return s.rework ? 0 : Math.max(0, beforeKobo);
  return Math.max(0, toKobo(s.approvedTotal));
}

const naira = (kobo: number) => `₦${(kobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Who set the limit: the customer's approval, or (a job a payment started) the estimate they were sent and paid on. */
const agreedWords = (agreed: number, onPayment: boolean) => (onPayment ? `The work started on the customer’s payment against the estimate they were sent, ${naira(agreed)}` : `The customer approved ${naira(agreed)}`);
export const ABOVE_APPROVED_ORDINARY = (agreed: number, after: number, onPayment = false) =>
  `${agreedWords(agreed, onPayment)}, and this would make it ${naira(after)}. A higher price needs the customer’s approval: use "Extra work found" to ask them.`;
/** Never says "the customer approved" unless they did, at a price on record; never offers "Extra work found" on a free rework (it is refused there). */
export const REWORK_STARTED_ABOVE_APPROVED = (agreed: number, after: number, how: Agreement, free = false, onPayment = false) =>
  how === 'approved' && !free
    ? `The work on this rework has started ${onPayment ? `on the customer’s payment against the estimate they were sent, ${naira(agreed)}` : `and the customer approved ${naira(agreed)}`}, so it cannot be charged ${naira(after)}. Use "Extra work found" to ask the customer, or keep it within that price.`
    : how === 'approved'
      ? `This rework is free and its work has started, so it cannot be charged ${naira(after)}. Open a new job card for work the customer should pay for.`
      : how === 'notKept'
        ? `The work on this rework has started and no price the customer agreed to is on record, so it cannot be charged now. Open a new job card for work the customer should pay for.`
        : `The work on this rework has started and the customer never approved a price, so it cannot be charged now. Open a new job card for work the customer should pay for.`;
export const INVOICE_ABOVE_APPROVED = (agreed: number, after: number, how: Agreement = 'approved', onPayment = false) =>
  how === 'approved'
    ? `This rework’s invoice would be ${naira(after)}, but ${onPayment ? `the work started on the customer’s payment against the estimate they were sent, ${naira(agreed)}. Nothing is invoiced above it` : `the customer approved ${naira(agreed)}. Nothing is invoiced above what the customer agreed to`}: ask the MD to check the rework decision.`
    : `This rework’s invoice would be ${naira(after)}, but no price the customer agreed to is on record for it, so nothing can be invoiced. Ask the MD to check the rework decision.`;

export const INVOICE_ABOVE_APPROVED_ORDINARY = (agreed: number, after: number, onPayment = false) =>
  onPayment
    ? `This invoice would be ${naira(after)}, but the work started on the customer’s payment against the estimate they were sent, ${naira(agreed)}. Nothing is invoiced above it without their approval: use "Extra work found" to ask them, or bring the estimate back within it.`
    : `This invoice would be ${naira(after)}, but the customer approved ${naira(agreed)}. Nothing is invoiced above what the customer approved: use "Extra work found" to ask them, or bring the estimate back within it.`;

/**
 * May the price go from `beforeKobo` to `afterKobo` here?
 *  - Within the price agreed (or no limit): yes.
 *  - The invoice above it (a rework or an ordinary job): no.
 *  - An ordinary job above it, once approved: no ("Extra work found" asks the customer).
 *  - A rework above it once the work has started: no.
 *  - A rework above it before the work starts: yes, but an approval given at
 *    the lower price no longer counts (`clearApproval`): the customer is asked again.
 */
export function priceVerdict(s: PriceState, o: { beforeKobo: number; afterKobo: number; change: PriceChange }): PriceVerdict {
  const agreed = agreedKobo(s, o.beforeKobo);
  if (agreed === null || o.afterKobo <= agreed) return { ok: true, agreedKobo: agreed, clearApproval: false };
  const onPayment = goAheadHow({ customerApprovedAt: s.approvedAt, customerApprovedVia: s.approvedVia }) === 'payment';
  // The invoice is the last check, under the lock it is frozen in: never above the price the customer agreed to, on a
  // rework or an ordinary job (Stage 5). After the MD's instruction there is no agreed price (agreed is null above).
  if (o.change === 'invoice' && !s.rework && s.mdInstruction) return { ok: true, agreedKobo: agreed, clearApproval: false };
  if (o.change === 'invoice') return { ok: false, agreedKobo: agreed, reason: s.rework ? INVOICE_ABOVE_APPROVED(agreed, o.afterKobo, agreementOf(s), onPayment) : INVOICE_ABOVE_APPROVED_ORDINARY(agreed, o.afterKobo, onPayment) };
  if (!s.rework) return { ok: false, agreedKobo: agreed, reason: ABOVE_APPROVED_ORDINARY(agreed, o.afterKobo, onPayment) };
  if (workHasStarted(s)) return { ok: false, agreedKobo: agreed, reason: REWORK_STARTED_ABOVE_APPROVED(agreed, o.afterKobo, agreementOf(s), s.free, onPayment) };
  return { ok: true, agreedKobo: agreed, clearApproval: Boolean(s.approvedAt) };
}

/** Said in the job's history when an approval at a lower price is set aside. */
export const APPROVAL_SET_ASIDE = 'The customer approved a lower price (or no price), so their approval no longer counts: they are asked again at the new price.';

/**
 * Stage 5: an approval a colleague records (by phone, on WhatsApp, or a payment at the counter that counts as the
 * go-ahead) counts only for the figures on their screen; the estimate changed since the page opened.
 */
export const ESTIMATE_CHANGED_STAFF = 'The estimate has changed since you opened this page. Please check the new total with the customer, then record their answer again.';
