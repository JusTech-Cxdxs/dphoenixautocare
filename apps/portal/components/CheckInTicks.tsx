'use client';

/**
 * Phase 3: the check-in tick boxes (written by the MD in Organisation →
 * Documents), ticked at the counter with the customer present. Used by the
 * check-in Job Order and the quick check-in. A required box must be ticked
 * before the check-in can be saved; the server checks it again. A box the
 * customer already ticked in their portal says so.
 */
export function CheckInTicks({ boxes, ticked, onChange, name }: {
  boxes: { position: number; text: string; required: boolean; tickedByName?: string | null; tickedByCustomer?: boolean; ticked?: boolean }[];
  ticked: number[];
  onChange: (next: number[]) => void;
  /** For a plain form post (the quick check-in): one hidden field per ticked box. */
  name?: string;
}) {
  const missing = boxes.filter((b) => b.required && !ticked.includes(b.position)).length;
  return (
    <section className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5" data-testid="check-in-ticks">
      <h2 className="mb-1 text-base font-semibold text-[var(--ejo-text)]">With the customer</h2>
      <p className="mb-3 text-sm text-[var(--ejo-text-muted)]">Read each one to the customer and tick it when they agree.{missing ? <span data-testid="ticks-missing"> {missing === 1 ? 'One required box is' : `${missing} required boxes are`} not ticked yet. You can still save: it is kept as not ticked, and the MD sees it.</span> : null}</p>
      <ul className="space-y-2">
        {boxes.map((b) => {
          // The customer's own tick stays: a colleague cannot untick it (the server refuses to as well).
          const byCustomer = Boolean(b.ticked && b.tickedByCustomer);
          const on = byCustomer || ticked.includes(b.position);
          return (
            <li key={b.position}>
              <label className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-[var(--ejo-radius-md)] border p-3 text-sm ${on ? 'border-[var(--ejo-success)] bg-[var(--ejo-success)]/10' : 'border-[var(--ejo-border)] bg-[var(--ejo-bg)]'}`} data-testid={`tick-${b.position}`}>
                <input
                  type="checkbox" className="mt-0.5 h-5 w-5 shrink-0" checked={on} disabled={byCustomer}
                  onChange={(e) => onChange(e.target.checked ? [...ticked, b.position] : ticked.filter((p) => p !== b.position))}
                />
                <span className="min-w-0 flex-1 break-words text-[var(--ejo-text)]">
                  {b.text}
                  {b.required ? <span className="ml-2 whitespace-nowrap rounded-full bg-[var(--ejo-primary)]/10 px-2 py-0.5 text-xs font-semibold text-[var(--ejo-primary)]">Required</span> : null}
                  {byCustomer ? <span className="mt-0.5 block text-xs text-[var(--ejo-text-muted)]">Ticked by the customer in their portal.</span> : null}
                </span>
              </label>
              {name && on ? <input type="hidden" name={name} value={String(b.position)} /> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
