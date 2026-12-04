import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import { featureOn } from '@/lib/modules';

/** Headquarters (every branch side by side) exists only with several branches switched on (lib/modules.ts multiBranch). */
export default function HeadquartersLayout({ children }: { children: ReactNode }) {
  if (!featureOn('multiBranch')) notFound();
  return children;
}
