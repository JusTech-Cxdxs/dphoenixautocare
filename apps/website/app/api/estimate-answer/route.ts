import { NextResponse } from 'next/server';
import { currentCustomer } from '@/lib/customer-portal/session';
import { answerOnRecord } from '@/lib/estimate-approval-core';
import { isRevisionToken, revisionAnswerOnRecord } from '@/lib/estimate-revision-core';
import { answerThanks, revisionThanks, type AnswerState } from '@/lib/estimate-answer-words';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'private, no-store, max-age=0' };
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Was this answer recorded? Asked by the estimate's answer form
 * (components/EstimateAnswerForm) when the server's own answer did not come
 * back in time, so the customer sees the real result instead of waiting.
 * A plain request (not a server action), so it never queues behind the
 * page's own refresh. Reads only; changes nothing. By the link's token (the
 * unguessable link is the permission, as on its page), or the signed-in
 * customer's own job card or extra work. Answers { state } with the same
 * thanks as the form, or { state: null } when that answer is not on record.
 */
export async function POST(req: Request) {
  let body: { token?: unknown; jobCardId?: unknown; revisionId?: unknown; answer?: unknown; pay?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ state: null }, { status: 400, headers: NO_STORE }); }
  const answer = body.answer === 'approve' ? 'approve' : body.answer === 'decline' ? 'decline' : null;
  const token = typeof body.token === 'string' && body.token.length <= 200 ? body.token : undefined;
  const jobCardId = typeof body.jobCardId === 'string' && ID.test(body.jobCardId) ? body.jobCardId : undefined;
  const revisionId = typeof body.revisionId === 'string' && ID.test(body.revisionId) ? body.revisionId : undefined;
  if (!answer || (!token && !jobCardId && !revisionId)) return NextResponse.json({ state: null }, { status: 400, headers: NO_STORE });
  try {
    const me = token ? null : await currentCustomer();
    if (!token && !me) return NextResponse.json({ state: null }, { status: 401, headers: NO_STORE });
    let state: AnswerState = null;
    // Extra work found (a revision) is answered on its own; never the estimate's earlier answer.
    if (revisionId || (token && (await isRevisionToken(token)))) {
      if (await revisionAnswerOnRecord({ answer, token, revisionId, customerId: me?.id })) state = revisionThanks(answer);
    } else {
      const r = await answerOnRecord({ answer, token, jobCardId, customerId: me?.id });
      if (r) state = answerThanks({ ...r, wantsToPay: body.pay === true });
    }
    return NextResponse.json({ state }, { headers: NO_STORE });
  } catch {
    return NextResponse.json({ state: null }, { status: 503, headers: NO_STORE });
  }
}
