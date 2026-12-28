'use client';

import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { answerByLink, answerInPortal, answerRevisionInPortal, type AnswerState } from '@/lib/estimate-approval';
import { naira } from '@/lib/customer-portal/format';
import { TAKING_LONG, useSave, type NoAnswer } from '@/components/useSave';
import { useHydrated } from '@/lib/hooks/use-hydrated';
import { TermsBlock } from '@/components/customer/TermsBlock';
import type { DocumentTerms } from '@ejo/utils/document-terms';

/** The request did not reach us: nothing was recorded, so the buttons stay. */
const notSent = (why: NoAnswer): AnswerState => ({ ok: false, message: why === 'late' ? TAKING_LONG : 'We couldn’t send your answer just now. Please check your connection and try again.' });

/**
 * Was the answer recorded? Asked when the server's own answer has not come
 * back within the time limit: a plain request (app/api/estimate-answer),
 * outside the page's router, so the customer sees the real result.
 */
async function answerOnRecord(fd: FormData): Promise<AnswerState | null> {
  const field = (k: string) => { const v = fd.get(k); return typeof v === 'string' && v ? v : undefined; };
  const res = await fetch('/api/estimate-answer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify({ token: field('token'), jobCardId: field('jobCardId'), revisionId: field('revisionId'), answer: field('answer'), pay: fd.get('pay') === '1' }),
  });
  if (!res.ok) return null;
  const json = (await res.json()) as { state?: AnswerState };
  return json.state ?? null;
}
const CHECK = { check: answerOnRecord };

const btn = 'inline-flex min-h-12 items-center justify-center rounded-xl px-5 text-sm font-semibold transition disabled:opacity-60';

/**
 * Approve or decline an estimate: on the secure link's page (`token`) or on
 * the customer's own Job Card page (`jobCardId`). Nothing happens until a
 * button is pressed; declining asks for an optional note.
 *
 * The answer shows the moment the server records it (useSave), not when the
 * page has been redrawn as well; one press at a time, and the server answers
 * a repeat with the same thanks without recording anything again. With no
 * answer in time, it asks whether the answer was recorded and shows that.
 *
 * `note` is the page's own words above the buttons (or, once approved, its
 * thanks). It shows only until this form has an answer of its own, so the
 * customer reads one message, never two, and the answer stays when the
 * page refreshes around it.
 */
