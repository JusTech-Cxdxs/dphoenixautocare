/**
 * Paging for the staff lists: 25 rows a page (50 on request), the page and the
 * search kept in the address so a list can be shared, bookmarked and reloaded.
 */
export const PAGE_SIZES = [25, 50] as const;
export const DEFAULT_PAGE_SIZE = 25;

export type Paging = { page: number; size: number; skip: number; take: number };

/** ?page= and ?size= from the address, made safe (page 1 and 25 rows when missing or odd). */
export function readPaging(sp: { page?: string | string[]; size?: string | string[] }): Paging {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const page = Math.max(1, Math.min(10_000, Math.floor(Number(one(sp.page)) || 1)));
  const asked = Number(one(sp.size));
  const size = (PAGE_SIZES as readonly number[]).includes(asked) ? asked : DEFAULT_PAGE_SIZE;
  return { page, size, skip: (page - 1) * size, take: size };
}

/** The page asked for, moved back to the last page when the list has become shorter. */
export function clampPaging(p: Paging, total: number): Paging {
  const pages = Math.max(1, Math.ceil(total / p.size));
  if (p.page <= pages) return p;
  return { ...p, page: pages, skip: (pages - 1) * p.size };
}

/** One page of rows already in memory (a list worked out in code rather than by the database). */
export function pageOf<T>(rows: T[], p: Paging): { items: T[]; paging: Paging; total: number } {
  const paging = clampPaging(p, rows.length);
  return { items: rows.slice(paging.skip, paging.skip + paging.size), paging, total: rows.length };
}

/** The address of another page of the same list, every other filter kept. */
export function pageHref(basePath: string, params: Record<string, string | string[] | undefined>, page: number, size: number): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (k === 'page' || k === 'size' || k === 'status' || k === 'error' || k === 'binned') continue;
    const value = Array.isArray(v) ? v[0] : v;
    if (value) qs.set(k, value);
  }
  if (page > 1) qs.set('page', String(page));
  if (size !== DEFAULT_PAGE_SIZE) qs.set('size', String(size));
  const s = qs.toString();
  return s ? `${basePath}?${s}` : basePath;
}
