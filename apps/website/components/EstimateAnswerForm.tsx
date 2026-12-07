'use client';

import { useActionState, useState } from 'react';
import { answerByLink, answerInPortal, answerRevisionInPortal, type AnswerState } from '@/lib/estimate-approval';
import { naira } from '@/lib/customer-portal/format';

const btn = 'inline-flex min-h-12 items-center justify-center rounded-xl px-5 text-sm font-semibold transition disabled:opacity-60';

/**
 * Approve or decline an estimate: on the secure link's page (`token`) or on
 * the customer's own Job Card page (`jobCardId`). Nothing happens until a
 * button is pressed; declining asks for an optional note.
 */
export function EstimateAnswerForm({ token, jobCardId, revisionId, declined, answered = false, className = '', approveLabel = 'Approve the estimate', declineLabel = 'Decline the estimate', mayPay = false }: { token?: string; jobCardId?: string; revisionId?: string; declined?: boolean; /** Already approved: nothing to show unless the answer was just given here. */ answered?: boolean; className?: string; approveLabel?: string; declineLabel?: string; /** Show "Approve and pay" (individual customers; never fleet customers, who approve without paying). */ mayPay?: boolean }) {
  const [state, action, pending] = useActionState<AnswerState, FormData>(token ? answerByLink : revisionId ? answerRevisionInPortal : answerInPortal, null);
  const [declining, setDeclining] = useState(false);
  if (state?.ok) {
    return (
      <div className={`space-y-3 ${className}`}>
        <p role="status" className="rounded-xl bg-[var(--ejo-primary)]/10 px-4 py-3 text-sm font-medium text-[var(--ejo-primary-dark,var(--ejo-primary))]" data-testid="estimate-answer-done">{state.message}</p>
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
  if (answered && !state) return null;
  const hidden = token ? <input type="hidden" name="token" value={token} /> : revisionId ? <input type="hidden" name="revisionId" value={revisionId} /> : <input type="hidden" name="jobCardId" value={jobCardId} />;
  return (
    <div className={`space-y-4 ${className}`} data-testid="estimate-answer">
      {state && !state.ok ? <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{state.message}</p> : null}
      {declined ? <p className="text-sm text-[var(--ejo-text-muted,#475569)]">You told us you do not want this work. Changed your mind? You can still approve it below.</p> : null}
      {!declining ? (
        <div className={`grid gap-3 ${mayPay && !revisionId ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
          <form action={action}>
            {hidden}<input type="hidden" name="answer" value="approve" />
            <button type="submit" disabled={pending} className={`${btn} w-full bg-[var(--ejo-primary)] text-white hover:brightness-110`}>{approveLabel}</button>
          </form>
          {mayPay && !revisionId ? (
            <form action={action}>
              {hidden}<input type="hidden" name="answer" value="approve" /><input type="hidden" name="pay" value="1" />
              <button type="submit" disabled={pending} className={`${btn} w-full border-2 border-[var(--ejo-primary)] bg-white text-[var(--ejo-primary-dark,var(--ejo-primary))] hover:bg-[var(--ejo-primary)]/5`} data-testid="estimate-approve-pay">Approve and pay</button>
            </form>
          ) : null}
          {!declined ? (
            <button type="button" disabled={pending} onClick={() => setDeclining(true)} className={`${btn} w-full border border-slate-300 bg-white text-slate-900 hover:border-slate-400`}>Decline</button>
          ) : null}
        </div>
      ) : (
        <form action={action} className="space-y-3">
          {hidden}<input type="hidden" name="answer" value="decline" />
          <label className="block text-sm text-slate-700">Would you like to tell us why? (optional)
            <textarea name="note" rows={3} maxLength={500} className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm" />
          </label>
          <div className="flex flex-wrap gap-3">
            <button type="submit" disabled={pending} className={`${btn} border border-slate-300 bg-white text-slate-900 hover:border-slate-400`}>{declineLabel}</button>
            <button type="button" disabled={pending} onClick={() => setDeclining(false)} className="text-sm font-semibold text-[var(--ejo-primary)] underline">Go back</button>
          </div>
        </form>
      )}
    </div>
  );
}
