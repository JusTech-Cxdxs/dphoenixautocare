import Link from 'next/link';
import { allows, guardAnyPage } from '@/lib/authz/server';
import { PURCHASE_REQUEST_KEYS } from '@/lib/authz/catalogue';
import { listPurchaseRequests, type PurchaseListShow } from '@/lib/actions/purchase-requests';
import { expectedProfit, purchaseTypeLabel } from '@/lib/purchase-requests/rules';
import { formatDateTimeCompact } from '@/lib/utils/format-date';
import { PageHeader } from '@/components/ui';
import { Empty } from '@/components/crm/ui';
import { money, plain, ProfitText, StatusChip } from '@/components/purchase-requests/ui';

export const metadata = { title: 'Purchase Requests' };

const TABS: { key: PurchaseListShow; label: string }[] = [
  { key: 'waiting', label: 'Waiting for the MD' },
  { key: 'cash', label: 'To give the cash' },
  { key: 'out', label: 'Cash out' },
  { key: 'all', label: 'All' },
];
const EMPTY: Record<PurchaseListShow, string> = {
  waiting: 'Nothing is waiting for the MD.',
  cash: 'No approved request is waiting for its cash.',
  out: 'No cash is out: every purchase is retired and its change back.',
  all: 'No Purchase Requests yet. Raise one from a job’s Purchases and costs page.',
};

/**
 * Purchase Requests (staff only): cash for parts bought outside and outside
 * jobs, on the jobs this person may open, by where each one stands.
 */
export default async function PurchaseRequestsPage({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  await guardAnyPage(PURCHASE_REQUEST_KEYS, '/workshop/purchase-requests');
  const sp = await searchParams;
  const show: PurchaseListShow = TABS.some((t) => t.key === sp.show) ? (sp.show as PurchaseListShow) : 'waiting';
  const [{ rows, counts }, mdReports] = await Promise.all([listPurchaseRequests(show), allows('finance.profit.view')]);
  const tab = (on: boolean) => `inline-flex min-h-10 items-center rounded-full px-4 text-sm font-medium ${on ? 'bg-[var(--ejo-primary)] text-white' : 'border border-[var(--ejo-border)] text-[var(--ejo-text)] hover:border-[var(--ejo-primary)]'}`;

  return (
    <div className="w-full max-w-5xl p-4 sm:p-8">
      <PageHeader
        icon="money"
        back={{ href: '/workshop', label: 'Back to Workshop' }}
        title="Purchase Requests"
        description="Cash for parts bought outside and outside jobs. Front Desk raises a request from an approved estimate line, the MD approves, the cash is given and the purchase is retired with the change."
        actions={mdReports ? <Link href="/workshop/profit" className={plain} data-testid="open-profit-reports">Profit and cash reports</Link> : undefined}
      />
      <div className="mt-2 flex flex-wrap items-center gap-2" role="navigation" aria-label="Which requests">
        {TABS.map((t) => (
          <Link key={t.key} href={`/workshop/purchase-requests?show=${t.key}`} className={tab(show === t.key)} data-testid={`purchase-tab-${t.key}`}>{t.label} ({counts[t.key]})</Link>
        ))}
      </div>
      <div className="mt-5">
        {rows.length === 0 ? <Empty icon="check" title={EMPTY[show]} /> : (
          <ul className="space-y-3" data-testid="purchase-list">
            {rows.map((q) => {
              const expected = q.sellingPrice !== null ? expectedProfit({ sellingPrice: q.sellingPrice, amount: q.cashGiven ?? q.amount }) : null;
              return (
                <li key={q.id} className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4" data-testid="purchase-row" data-ref={q.referenceNumber}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Link href={`/workshop/purchase-requests/${q.id}`} className="text-sm font-semibold text-[var(--ejo-primary)] hover:underline">{q.referenceNumber}</Link>
                      <p className="text-sm text-[var(--ejo-text)]">{purchaseTypeLabel(q.purchaseType)}: {q.description}</p>
                      <p className="text-xs text-[var(--ejo-text-muted)]">
                        <Link href={`/workshop/job-cards/${q.job.id}/purchases`} className="hover:underline">Job Card {q.job.jobNumber}</Link> · {q.job.plate ?? 'no plate'} · {formatDateTimeCompact(q.createdAt)}{q.collectedByName ? ` · cash with ${q.collectedByName}` : ''}
                      </p>
                    </div>
                    <div className="text-right">
                      <StatusChip tone={q.tone}>{q.statusLabel}</StatusChip>
                      <p className="mt-1 text-sm font-semibold tabular-nums text-[var(--ejo-text)]">{money(q.cashGiven ?? q.amount)}</p>
                      {q.outstanding > 0 ? <p className="text-xs tabular-nums text-[var(--ejo-warning,#b45309)]">{money(q.outstanding)} still out</p> : null}
                      {expected ? <p className="text-xs">Profit <ProfitText profit={expected.profit} margin={expected.margin} /></p> : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
