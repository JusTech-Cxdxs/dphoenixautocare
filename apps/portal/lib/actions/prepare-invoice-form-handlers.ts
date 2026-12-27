'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { friendlyError } from '@/lib/errors';
import { issuePreparedInvoice, savePreparedLines } from './prepare-invoice';

/** "Prepare the invoice": the editor's save (the same answer as the estimate's own save). */
export async function savePreparedLinesAction(jobCardId: string, entry: unknown): Promise<{ ok: true; lines: number; total: number; ids: string[] } | { ok: false; error: string }> {
  try {
    const saved = await savePreparedLines(String(jobCardId), entry);
    revalidatePath(`/workshop/job-cards/${jobCardId}`);
    revalidatePath(`/workshop/job-cards/${jobCardId}/invoice`);
    return { ok: true, ...saved };
  } catch (err) {
    return { ok: false, error: friendlyError(err, 'Could not save the invoice lines.', 'prepare-invoice-form-handlers') };
  }
}

/** "Issue the invoice" and "Use the estimate as it is": exactly the total on the screen. */
export async function issuePreparedInvoiceFormAction(formData: FormData) {
  const jobCardId = String(formData.get('jobCardId') ?? '');
  const back = String(formData.get('back') ?? '') === 'job' ? `/workshop/job-cards/${jobCardId}` : `/workshop/job-cards/${jobCardId}/invoice`;
  let number = '';
  try {
    number = (await issuePreparedInvoice(jobCardId, formData.get('shownTotalKobo'), formData.get('confirmZero') === 'on')).invoiceNumber;
  } catch (err) {
    const message = friendlyError(err, 'Could not issue the invoice.', 'prepare-invoice-form-handlers');
    redirect(`${back}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  redirect(`/workshop/job-cards/${jobCardId}?status=invoice-issued&n=${encodeURIComponent(number)}#invoice`);
}
