import type { ReactNode } from 'react';
import { layoutGuard } from '@/lib/authz/layout-guard';

/** Server-side guard for everything under /users — pasted links included. */
export default async function Guard({ children }: { children: ReactNode }) {
  const refused = await layoutGuard('admin.users.manage', '/users');
  if (refused) return refused;
  return children;
}
