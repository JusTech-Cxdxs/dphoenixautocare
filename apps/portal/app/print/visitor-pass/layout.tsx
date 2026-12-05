import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import { moduleIsOn } from '@/lib/modules';

/** A Security document: not found in an edition with the Security module off (D'Phoenix Autocare). */
export default function SecurityDocument({ children }: { children: ReactNode }) {
  if (!moduleIsOn('security')) notFound();
  return children;
}
