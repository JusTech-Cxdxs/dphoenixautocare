'use client';

import { useState } from 'react';
import { customerCreditTermsFormAction } from '@/lib/actions/crm-form-handlers';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';
import { SubmitButton } from '@/components/SubmitButton';
import { SaveForm } from '@/components/SaveForm';

/** Common payment terms, one tap each; any other whole number of days can be typed. */
export const QUICK_TERMS_DAYS = [1, 2, 3, 7, 12, 14, 30, 31] as const;

const labelCls = 'mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]';
const field = 'w-full min-h-11 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] px-3 py-2 text-sm text-[var(--ejo-text)] focus:border-[var(--ejo-primary)] focus:outline-none';

/**
 * Payment days and credit limit for a company (fleet) customer, the MD's
 * alone: tap a common number of days or type any other, and the limit in
 * naira (needed for credit). 0 days switches credit off (the limit may then
 * be blank). Used on the customer page and the fleet page; `returnTo` says
 * which page to come back to.
 */
export function CreditTermsForm({ customerId, days, limit, returnTo }: { customerId: string; days: number | null; limit: number | null; returnTo?: 'fleet' }) {
  const [value, setValue] = useState(String(days ?? 30));
  return (
    <SaveForm action={customerCreditTermsFormAction} className="relative mt-2 space-y-3" data-testid="credit-terms-form">
      <FormPendingOverlay />
      <input type="hidden" name="customerId" value={customerId} />
      {returnTo ? <input type="hidden" name="returnTo" value={returnTo} /> : null}
      <div>
        <p className={labelCls}>Days to pay after the invoice</p>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Common payment days">
          {QUICK_TERMS_DAYS.map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setValue(String(d))}
              aria-pressed={value === String(d)}
              data-testid={`terms-chip-${d}`}
              className={`min-h-11 min-w-11 rounded-full border px-3 text-sm font-medium ${value === String(d) ? 'border-[var(--ejo-primary)] bg-[var(--ejo-primary)] text-white' : 'border-[var(--ejo-border)] text-[var(--ejo-text)] hover:border-[var(--ejo-primary)]'}`}
            >
              {d}
            </button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div>
          <label htmlFor={`paymentTermsDays-${customerId}`} className={labelCls}>Payment days (any number)</label>
          <input id={`paymentTermsDays-${customerId}`} name="paymentTermsDays" type="number" inputMode="numeric" min="0" max="365" step="1" required value={value} onChange={(e) => setValue(e.target.value)} className={field} data-testid="terms-days" />
        </div>
        <div>
          <label htmlFor={`creditLimit-${customerId}`} className={labelCls}>Credit limit (₦)</label>
          <input id={`creditLimit-${customerId}`} name="creditLimit" type="number" inputMode="decimal" min="0" step="0.01" defaultValue={limit ?? ''} required={Number(value) > 0} placeholder="Needed for credit" className={field} data-testid="terms-limit" />
        </div>
      </div>
      <p className="text-[11px] text-[var(--ejo-text-muted)]">On credit, the company’s vehicles can leave once invoiced, while its unpaid invoices stay within the limit; going over it is your own tick at the release. The invoice shows the due date. 0 days switches credit off. Every change is kept in the history below, with your name.</p>
      <SubmitButton label="Save credit terms" pendingLabel="Saving…" className="min-h-11 rounded-full bg-[var(--ejo-primary)] px-4 text-sm font-semibold text-white" />
    </SaveForm>
  );
}
