'use client';

import { NOT_SENT, TAKING_LONG, useSave, type NoAnswer } from '@/components/useSave';
import { tickCheckInBox, type ActionState } from '@/lib/customer-portal/actions';
import { useHydrated } from '@/lib/hooks/use-hydrated';
import type { CustomerTick } from '@/lib/customer-portal/ticks';

const fmt = (d: Date) => new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' });
const initial: ActionState = { ok: false };
const notSent = (why: NoAnswer): ActionState => ({ ok: false, error: why === 'late' ? TAKING_LONG : NOT_SENT, at: Date.now() });

/** One box: ticked (when, and by whom in plain words), or a button to tick it. */
function Box({ jobCardId, box }: { jobCardId: string; box: CustomerTick }) {
  const { state, onSubmit, pending, fallback } = useSave(tickCheckInBox, initial, notSent);
  const hydrated = useHydrated();
  const ticked = Boolean(box.tickedAt) || state.ok;
  return (
    <li className={`rounded-[var(--ejo-radius-md)] border p-3 ${ticked ? 'border-[var(--ejo-success)]/40 bg-[var(--ejo-success)]/[0.06]' : 'border-[var(--ejo-border)] bg-[var(--ejo-bg)]'}`} data-testid={`portal-tick-${box.position}`}>
      <div className="flex items-start gap-3">
        <span aria-hidden className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border text-xs font-bold ${ticked ? 'border-[var(--ejo-success)] bg-[var(--ejo-success)] text-white' : 'border-[var(--ejo-border)]'}`}>{ticked ? '✓' : ''}</span>
        <div className="min-w-0 flex-1 break-words text-sm text-[var(--ejo-text)]">
          {box.text}
          {ticked ? (
            <p className="mt-0.5 text-xs text-[var(--ejo-text-muted)]">
              {box.tickedAt ? `${box.byYou ? 'Ticked by you' : 'Ticked at the workshop'}, ${fmt(box.tickedAt)}` : 'Ticked by you just now'}
            </p>
          ) : (
            <form action={fallback} onSubmit={onSubmit} className="mt-2">
              <input type="hidden" name="jobCardId" value={jobCardId} />
              <input type="hidden" name="position" value={String(box.position)} />
              <button type="submit" disabled={pending || !hydrated} className="inline-flex min-h-11 items-center justify-center rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">
                {pending ? 'Saving…' : 'Tick: I agree'}
              </button>
              {state.error ? <p role="alert" className="mt-1.5 text-xs font-medium text-[var(--ejo-error)]">{state.error}</p> : null}
            </form>
          )}
        </div>
      </div>
    </li>
  );
}

/**
 * Phase 3: the check-in tick boxes on the customer's own Job Card, as they
 * were worded at check-in. The customer ticks the ones not ticked yet.
 */
export function CheckInTicks({ jobCardId, boxes }: { jobCardId: string; boxes: CustomerTick[] }) {
  return (
    <section className="rounded-[var(--ejo-radius-xl)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5 sm:p-6" data-testid="portal-ticks">
      <h2 className="text-base font-semibold text-[var(--ejo-text)]">Agreed at check-in</h2>
      <p className="mt-1 text-sm text-[var(--ejo-text-muted)]">Read each one and tick it if you agree.</p>
      <ul className="mt-4 space-y-2">
        {boxes.map((b) => <Box key={b.position} jobCardId={jobCardId} box={b} />)}
      </ul>
    </section>
  );
}
