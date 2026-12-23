'use client';

import { useId, useRef, useState } from 'react';
import { useHydrated } from '@/lib/hooks/use-hydrated';
import { useRouter } from 'next/navigation';
import { retirePurchase } from '@/lib/actions/purchase-requests';
import { shrinkPhoto } from '@/lib/workshop/shrink-photo';
import { cleanMoney, retireCheck } from '@/lib/purchase-requests/rules';
import { nairaText } from '@/lib/whatsapp-messages';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { input, lbl, primary } from './ui';

/**
 * Retire a purchase: what was actually spent, the change brought back and,
 * if there is one, a photo of the receipt (shrunk on the phone before it is
 * sent). A cost above the cash given goes to the MD.
 */
export function RetireForm({ requestId, cashGiven }: { requestId: string; cashGiven: number }) {
  const id = useId();
  const router = useRouter();
  const [cost, setCost] = useState('');
  const [change, setChange] = useState('');
  const [busy, setBusy] = useState(false);
  // One retirement at a time: a second tap while the first is on its way does nothing.
  const sending = useRef(false);
  const hydrated = useHydrated();
  const [error, setError] = useState<string | null>(null);
  const actual = cleanMoney(cost);
  const back = cleanMoney(change);
  const check = actual !== null ? retireCheck({ cashGiven, actualCost: actual, changeReturned: back }) : null;

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    const form = e.currentTarget;
    const f = new FormData();
    f.set('requestId', requestId);
    f.set('actualCost', cost);
    f.set('changeReturned', change);
    f.set('note', String(new FormData(form).get('note') ?? ''));
    const file = (form.elements.namedItem('photo') as HTMLInputElement | null)?.files?.[0];
    if (file) {
      try {
        const { blob, width, height } = await shrinkPhoto(file);
        f.set('photo', blob, 'receipt.jpg');
        f.set('width', String(width));
        f.set('height', String(height));
      } catch {
        sending.current = false;
        setBusy(false);
        setError('That photo could not be read. Take it again, or retire without it.');
        return;
      }
    }
    const r = await retirePurchase(f).catch(() => ({ ok: false as const, error: 'This could not be saved. Try again.' }));
    if (!r.ok) { sending.current = false; setBusy(false); setError(r.error); return; }
    router.replace(`/workshop/purchase-requests/${requestId}?status=${r.needsMd ? 'retired-excess' : 'retired'}`);
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="grid gap-3" data-testid="purchase-retire-form">
      {error ? <FormFeedbackBanner kind="error" message={error} /> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={lbl} htmlFor={`${id}-cost`}>Actually spent (₦)</label>
          <input id={`${id}-cost`} name="actualCost" inputMode="decimal" required value={cost} onChange={(e) => setCost(e.target.value)} className={input} />
        </div>
        <div>
          <label className={lbl} htmlFor={`${id}-change`}>Change brought back (₦)</label>
          <input id={`${id}-change`} name="changeReturned" inputMode="decimal" placeholder="0" value={change} onChange={(e) => setChange(e.target.value)} className={input} />
        </div>
      </div>
      {check ? (
        <p className={`text-sm ${check.ok ? 'text-[var(--ejo-text-muted)]' : 'text-[var(--ejo-error)]'}`} aria-live="polite" data-testid="purchase-retire-hint">
          {!check.ok ? check.reason
            : check.needsMd ? `It cost ${nairaText(check.excess)} more than the cash given. The MD approves the extra.`
            : check.shortChange > 0 ? `${nairaText(check.leftOver)} was left; ${nairaText(check.shortChange)} is still to come back.`
            : 'Everything is accounted for.'}
        </p>
      ) : null}
      <div>
        <label className={lbl} htmlFor={`${id}-photo`}>Photo of the receipt (optional)</label>
        <input id={`${id}-photo`} name="photo" type="file" accept="image/*" capture="environment" className="block w-full text-sm text-[var(--ejo-text)] file:mr-3 file:min-h-11 file:rounded-full file:border file:border-[var(--ejo-border)] file:bg-[var(--ejo-bg)] file:px-4 file:text-sm file:font-semibold" />
      </div>
      <div>
        <label className={lbl} htmlFor={`${id}-note`}>Note (optional)</label>
        <input id={`${id}-note`} name="note" maxLength={300} className={input} />
      </div>
      <div>
        <button type="submit" disabled={busy || !hydrated} aria-busy={busy || undefined} className={`${primary} disabled:opacity-60`} data-testid="purchase-retire-submit">{busy ? 'Saving…' : 'Retire the purchase'}</button>
      </div>
    </form>
  );
}
