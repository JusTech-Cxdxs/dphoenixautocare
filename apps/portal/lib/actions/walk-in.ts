'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { prisma } from '@ejo/database';
import { allows, myOrganisationId, orgWhere } from '@/lib/authz/server';
import { planTicks, tickedPositions, writeTicks } from '@/lib/check-in/ticks';
import { friendlyError } from '@/lib/errors';
import { logFailure } from '@/lib/log';
import { canFindPrivate, canRevealPrivate, withoutPrivateCustomers } from '@/lib/private-customers';
import { customerIdsByPhone, vehicleWithPlate } from '@/lib/match-keys-server';
import { customerName } from '@ejo/utils/customer-name';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { looksLikePhone } from '@ejo/utils/match-keys';
import { createJobCard, createVehicle, findOrCreateCustomer, requireUser, searchCustomers } from './workshop';
import { NeedsConfirmation, confirmedKinds } from '@/lib/skips-core';
import type { WalkInFormState, WalkInCustomerHit } from '@/lib/walk-in-state';
import { customerFormValues, customerInputFrom } from './customer-form-input';

/**
 * Quick check-in for walk-ins (/workshop/walk-in): one screen takes the customer, the vehicle (or "no plate")
 * and the complaints, and opens the Job Card. The three steps are saved one after the other; if a later step
 * fails, the earlier ones stay saved and the message says so (the form carries their ids, so pressing the
 * button again carries on from where it stopped and never makes a second customer or vehicle).
 */


const VEHICLE_KEYS = ['vehicleType', 'make', 'model', 'engineType', 'colour', 'plateNumber', 'noPlate', 'mileageAtCheckIn', 'visitType', 'supervisorId', 'technicianId'] as const;

const s = (f: FormData, k: string) => String(f.get(k) ?? '').trim();

/** Both permissions are needed: registering customers and vehicles, and opening Job Cards. Never a technician. */
async function mayCheckIn(): Promise<boolean> {
  return (await allows('workshop.customer.manage')) && (await allows('workshop.job_card.create'));
}

/**
 * A returning customer, found by phone (however it was typed: spaces, a leading 0 or +234), or by name, plate, system
 * number, company or job number (the same search as the customer picker): who they are and the vehicles they already
 * have here, to pick from before anything new is made. A private customer is offered only to someone who may find them.
 */
export async function findWalkInCustomers(query: string): Promise<WalkInCustomerHit[]> {
  await requireUser();
  if (!(await mayCheckIn())) return [];
  const q = String(query ?? '').trim();
  if (q.length < 2) return [];
  const fence = await orgWhere();
  const ids = looksLikePhone(q)
    ? await customerIdsByPhone(q, fence.organisationId ?? null, await canFindPrivate(), 5)
    : (await searchCustomers(q)).slice(0, 5).map((c) => c.id);
  if (!ids.length) return [];
  const reveal = await canRevealPrivate();
  const rows = await prisma.customer.findMany({
    where: { id: { in: ids }, ...fence, ...(await withoutPrivateCustomers()) },
    orderBy: { createdAt: 'desc' },
    take: 5,
    select: {
      id: true, title: true, fullName: true, isPrivate: true, privateNumber: true, phone: true, customerType: true,
      vehicles: { orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, make: true, model: true, year: true, plateNumber: true, workshopNumber: true, isPrivate: true } },
    },
  });
  return rows.map((c) => ({
    id: c.id,
    name: customerName(c, reveal),
    phone: c.isPrivate && !reveal ? null : c.phone,
    fleet: String(c.customerType) === 'ORGANIZATION',
    vehicles: c.vehicles.map((v) => ({ id: v.id, label: [v.make, v.model, v.year].filter(Boolean).join(' ') || 'Vehicle', tag: vehicleTag(v, reveal) })),
  }));
}

// A press of the button that arrives twice with the same attempt number (a double tap that got through) is answered
// with the first one's result: one customer, one vehicle, one Job Card. The form takes a new number after every answer,
// so pressing the button again after a failure is a new attempt.
const attempts = new Map<string, Promise<WalkInFormState>>();

export async function walkInAction(prev: WalkInFormState, f: FormData): Promise<WalkInFormState> {
  const user = await requireUser();
  const attempt = s(f, 'attempt');
  const key = attempt ? `${user.id}:${attempt}` : '';
  const earlier = key ? attempts.get(key) : undefined;
  if (earlier) return earlier;
  const run = runWalkIn(prev, f);
  if (key) {
    attempts.set(key, run);
    run.then(() => undefined, () => undefined).then(() => { setTimeout(() => attempts.delete(key), 3_000).unref?.(); });
  }
  return run;
}

