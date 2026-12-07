import type { ReactNode } from 'react';
import { layoutGuard } from '@/lib/authz/layout-guard';

/** Managing broadcasts (the list, a broadcast's page, new) is for the people
 * who send them — everyone else reads theirs in the notification centre. */
export default async function Guard({ children }: { children: ReactNode }) {
  const refused = await layoutGuard('notifications.broadcast.send', '/notifications/broadcasts');
  if (refused) return refused;
  return children;
}
