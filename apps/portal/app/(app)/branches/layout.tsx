import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import { guardPage } from '@/lib/authz/server';
import { featureOn } from '@/lib/modules';

/** Server-side guard for everything under /branches — pasted links included. One workshop (multiBranch off): not found, for everyone. */
export default async function Guard({ children }: { children: ReactNode }) {
  if (!featureOn('multiBranch')) notFound();
  await guardPage('admin.structure.manage', '/branches');
  return children;
}
