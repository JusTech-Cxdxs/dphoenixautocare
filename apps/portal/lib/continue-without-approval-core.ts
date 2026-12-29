import { customerApproved, type GoAheadHow } from '@ejo/utils/go-ahead';
import { FREE_REWORK_VIA } from './money-rules';

/**
 * Stage 5 (the owner's decision): continuing a job without waiting for the customer. Pure: the server
 * (lib/actions/continue-without-approval) and the job page ask the same rules.
 */
export type ContinueChoice = 'CUSTOMER_AGREED' | 'MD_INSTRUCTION';

/** How the staff-recorded approval "Customer agreed by phone or in person" is kept on the estimate (customerApprovedVia). */
export const IN_PERSON_VIA = 'IN_PERSON';

export const CONTINUE_CHOICE_WORDS: Record<ContinueChoice, string> = {
  CUSTOMER_AGREED: 'Customer agreed by phone or in person',
  MD_INSTRUCTION: 'MD’s instruction',
};

const BEFORE_WORK = ['CHECKED_IN', 'AWAITING_CUSTOMER_APPROVAL'];

export type ContinueState = {
  status: string;
  reworkOfId: string | null;
  reworkCharge: string | null;
  estimate: { status: string; approved: boolean; lines: number } | null;
};

/** Why this job cannot continue this way now (null: it can). The screen offers only what this allows. */
export function continueRefusal(s: ContinueState & { choice: ContinueChoice }): string | null {
  if (!BEFORE_WORK.includes(s.status)) return 'The work on this job has already started.';
  if (s.estimate?.approved) return 'The customer has already approved this estimate.';
  if (s.reworkOfId) {
    // A rework: free starts with "Start the free rework"; undecided waits for the MD; Charged may continue.
    if (s.reworkCharge === 'FREE') return 'This rework is free: start it with “Start the free rework” (no approval is needed).';
    if (!s.reworkCharge) return 'The MD decides whether this rework is free or charged first (Rework, on this job).';
  }
  if (s.choice === 'CUSTOMER_AGREED' && !(s.estimate?.status === 'MANAGER_APPROVED' && s.estimate.lines > 0)) {
    return 'There is no approved estimate for the customer to agree to yet. Approve the estimate first, or choose “MD’s instruction”.';
  }
  return null;
}

/** Can this job continue without the customer at all (either choice)? For showing the control. */
export function mayContinue(s: ContinueState): boolean {
  return continueRefusal({ ...s, choice: 'MD_INSTRUCTION' }) === null;
}

/**
 * The MD's "No customer approval" tag: the work went ahead (the MD's instruction, or an old skipped step) and the
 * customer has not approved. Information only, never a block; the customer never sees it. It goes once they approve.
 * A free rework needs no approval, and a cancelled job did no chargeable work.
 */
export function noCustomerApproval(j: { status: string; workStartedAt: Date | null; reworkCharge: string | null; directInvoice?: boolean; estimate: { customerApprovedAt: Date | null; customerApprovedVia: string | null } | null }): boolean {
  if (j.status === 'CANCELLED') return false;
  // Phase 5: a direct invoice is billed by the MD or the Front Desk for work already agreed; there was no estimate to approve.
  if (j.directInvoice) return false;
  const started = Boolean(j.workStartedAt) || !BEFORE_WORK.includes(j.status);
  if (!started) return false;
  if (j.reworkCharge === 'FREE' || j.estimate?.customerApprovedVia === FREE_REWORK_VIA) return false;
  // A job a payment started has no customer approval either (@ejo/utils/go-ahead).
  return !customerApproved(j.estimate);
}

/** In job lists the tag shows on open jobs only (years of closed jobs never fill up with it). */
export const OPEN_FOR_TAG: readonly string[] = ['CHECKED_IN', 'AWAITING_CUSTOMER_APPROVAL', 'IN_PROGRESS', 'AWAITING_PARTS', 'QUALITY_CHECK', 'COMPLETED', 'READY_FOR_COLLECTION'];

/** The steps after the customer's answer (the work and everything after it). */
const PAST_THE_ANSWER = ['IN_PROGRESS', 'AWAITING_PARTS', 'QUALITY_CHECK', 'COMPLETED', 'READY_FOR_COLLECTION', 'CHECKED_OUT'];

/**
 * A move that goes past the customer's answer before they gave it (the old "skip a step, with a reason"). It now
 * goes through the one control, "Continue without the customer", so the choice and who made it are always recorded.
 */
export function skipsTheCustomersAnswer(from: string, to: string, approved: boolean): boolean {
  return !approved && BEFORE_WORK.includes(from) && PAST_THE_ANSWER.includes(to);
}

export const USE_CONTINUE_CONTROL = 'To go on before the customer answers, use “Continue without the customer” on this job: choose “Customer agreed by phone or in person” or “MD’s instruction”.';
export const ASK_FOR_CONTINUE = 'The work starts once the customer approves. To go on before they answer, ask the MD or the Front Desk: they can continue the job without the customer.';

/**
 * "Prepare the invoice": the lines, quantities, prices and who pays changed to the work actually done, before the
 * invoice is issued. Only where no price was agreed: the customer has not approved (the MD's instruction, an old
 * skipped step), there is no invoice yet (after it, changes go through a credit note), and the work has started.
 * Null: it may be prepared.
 */
export function prepareRefusal(j: { status: string; workStartedAt: Date | null; reworkOfId: string | null; reworkCharge: string | null; invoiced: boolean; approved: boolean; how?: GoAheadHow }): string | null {
  if (j.status === 'CANCELLED') return 'This job is cancelled: there is nothing to invoice.';
  if (j.invoiced) return 'The invoice is already issued: a change now goes through a credit note (Invoice, on the job).';
  if (j.reworkOfId && j.reworkCharge === 'FREE') return 'This rework is free: nothing is invoiced to the customer.';
  if (j.reworkOfId && !j.reworkCharge) return 'The MD decides whether this rework is free or charged first (Rework, on this job).';
  if (j.approved && j.how === 'payment') return 'The work started on the customer’s payment against the estimate they were sent: it is invoiced as sent (a higher price needs their approval: “Extra work found”).';
  if (j.approved) return 'The customer approved this estimate: it is invoiced as approved (a higher price needs their approval: “Extra work found”).';
  if (!j.workStartedAt && BEFORE_WORK.includes(j.status)) return 'The work on this job has not started yet: write the estimate on the job instead.';
  return null;
}

/** Issued by "Prepare the invoice" once the work is finished (QC passed and the job completed). */
export const PREPARED_STATUSES: readonly string[] = ['COMPLETED', 'READY_FOR_COLLECTION', 'CLOSED', 'CHECKED_OUT'];
export const PREPARED_CHANGED = 'The invoice has changed since you opened this page. Check the new figures, then issue it again.';
export const CONFIRM_ZERO = 'This invoice has no charge (₦0.00, or no lines). Tick “Issue it at ₦0.00” to confirm, then issue it.';
