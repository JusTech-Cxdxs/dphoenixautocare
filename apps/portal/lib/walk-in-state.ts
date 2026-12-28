import type { StepWarning } from '@/lib/skips-core';

/** The quick check-in form's state (kept out of the 'use server' file, which may only export async functions). */

export type WalkInFormState = {
  error: string | null;
  /** What was typed, so a failed step does not lose it. */
  values: Record<string, string>;
  complaints: string[];
  /** Already saved by an earlier press of the button. */
  savedCustomerId: string;
  savedVehicleId: string;
  /** A one-tap warning to continue past, and the ones already continued past. */
  warning?: StepWarning | null;
  confirmed?: string[];
};

export const WALK_IN_EMPTY: WalkInFormState = { error: null, values: {}, complaints: [], savedCustomerId: '', savedVehicleId: '' };


/** A returning customer found by phone, with the vehicles they already have here. */
export type WalkInCustomerHit = {
  id: string;
  name: string;
  phone: string | null;
  fleet: boolean;
  vehicles: { id: string; label: string; tag: string | null }[];
};
