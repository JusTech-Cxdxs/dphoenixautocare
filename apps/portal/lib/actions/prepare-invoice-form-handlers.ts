'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { friendlyError } from '@/lib/errors';
import { PREPARED_STALE_NEXT, PreparedStaleError, staleShort } from '@/lib/prepare-invoice-core';
import { issuePreparedInvoice, savePreparedLines } from './prepare-invoice';

/** What the editor gets back when it is refused: the words, what changed since it opened, and the version now. */
export type PrepareRefused = { ok: false; error: string; changes?: string[]; version?: string };

function refused(err: unknown, fallback: string): PrepareRefused {
  if (err instanceof PreparedStaleError) return { ok: false, error: `${err.message} ${PREPARED_STALE_NEXT}`, changes: err.changes, version: err.version };
  return { ok: false, error: friendlyError(err, fallback, 'prepare-invoice-form-handlers') };
}

/** "Prepare the invoice": the editor's save (the same answer as the estimate's own save), checked against the version it opened. */
export async function savePreparedLinesAction(jobCardId: string, entry: unknown, version?: string): Promise<{ ok: true; lines: number; total: number; ids: string[]; version: string } | PrepareRefused> {
  try {
    const saved = await savePreparedLines(String(jobCardId), entry, version);
    revalidatePath(`/workshop/job-cards/${jobCardId}`);
    revalidatePath(`/workshop/job-cards/${jobCardId}/invoice`);
    return { ok: true, ...saved };
  } catch (err) {
    return refused(err, 'Could not save the invoice lines.');
  }
}

/** "Issue the invoice" on "Prepare the invoice": the lines on the screen saved and issued in one step, at the screen's total. */
export async function issuePreparedLinesAction(jobCardId: string, entry: unknown, version: string, shownTotalKobo: string, confirmZero: boolean): Promise<{ ok: true; href: string } | PrepareRefused> {
  let number = '';
  try {
    number = (await issuePreparedInvoice(String(jobCardId), { raw: entry, version, shownTotalKobo, confirmZero: confirmZero === true })).invoiceNumber;
  } catch (err) {
    return refused(err, 'Could not issue the invoice.');
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  return { ok: true, href: `/workshop/job-cards/${jobCardId}?status=invoice-issued&n=${encodeURIComponent(number)}#invoice` };
}

/** "Use the estimate as it is" (the job page): exactly the estimate and total that page showed. */
export async function issuePreparedInvoiceFormAction(formData: FormData) {
  const jobCardId = String(formData.get('jobCardId') ?? '');
  const back = String(formData.get('back') ?? '') === 'job' ? `/workshop/job-cards/${jobCardId}` : `/workshop/job-cards/${jobCardId}/invoice`;
  let number = '';
  try {
    number = (await issuePreparedInvoice(jobCardId, { version: formData.get('version'), shownTotalKobo: formData.get('shownTotalKobo'), confirmZero: formData.get('confirmZero') === 'on' })).invoiceNumber;
  } catch (err) {
    const message = err instanceof PreparedStaleError ? staleShort(err.changes) : friendlyError(err, 'Could not issue the invoice.', 'prepare-invoice-form-handlers');
    redirect(`${back}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  redirect(`/workshop/job-cards/${jobCardId}?status=invoice-issued&n=${encodeURIComponent(number)}#invoice`);
}
