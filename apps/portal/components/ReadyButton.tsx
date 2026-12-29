'use client';

import type { ButtonHTMLAttributes } from 'react';
import { useFormStatus } from 'react-dom';
import { useHydrated } from '@/lib/hooks/use-hydrated';

/**
 * A plain submit button for server pages (a server-action form with no
 * SubmitButton): greyed out until the page is ready, so a tap before
 * hydration is never silently lost, and greyed out again while its form is
 * saving, so a second tap never sends it twice. pendingLabel is read out
 * (and shown, for a button with words) while it saves.
 */
export function ReadyButton({ pendingLabel = 'Saving…', children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { pendingLabel?: string }) {
  const ready = useHydrated();
  const { pending } = useFormStatus();
  const words = typeof children === 'string' && children.length > 2;
  return (
    <button {...props} disabled={Boolean(props.disabled) || !ready || pending} aria-busy={pending || undefined} {...(pending ? { 'aria-label': pendingLabel } : {})}>
      {pending && words ? pendingLabel : children}
    </button>
  );
}
