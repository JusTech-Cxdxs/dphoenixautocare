import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import { moduleIsOn } from '@/lib/modules';

/**
 * Security (visitors, incidents, deliveries, exit passes, road tests): in an
 * edition with this module off (D'Phoenix Autocare) the whole tree is not
 * found, for everyone, pasted links included. Each page keeps its own guard.
 */
export default function SecurityModule({ children }: { children: ReactNode }) {
  if (!moduleIsOn('security')) notFound();
  return children;
}
