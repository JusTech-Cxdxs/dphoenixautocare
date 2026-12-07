import type { ReactNode } from 'react';
import { layoutGuard } from '@/lib/authz/layout-guard';

/** Server-side guard for /warranty/analytics — pasted links included. */
export default async function Guard({ children }: { children: ReactNode }) {
  const refused = await layoutGuard('analytics.warranty.view', '/warranty/analytics');
  if (refused) return refused;
  return children;
}
