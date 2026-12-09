'use server';

import { redirect } from 'next/navigation';
import { friendlyError } from '@/lib/errors';
import { decideCreditNote, requestCreditNote } from './credit-notes';

/** <form action={...}> wrappers around lib/actions/credit-notes.ts, back to the Job Card's invoice. */

const str = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
const back = (id: string, q: string) => `/workshop/job-cards/${encodeURIComponent(id)}?${q}#invoice`;

async function run(id: string, work: () => Promise<unknown>, fallback: string, status: string): Promise<never> {
  let error = '';
  try {
    await work();
  } catch (err) {
    error = friendlyError(err, fallback, 'credit-notes');
  }
  redirect(back(id, error ? `error=${encodeURIComponent(error)}` : `status=${status}`));
}

export async function requestCreditNoteFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, () => requestCreditNote(str(f, 'invoiceId'), Number(str(f, 'amount').replace(/[₦,\s]/g, '')), str(f, 'reason')), 'Could not ask for the credit note.', 'credit-note-asked');
}

export async function approveCreditNoteFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, () => decideCreditNote(str(f, 'creditNoteId'), 'approve'), 'Could not approve the credit note.', 'credit-note-approved');
}

export async function declineCreditNoteFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, () => decideCreditNote(str(f, 'creditNoteId'), 'decline', str(f, 'note')), 'Could not decline the credit note.', 'credit-note-declined');
}
