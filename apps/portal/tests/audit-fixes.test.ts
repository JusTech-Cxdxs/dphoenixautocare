/**
 * Fixes from the independent review of the earlier stages: refunds count
 * approved credit notes; a QC can be saved before the road test is answered
 * (it cannot pass) and "Not performed" needs a real reason; the credit-note
 * button says what it does; a declined finding that could not be taken off
 * the estimate says so; a refused payment's words are not taken from the address.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { QC_FINAL, QC_ITEMS, ROAD_TEST_REASON_MIN, qcResult, type QcItemAnswer } from '../lib/workshop/qc-checklist';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

const allOk = (): QcItemAnswer[] => QC_ITEMS.map((i) => ({ code: i.code, answer: 'OK' as const }));
const finalYes = Object.fromEntries(QC_FINAL.map((f) => [f.code, 'YES']));

test('a refund counts approved credit notes: paid, less credit notes owed, less refunds already made', () => {
  const src = read('lib/actions/refunds.ts');
  // What the customer owes on an active Job Card is the total less approved credit notes, in the first read and again in the locked decision.
  assert.match(src, /customerOwes: jc\.status === 'CANCELLED' \? 0 : Math\.max\(0, round2\(jobCardTotals\(jc\.estimate, billingOf\(jc\)\)\.total - \(await creditedOnJobCard\(jc\.id\)\)\)\)/);
  assert.match(src, /tx\.creditNote\.findMany\(\{ where: \{ status: 'APPROVED', invoice: \{ jobCardId: t\.id \} \}/);
  assert.match(src, /Math\.max\(0, round2\(jobCardTotals\(fresh\.estimate, billingOf\(fresh\)\)\.total - creditedNow\)\)/);
  // Never more than was paid less refunds: the limit is still the remaining balance, checked twice.
  assert.match(src, /if \(amount > pos\.remaining\)/);
  assert.match(src, /toMinor\(amount\) > toMinor\(now\.remaining\)/);
  // The screen offers the same figure.
  assert.match(read('lib/actions/estimate-billing.ts'), /overpaid: Math\.max\(0, Math\.round\(\(paid - Math\.max\(0, totals\.total - \(await creditedOnJobCard\(jobCardId\)\)\)\) \* 100\) \/ 100\)/);
  assert.match(read('app/(app)/workshop/job-cards/[id]/page.tsx'), /customerOwes=\{jobCard\.status === 'CANCELLED' \|\| approvedCancellation \? 0 : owedTotal\}/);
});

test('QC: the road test is a required item that blocks a pass, but an incomplete check can be saved', () => {
  const unanswered = qcResult(allOk().map((a) => (a.code === 'q2-tyres' ? { ...a, answer: 'NOT_OK' as const } : a)), finalYes, 84500, null, null, null);
  assert.equal(unanswered.passed, false);
  assert.equal(unanswered.complete, false);
  assert.ok(unanswered.missing.includes('Road test (performed or not performed)'));
  assert.equal(unanswered.notOk.length, 1);
  assert.equal(qcResult(allOk(), finalYes, 84500, null, null, null).passed, false, 'nothing Not OK, but no road test answer: no pass');
  const src = read('lib/actions/quality-check.ts');
  assert.doesNotMatch(src, /Choose whether the road test was performed/, 'saving does not demand the road test');
  assert.doesNotMatch(src, /Enter the actual road-test distance in km/, 'a missing distance is listed, not a refusal');
  assert.match(src, /roadTestPerformed === false && \(p\.roadTestNotPerformedReason \?\? ''\)\.trim\(\)\.length < ROAD_TEST_REASON_MIN\) throw new QcError/);
  assert.match(src, /releaseBlockers|qcPassedFor|passedAt: passed/, 'the pass still decides the release');
});

test('"Not performed" needs a real reason (at least 10 characters once trimmed) to pass', () => {
  assert.equal(ROAD_TEST_REASON_MIN, 10);
  const pass = (reason: string | null) => qcResult(allOk(), finalYes, 84500, null, false, reason);
  assert.equal(pass('No time').passed, false);
  assert.ok(pass('No time').missing.includes('Reason road test was not performed'));
  assert.equal(pass('         ab         ').passed, false, 'spaces do not count');
  assert.equal(pass(null).passed, false);
  assert.equal(pass('Not authorised by the owner').passed, true);
  assert.equal(pass('0123456789').passed, true);
  assert.equal(pass('012345678 ').passed, false);
});

test('the credit-note form says what it does for the MD, and keeps the request words for everyone else', () => {
  const panel = read('components/CreditNotesPanel.tsx');
  assert.match(panel, /label=\{mayApprove \? 'Raise credit note' : 'Send to the MD'\}/);
  assert.match(panel, /mayApprove \? 'Raise a credit note' : 'Ask for a credit note'/);
  // The MD's request is not approved at once: it waits on its row for "Approve", so "Raise" is the true word.
  const action = read('lib/actions/credit-notes.ts');
  assert.match(action, /prisma\.creditNote\.create\(\{ data: \{ invoiceId: inv\.id, amount, reason, requestedById: user\.id \} \}\)/);
  assert.match(panel, /r\.status === 'REQUESTED' && mayApprove/);
});

test('declining a finding whose line could not be taken off the estimate says so in plain words', () => {
  const ex = read('lib/actions/examination.ts');
  assert.match(ex, /lineLeft = true;\s+lineLeftWhy = 'failed';/);
  assert.match(ex, /lineLeftWhy = 'approved'/);
  assert.match(read('lib/actions/stage3-form-handlers.ts'), /&lineLeft=\$\{\(r as \{ lineLeftWhy\?: string \}\)\.lineLeftWhy === 'failed' \? 'failed' : 'approved'\}/);
  const page = read('app/(app)/workshop/job-cards/[id]/examination/page.tsx');
  assert.match(page, /sp\.lineLeft === 'failed' \? 'Saved: the customer declined it, but its line could not be taken off the estimate\. Delete that line from the estimate yourself\./);
  assert.match(page, /already approved: take it off the estimate too/);
});

test('a refused payment: the address carries a flag, the words come from the person\'s own short-lived cookie, and they show even when the form is gone', () => {
  const flash = read('lib/payment-flash.ts');
  assert.match(flash, /maxAge: 120, httpOnly: true/);
  assert.match(flash, /v\.j === jobCardId/, 'only for this Job Card');
  assert.match(flash, /PAYMENT_ERROR_FALLBACK = 'The payment was not recorded\. Check the amount and try again\.'/);
  const page = read('app/(app)/workshop/job-cards/[id]/page.tsx');
  assert.match(page, /const paymentError = await readPaymentError\(id, paymentErrorFlag\);/);
  assert.match(page, /\{paymentError && !paymentErrorBesideForm \? \(\s*<div className="mt-4" data-testid="payment-error-top">/);
  assert.match(page, /const paymentErrorBesideForm = paymentsSectionShown && !\(estimateTotal > 0 && isPaidInFull\) && paymentFormMayShow;/);
});
