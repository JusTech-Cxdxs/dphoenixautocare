import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import { layoutGuard } from '@/lib/authz/layout-guard';
import { featureOn } from '@/lib/modules';

/** Server-side guard for everything under /branches — pasted links included. One workshop (multiBranch off): not found, for everyone. */
export default async function Guard({ children }: { children: ReactNode }) {
  if (!featureOn('multiBranch')) notFound();
  const refused = await layoutGuard('admin.structure.manage', '/branches');
  if (refused) return refused;
  return children;
}
