import type { ReactNode } from 'react';
import { LoadingLink } from '@/components/LoadingLink';
import type { VehicleLinkRef } from '@/lib/authz/vehicle-link';
import { vehicleHref } from '@/lib/authz/server';

/**
 * A vehicle's plate (or make and model), as a link to the vehicle only for a
 * person who may open that vehicle (lib/authz/vehicle-link): everyone else
 * sees the same text, not a link. Use this for every plate on every page, so
 * no plate ever leads to "You don't have access". Not for printed documents.
 */
export async function VehicleRecordLink({ vehicle, children, className }: { vehicle: VehicleLinkRef | null | undefined; children: ReactNode; className?: string }): Promise<ReactNode> {
  const href = vehicle ? await vehicleHref(vehicle) : null;
  if (!href) return <span className={className}>{children}</span>;
  return <LoadingLink href={href} className={className ?? 'hover:underline'}>{children}</LoadingLink>;
}
