import type { ReactNode } from 'react';
import { layoutGuard } from '@/lib/authz/layout-guard';

/** Quick check-in needs both: registering customers and vehicles, and opening Job Cards. Pasted links included. */
export default async function Guard({ children }: { children: ReactNode }) {
  const refused = (await layoutGuard('workshop.customer.manage', '/workshop/walk-in')) ?? (await layoutGuard('workshop.job_card.create', '/workshop/walk-in'));
  if (refused) return refused;
  return children;
}
