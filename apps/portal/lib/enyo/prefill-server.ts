/**
 * Checks an Enyo pre-fill against the person's rights and organisation before
 * the Open Job Card form shows it (server-only; never a 'use server' file).
 * A customer outside the organisation, or a vehicle that is not theirs, is
 * simply left out — the form is never filled with something the person could
 * not have picked themselves.
 */
import { canRevealPrivate } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { prisma } from '@ejo/database';
import { allows, orgWhere } from '@/lib/authz/server';
import type { JobCardPrefill } from './prefill';

export type CheckedJobCardPrefill = {
  customer: { id: string; label: string } | null;
  vehicleId: string | null;
  complaints: string[];
  mileage: number | null;
};

export async function checkJobCardPrefill(p: JobCardPrefill | null): Promise<CheckedJobCardPrefill | null> {
  const reveal = await canRevealPrivate();
  if (!p) return null;
  if (!(await allows('workshop.job_card.create'))) return null;
  const customer = p.customerId
    ? await prisma.customer.findFirst({ where: { id: p.customerId, ...(await orgWhere()) }, select: { id: true, fullName: true, title: true, isPrivate: true, privateNumber: true } })
    : null;
  const vehicle = customer && p.vehicleId ? await prisma.customerVehicle.findFirst({ where: { id: p.vehicleId, customerId: customer.id }, select: { id: true } }) : null;
  return {
    customer: customer ? { id: customer.id, label: customerName(customer, reveal) } : null,
    vehicleId: vehicle?.id ?? null,
    complaints: p.complaints,
    mileage: p.mileage ?? null,
  };
}

/**
 * "Open a service Job Card" from a vehicle (/workshop/job-cards?service=1&vehicle=<id>):
 * the vehicle and its owner, checked the same way (inside the person's
 * organisation, for people who may open Job Cards). Only fills the form.
 */
export async function checkServiceVehiclePrefill(vehicleId: string | undefined): Promise<CheckedJobCardPrefill | null> {
  const reveal = await canRevealPrivate();
  if (!vehicleId || !/^[a-z0-9]{20,40}$/.test(vehicleId)) return null;
  if (!(await allows('workshop.job_card.create'))) return null;
  const vehicle = await prisma.customerVehicle.findFirst({
    where: { id: vehicleId, customer: await orgWhere() },
    select: { id: true, customer: { select: { title: true, isPrivate: true, privateNumber: true, customerType: true, id: true, fullName: true } } },
  });
  if (!vehicle) return null;
  return { customer: { id: vehicle.customer.id, label: customerName(vehicle.customer, reveal) }, vehicleId: vehicle.id, complaints: ['Routine service'], mileage: null };
}
