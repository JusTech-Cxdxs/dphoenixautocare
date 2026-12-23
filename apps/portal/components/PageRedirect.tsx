'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/**
 * A page that sends the person on to another address (this one has no content of its own). The browser moves there as an
 * ordinary navigation. Used instead of calling redirect() inside a page: staff pages stream behind a loading screen, and a
 * redirect thrown while the page streams in made React log error #310 ("rendered more hooks than during the previous render").
 */
export function PageRedirect({ to }: { to: string }) {
  const router = useRouter();
  useEffect(() => { router.replace(to); }, [to, router]);
  return <p className="p-8 text-sm text-[var(--ejo-text-muted)]" role="status">Taking you there…</p>;
}
