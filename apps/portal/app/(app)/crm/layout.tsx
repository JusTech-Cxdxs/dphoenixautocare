import { layoutGuard } from '@/lib/authz/layout-guard';
import type { ReactNode } from 'react';

/** Server-side guard for everything under /crm — pasted links included. */
export default async function Guard({ children }: { children: ReactNode }) {
  const refused = await layoutGuard('crm.view', '/crm');
  if (refused) return refused;
  return children;
}
