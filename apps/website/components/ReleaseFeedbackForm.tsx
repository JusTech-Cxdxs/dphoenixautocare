'use client';

import { useState } from 'react';
import { TAKING_LONG, useSave, type NoAnswer } from '@/components/useSave';
import { sendReleaseFeedback, type FeedbackState } from '@/lib/release-feedback';
import { useHydrated } from '@/lib/hooks/use-hydrated';

const notSent = (why: NoAnswer): FeedbackState => ({ ok: false, message: why === 'late' ? TAKING_LONG : 'We couldn’t send your feedback just now. Please check your connection and try again.' });

const LABELS = ['', 'Very poor', 'Poor', 'Okay', 'Good', 'Excellent'];

/** 1 to 5 stars and an optional comment. Nothing is saved until Send is pressed. */
export function ReleaseFeedbackForm({ token, rated, comment }: { token: string; rated: number | null; comment: string | null }) {
  const hydrated = useHydrated();
  const { state, onSubmit, pending, fallback } = useSave<FeedbackState>(sendReleaseFeedback, null, notSent);
  const [score, setScore] = useState<number>(rated ?? 0);
  return (
    <form action={fallback} onSubmit={onSubmit} className="space-y-5" data-testid="feedback-form">
      {state ? <p role={state.ok ? 'status' : 'alert'} data-testid="feedback-result" className={`rounded-xl px-4 py-3 text-sm font-medium ${state.ok ? 'bg-[var(--ejo-primary)]/10 text-[var(--ejo-primary-dark)]' : 'bg-red-50 text-red-700'}`}>{state.message}</p> : null}
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="rating" value={score || ''} />
      <fieldset>
        <legend className="mb-2 text-sm font-semibold text-slate-900">How did we do?</legend>
        <div className="grid grid-cols-5 gap-2" role="radiogroup" aria-label="Your rating, 1 to 5 stars">
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} type="button" role="radio" aria-checked={score === n} aria-label={`${n} star${n === 1 ? '' : 's'}: ${LABELS[n]}`} onClick={() => setScore(n)} data-testid={`feedback-star-${n}`}
              className={`flex min-h-16 flex-col items-center justify-center rounded-xl border text-xs ${score >= n ? 'border-[var(--ejo-primary)] bg-[var(--ejo-primary)]/10 font-semibold text-[var(--ejo-primary-dark)]' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'}`}>
              <span className="text-2xl leading-none" aria-hidden="true">{score >= n ? '★' : '☆'}</span>
              <span className="mt-1">{LABELS[n]}</span>
            </button>
          ))}
        </div>
      </fieldset>
      <label className="block text-sm text-slate-700">Anything you would like to tell us? (optional)
        <textarea name="comment" rows={3} maxLength={1000} defaultValue={comment ?? ''} className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm" />
      </label>
      <button type="submit" disabled={(pending || !score) || !hydrated} className="inline-flex min-h-12 items-center justify-center rounded-xl bg-[var(--ejo-primary)] px-5 text-sm font-semibold text-white transition hover:brightness-110 disabled:opacity-50">
        {pending ? 'Sending…' : rated ? 'Update my feedback' : 'Send my feedback'}
      </button>
    </form>
  );
}
