import type { ReactNode } from 'react';
import { layoutGuardAny } from '@/lib/authz/layout-guard';

/** Server-side guard for /security/deliveries — the gate and the Store (who receives the goods). */
export default async function Guard({ children }: { children: ReactNode }) {
  const refused = await layoutGuardAny(['security.view', 'store.grn.record'], '/security/deliveries');
  if (refused) return refused;
  return children;
}
