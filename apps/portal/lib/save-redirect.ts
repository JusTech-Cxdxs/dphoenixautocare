/**
 * Pure helpers for components/useSave (unit-tested without a browser).
 *
 * A server action that ends with redirect() rejects, on the client, with
 * Next.js's redirect error: its digest is "NEXT_REDIRECT;<type>;<url>;<status>;"
 * (the address may itself contain ";"). The router still shows the new page
 * on its own; the form only needs to know where it is going.
 */

/** Where a server action's redirect is taking the page, or null for any other error. */
export function redirectTarget(err: unknown): string | null {
  const digest = typeof err === 'object' && err !== null && 'digest' in err ? (err as { digest: unknown }).digest : null;
  if (typeof digest !== 'string' || !digest.startsWith('NEXT_REDIRECT;')) return null;
  const parts = digest.split(';');
  const url = parts.slice(2, -2).join(';');
  return url || null;
}

/** The page is at that address (path and query; the #part does not count). */
export function sameAddress(target: string, here: string): boolean {
  try {
    const a = new URL(target, here);
    const b = new URL(here);
    return a.origin === b.origin && a.pathname === b.pathname && new URLSearchParams(a.search).toString() === new URLSearchParams(b.search).toString();
  } catch {
    return false;
  }
}
