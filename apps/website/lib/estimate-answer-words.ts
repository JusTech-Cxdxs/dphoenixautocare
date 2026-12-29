/** Pure (no server imports), so the unit tests read it directly. */

export type EstimateAnswer = 'approve' | 'decline';
/** Stage 4 "Approve and pay": what to pay and where, shown once the estimate is approved. */
export type PayDetails = { amount: number; isDeposit: boolean; bankName: string; accountName: string; accountNumber: string; reference: string };

/**
 * What the customer reads after answering their estimate (or extra work):
 * the same words whether the answer came back from the server at once, was
 * pressed twice, or was looked up after a slow answer (app/api/estimate-answer).
 */

/**
 * Stage 5: the figures that apply now, sent back with a "changed" refusal (read under the Job Card's lock). The form
 * shows them and its next Approve carries them, whether or not the page around it has been read again yet.
 */
/** Stage 5: when only the Terms changed, the customer is told that (never "check the new total" with the same total). */
export const TERMS_CHANGED = 'Our Terms and Conditions have changed since you opened this page. Please read them below, then answer again.';

export type ShownNow =
  | { kind: 'estimate'; total: number; fields: { totalKobo: string; termsVersion: string }; /** Stage 5: only the Terms changed (the total is the same). */ termsOnly?: boolean }
  | { kind: 'revision'; change: number; newTotal: number; fields: { changeKobo: string; newTotalKobo: string } };

export type AnswerState = { ok: boolean; message: string; answered?: EstimateAnswer; /** "Approve and pay": what to pay and where. */ pay?: PayDetails | null; /** Stage 5: the estimate changed since the page opened: show it again with the new price. */ reload?: boolean; /** Stage 5: with `reload`, the figures that apply now. */ now?: ShownNow } | null;

/** ₦12,345.00: always two decimals, as every other amount the customer reads. */
const nairaText = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "please call the branch on 0803 000 0000 for how to pay it" (the number when the branch has one). */
const callTheBranch = (phone: string | null | undefined) => `please call the branch${phone?.trim() ? ` on ${phone.trim()}` : ''} for how to pay it`;

/** The thanks after an approval or a decline, with the truth about how to pay. */
export function answerThanks(o: {
  answer: EstimateAnswer; workStarted: boolean; wantsToPay: boolean; pay: PayDetails | null; bankOnFile: boolean; depositDue: number;
  /** What is left to pay on the estimate (total less what was paid): said when there is no account to pay into. */
  amountLeft?: number;
  /** The branch's phone, for "call the branch" (null when none is on file). */
  branchPhone?: string | null;
  /**
   * Stage 5: they pressed Approve on a page opened before the work went ahead without their approval: on a payment
   * that covered the deposit, or as a free rework. Nothing is stored, so it never says "your estimate is approved".
   */
  alreadyUnderWay?: 'payment' | 'free' | null;
}): AnswerState {
  const { answer, workStarted, pay } = o;
  if (answer === 'decline') return { ok: true, answered: answer, message: 'Thank you for letting us know. We have told the team, and the branch will contact you about your vehicle.' };
  if (o.alreadyUnderWay) return { ok: true, answered: answer, message: o.alreadyUnderWay === 'payment' ? 'Thank you. The work on your vehicle has already started on your payment, so there is nothing more to approve. You will not be charged more than this estimate without a new approval.' : 'Thank you. The work on your vehicle is already going ahead, so there is nothing to approve.' };
  // "Approve and pay" with the amount and the bank details to pay into.
  if (o.wantsToPay && pay) {
    return {
      ok: true, answered: answer, pay,
      message: pay.isDeposit
        ? 'Thank you. Your estimate is approved. Please pay the deposit below; work starts as soon as we receive it.'
        : workStarted
          ? 'Thank you. Your estimate is approved and our team can start work on your vehicle. You can pay now using the details below.'
          : 'Thank you. Your estimate is approved. You can pay now using the details below.',
    };
  }
  // "Approve and pay" with no account to pay into: the amount, and who to call for how to pay it.
  const left = o.amountLeft ?? 0;
  if (workStarted && o.wantsToPay && o.depositDue <= 0 && left > 0) {
    return { ok: true, answered: answer, message: `Thank you — your estimate is approved and our team can start work on your vehicle. To pay the ${nairaText(left)}, ${callTheBranch(o.branchPhone)}.` };
  }
  if (workStarted) return { ok: true, answered: answer, message: 'Thank you — your estimate is approved and our team can start work on your vehicle. We will keep you posted.' };
  // Waiting for the deposit: where the payment details really are.
  if (o.depositDue > 0 && !o.bankOnFile) return { ok: true, answered: answer, message: `Thank you — your estimate is approved. Work starts as soon as the deposit of ${nairaText(o.depositDue)} is received; ${callTheBranch(o.branchPhone)}.` };
  if (o.depositDue > 0) return { ok: true, answered: answer, message: 'Thank you — your estimate is approved. Work starts as soon as the deposit is received; the details on how to pay are in our email and your client portal.' };
  return { ok: true, answered: answer, message: 'Thank you — your estimate is approved. We will keep you posted.' };
}

/** The thanks after an answer to extra work found (a revision). */
export function revisionThanks(answer: EstimateAnswer): AnswerState {
  return {
    ok: true, answered: answer,
    message: answer === 'approve'
      ? 'Thank you. The extra work is approved and our team will go ahead with it. The rest of the work stays as it is.'
      : 'Thank you for letting us know. We will leave the extra work out and do the rest as before, and the team will contact you if anything else is needed.',
  };
}
