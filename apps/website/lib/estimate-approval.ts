'use server';

import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { clientIp } from '@/lib/customer-audit';
import { logCustomerError } from '@/lib/error-events';
import { currentCustomer } from '@/lib/customer-portal/session';
import { LINK_PROBLEM, recordEstimateAnswer, type EstimateAnswer, type PayDetails } from '@/lib/estimate-approval-core';
import { isRevisionToken, recordRevisionAnswer, REVISION_PROBLEM } from '@/lib/estimate-revision-core';

/**
 * The customer approves or declines their estimate: on the secure link's
 * page (the unguessable link IS the permission, like the support request
 * page; nothing changes on opening it, only when a button is pressed), or
 * on their own Job Card page in the client portal (the signed-in
 * customer's own Job Card only). Both are rate-limited.
 */

export type AnswerState = { ok: boolean; message: string; answered?: EstimateAnswer; /** "Approve and pay": what to pay and where. */ pay?: PayDetails | null } | null;

/** "Approve and pay" was pressed (the approval is recorded the same way; the bank details follow). */
const wantsToPay = (f: FormData) => f.get('pay') === '1';

function payThanks(pay: PayDetails | null | undefined, workStarted: boolean): string | null {
  if (!pay) return null;
  return pay.isDeposit
    ? 'Thank you. Your estimate is approved. Please pay the deposit below; work starts as soon as we receive it.'
    : workStarted
      ? 'Thank you. Your estimate is approved and our team can start work on your vehicle. You can pay now using the details below.'
      : 'Thank you. Your estimate is approved. You can pay now using the details below.';
}

const hits = new Map<string, number[]>();
function tooMany(key: string): boolean {
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
  list.push(now);
  if (hits.size > 5000) hits.clear();
  hits.set(key, list);
  return list.length > 10;
}

async function ip(): Promise<string | null> {
  try { return clientIp(await headers()); } catch { return null; }
}

const noteFrom = (f: FormData) => String(f.get('note') ?? '').replace(/\r\n?/g, '\n').trim().slice(0, 500) || null;
const answerFrom = (f: FormData): EstimateAnswer | null => (f.get('answer') === 'approve' ? 'approve' : f.get('answer') === 'decline' ? 'decline' : null);

function thanks(answer: EstimateAnswer, workStarted: boolean): string {
  if (answer === 'decline') return 'Thank you for letting us know. We have told the team, and the branch will contact you about your vehicle.';
  return workStarted
    ? 'Thank you — your estimate is approved and our team can start work on your vehicle. We will keep you posted.'
    : 'Thank you — your estimate is approved. Work starts as soon as the deposit is received; the details on how to pay are in our email and your client portal.';
}

function revisionThanks(answer: EstimateAnswer): string {
  return answer === 'approve'
    ? 'Thank you. The extra work is approved and our team will go ahead with it. The work you approved before is not affected.'
    : 'Thank you for letting us know. We will do only the work you approved before, and the team will contact you if anything else is needed.';
}

/** The answer on the secure link's page (no sign-in). */
export async function answerByLink(_prev: AnswerState, f: FormData): Promise<AnswerState> {
  const token = String(f.get('token') ?? '');
  const answer = answerFrom(f);
  if (!answer) return { ok: false, message: 'Choose Approve or Decline.' };
  const addr = await ip();
  if (tooMany(`link:${token}`) || (addr && tooMany(`ip:${addr}`))) return { ok: false, message: 'Please wait a moment, then try again.' };
  try {
    // Stage 4: a link for extra work found (a revision) answers only the new lines.
    if (await isRevisionToken(token)) {
      const rv = await recordRevisionAnswer({ via: 'LINK', answer, note: noteFrom(f), token, ipAddress: addr });
      if (!rv.ok) return { ok: false, message: REVISION_PROBLEM[rv.reason] };
      return { ok: true, message: revisionThanks(answer), answered: answer };
    }
    const r = await recordEstimateAnswer({ via: 'LINK', answer, note: noteFrom(f), token, ipAddress: addr });
    if (!r.ok) return { ok: false, message: LINK_PROBLEM[r.reason] };
    // No refresh of the page here: it would now read the link as used and
    // replace this thank-you with "already used".
    if (answer === 'approve' && wantsToPay(f) && r.pay) return { ok: true, message: payThanks(r.pay, r.workStarted)!, answered: answer, pay: r.pay };
    return { ok: true, message: thanks(answer, r.workStarted), answered: answer };
  } catch (err) {
    const ref = await logCustomerError('estimate.answer.link', err);
    return { ok: false, message: `That did not work just now. Please try again, or call the branch (reference ${ref}).` };
  }
}

/** The answer on the signed-in customer's own Job Card page. */
export async function answerInPortal(_prev: AnswerState, f: FormData): Promise<AnswerState> {
  const me = await currentCustomer();
  if (!me) return { ok: false, message: 'Your session has ended. Please sign in again.' };
  const jobCardId = String(f.get('jobCardId') ?? '');
  const answer = answerFrom(f);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(jobCardId)) return { ok: false, message: 'We could not find this job card. Refresh the page and try again.' };
  if (!answer) return { ok: false, message: 'Choose Approve or Decline.' };
  if (tooMany(`portal:${me.id}`)) return { ok: false, message: 'Please wait a moment, then try again.' };
  try {
    const r = await recordEstimateAnswer({ via: 'PORTAL', answer, note: noteFrom(f), jobCardId, customerId: me.id, ipAddress: await ip() });
    if (!r.ok) return { ok: false, message: r.reason === 'not-found' ? 'We could not find this job card. Refresh the page and try again.' : LINK_PROBLEM[r.reason] };
    revalidatePath('/customer-portal/dashboard', 'layout');
    if (answer === 'approve' && wantsToPay(f) && r.pay) return { ok: true, message: payThanks(r.pay, r.workStarted)!, answered: answer, pay: r.pay };
    return { ok: true, message: thanks(answer, r.workStarted), answered: answer };
  } catch (err) {
    const ref = await logCustomerError('estimate.answer.portal', err);
    return { ok: false, message: `We couldn’t save your answer just now. Please try again. If it keeps happening, call your branch and quote reference ${ref}.` };
  }
}

/** Stage 4: the signed-in customer answers extra work found on their own job (only the new lines). */
export async function answerRevisionInPortal(_prev: AnswerState, f: FormData): Promise<AnswerState> {
  const me = await currentCustomer();
  if (!me) return { ok: false, message: 'Your session has ended. Please sign in again.' };
  const revisionId = String(f.get('revisionId') ?? '');
  const answer = answerFrom(f);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(revisionId)) return { ok: false, message: 'We could not find this extra work. Refresh the page and try again.' };
  if (!answer) return { ok: false, message: 'Choose Approve or Decline.' };
  if (tooMany(`portal:${me.id}`)) return { ok: false, message: 'Please wait a moment, then try again.' };
  try {
    const r = await recordRevisionAnswer({ via: 'PORTAL', answer, note: noteFrom(f), revisionId, customerId: me.id, ipAddress: await ip() });
    if (!r.ok) return { ok: false, message: REVISION_PROBLEM[r.reason] };
    // No page refresh here: the refreshed job card page has no extra work
    // waiting, so it would drop the form and the customer would never see
    // this answer. Every page is read afresh on the next visit.
    return { ok: true, message: revisionThanks(answer), answered: answer };
  } catch (err) {
    const ref = await logCustomerError('estimate.revision_answer.portal', err);
    return { ok: false, message: `We couldn’t save your answer just now. Please try again. If it keeps happening, call us and quote reference ${ref}.` };
  }
}
