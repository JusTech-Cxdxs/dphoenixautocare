'use server';

import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { clientIp } from '@/lib/customer-audit';
import { logCustomerError } from '@/lib/error-events';
import { currentCustomer } from '@/lib/customer-portal/session';
import { LINK_PROBLEM, recordEstimateAnswer, type EstimateAnswer } from '@/lib/estimate-approval-core';
import { TERMS_CHANGED, answerThanks, revisionThanks, type AnswerState, type ShownNow } from '@/lib/estimate-answer-words';
import { isRevisionToken, recordRevisionAnswer, REVISION_PROBLEM } from '@/lib/estimate-revision-core';

/**
 * The customer approves or declines their estimate: on the secure link's
 * page (the unguessable link IS the permission, like the support request
 * page; nothing changes on opening it, only when a button is pressed), or
 * on their own Job Card page in the client portal (the signed-in
 * customer's own Job Card only). Both are rate-limited.
 */

export type { AnswerState } from '@/lib/estimate-answer-words';

/** "Approve and pay" was pressed (the approval is recorded the same way; the bank details follow). */
const wantsToPay = (f: FormData) => f.get('pay') === '1';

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
/** Stage 5: what the page showed, sent back with Approve (checked by the server; a decline needs none). */
const field = (f: FormData, k: string) => { const v = f.get(k); return typeof v === 'string' ? v : undefined; };
const shownEstimate = (f: FormData) => ({ totalKobo: field(f, 'shownTotalKobo'), termsVersion: field(f, 'shownTermsVersion') });
const shownRevision = (f: FormData) => ({ changeKobo: field(f, 'shownChangeKobo'), newTotalKobo: field(f, 'shownNewTotalKobo') });
/**
 * The estimate changed since the page opened: nothing was recorded. The refusal itself carries the figures that apply
 * now, so the form shows the new price and its next Approve agrees to it, whether or not the page has been read again.
 */
const changed = (message: string, now: ShownNow | undefined): AnswerState => ({ ok: false, message: now?.kind === 'estimate' && now.termsOnly ? TERMS_CHANGED : message, reload: true, ...(now ? { now } : {}) });

const answerFrom = (f: FormData): EstimateAnswer | null => (f.get('answer') === 'approve' ? 'approve' : f.get('answer') === 'decline' ? 'decline' : null);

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
      const rv = await recordRevisionAnswer({ via: 'LINK', answer, note: noteFrom(f), token, ipAddress: addr, shown: shownRevision(f) });
      if (!rv.ok) return rv.reason === 'changed' ? changed(REVISION_PROBLEM.changed, rv.now) : { ok: false, message: REVISION_PROBLEM[rv.reason] };
      return revisionThanks(answer);
    }
    const r = await recordEstimateAnswer({ via: 'LINK', answer, note: noteFrom(f), token, ipAddress: addr, shown: shownEstimate(f) });
    if (!r.ok) return r.reason === 'changed' ? changed(LINK_PROBLEM.changed, r.now) : { ok: false, message: LINK_PROBLEM[r.reason] };
    // No refresh of the page here: it would now read the link as used and
    // replace this thank-you with "already used". A repeat gets the same thanks.
    return answerThanks({ ...r, wantsToPay: wantsToPay(f) });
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
    const r = await recordEstimateAnswer({ via: 'PORTAL', answer, note: noteFrom(f), jobCardId, customerId: me.id, ipAddress: await ip(), shown: shownEstimate(f) });
    if (!r.ok && r.reason === 'changed') { revalidatePath('/customer-portal/dashboard', 'layout'); return changed(LINK_PROBLEM.changed, r.now); }
    if (!r.ok) return { ok: false, message: r.reason === 'not-found' ? 'We could not find this job card. Refresh the page and try again.' : LINK_PROBLEM[r.reason] };
    if (!r.repeat) revalidatePath('/customer-portal/dashboard', 'layout');
    return answerThanks({ ...r, wantsToPay: wantsToPay(f) });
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
    const r = await recordRevisionAnswer({ via: 'PORTAL', answer, note: noteFrom(f), revisionId, customerId: me.id, ipAddress: await ip(), shown: shownRevision(f) });
    if (!r.ok && r.reason === 'changed') { revalidatePath('/customer-portal/dashboard', 'layout'); return changed(REVISION_PROBLEM.changed, r.now); }
    if (!r.ok) return { ok: false, message: REVISION_PROBLEM[r.reason] };
    // No page refresh here: the refreshed job card page has no extra work
    // waiting, so it would drop the form and the customer would never see
    // this answer. Every page is read afresh on the next visit.
    return revisionThanks(answer);
  } catch (err) {
    const ref = await logCustomerError('estimate.revision_answer.portal', err);
    return { ok: false, message: `We couldn’t save your answer just now. Please try again. If it keeps happening, call us and quote reference ${ref}.` };
  }
}