async function runWalkIn(_prev: WalkInFormState, f: FormData): Promise<WalkInFormState> {
  const values: Record<string, string> = { ...customerFormValues(f) };
  for (const k of VEHICLE_KEYS) values[k] = s(f, k);
  const complaints = f.getAll('complaints').map((v) => String(v).trim());
  let savedCustomerId = s(f, 'savedCustomerId');
  let savedVehicleId = s(f, 'savedVehicleId');
  const confirmed = confirmedKinds(f);
  const keep = (error: string): WalkInFormState => ({ error, values, complaints, savedCustomerId, savedVehicleId, confirmed });
  // A one-tap warning (someone with this name is already here; a second open Job Card): nothing is lost, Continue goes on.
  const warn = (err: NeedsConfirmation): WalkInFormState => ({ ...keep(''), error: null, warning: err.warning });
  const me = await requireUser();
  if (!(await mayCheckIn())) return keep('You do not have permission to check a vehicle in.');
  // Phase 3: every required tick box is ticked with the customer before anything is saved (the server's own check).
  const organisationId = await myOrganisationId();
  const ticks = await planTicks(null, organisationId, tickedPositions(f.getAll('ticks')));
  if (!ticks.ok) return keep(`Nothing has been saved. ${ticks.message}`);

  // A customer picked from the phone look-up, and one of their vehicles, are used as they are: nothing new is made.
  const existingCustomerId = s(f, 'existingCustomerId');
  let existingVehicleId = s(f, 'existingVehicleId');
  if (existingCustomerId && !savedCustomerId) {
    const usable = await prisma.customer.findFirst({ where: { id: existingCustomerId, ...(await orgWhere()), ...(await withoutPrivateCustomers()) }, select: { id: true } });
    if (!usable) return keep('That customer is not available. Look them up again, or add them as new.');
    savedCustomerId = usable.id;
  }
  if (existingVehicleId && !savedVehicleId) {
    const own = savedCustomerId ? await prisma.customerVehicle.findFirst({ where: { id: existingVehicleId, customerId: savedCustomerId }, select: { id: true } }) : null;
    if (!own) return keep('That vehicle does not belong to this customer. Choose again.');
    savedVehicleId = own.id;
    existingVehicleId = own.id;
  }

  // A plate that is already registered, said before anything is saved: reuse it when it is this customer's, otherwise say whose it is not.
  const typedPlate = values.noPlate === 'yes' ? '' : values.plateNumber ?? '';
  if (typedPlate && !savedVehicleId) {
    const owner = await vehicleWithPlate(typedPlate);
    if (owner) {
      const fence = await orgWhere();
      const mine = await prisma.customerVehicle.findFirst({ where: { id: owner.id, customer: fence }, select: { id: true, customerId: true } });
      if (mine && savedCustomerId && mine.customerId === savedCustomerId) savedVehicleId = mine.id;
      else return keep(`The plate ${typedPlate} is already registered to a customer. Nothing has been saved. Look the customer up above (by phone, name or plate) and choose their vehicle, or check the plate.`);
    }
  }

  // 1. The customer.
  if (!savedCustomerId) {
    try {
      const { customer } = await findOrCreateCustomer(customerInputFrom(values, confirmed));
      savedCustomerId = customer.id;
    } catch (err) {
      if (err instanceof NeedsConfirmation) return warn(err);
      return keep(friendlyError(err, 'Could not save the customer.', 'walk-in'));
    }
  }

  // 2. The vehicle: with no plate (or "no plate" ticked) it gets the workshop's own number.
  if (!savedVehicleId) {
    try {
      const noPlate = values.noPlate === 'yes';
      const vehicle = await createVehicle({
        customerId: savedCustomerId,
        make: values.make || undefined,
        model: values.model || undefined,
        vehicleType: values.vehicleType === 'COMMERCIAL' ? 'COMMERCIAL' : 'PASSENGER',
        plateNumber: noPlate ? undefined : values.plateNumber || undefined,
        engineType: values.engineType || undefined,
        colour: values.colour || undefined,
        mileage: values.mileageAtCheckIn ? Number(values.mileageAtCheckIn) || undefined : undefined,
      });
      savedVehicleId = vehicle.id;
    } catch (err) {
      return keep(`The customer is saved. The vehicle could not be: ${friendlyError(err, 'Could not save the vehicle.', 'walk-in')}`);
    }
  }

  // 3. The Job Card.
  let jobCardId: string;
  try {
    const mileage = values.mileageAtCheckIn ? Number(values.mileageAtCheckIn) : undefined;
    const jobCard = await createJobCard({
      customerId: savedCustomerId,
      vehicleId: savedVehicleId,
      complaints,
      supervisorId: values.supervisorId ?? "",
      mileageAtCheckIn: Number.isFinite(mileage) ? mileage : undefined,
      technicianId: values.technicianId || undefined,
      isService: values.visitType === 'SERVICE',
      confirmed,
    });
    jobCardId = jobCard.id;
  } catch (err) {
    if (err instanceof NeedsConfirmation) return warn(err);
    return keep(`The customer and the vehicle are saved. The Job Card could not be opened: ${friendlyError(err, 'Could not open the Job Card.', 'walk-in')} Press the button again, or open the Job Card from Job Cards.`);
  }
  // The ticks are kept on the Job Card with their wording as it stood, and who ticked them. The Job Card is
  // open either way: a failure here is logged, and the boxes can still be ticked on the check-in Job Order.
  if (ticks.plan.boxes.length) {
    const opened = jobCardId;
    await prisma.user.findUnique({ where: { id: me.id }, select: { fullName: true } })
      .then((by) => prisma.$transaction((tx) => writeTicks(tx, { jobCardId: opened, ...ticks.plan }, { id: me.id, name: by?.fullName ?? 'Staff' })))
      .catch((err) => logFailure('Failed to save the check-in tick boxes', opened, err));
  }
  revalidatePath('/workshop/job-cards');
  revalidatePath('/crm');
  redirect(`/workshop/job-cards/${jobCardId}?status=job_card_created`);
}
