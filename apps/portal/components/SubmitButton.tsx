'use client';

import { useContext } from 'react';
import { useFormStatus } from 'react-dom';
import { useHydrated } from '@/lib/hooks/use-hydrated';
import { EjoSpinner } from './EjoSpinner';
import { SavingContext } from './useSave';

/**
 * Submit button for server-action forms. Disabled while pending (prevents
 * double submission) and shows a spinner with the pending label. Disabled
 * too until the page has hydrated: a tap before that would be lost silently.
 * useFormStatus() only works inside the form, hence a client component.
 */
export function SubmitButton({
  label,
  pendingLabel,
  className,
  ariaLabel,
  name,
  value,
  formAction,
  testId,
}: {
  label: string;
  pendingLabel: string;
  className?: string;
  /** For icon-like labels ("×"): what the button does, for screen readers. */
  ariaLabel?: string;
  /** A second submit on the same form ("Save and publish"): the field it sets. */
  name?: string;
  value?: string;
  /** A second submit on the same form that runs a different server action (the reliable way). */
  formAction?: (f: FormData) => void | Promise<void>;
  /** For the browser tests: the button's data-testid. */
  testId?: string;
}) {
  // Inside a SaveForm (or a useSave form): its own "on its way", which ends when the server answers.
  const saving = useContext(SavingContext);
  const status = useFormStatus();
  const pending = saving ?? status.pending;
  const ready = useHydrated();
  return (
    <button
      type="submit"
      disabled={pending || !ready}
      aria-label={ariaLabel}
      aria-busy={pending || undefined}
      name={name}
      value={value}
      formAction={formAction}
      data-testid={testId}
      className={`${className ?? ''} inline-flex items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-70`}
    >
      {pending ? <EjoSpinner size={16} /> : null}
      {pending ? pendingLabel : label}
    </button>
  );
}
