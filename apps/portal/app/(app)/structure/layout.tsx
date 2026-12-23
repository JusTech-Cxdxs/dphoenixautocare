import { layoutGuard } from '@/lib/authz/layout-guard';
import type { ReactNode } from 'react';

/** Server-side guard for the organisation structure — pasted links included. */
export default async function Guard({ children }: { children: ReactNode }) {
  const refused = await layoutGuard('admin.structure.manage', '/structure');
  if (refused) return refused;
  return children;
}
