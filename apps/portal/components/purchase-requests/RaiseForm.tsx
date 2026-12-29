'use client';

import { useId, useState } from 'react';
import { SubmitButton } from '@/components/SubmitButton';
import { SaveForm } from '@/components/SaveForm';
import { raisePurchaseRequestFormAction } from '@/lib/actions/purchase-requests-form-handlers';
import { cleanAmount, expectedProfit, marginText, PURCHASE_TYPE_LABEL, type PurchaseType } from '@/lib/purchase-requests/rules';
import { nairaText } from '@/lib/whatsapp-messages';
import { input, lbl, primary } from './ui';

/**
 * Raise a Purchase Request on one estimate line: a part bought outside or an
 * outside job, and the cash needed. The line's (locked) selling price shows;
 * for the MD alone the expected profit (the selling price less the cash)
 * shows as the amount is typed. Before the customer's go-ahead (row 19) a
 * one-line warning shows, with an optional reason: pressing Raise is the one tap.
 */
export function RaiseForm({ jobCardId, lineItemId, defaultType, sellingPrice, showProfit, beforeGoAhead }: { jobCardId: string; lineItemId: string; defaultType: PurchaseType; sellingPrice: number | null; showProfit: boolean; beforeGoAhead: boolean }) {
  const id = useId();
  const [amount, setAmount] = useState('');
  const value = cleanAmount(amount);
  // Profit and margin are the MD's alone (the page passes showProfit only to them).
  const p = showProfit && value !== null && sellingPrice !== null ? expectedProfit({ sellingPrice, amount: value }) : null;
  return (
    <SaveForm action={raisePurchaseRequestFormAction} className="mt-3 grid gap-3" data-testid="purchase-raise-form">
      <input type="hidden" name="jobCardId" value={jobCardId} />
      <input type="hidden" name="lineItemId" value={lineItemId} />
      <fieldset>
        <legend className={lbl}>What is being bought</legend>
        <div className="flex flex-wrap gap-2">
          {(['PART', 'OUTSIDE_JOB'] as const).map((t) => (
            <label key={t} className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-[var(--ejo-border)] px-4 text-sm text-[var(--ejo-text)] has-[:checked]:border-[var(--ejo-primary)] has-[:checked]:bg-[var(--ejo-primary)]/10">
              <input type="radio" name="purchaseType" value={t} defaultChecked={t === defaultType} className="h-4 w-4" /> {PURCHASE_TYPE_LABEL[t]}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={lbl} htmlFor={`${id}-amount`}>Cash needed (₦)</label>
          <input id={`${id}-amount`} name="amount" inputMode="decimal" required placeholder="e.g. 25000" value={amount} onChange={(e) => setAmount(e.target.value)} className={input} />
        </div>
        <div>
          <label className={lbl} htmlFor={`${id}-note`}>Where from, or a note (optional)</label>
          <input id={`${id}-note`} name="note" maxLength={200} placeholder="e.g. Ladipo market" className={input} />
        </div>
      </div>
      {sellingPrice !== null ? (
        <p className="text-sm text-[var(--ejo-text-muted)]" data-testid="purchase-expected-profit" aria-live="polite">
          Selling price {nairaText(sellingPrice)}
          {p ? <> · expected profit <span className={`font-semibold tabular-nums ${p.profit < 0 ? 'text-[var(--ejo-error)]' : 'text-[var(--ejo-success)]'}`}>{nairaText(p.profit)}</span> ({marginText(p.margin)})</> : null}
        </p>
      ) : null}
      {beforeGoAhead ? (
        <div data-testid="purchase-before-go-ahead">
          <p className="text-sm text-[var(--ejo-text)]">The customer has not given the go-ahead yet. Raising it now is recorded; the MD still approves the cash.</p>
          <label className={`${lbl} mt-2`} htmlFor={`${id}-reason`}>Why now? (optional)</label>
          <input id={`${id}-reason`} name="overrideReason" maxLength={300} placeholder="e.g. Part is scarce; customer agreed on the phone" className={input} />
        </div>
      ) : null}
      <div><SubmitButton label="Raise the Purchase Request" pendingLabel="Raising…" className={primary} /></div>
    </SaveForm>
  );
}
