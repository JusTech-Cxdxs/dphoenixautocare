/**
 * Where a person may open a vehicle, if anywhere. Pure.
 *
 * A plate (or a make and model) is a link only to someone who may open the
 * page it leads to; to everyone else it is plain text. One rule for every
 * page, list, search result and print, so no link ever leads to a refusal:
 *
 *  - the people who hold the customer and vehicle lists (Customers or Vehicles:
 *    `crm.view`, `crm.manage`, `workshop.customer.manage`) open the vehicle's
 *    workshop record, /workshop/vehicles/<id>/edit;
 *  - Warranty, Security and the assembly plant open the vehicle's page by its VIN;
 *  - a person who works only their own jobs (a technician, a supervisor) opens
 *    the page of a vehicle that is on one of their jobs, by its VIN (the page
 *    itself checks which vehicles those are);
 *  - everyone else (Accounts, the Store …) opens no vehicle: no link.
 */
import { isChassisLike, vehiclePagePath } from '../vin';
import type { PermissionKey } from './catalogue';

/** Whoever holds one of these opens the vehicle's workshop record. */
export const VEHICLE_RECORD_KEYS: readonly PermissionKey[] = ['crm.view', 'crm.manage', 'workshop.customer.manage'];
/** Whoever holds one of these opens any vehicle's page (by VIN). */
export const VEHICLE_PAGE_KEYS: readonly PermissionKey[] = ['warranty.view', 'security.view', 'plant.view'];

export type VehicleLinkRef = { id: string; chassisNumber?: string | null };

export type VehicleAccess = 'record' | 'page' | 'own-jobs' | 'none';

/** How this person reaches vehicles. `ownJobsOnly`: they see only the jobs they are on (job_card.view with the ASSIGNED scope). */
export function vehicleAccessFor(allowed: (k: PermissionKey) => boolean, ownJobsOnly: boolean): VehicleAccess {
  if (VEHICLE_RECORD_KEYS.some(allowed)) return 'record';
  if (VEHICLE_PAGE_KEYS.some(allowed)) return 'page';
  if (ownJobsOnly && allowed('workshop.job_card.view')) return 'own-jobs';
  return 'none';
}

/** The address of the vehicle for this person, or null when they may open none. */
export function vehicleHrefFor(access: VehicleAccess, v: VehicleLinkRef): string | null {
  if (access === 'record') return `/workshop/vehicles/${encodeURIComponent(v.id)}/edit`;
  if ((access === 'page' || access === 'own-jobs') && v.chassisNumber && isChassisLike(v.chassisNumber)) return vehiclePagePath(v.chassisNumber);
  return null;
}
