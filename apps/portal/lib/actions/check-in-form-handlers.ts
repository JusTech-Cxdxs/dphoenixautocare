'use server';

import { redirect } from 'next/navigation';
import { friendlyError } from '@/lib/errors';
import { saveCheckIn, signCheckIn, type CheckInInput } from './check-in';
import { sendCheckInSummary } from '@/lib/check-in/summary';

export type CheckInFormState = { error: string | null; saved: boolean };

const str = (f: FormData, k: string) => String(f.get(k) ?? '');

/** The Job Order form: the answers come as one JSON field (the screen keeps them as you tap). */
export async function saveCheckInAction(_prev: CheckInFormState, f: FormData): Promise<CheckInFormState> {
  const jobCardId = str(f, 'jobCardId');
  let input: CheckInInput;
  try {
    input = JSON.parse(str(f, 'payload')) as CheckInInput;
    if (!input || typeof input !== 'object' || !Array.isArray(input.inventory) || !Array.isArray(input.warningLights)) throw new Error('shape');
  } catch {
    return { error: 'The form could not be read. Refresh the page and try again.', saved: false };
  }
  try {
    await saveCheckIn(jobCardId, input);
  } catch (err) {
    return { error: friendlyError(err, 'The Job Order could not be saved.', 'check-in-form-handlers'), saved: false };
  }
  return { error: null, saved: true };
}

/** The signatures: finishes the check-in, then sends the summary to the customer (once). */
export async function signCheckInFormAction(f: FormData): Promise<void> {
  const jobCardId = str(f, 'jobCardId');
  let error = '';
  let first = false;
  try {
    first = (await signCheckIn(jobCardId, { customerName: str(f, 'customerName'), customerSignature: str(f, 'customerSignature'), consultantId: str(f, 'consultantId'), consultantSignature: str(f, 'consultantSignature') })).completed;
  } catch (err) {
    error = friendlyError(err, 'The signatures could not be saved.', 'check-in-form-handlers');
  }
  if (error) redirect(`/workshop/job-cards/${jobCardId}/check-in?error=${encodeURIComponent(error)}#sign`);
  // The customer's copy: emailed once, and in the client portal from now on. Never in the way.
  const sent = first ? await sendCheckInSummary(jobCardId).catch(() => false) : false;
  redirect(`/workshop/job-cards/${jobCardId}?status=${sent ? 'check-in-done-sent' : 'check-in-done'}`);
}
