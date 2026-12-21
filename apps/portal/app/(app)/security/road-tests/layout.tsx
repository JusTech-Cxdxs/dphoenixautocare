import { layoutGuardAny } from '@/lib/authz/layout-guard';
import type { ReactNode } from 'react';

/** Server-side guard for /security/road-tests — the gate, and the workshop people whose vehicle is being tested. */
export default async function Guard({ children }: { children: ReactNode }) {
  const refused = await layoutGuardAny(['security.view', 'workshop.job_card.view'], '/security/road-tests');
  if (refused) return refused;
  return children;
}
