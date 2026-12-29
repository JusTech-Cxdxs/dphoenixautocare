import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { depositThatStarts, paymentGoesAhead } from '../lib/started-on-payment-core';

/**
 * Row 17 with Stage 5's deposit rule: an advance taken at check-in counts towards the deposit and the total, but it
 * never starts a job by itself. Sending the estimate, opening the page or the deposit changing never moves the job:
 * only the customer's go-ahead, the MD's or Front Desk's one tap, or a payment recorded WHILE the estimate waits does.
 */
const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const fn = (src: string, name: string) => {
  const i = src.indexOf(`export async function ${name}(`);
  assert.ok(i >= 0, name);
  const j = src.indexOf('\nexport ', i + 10);
  return src.slice(i, j < 0 ? undefined : j);
};

test('an advance that already covers the deposit when the estimate is sent: the job waits for the customer', () => {
  // ₦20,000 paid at check-in; the estimate sent is ₦17,500 with a ₦12,250 (70%) deposit.
  const sent = { totalKobo: 1_750_000, depositKobo: 1_225_000 };
  assert.equal(depositThatStarts({ depositKobo: 1_225_000, totalKobo: 1_750_000, sent }), 1_225_000);
  // Nothing was recorded while it waited: there is no payment to decide on, so nothing goes ahead.
  assert.deepEqual(paymentGoesAhead({ waiting: false, depositKobo: 1_225_000, paidAfterKobo: 2_000_000, totalKobo: 1_750_000, sent }), { goesAhead: false, holdsPrice: false, why: 'not-waiting' });
  // Sending the estimate only marks it sent and the job waiting: it never starts the work or reads the money.
  const send = fn(read('lib/actions/workshop.ts'), 'notifyCustomerOfApprovedEstimate');
  assert.match(send, /data: \{ status: JobCardStatus\.AWAITING_CUSTOMER_APPROVAL \}/);
  assert.doesNotMatch(send, /startWorkIfReady|paymentGoesAhead|JobCardStatus\.IN_PROGRESS|workStartedAt/);
});

test('only a payment recorded while the estimate waits is weighed against the deposit; the rest needs the go-ahead', () => {
  const w = read('lib/actions/workshop.ts');
  const pay = w.slice(w.indexOf('async function recordPaymentNow('), w.indexOf('async function recordPaymentNow(') + 16000);
  // Waiting is read under the lock, at the moment of this payment.
  assert.match(pay, /const waiting = now\.status === JobCardStatus\.AWAITING_CUSTOMER_APPROVAL && Boolean\(now\.estimate\) && !now\.estimate!\.customerApprovedAt;/);
  assert.match(pay, /const advance = !jobCard\.estimate\?\.customerNotifiedAt \|\| roundedTotal <= 0;/);
  // startWorkIfReady moves a job only once the estimate went ahead (the customer, or a recorded go-ahead).
  const start = read('lib/customer-approval.ts');
  assert.match(start, /if \(!jc \|\| jc\.status !== JobCardStatus\.AWAITING_CUSTOMER_APPROVAL\) return false;/);
  assert.match(start, /if \(!workMayStart\(\{ approved: wentAhead\(jc\.estimate\), deposit, paid \}\)\) return false;/);
  // The job page reads the payments, never moves the job.
  assert.doesNotMatch(read('app/(app)/workshop/job-cards/[id]/page.tsx'), /startWorkIfReady|jobCard\.update/);
});
