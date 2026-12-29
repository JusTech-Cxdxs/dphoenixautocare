'use server';

import { redirect } from 'next/navigation';
import { friendlyError } from '@/lib/errors';
import {
  approvePurchaseRequest, decidePurchaseExcess, givePurchaseCash, raisePurchaseRequest, recordPurchaseChange, rejectPurchaseRequest, reviewPurchaseRequest, setLineCosts,
} from './purchase-requests';

/**
 * Form handlers for Purchase Requests (the job's Purchases page and a
 * request's own page): each runs the guarded action and comes back with a
 * plain message, or the error in words.
 */

const str = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
/** Back to the page the form was on (only the workshop's own pages). */
const back = (f: FormData, fallback: string) => {
  const b = str(f, 'back');
  return /^\/workshop\/[A-Za-z0-9/_-]+$/.test(b) ? b : fallback;
};

async function run(to: string, work: () => Promise<unknown>, fallback: string, status: string): Promise<never> {
  let error = '';
  try {
    await work();
  } catch (err) {
    error = friendlyError(err, fallback, 'purchase-requests');
  }
  redirect(`${to}?${error ? `error=${encodeURIComponent(error)}` : `status=${status}`}`);
}

export async function raisePurchaseRequestFormAction(f: FormData) {
  const to = back(f, `/workshop/job-cards/${encodeURIComponent(str(f, 'jobCardId'))}/purchases`);
  await run(to, () => raisePurchaseRequest({ lineItemId: str(f, 'lineItemId'), purchaseType: str(f, 'purchaseType'), amount: str(f, 'amount'), note: str(f, 'note'), overrideReason: str(f, 'overrideReason') }), 'Could not raise the Purchase Request.', 'raised');
}
export async function reviewPurchaseRequestFormAction(f: FormData) {
  const id = str(f, 'requestId');
  await run(back(f, `/workshop/purchase-requests/${encodeURIComponent(id)}`), () => reviewPurchaseRequest(id), 'Could not review the request.', 'reviewed');
}
export async function approvePurchaseRequestFormAction(f: FormData) {
  const id = str(f, 'requestId');
  await run(back(f, `/workshop/purchase-requests/${encodeURIComponent(id)}`), () => approvePurchaseRequest(id, str(f, 'note')), 'Could not approve the request.', 'approved');
}
export async function rejectPurchaseRequestFormAction(f: FormData) {
  const id = str(f, 'requestId');
  await run(back(f, `/workshop/purchase-requests/${encodeURIComponent(id)}`), () => rejectPurchaseRequest(id, str(f, 'reason')), 'Could not turn the request down.', 'rejected');
}
export async function givePurchaseCashFormAction(f: FormData) {
  const id = str(f, 'requestId');
  await run(back(f, `/workshop/purchase-requests/${encodeURIComponent(id)}`), () => givePurchaseCash({ requestId: id, method: str(f, 'method'), collectorId: str(f, 'collectorId'), reference: str(f, 'reference') }), 'Could not record the cash given.', 'cash-given');
}
export async function recordPurchaseChangeFormAction(f: FormData) {
  const id = str(f, 'requestId');
  await run(back(f, `/workshop/purchase-requests/${encodeURIComponent(id)}`), () => recordPurchaseChange(id, str(f, 'amount')), 'Could not record the change.', 'change-recorded');
}
export async function decidePurchaseExcessFormAction(f: FormData) {
  const id = str(f, 'requestId');
  const decision = str(f, 'decision') === 'APPROVE' ? 'APPROVE' : 'DECLINE';
  await run(back(f, `/workshop/purchase-requests/${encodeURIComponent(id)}`), () => decidePurchaseExcess(id, decision, str(f, 'note'), str(f, 'method')), 'Could not record the decision.', decision === 'APPROVE' ? 'excess-approved' : 'excess-declined');
}
export async function saveLineCostsFormAction(f: FormData) {
  const jobCardId = str(f, 'jobCardId');
  const pairs: { lineItemId: string; amount: string }[] = [];
  for (const [k, v] of f.entries()) if (k.startsWith('cost-') && typeof v === 'string') pairs.push({ lineItemId: k.slice(5), amount: v });
  await run(`/workshop/job-cards/${encodeURIComponent(jobCardId)}/purchases`, () => setLineCosts(jobCardId, pairs), 'Could not save the cost prices.', 'costs-saved');
}
