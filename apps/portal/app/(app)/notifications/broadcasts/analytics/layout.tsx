import { layoutGuard } from '@/lib/authz/layout-guard';
import type { ReactNode } from 'react';

/** Broadcast analytics are for the people who send broadcasts — pasted links included. */
export default async function Guard({ children }: { children: ReactNode }) {
  const refused = await layoutGuard('notifications.broadcast.send', '/notifications/broadcasts/analytics');
  if (refused) return refused;
  return children;
}
