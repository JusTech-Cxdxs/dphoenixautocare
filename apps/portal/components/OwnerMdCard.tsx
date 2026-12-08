'use client';

import { useActionState, useState } from 'react';
import { useRouter } from 'next/navigation';
import { appointOwnerAction, newOwnerLinkAction, type OwnerLinkState } from '@/lib/actions/first-owner';
import { SubmitButton } from '@/components/SubmitButton';
import { OneTimeLink } from '@/components/OneTimeLink';

const field = 'min-h-11 w-full min-w-0 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
const lbl = 'mb-1 block text-sm font-medium text-[var(--ejo-text)]';
const req = <span className="text-[var(--ejo-error)]" aria-hidden="true"> *</span>;

/**
 * The platform account appoints the organisation's Owner / MD. On success the
 * form gives way to the one-time link (shown once); "Done" reloads the card,
 * which then shows who holds the role.
 *
 * The card renders this at the same place whether or not an Owner / MD exists
 * (`open` says whether one may be appointed now), so a refresh of the page
 * after the appointment (the live updates) keeps the link on screen instead
 * of swapping the form out and losing the link with it.
 */
export function AppointOwnerForm({ organisationName, open }: { organisationName: string; open: boolean }) {
  const [state, action] = useActionState<OwnerLinkState, FormData>(appointOwnerAction, { error: null });
  const router = useRouter();
  const val = (k: string) => state.values?.[k] ?? '';
  if (state.link) {
    return (
      <div className="space-y-3" data-testid="owner-appointed">
        <p className="text-sm text-[var(--ejo-text)]"><span className="font-semibold">{state.name}</span> is now the Owner / MD of {organisationName}{state.email ? ` (signs in with ${state.email})` : ''}.</p>
        <OneTimeLink link={state.link} hours={state.hours ?? 72} who="the MD's" onDone={() => router.refresh()} doneLabel="Done: I have copied it" />
      </div>
    );
  }
  if (!open) return null;
  return (
    <>
    <p className="mt-1 mb-4 text-sm text-[var(--ejo-text-muted)]" data-testid="no-owner-yet">Nobody holds the Owner / MD role yet, so nobody can add people. Appoint the Owner / MD here; from then on people are managed by the MD.</p>
    <form action={action} autoComplete="off" className="grid gap-4 sm:grid-cols-2" data-testid="appoint-owner">
      <div className="sm:col-span-2"><label className={lbl} htmlFor="owner-name">Full name{req}</label><input id="owner-name" name="fullName" required minLength={2} maxLength={120} defaultValue={val('fullName')} key={`n-${val('fullName')}`} placeholder="First and last name" className={field} /></div>
      <div><label className={lbl} htmlFor="owner-email">Email{req}</label><input id="owner-email" name="email" type="email" required maxLength={200} defaultValue={val('email')} key={`e-${val('email')}`} placeholder="The email they will sign in with" className={field} /></div>
      <div><label className={lbl} htmlFor="owner-phone">Phone{req}</label><input id="owner-phone" name="phone" type="tel" required maxLength={20} defaultValue={val('phone')} key={`p-${val('phone')}`} placeholder="e.g. 0803 123 4567" className={field} /></div>
      {state.error ? <p role="alert" className="text-sm font-medium text-[var(--ejo-error)] sm:col-span-2">{state.error}</p> : null}
      <div className="sm:col-span-2">
        <SubmitButton label="Appoint the Owner / MD" pendingLabel="Appointing…" className="min-h-11 w-full rounded-full bg-[var(--ejo-primary)] px-5 text-sm font-semibold text-white sm:w-auto" />
        <p className="mt-2 text-xs text-[var(--ejo-text-muted)]">No email is sent. You get a one-time link to give them; they choose their own password. You never see it.</p>
      </div>
    </form>
    </>
  );
}

/** "Get a new set-password link" for an Owner / MD appointed here who has not signed in yet. */
export function NewOwnerLinkButton({ userId, name }: { userId: string; name: string }) {
  const [state, action] = useActionState<OwnerLinkState, FormData>(newOwnerLinkAction, { error: null });
  // Once put away it is gone from the screen; a new click makes a new link (the earlier one stops working).
  const [doneWith, setDoneWith] = useState<string | null>(null);
  if (state.link && state.link !== doneWith) return <OneTimeLink link={state.link} hours={state.hours ?? 72} who="the MD's" onDone={() => setDoneWith(state.link ?? null)} doneLabel="Done: I have copied it" />;
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="userId" value={userId} />
      <SubmitButton label="Get a new set-password link" ariaLabel={`Get a new set-password link for ${name}`} pendingLabel="Making the link…" className="min-h-11 rounded-full border border-[var(--ejo-border)] px-4 text-sm font-medium text-[var(--ejo-text)]" />
      {state.error ? <p role="alert" className="text-sm text-[var(--ejo-error)]">{state.error}</p> : null}
    </form>
  );
}
