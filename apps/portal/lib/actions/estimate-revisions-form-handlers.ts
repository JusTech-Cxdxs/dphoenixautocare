'use server';

import { redirect } from 'next/navigation';
import { throwIfRefused } from '@/lib/private-customers';
import { friendlyError } from '@/lib/errors';
import {
  addEstimateRevisionLine, approveEstimateRevision, askToRemoveApprovedLine, keepApprovedLine, recordEstimateRevisionAnswer, removeEstimateRevisionLine,
  sendEstimateRevisionBack, sendEstimateRevisionToCustomer, startEstimateRevision, submitEstimateRevision, withdrawEstimateRevision,
} from './estimate-revisions';

/**
 * Form handlers for the job's Estimate versions page: each runs the guarded
 * action and comes back to the page with a plain message, or the error in
 * words. Sending to the customer stays on the page (useActionState), so the
 * WhatsApp link with the secure approval link is shown once and never put
 * in an address.
 */

const str = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
const page = (id: string, q: string) => `/workshop/job-cards/${encodeURIComponent(id)}/revisions?${q}`;

async function run(id: string, work: () => Promise<unknown>, fallback: string, status: string): Promise<never> {
  let error = '';
  try {
    await work();
  } catch (err) {
    error = friendlyError(err, fallback, 'revisions');
  }
  redirect(page(id, error ? `error=${encodeURIComponent(error)}` : `status=${status}`));
}

export async function startEstimateRevisionFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, () => startEstimateRevision(id, str(f, 'reason')), 'Could not open the revision.', 'revision-started');
}
export async function addEstimateRevisionLineFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, () => addEstimateRevisionLine(str(f, 'revisionId'), {
    type: str(f, 'type'), description: str(f, 'description'), quantity: Number(str(f, 'quantity') || '1'), unitPrice: Number(str(f, 'unitPrice').replace(/[₦,\s]/g, '')),
    unitOfMeasure: str(f, 'unitOfMeasure'), section: str(f, 'section'),
  }), 'Could not add the line.', 'line-added');
}
export async function removeEstimateRevisionLineFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, () => removeEstimateRevisionLine(str(f, 'revisionId'), str(f, 'lineId')), 'Could not remove the line.', 'line-removed');
}
export async function askToRemoveApprovedLineFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, () => askToRemoveApprovedLine(str(f, 'revisionId'), str(f, 'lineItemId'), str(f, 'reason')), 'Could not mark the line to remove.', 'removal-asked');
}
export async function keepApprovedLineFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, () => keepApprovedLine(str(f, 'revisionId'), str(f, 'lineItemId')), 'Could not keep the line.', 'line-kept');
}
export async function submitEstimateRevisionFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  let error = '';
  let status = 'submitted';
  try {
    if ((await submitEstimateRevision(str(f, 'revisionId'))).mdApproved) status = 'md-approved';
  } catch (err) {
    error = friendlyError(err, 'Could not send it for approval.', 'revisions');
  }
  redirect(page(id, error ? `error=${encodeURIComponent(error)}` : `status=${status}`));
}
export async function approveEstimateRevisionFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, () => approveEstimateRevision(str(f, 'revisionId')), 'Could not approve the revision.', 'md-approved');
}
export async function sendEstimateRevisionBackFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, () => sendEstimateRevisionBack(str(f, 'revisionId'), str(f, 'reason')), 'Could not send it back.', 'sent-back');
}
export async function withdrawEstimateRevisionFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, () => withdrawEstimateRevision(str(f, 'revisionId')), 'Could not withdraw the revision.', 'withdrawn');
}
export async function recordEstimateRevisionAnswerFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  const answer = str(f, 'answer') === 'decline' ? 'decline' : 'approve';
  await run(id, () => recordEstimateRevisionAnswer(str(f, 'revisionId'), answer, str(f, 'via'), str(f, 'spokeWith'), str(f, 'note'), { changeKobo: f.get('shownChangeKobo') ?? undefined, newTotalKobo: f.get('shownNewTotalKobo') ?? undefined }), 'Could not record the answer.', answer === 'approve' ? 'customer-approved' : 'customer-declined');
}

export type RevisionSendState = { ok: boolean; message: string; whatsAppUrl?: string | null; at: number } | null;

export async function sendEstimateRevisionToCustomerAction(_prev: RevisionSendState, f: FormData): Promise<RevisionSendState> {
  try {
    const r = throwIfRefused(await sendEstimateRevisionToCustomer(str(f, 'revisionId')));
    const parts = [r.emailed ? 'Emailed to the customer.' : 'The customer has no email address, so nothing was emailed.'];
    parts.push(r.whatsAppUrl ? 'Now send it on WhatsApp from your phone.' : 'The customer has no phone number WhatsApp can use.');
    return { ok: true, message: parts.join(' '), whatsAppUrl: r.whatsAppUrl, at: Date.now() };
  } catch (err) {
    return { ok: false, message: friendlyError(err, 'Could not send it to the customer.', 'revisions'), at: Date.now() };
  }
}
