'use server';

import { prisma } from '@ejo/database';
import { authorize, orgWhere, refuseDuringAssist } from '@/lib/authz/server';
import { canRevealPrivate, nextWorkshopNumber } from '@/lib/private-customers';
import { lockExisting } from '@/lib/integrity';
import { writeAuditLog } from '@/lib/workshop-core';
import { jobCardActive } from '@/lib/custody';
import { requireUser } from './workshop';

/**
 * Extra A (flexible steps): "New owner" for a sold car. The vehicle moves to the new owner from now on. The old
 * owner's jobs, invoices, payments, refunds and warranties keep their own customer, so they stay the old owner's and
 * are never shown to the new owner (the Client Portal, its prints and Enyo read by the signed-in customer). A job
 * still open on the car stays the old owner's job. Recorded (VehicleOwnerChange and the history), never edited.
 */
export async function changeVehicleOwner(vehicleId: string, newCustomerId: string, noteRaw?: string): Promise<{ ok: true; openJobNumber: string | null } | { ok: false; message: string }> {
  await authorize('workshop.customer.manage', undefined, 'changeVehicleOwner');
  await refuseDuringAssist('changeVehicleOwner');
  const user = await requireUser();
  const org = await orgWhere();
  const [vehicle, buyer] = await Promise.all([
    prisma.customerVehicle.findFirst({ where: { id: String(vehicleId ?? ''), customer: org }, select: { id: true, customerId: true, isPrivate: true, workshopNumber: true, customer: { select: { organisationId: true, isPrivate: true } } } }),
    prisma.customer.findFirst({ where: { id: String(newCustomerId ?? ''), ...org }, select: { id: true, isPrivate: true, organisationId: true } }),
  ]);
  if (!vehicle) return { ok: false, message: 'That vehicle could not be found.' };
  if (!buyer) return { ok: false, message: 'Choose the new owner.' };
  // A private customer (the seller or the buyer) is handled only by someone who may see them.
  if ((vehicle.isPrivate || vehicle.customer.isPrivate || buyer.isPrivate) && !(await canRevealPrivate())) return { ok: false, message: 'That vehicle could not be found.' };
  if (buyer.id === vehicle.customerId) return { ok: false, message: 'This customer already owns the vehicle.' };
  const note = String(noteRaw ?? '').trim().slice(0, 300) || null;

  const done = await prisma.$transaction(async (tx) => {
    await lockExisting(tx, 'customerVehicle', [vehicle.id], 'This vehicle no longer exists — refresh the page.');
    const now = await tx.customerVehicle.findUnique({ where: { id: vehicle.id }, select: { customerId: true, isPrivate: true, workshopNumber: true, plateNumber: true, chassisNumber: true, make: true, model: true, year: true, colour: true } });
    if (!now || now.customerId === buyer.id) return null;
    // Privacy follows the car's records, not only its new owner: a car that was private (or is sold by or to a private
    // customer) stays private, so its old records (the private seller's jobs, invoices, lists, exports, notifications
    // and history, which all read the vehicle's privacy) never show its plate. A private car is named by the
    // workshop's own number only.
    const isPrivate = now.isPrivate || vehicle.customer.isPrivate || buyer.isPrivate;
    const number = isPrivate && !now.workshopNumber ? await nextWorkshopNumber(tx, buyer.organisationId) : null;
    await tx.customerVehicle.update({ where: { id: vehicle.id }, data: { customerId: buyer.id, isPrivate, ...(number ?? {}) } });
    // The car as the seller knew it: their old records keep showing this (vehicleAsKnownBy), whatever it is given later.
    await tx.vehicleOwnerChange.create({
      data: {
        vehicleId: vehicle.id, fromCustomerId: now.customerId, toCustomerId: buyer.id, changedById: user.id, note,
        plateNumber: now.plateNumber, workshopNumber: number?.workshopNumber ?? now.workshopNumber, chassisNumber: now.chassisNumber, make: now.make, model: now.model, year: now.year, colour: now.colour,
      },
    });
    return { from: now.customerId };
  });
  if (!done) return { ok: false, message: 'This changed a moment ago — refresh the page.' };
  // Ids only in the history (a private customer is never named there).
  await writeAuditLog({ userId: user.id, action: 'vehicle.owner_changed', entityType: 'CustomerVehicle', entityId: vehicle.id, metadata: { fromCustomerId: done.from, toCustomerId: buyer.id, ...(note ? { note } : {}) } });
  const open = await prisma.jobCard.findFirst({ where: { vehicleId: vehicle.id, customerId: done.from, ...jobCardActive() }, select: { jobNumber: true } });
  return { ok: true, openJobNumber: open?.jobNumber ?? null };
}
