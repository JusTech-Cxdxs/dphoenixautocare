'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { AccessDeniedView } from './AccessDenied';

/**
 * A refused section (lib/authz/layout-guard): the refusal shows at once, and
 * the browser moves to the access-denied page as an ordinary navigation, so
 * the address says so too.
 */
export function AccessDeniedRedirect({ href }: { href: string }) {
  const router = useRouter();
  useEffect(() => { router.replace(href); }, [href, router]);
  let area: string | null = null;
  try {
    area = new URL(href, 'https://x.invalid').searchParams.get('area');
  } catch {
    area = null;
  }
  return <AccessDeniedView area={area} />;
}
