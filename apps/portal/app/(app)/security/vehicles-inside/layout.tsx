import type { ReactNode } from 'react';
import { layoutGuardAny } from '@/lib/authz/layout-guard';

/** Server-side guard for /security/vehicles-inside — the Security desk (security staff, reception, managers). */
export default async function Guard({ children }: { children: ReactNode }) {
  const refused = await layoutGuardAny(['security.view'], '/security/vehicles-inside');
  if (refused) return refused;
  return children;
}
