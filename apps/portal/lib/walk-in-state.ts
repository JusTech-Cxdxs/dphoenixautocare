/** The quick check-in form's state (kept out of the 'use server' file, which may only export async functions). */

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

