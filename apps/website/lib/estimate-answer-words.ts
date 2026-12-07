/** Pure (no server imports), so the unit tests read it directly. */

export type EstimateAnswer = 'approve' | 'decline';
/** Stage 4 "Approve and pay": what to pay and where, shown once the estimate is approved. */
export type PayDetails = { amount: number; isDeposit: boolean; bankName: string; accountName: string; accountNumber: string; reference: string };

/**
 * What the customer reads after answering their estimate (or extra work):
 * the same words whether the answer came back from the server at once, was
 * pressed twice, or was looked up after a slow answer (app/api/estimate-answer).
 */

export type AnswerState = { ok: boolean; message: string; answered?: EstimateAnswer; /** "Approve and pay": what to pay and where. */ pay?: PayDetails | null } | null;

/** The thanks after an approval or a decline, with the truth about how to pay. */
export function answerThanks(o: { answer: EstimateAnswer; workStarted: boolean; wantsToPay: boolean; pay: PayDetails | null; bankOnFile: boolean; depositDue: number }): AnswerState {
  const { answer, workStarted, pay } = o;
  if (answer === 'decline') return { ok: true, answered: answer, message: 'Thank you for letting us know. We have told the team, and the branch will contact you about your vehicle.' };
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
  if (workStarted) return { ok: true, answered: answer, message: 'Thank you — your estimate is approved and our team can start work on your vehicle. We will keep you posted.' };
  // Waiting for the deposit: where the payment details really are.
  if (o.depositDue > 0 && !o.bankOnFile) return { ok: true, answered: answer, message: 'Thank you — your estimate is approved. Work starts as soon as the deposit is received; please call the branch for how to pay it.' };
  if (o.depositDue > 0) return { ok: true, answered: answer, message: 'Thank you — your estimate is approved. Work starts as soon as the deposit is received; the details on how to pay are in our email and your client portal.' };
  return { ok: true, answered: answer, message: 'Thank you — your estimate is approved. We will keep you posted.' };
}

/** The thanks after an answer to extra work found (a revision). */
export function revisionThanks(answer: EstimateAnswer): AnswerState {
  return {
    ok: true, answered: answer,
    message: answer === 'approve'
      ? 'Thank you. The extra work is approved and our team will go ahead with it. The work you approved before is not affected.'
      : 'Thank you for letting us know. We will do only the work you approved before, and the team will contact you if anything else is needed.',
  };
}
