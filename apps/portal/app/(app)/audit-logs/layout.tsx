import { layoutGuard } from '@/lib/authz/layout-guard';
import type { ReactNode } from 'react';

/** Server-side guard for everything under /audit-logs — pasted links included. */
export default async function Guard({ children }: { children: ReactNode }) {
  const refused = await layoutGuard('audit.view', '/audit-logs');
  if (refused) return refused;
  return children;
}
