import Link from 'next/link';
import { layoutGuardRoute } from '@/lib/authz/layout-guard';
import { getSkippedSteps } from '@/lib/actions/skipped-steps';
import { ListPager } from '@/components/ListPager';
import { readPaging } from '@/lib/list-paging';
import { formatDateTimeCompact } from '@/lib/utils/format-date';
import { EmptyState, PageHeader, SectionCard } from '@/components/ui';

export const dynamic = 'force-dynamic';

/**
 * Flexible but documented: the MD's one page of everything skipped. Every warning gone past (with what it said and
 * the reason, if one was given), every job that went ahead without the customer's approval, every job started on a
 * payment, and what the MD did alone. Who, when, which job. Read only: the history is never changed.
 */
export default async function SkippedStepsPage({ searchParams }: { searchParams: Promise<{ page?: string; size?: string }> }) {
  const refused = await layoutGuardRoute('/workshop/skipped');
  if (refused) return refused;
  const sp = await searchParams;
  const { rows, total, paging } = await getSkippedSteps(readPaging(sp));
  return (
    <div className="w-full max-w-5xl space-y-6 p-4 sm:p-8">
      <PageHeader icon="clipboard" title="Skipped steps"
        description="Everything that went past a warning, went ahead without the customer’s approval, or was done by you alone: who, when and on which job. Newest first. For your information only: nothing here stops the work." />
      <SectionCard icon="clipboard" title={`${total.toLocaleString('en-NG')} recorded`}>
        {rows.length === 0 ? <EmptyState compact icon="clipboard" title="Nothing has been skipped." /> : (
          <ul className="divide-y divide-[var(--ejo-border)]" data-testid="skipped-steps">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3" data-testid="skipped-step">
                <div className="min-w-0">
                  <p className="font-medium text-[var(--ejo-text)]" data-testid="skipped-what">{r.what}</p>
                  {r.detail ? <p className="text-sm text-[var(--ejo-text)]" data-testid="skipped-detail">{r.detail}</p> : null}
                  <p className="text-xs text-[var(--ejo-text-muted)]">
                    <span data-testid="skipped-by">{r.by}</span> · {formatDateTimeCompact(r.at)}
                    {r.jobNumber ? <> · <Link href={`/workshop/job-cards/${encodeURIComponent(r.jobCardId!)}`} className="text-[var(--ejo-primary)] hover:underline" data-testid="skipped-job">{r.jobNumber}</Link></> : null}
                    {r.customer ? <> · {r.customer}</> : null}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
        <ListPager basePath="/workshop/skipped" params={{}} paging={paging} total={total} noun="records" testId="skipped-pager" />
      </SectionCard>
    </div>
  );
}
