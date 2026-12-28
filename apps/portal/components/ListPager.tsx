import { LoadingLink } from '@/components/LoadingLink';
import { PAGE_SIZES, pageHref, type Paging } from '@/lib/list-paging';

/**
 * "Showing 26–50 of 137" with Previous and Next, under a staff list. The page
 * and every filter stay in the address. Buttons are thumb-sized (44 px).
 */
export function ListPager({ basePath, params, paging, total, noun = 'rows', testId = 'list-pager' }: {
  basePath: string;
  params: Record<string, string | string[] | undefined>;
  paging: Paging;
  total: number;
  noun?: string;
  testId?: string;
}) {
  if (total === 0) return null;
  const pages = Math.max(1, Math.ceil(total / paging.size));
  const from = paging.skip + 1;
  const to = Math.min(total, paging.skip + paging.size);
  const link = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]';
  const off = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 text-sm text-[var(--ejo-text-muted)] opacity-50';
  return (
    <nav aria-label="Pages" data-testid={testId} className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-[var(--ejo-text-muted)]">
      <span data-testid={`${testId}-range`}>
        {from}–{to} of {total} {noun}
      </span>
      <span className="flex flex-wrap items-center gap-2">
        {total > PAGE_SIZES[0] ? (
          <span className="flex items-center gap-1" aria-label="Rows per page">
            {PAGE_SIZES.map((n) =>
              n === paging.size ? (
                <span key={n} aria-current="true" className={`${link} border-[var(--ejo-primary)] text-[var(--ejo-primary)]`}>{n}</span>
              ) : (
                <LoadingLink key={n} href={pageHref(basePath, params, 1, n)} className={link} aria-label={`${n} per page`}>{n}</LoadingLink>
              ),
            )}
          </span>
        ) : null}
        {paging.page > 1 ? (
          <LoadingLink href={pageHref(basePath, params, paging.page - 1, paging.size)} className={link} rel="prev" data-testid={`${testId}-prev`}>Previous</LoadingLink>
        ) : (
          <span className={off} aria-disabled="true">Previous</span>
        )}
        <span aria-current="page">Page {paging.page} of {pages}</span>
        {paging.page < pages ? (
          <LoadingLink href={pageHref(basePath, params, paging.page + 1, paging.size)} className={link} rel="next" data-testid={`${testId}-next`}>Next</LoadingLink>
        ) : (
          <span className={off} aria-disabled="true">Next</span>
        )}
      </span>
    </nav>
  );
}
