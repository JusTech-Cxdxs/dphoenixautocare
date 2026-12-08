'use client';

import { useActionState, useState } from 'react';
import { staffSetPasswordLinkAction, type StaffLinkState } from '@/lib/actions/users-admin-form-handlers';
import { SubmitButton } from '@/components/SubmitButton';
import { OneTimeLink } from '@/components/OneTimeLink';

/**
 * Users → a person's card: "Get a new set-password link" for someone with a
 * login who has not signed in yet (no email needed). The link shows once,
 * here; any earlier link stops working.
 */
export function StaffLinkButton({ userId, name, className }: { userId: string; name: string; className?: string }) {
  const [state, action] = useActionState<StaffLinkState, FormData>(staffSetPasswordLinkAction, { error: null });
  const [doneWith, setDoneWith] = useState<string | null>(null);
  const first = name.trim().split(' ')[0];
  if (state.link && state.link !== doneWith) {
    return <OneTimeLink link={state.link} hours={state.hours ?? 72} who={first ? `${first}'s` : 'their'} onDone={() => setDoneWith(state.link ?? null)} doneLabel="Done: I have copied it" />;
  }
  return (
    <form action={action} className="space-y-1" data-testid="staff-link">
      <input type="hidden" name="userId" value={userId} />
      <SubmitButton label="Get a new set-password link" ariaLabel={`Get a new set-password link for ${name}`} pendingLabel="Making the link…" className={className} />
      <p className="text-[11px] text-[var(--ejo-text-muted)]">Not signed in yet: shows a one-time link on this screen (no email needed).</p>
      {state.error ? <p role="alert" className="text-xs text-[var(--ejo-error)]">{state.error}</p> : null}
    </form>
  );
}
