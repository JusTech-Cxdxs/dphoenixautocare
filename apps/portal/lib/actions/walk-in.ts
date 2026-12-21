'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { allows } from '@/lib/authz/server';
import { friendlyError } from '@/lib/errors';
import { createJobCard, createVehicle, findOrCreateCustomer, requireUser } from './workshop';
import { customerFormValues, customerInputFrom } from './customer-form-input';

/**
 * Quick check-in for walk-ins (/workshop/walk-in): one screen takes the customer, the vehicle (or "no plate")
 * and the complaints, and opens the Job Card. The three steps are saved one after the other; if a later step
 * fails, the earlier ones stay saved and the message says so (the form carries their ids, so pressing the
 * button again carries on from where it stopped and never makes a second customer or vehicle).
 */

export type WalkInFormState = {
  error: string | null;
  /** What was typed, so a failed step does not lose it. */
  values: Record<string, string>;
  complaints: string[];
  /** Already saved by an earlier press of the button. */
  savedCustomerId: string;
  savedVehicleId: string;
};

export const WALK_IN_EMPTY: WalkInFormState = { error: null, values: {}, complaints: [], savedCustomerId: '', savedVehicleId: '' };

const VEHICLE_KEYS = ['vehicleType', 'make', 'model', 'engineType', 'colour', 'plateNumber', 'noPlate', 'mileageAtCheckIn', 'visitType', 'supervisorId', 'technicianId'] as const;

const s = (f: FormData, k: string) => String(f.get(k) ?? '').trim();

/** Both permissions are needed: registering customers and vehicles, and opening Job Cards. Never a technician. */
async function mayCheckIn(): Promise<boolean> {
  return (await allows('workshop.customer.manage')) && (await allows('workshop.job_card.create'));
}

export async function walkInAction(_prev: WalkInFormState, f: FormData): Promise<WalkInFormState> {
  const values: Record<string, string> = { ...customerFormValues(f) };
  for (const k of VEHICLE_KEYS) values[k] = s(f, k);
  const complaints = f.getAll('complaints').map((v) => String(v).trim());
  let savedCustomerId = s(f, 'savedCustomerId');
  let savedVehicleId = s(f, 'savedVehicleId');
  const keep = (error: string): WalkInFormState => ({ error, values, complaints, savedCustomerId, savedVehicleId });
  await requireUser();
  if (!(await mayCheckIn())) return keep('You do not have permission to check a vehicle in.');

  // 1. The customer.
  if (!savedCustomerId) {
    try {
      const { customer } = await findOrCreateCustomer(customerInputFrom(values));
      savedCustomerId = customer.id;
    } catch (err) {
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
    });
    jobCardId = jobCard.id;
  } catch (err) {
    return keep(`The customer and the vehicle are saved. The Job Card could not be opened: ${friendlyError(err, 'Could not open the Job Card.', 'walk-in')} Press the button again, or open the Job Card from Job Cards.`);
  }
  revalidatePath('/workshop/job-cards');
  revalidatePath('/crm');
  redirect(`/workshop/job-cards/${jobCardId}?status=job_card_created`);
}
