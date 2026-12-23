import type { ReactNode } from 'react';
import { nairaText } from '@/lib/whatsapp-messages';
import { marginText, requestProfitLabel, type RequestProfit } from '@/lib/purchase-requests/rules';

/** Shared look for the Purchase Request screens (staff only). */
export const input = 'min-h-11 w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
export const card = 'rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-5';
export const lbl = 'mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]';
const pill = 'inline-flex min-h-11 items-center justify-center rounded-full px-4 text-sm font-semibold';
export const primary = `${pill} bg-[var(--ejo-primary)] text-white`;
export const plain = `${pill} border border-[var(--ejo-border)] text-[var(--ejo-text)]`;
export const danger = `${pill} border border-[var(--ejo-error)] text-[var(--ejo-error)]`;
export const th = 'px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-[var(--ejo-text-muted)]';
export const td = 'px-3 py-2.5 align-top text-sm text-[var(--ejo-text)]';
export const money = (n: number | null | undefined) => (n === null || n === undefined ? '—' : nairaText(n));

const TONE: Record<string, string> = {
  neutral: 'bg-[var(--ejo-bg)] text-[var(--ejo-text)]',
  info: 'bg-[var(--ejo-primary)]/10 text-[var(--ejo-primary)]',
  warning: 'bg-[var(--ejo-warning,#b45309)]/15 text-[var(--ejo-warning,#b45309)]',
  success: 'bg-[var(--ejo-success)]/15 text-[var(--ejo-success)]',
  danger: 'bg-[var(--ejo-error)]/10 text-[var(--ejo-error)]',
};

export function StatusChip({ tone, children }: { tone: string; children: ReactNode }) {
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ${TONE[tone] ?? TONE.neutral}`} data-testid="purchase-status">{children}</span>;
}

/** A label over its value. */
export function Fact({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ejo-text-muted)]">{label}</dt>
      <dd className="mt-0.5 break-words text-sm text-[var(--ejo-text)]" data-testid={testId}>{children}</dd>
    </div>
  );
}

/** Profit in Naira with its margin; red when the business loses on it. */
export function ProfitText({ profit, margin, testId }: { profit: number; margin: number | null; testId?: string }) {
  return (
    <span className={`font-semibold tabular-nums ${profit < 0 ? 'text-[var(--ejo-error)]' : 'text-[var(--ejo-success)]'}`} data-testid={testId}>
      {nairaText(profit)} <span className="text-xs font-medium text-[var(--ejo-text-muted)]">({marginText(margin)})</span>
    </span>
  );
}

/** A figure tile (two decimals, always). */
export function Figure({ label, value, hint, tone, testId }: { label: string; value: string; hint?: ReactNode; tone?: 'error' | 'warning' | 'success'; testId?: string }) {
  const colour = tone === 'error' ? 'text-[var(--ejo-error)]' : tone === 'warning' ? 'text-[var(--ejo-warning,#b45309)]' : tone === 'success' ? 'text-[var(--ejo-success)]' : 'text-[var(--ejo-text)]';
  return (
    <div className="min-w-0 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-3 sm:p-4">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ejo-text-muted)]">{label}</p>
      <p className={`mt-1 break-words text-lg font-bold tabular-nums sm:text-xl ${colour}`} data-testid={testId}>{value}</p>
      {hint ? <p className="mt-0.5 text-xs text-[var(--ejo-text-muted)]">{hint}</p> : null}
    </div>
  );
}

/**
 * The right-hand side of a request's card: its state, the cash, what is still
 * out and (for the MD only: the caller passes no profit to anyone else) the
 * expected profit while open, the actual profit once retired. Below the text
 * on a phone, a neat right-aligned column from a tablet up.
 */
export function PurchaseFigures({ q }: { q: { tone: string; statusLabel: string; cashGiven: number | null; amount: number; outstanding: number; profit?: RequestProfit | null } }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 sm:flex-col sm:items-end sm:text-right">
      <StatusChip tone={q.tone}>{q.statusLabel}</StatusChip>
      <p className="text-sm font-semibold tabular-nums text-[var(--ejo-text)]" data-testid="purchase-row-amount">{money(q.cashGiven ?? q.amount)}</p>
      {q.outstanding > 0 ? <p className="text-xs tabular-nums text-[var(--ejo-warning,#b45309)]">{money(q.outstanding)} still out</p> : null}
      {q.profit ? <p className="text-xs" data-testid="purchase-row-profit">{requestProfitLabel(q.profit)} <ProfitText profit={q.profit.profit} margin={q.profit.margin} /></p> : null}
    </div>
  );
}
