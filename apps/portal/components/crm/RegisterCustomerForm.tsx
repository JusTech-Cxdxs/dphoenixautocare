'use client';

import { useActionState } from 'react';
import { registerCustomerAction, type CustomerFormState } from '@/lib/actions/crm-form-handlers';
import { SubmitButton } from '@/components/SubmitButton';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';
import { CustomerFields } from './CustomerFields';
import { OneTapWarning } from '@/components/OneTapWarning';

/** Register a customer: Individual or Fleet first; only the name is compulsory; what was typed stays when something is wrong. */
export function RegisterCustomerForm({ canPrivate = false, layout = 'grid', idPrefix = 'reg', label = 'Register customer' }: { canPrivate?: boolean; layout?: 'grid' | 'stack'; idPrefix?: string; label?: string }) {
  const [state, action] = useActionState<CustomerFormState, FormData>(registerCustomerAction, { error: null, values: {} });
  const kept = state.error || state.warning;
  return (
    <form action={action} autoComplete="off" className={layout === 'stack' ? 'relative mt-4 grid gap-3' : 'relative grid gap-4 border-t border-[var(--ejo-border)] px-5 py-5 sm:grid-cols-2 lg:grid-cols-3'}>
      <FormPendingOverlay />
      <CustomerFields key={kept ? JSON.stringify(state.values) : 'new'} idPrefix={idPrefix} values={state.values} canPrivate={canPrivate} layout={layout} />
      {state.warning ? <OneTapWarning warning={state.warning} confirmed={state.confirmed} /> : null}
      {state.error ? (
        <p role="alert" className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-error)]/40 bg-[var(--ejo-error)]/[0.07] px-3 py-2 text-sm text-[var(--ejo-text)] sm:col-span-2 lg:col-span-3"><span className="font-semibold text-[var(--ejo-error)]">Not registered: </span>{state.error}</p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2 lg:col-span-3">
        <p className="text-xs text-[var(--ejo-text-muted)]">If this customer is already registered, their record opens instead — no duplicate. A new customer with an email gets a welcome email with a link to set their own password.</p>
        <SubmitButton label={label} pendingLabel="Registering…" className="rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-semibold text-white shadow-sm hover:opacity-95" />
      </div>
    </form>
  );
}