export function EstimateAnswerForm({ token, jobCardId, revisionId, declined, answered = false, className = '', approveLabel = 'Approve the estimate', declineLabel = 'Decline the estimate', mayPay = false, note, terms, shown }: { token?: string; jobCardId?: string; revisionId?: string; declined?: boolean; /** Already approved: nothing to show unless the answer was just given here. */ answered?: boolean; className?: string; approveLabel?: string; declineLabel?: string; /** Show "Approve and pay" (individual customers; never fleet customers, who approve without paying). */ mayPay?: boolean; /** The page's own words, shown until this form has an answer of its own. */ note?: ReactNode;
  /** Phase 3: "By approving you agree to our Terms and Conditions", with the Terms (the estimate's version) above the buttons. */ terms?: DocumentTerms | null;
  /** Stage 5: the figures this page shows, sent back with Approve so the server counts the approval only for them
   * (whole kobo as digits): the estimate's total and Terms version, or a revision's change and new total. */
  shown?: { totalKobo: string; termsVersion: string } | { changeKobo: string; newTotalKobo: string } }) {
  const hydrated = useHydrated();
  const { state, onSubmit, pending, fallback } = useSave<AnswerState>(token ? answerByLink : revisionId ? answerRevisionInPortal : answerInPortal, null, notSent, CHECK);
  const [declining, setDeclining] = useState(false);
  const router = useRouter();
  // The estimate changed since the page opened: nothing was recorded, and the message stays above the buttons.
  const reload = Boolean(state && !state.ok && state.reload);
  // The refusal carries the figures that apply now (read under the Job Card's lock): the form shows them and its next
  // Approve agrees to them, whether or not the page around it has been read again yet. Nothing depends on a refresh.
  const now = state && !state.ok && state.reload ? state.now : undefined;
  const fields = now?.fields ?? shown;
  // The rest of the page (its lines and totals) is read again as well. A refresh can be overtaken by another update of
  // the page (the notification bell's), so it is asked again a few times, until the page as drawn shows the figures the
  // refusal returned (the props compared here are the committed ones: an effect runs after the page is drawn).
  const shownKey = JSON.stringify(shown ?? null);
  const nowKey = now ? JSON.stringify(now.fields) : null;
  useEffect(() => {
    if (!reload || shownKey === nowKey) return;
    router.refresh();
    if (!nowKey) return;
    let tries = 0;
    const again = setInterval(() => { if (++tries > 5) clearInterval(again); else router.refresh(); }, 1500);
    return () => clearInterval(again);
  }, [reload, state, router, shownKey, nowKey]);
  if (state?.ok) {
    return (
      <div className={`space-y-3 ${note === undefined ? className : ''}`}>
        <p role="status" className="rounded-xl border border-slate-300 bg-slate-100 px-4 py-3 text-sm font-semibold text-slate-950" data-testid="estimate-answer-done">{state.message}</p>
        {state.pay ? (
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-800" data-testid="estimate-pay-details">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">How to pay</p>
            <p className="mt-1 text-base font-bold text-slate-900">{state.pay.isDeposit ? 'Deposit' : 'Amount'}: {naira(state.pay.amount)}</p>
            <dl className="mt-2 space-y-0.5">
              <div><dt className="inline text-slate-500">Bank: </dt><dd className="inline font-medium">{state.pay.bankName}</dd></div>
              <div><dt className="inline text-slate-500">Account name: </dt><dd className="inline font-medium">{state.pay.accountName}</dd></div>
              <div><dt className="inline text-slate-500">Account number: </dt><dd className="inline font-medium tabular-nums">{state.pay.accountNumber}</dd></div>
              <div><dt className="inline text-slate-500">Payment reference: </dt><dd className="inline font-medium">{state.pay.reference}</dd></div>
            </dl>
            <p className="mt-2 text-xs text-slate-500">Please use the reference so we can match your payment. We confirm it when it reaches us and send you a receipt.</p>
          </div>
        ) : null}
      </div>
    );
  }
  if (answered && !state) return note ? <>{note}</> : null;
  // A new key whenever the figures change, so the form always carries what it now shows.
  const shownFields = fields
    ? 'totalKobo' in fields
      ? <Fragment key={JSON.stringify(fields)}><input type="hidden" name="shownTotalKobo" value={fields.totalKobo} /><input type="hidden" name="shownTermsVersion" value={fields.termsVersion} /></Fragment>
      : <Fragment key={JSON.stringify(fields)}><input type="hidden" name="shownChangeKobo" value={fields.changeKobo} /><input type="hidden" name="shownNewTotalKobo" value={fields.newTotalKobo} /></Fragment>
    : null;
  const hidden = token ? <input type="hidden" name="token" value={token} /> : revisionId ? <input type="hidden" name="revisionId" value={revisionId} /> : <input type="hidden" name="jobCardId" value={jobCardId} />;
  return (
    <>
      {note}
      <div className={`space-y-4 ${className}`} data-testid="estimate-answer">
        {state && !state.ok ? (
          <div role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
            <p data-testid={state.reload ? 'estimate-changed' : undefined}>{state.message}</p>
            {/* Stage 5: the figures that apply now, the ones Approve agrees to. */}
            {now ? (
              <p className="mt-1 font-semibold text-red-800" data-testid="estimate-changed-now">
                {now.kind === 'estimate'
                  ? <>{now.termsOnly ? 'Your total is unchanged' : 'Your new total'}: <span className="tabular-nums">{naira(now.total)}</span></>
                  : <>Change to your total: <span className="tabular-nums">{now.change < 0 ? '−' : '+'}{naira(Math.abs(now.change))}</span>. Your new total: <span className="tabular-nums">{naira(now.newTotal)}</span></>}
              </p>
            ) : null}
          </div>
        ) : null}
        {terms ? <TermsBlock terms={terms} agreeLine /> : null}
        {declined ? <p className="text-sm text-[var(--ejo-text-muted,#475569)]">You told us you do not want this work. Changed your mind? You can still approve it below.</p> : null}
        {!declining ? (
          <div className={`grid gap-3 ${mayPay && !revisionId ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
            <form action={fallback} onSubmit={onSubmit}>
              {hidden}{shownFields}<input type="hidden" name="answer" value="approve" />
              <button type="submit" disabled={pending || !hydrated} className={`${btn} w-full bg-[var(--ejo-primary)] text-white hover:brightness-110`}>{approveLabel}</button>
            </form>
            {mayPay && !revisionId ? (
              <form action={fallback} onSubmit={onSubmit}>
                {hidden}{shownFields}<input type="hidden" name="answer" value="approve" /><input type="hidden" name="pay" value="1" />
                <button type="submit" disabled={pending || !hydrated} className={`${btn} w-full border-2 border-[var(--ejo-primary)] bg-white text-[var(--ejo-primary-dark,var(--ejo-primary))] hover:bg-[var(--ejo-primary)]/5`} data-testid="estimate-approve-pay">Approve and pay</button>
              </form>
            ) : null}
            {!declined ? (
              <button type="button" disabled={pending} onClick={() => setDeclining(true)} className={`${btn} w-full border border-slate-300 bg-white text-slate-900 hover:border-slate-400`}>Decline</button>
            ) : null}
          </div>
        ) : (
          <form action={fallback} onSubmit={onSubmit} className="space-y-3">
            {hidden}<input type="hidden" name="answer" value="decline" />
            <label className="block text-sm text-slate-700">Would you like to tell us why? (optional)
              <textarea name="note" rows={3} maxLength={500} className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm" />
            </label>
            <div className="flex flex-wrap gap-3">
              <button type="submit" disabled={pending || !hydrated} className={`${btn} border border-slate-300 bg-white text-slate-900 hover:border-slate-400`}>{declineLabel}</button>
              <button type="button" disabled={pending} onClick={() => setDeclining(false)} className="text-sm font-semibold text-[var(--ejo-primary)] underline">Go back</button>
            </div>
          </form>
        )}
      </div>
    </>
  );
}
