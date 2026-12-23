import { layoutGuard } from '@/lib/authz/layout-guard';
import Link from 'next/link';
import { listDataRequests } from '@/lib/actions/data-requests';
import { ListPager } from '@/components/ListPager';
import { readPaging } from '@/lib/list-paging';
import { dueOf, dueWords, KIND_LABEL, RESPONSE_TARGET_DAYS, STATUS_LABEL, VIA_LABEL, type Via } from '@/lib/privacy/requests';
import { formatDateTimeCompact } from '@/lib/utils/format-date';
import { EmptyState, PageHeader, SectionCard, StatusChip } from '@/components/ui';

export const dynamic = 'force-dynamic';

const FILTERS = { open: 'Open', closed: 'Closed', all: 'All' } as const;

/** A4c1 — customers' data requests (NDPA 2023): open ones oldest first, with how long each has waited. */
export default async function DataRequestsPage({ searchParams }: { searchParams: Promise<{ show?: string; q?: string; page?: string; size?: string }> }) {
  const refused = await layoutGuard('privacy.requests.manage', '/data-requests');
  if (refused) return refused;
  const sp = await searchParams;
  const { show } = sp;
  const q = (sp.q ?? '').slice(0, 80);
  const filter = (show && show in FILTERS ? show : 'open') as keyof typeof FILTERS;
  // One page at a time (25 or 50), read from the database; the search and the page stay in the address.
  const { rows, total, paging } = await listDataRequests(filter, { q, paging: readPaging(sp) });
  return (
    <div className="w-full space-y-6 p-4 sm:p-8">
      <PageHeader icon="lock" title="Data requests"
        description="A customer may ask what the business holds about them — a copy they can take elsewhere — or for it to be corrected, erased, or no longer used (Nigeria Data Protection Act 2023). Record each request the day it arrives; a colleague confirms who is asking; then answer it and close it with what was done."
        actions={<Link href="/data-requests/new" className="rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-3 py-2 text-sm font-medium text-white hover:opacity-90">Record a request</Link>} />
      <nav className="flex flex-wrap gap-2 text-sm" aria-label="Show">
        {(Object.keys(FILTERS) as (keyof typeof FILTERS)[]).map((f) => (
          <Link key={f} href={f === 'open' ? '/data-requests' : `/data-requests?show=${f}`} aria-current={f === filter ? 'page' : undefined}
            className={`rounded-full px-3 py-1 ${f === filter ? 'bg-[var(--ejo-primary)] text-white' : 'border border-[var(--ejo-border)] text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]'}`}>{FILTERS[f]}</Link>
        ))}
      </nav>
      <form action="/data-requests" className="flex flex-wrap gap-2" role="search">
        {filter !== 'open' ? <input type="hidden" name="show" value={filter} /> : null}
        <label className="sr-only" htmlFor="dr-q">Search data requests</label>
        <input id="dr-q" type="search" name="q" defaultValue={q} placeholder="Search by request number or customer…" className="min-h-11 w-full max-w-md rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 text-sm text-[var(--ejo-text)]" />
        <button type="submit" className="min-h-11 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-4 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]">Search</button>
      </form>
      <SectionCard icon="inbox" title={`${FILTERS[filter]} requests`} description={filter === 'open' ? `Oldest first. EJO’s target is an answer within ${RESPONSE_TARGET_DAYS} days of the day received — sooner when it is urgent for the customer. The law sets no fixed number of days; it asks for a timely answer.` : undefined}>
        {rows.length === 0 ? <EmptyState compact icon="inbox" title={q ? 'No request matches this search.' : filter === 'open' ? 'No open requests.' : 'No requests here.'} /> : (
          <ul className="divide-y divide-[var(--ejo-border)]" data-testid="data-requests">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3" data-testid="data-request-row">
                <div className="min-w-0">
                  <Link href={`/data-requests/${r.id}`} className="font-medium text-[var(--ejo-primary)] hover:underline">{r.number}</Link>
                  <span className="ml-2 text-sm text-[var(--ejo-text)]">{r.customer?.name ?? 'A customer no longer in the records'}</span>
                  <span className="block text-xs text-[var(--ejo-text-muted)]">{KIND_LABEL[r.kind]?.label ?? r.kind} · {VIA_LABEL[r.receivedVia as Via] ?? r.receivedVia} · received {formatDateTimeCompact(r.receivedAt).split(',')[0]}{(r.status === 'RECEIVED' || r.status === 'VERIFIED') ? <> · <span data-testid="request-due" className={dueOf(r.receivedAt).overdue ? 'font-medium text-[var(--ejo-error)]' : dueOf(r.receivedAt).soon ? 'font-medium text-[var(--ejo-warning-text)]' : ''}>{dueWords(dueOf(r.receivedAt))}</span></> : null}</span>
                </div>
                <StatusChip label={STATUS_LABEL[r.status]?.label ?? r.status} tone={STATUS_LABEL[r.status]?.tone ?? 'neutral'} />
              </li>
            ))}
          </ul>
        )}
        <ListPager basePath="/data-requests" params={{ show: filter === 'open' ? undefined : filter, q: q || undefined }} paging={paging} total={total} noun="requests" testId="data-requests-pager" />
      </SectionCard>
    </div>
  );
}
