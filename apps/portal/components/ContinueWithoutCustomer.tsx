'use client';

import { useState } from 'react';
import { continueWithoutCustomerFormAction } from '@/lib/actions/customer-approval-form-handlers';
import { SaveForm } from '@/components/SaveForm';
import { SubmitButton } from '@/components/SubmitButton';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';

/**
 * Stage 5 (the owner's decision): one tap past the customer's answer, for the MD and the Front Desk (and any role
 * the MD switches on). Two choices; the note is optional. Saving shows at once and a second tap waits for the first.
 */
export function ContinueWithoutCustomer({
  jobCardId, agreedTotal, shownTotalKobo, shownTermsVersion,
}: {
  jobCardId: string;
  /** The approved estimate's total as shown (₦…), or null: no approved estimate for the customer to agree to yet. */
  agreedTotal: string | null;
  shownTotalKobo: string;
  shownTermsVersion: string;
}) {
  const [choice, setChoice] = useState<'CUSTOMER_AGREED' | 'MD_INSTRUCTION'>(agreedTotal ? 'CUSTOMER_AGREED' : 'MD_INSTRUCTION');
  const option = 'flex min-h-11 cursor-pointer items-start gap-2 rounded-[var(--ejo-radius-md)] border px-3 py-2 text-sm text-[var(--ejo-text)]';
  return (
    <section id="continue-without-customer" className="scroll-mt-24 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4" aria-labelledby="continue-title" data-testid="continue-without-customer">
      <h2 id="continue-title" className="text-sm font-semibold text-[var(--ejo-text)]">Continue without the customer</h2>
      <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">Start the work now instead of waiting for the customer&apos;s answer. Your name, the time and your choice are kept in the job&apos;s history.</p>
      <SaveForm action={continueWithoutCustomerFormAction} className="mt-3 space-y-2">
        <FormPendingOverlay />
        <input type="hidden" name="jobCardId" value={jobCardId} />
        <input type="hidden" name="shownTotalKobo" value={shownTotalKobo} />
        <input type="hidden" name="shownTermsVersion" value={shownTermsVersion} />
        <fieldset className="space-y-2">
          <legend className="sr-only">How the job continues</legend>
            <label className={`${option} ${choice === 'CUSTOMER_AGREED' ? 'border-[var(--ejo-primary)] bg-[var(--ejo-primary)]/5' : 'border-[var(--ejo-border)]'} ${agreedTotal ? '' : 'cursor-not-allowed opacity-60'}`}>
              <input type="radio" name="choice" value="CUSTOMER_AGREED" className="mt-1 h-4 w-4" checked={choice === 'CUSTOMER_AGREED'} disabled={!agreedTotal} onChange={() => setChoice('CUSTOMER_AGREED')} />
              <span>
                <span className="block font-medium">Customer agreed by phone or in person</span>
                <span className="block text-xs text-[var(--ejo-text-muted)]">
                  {agreedTotal ? `They agreed to ${agreedTotal}. It is never charged above this without a new approval.` : 'Approve the estimate first: there is no total for the customer to agree to yet.'}
                </span>
              </span>
            </label>
          <label className={`${option} ${choice === 'MD_INSTRUCTION' ? 'border-[var(--ejo-primary)] bg-[var(--ejo-primary)]/5' : 'border-[var(--ejo-border)]'}`}>
            <input type="radio" name="choice" value="MD_INSTRUCTION" className="mt-1 h-4 w-4" checked={choice === 'MD_INSTRUCTION'} onChange={() => setChoice('MD_INSTRUCTION')} />
            <span>
              <span className="block font-medium">MD&apos;s instruction</span>
              <span className="block text-xs text-[var(--ejo-text-muted)]">Not a customer approval. The invoice is prepared from the work actually done, before it is issued.</span>
            </span>
          </label>
        </fieldset>
        <label htmlFor="continue-note" className="block text-xs font-medium text-[var(--ejo-text-muted)]">Note (optional)</label>
        <input id="continue-note" name="note" maxLength={500} placeholder="e.g. who you spoke with, or what the MD said"
          className="min-h-11 w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]" />
        <SubmitButton label="Continue the job" pendingLabel="Saving…" className="min-h-11 w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90 sm:w-auto" />
      </SaveForm>
    </section>
  );
}
