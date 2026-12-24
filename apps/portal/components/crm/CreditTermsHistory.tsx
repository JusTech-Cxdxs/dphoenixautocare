import { formatDateTime } from '@/lib/utils/format-date';
import { naira } from '@/lib/crm';
import type { CreditTermsChangeRow } from '@/lib/actions/crm';

const daysText = (d: number | null) => (d ? `${d} ${d === 1 ? 'day' : 'days'}` : 'no credit');
const limitText = (l: number | null) => (l === null ? 'no limit' : naira(l));
const KIND: Record<string, string> = { SET: 'Put on credit', CHANGED: 'Changed', REMOVED: 'Credit removed' };

/** The MD's record of every change to a company's credit terms: who, when, both fields before and after. */
export function CreditTermsHistory({ rows }: { rows: CreditTermsChangeRow[] }) {
  return (
    <div className="mt-3 border-t border-[var(--ejo-border)] pt-3" data-testid="credit-terms-history">
      <p className="text-xs font-semibold text-[var(--ejo-text)]">Credit terms history</p>
      {rows.length ? (
        <ul className="mt-2 space-y-1.5 text-xs text-[var(--ejo-text)]">
          {rows.map((r) => (
            <li key={r.id} data-testid="credit-terms-change">
              <span className="font-medium">{KIND[r.kind] ?? r.kind}</span> by {r.by} · {formatDateTime(r.at)}
              <span className="block text-[var(--ejo-text-muted)]">Payment days: {daysText(r.fromDays)} → {daysText(r.toDays)} · Credit limit: {limitText(r.fromLimit)} → {limitText(r.toLimit)}</span>
            </li>
          ))}
        </ul>
      ) : <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">No changes recorded yet.</p>}
    </div>
  );
}
