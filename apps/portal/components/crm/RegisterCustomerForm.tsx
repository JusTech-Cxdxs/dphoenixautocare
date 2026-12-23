'use client';

import { useActionState } from 'react';
import { registerCustomerAction, type CustomerFormState } from '@/lib/actions/crm-form-handlers';
import { SubmitButton } from '@/components/SubmitButton';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';
import { CustomerFields } from './CustomerFields';

/** Register a customer: Individual or Fleet first; a phone is the only contact needed; what was typed stays when something is wrong. */
export function RegisterCustomerForm({ canPrivate = false }: { canPrivate?: boolean }) {
  const [state, action] = useActionState<CustomerFormState, FormData>(registerCustomerAction, { error: null, values: {} });
  return (
    <form action={action} autoComplete="off" className="relative grid gap-4 border-t border-[var(--ejo-border)] px-5 py-5 sm:grid-cols-2 lg:grid-cols-3">
      <FormPendingOverlay />
      <CustomerFields key={state.error ? JSON.stringify(state.values) : 'new'} idPrefix="reg" values={state.values} canPrivate={canPrivate} />
      {state.error ? (
        <p role="alert" className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-error)]/40 bg-[var(--ejo-error)]/[0.07] px-3 py-2 text-sm text-[var(--ejo-text)] sm:col-span-2 lg:col-span-3"><span className="font-semibold text-[var(--ejo-error)]">Not registered: </span>{state.error}</p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2 lg:col-span-3">
        <p className="text-xs text-[var(--ejo-text-muted)]">If this customer is already registered, their record opens instead — no duplicate. A new customer with an email gets a welcome email with a link to set their own password.</p>
        <SubmitButton label="Register customer" pendingLabel="Registering…" className="rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-semibold text-white shadow-sm hover:opacity-95" />
      </div>
    </form>
  );
}
