/**
 * Stage 5, the tester's final round: a payment while the estimate waits (M5) and the LOW findings.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

test('M5: a payment while the estimate waits is "Started on a payment", never the customer’s approval; the rule lives in one place', async () => {
  const c = await import('../lib/started-on-payment-core');
  assert.deepEqual(c.PAYMENT_WHILE_WAITING, { startsWork: true, holdsPrice: true }, 'unchanged until the owner decides');
  assert.deepEqual(c.paymentGoesAhead({ waiting: true, qualifies: true }), { goesAhead: true, holdsPrice: true });
  assert.deepEqual(c.paymentGoesAhead({ waiting: false, qualifies: true }), { goesAhead: false, holdsPrice: false });
  assert.deepEqual(c.paymentGoesAhead({ waiting: true, qualifies: false }), { goesAhead: false, holdsPrice: false });
  // Either answer from the owner is a one-line change.
  assert.deepEqual(c.paymentGoesAhead({ waiting: true, qualifies: true }, { startsWork: false, holdsPrice: true }), { goesAhead: false, holdsPrice: false });
  assert.deepEqual(c.paymentGoesAhead({ waiting: true, qualifies: true }, { startsWork: true, holdsPrice: false }), { goesAhead: true, holdsPrice: false });
  assert.equal(c.startedOnPaymentWords(1, 'Accounts Person'), 'Started on a payment: ₦1.00 received, recorded by Accounts Person');
  assert.equal(c.historyActionOf({ action: 'estimate.customer_approved', metadata: { via: 'DEPOSIT' } }), 'estimate.started_on_payment', 'older entries read right too');
  assert.equal(c.historyActionOf({ action: 'estimate.customer_approved', metadata: { via: 'LINK' } }), 'estimate.customer_approved');
  const pay = read('portal/lib/actions/workshop.ts');
  assert.match(pay, /action: STARTED_ON_PAYMENT_ACTION, entityType: 'JobCard', entityId: jobCardId, metadata: \{ via: STARTED_ON_PAYMENT_VIA, amount: roundedAmount/);
  assert.doesNotMatch(pay, /action: 'estimate\.customer_approved', entityType: 'JobCard', entityId: jobCardId, metadata: \{ via: 'DEPOSIT'/);
  // Every place that words it.
  const page = read('portal/app/(app)/workshop/job-cards/[id]/page.tsx');
  assert.match(page, /startedOnPayment\(estimate\.customerApprovedVia\) \? <span className="font-medium" data-testid="started-on-payment">\{startedOnPaymentWords\(/);
  assert.match(page, /'estimate\.started_on_payment': 'Started on a payment \(not the customer’s approval\)'/);
  assert.match(page, /actionLabel: AUDIT_ACTION_LABEL\[historyActionOf\(entry\)\]/);
  assert.match(read('portal/components/print/EstimatePrintDocument.tsx'), /'estimate\.started_on_payment': 'Started on a payment/);
  assert.match(read('portal/app/print/job-cards/[id]/estimate/page.tsx'), /action: historyActionOf\(e\)/);
  assert.match(read('portal/lib/job-flow.ts'), /customerApprovedVia === 'DEPOSIT' \? 'Started on a payment \(not the customer’s approval\)'/);
  assert.match(read('portal/lib/exports/kinds.ts'), /e\.customerApprovedVia === 'DEPOSIT' \? 'Started on a payment' : 'Approved'/);
  assert.match(read('portal/lib/enyo/tools/records.ts'), /customerApproved: approvedByCustomer/);
  assert.match(read('portal/lib/enyo/guide.ts'), /It is not the customer’s approval: the job shows “Started on a payment”/);
  assert.doesNotMatch(read('portal/lib/enyo/guide.ts'), /paying at the counter counts as their approval/);
});

test('the Client Portal words the go-ahead by how it was given', async () => {
  const s = read('website/lib/customer-portal/status.ts');
  assert.match(s, /if \(via === 'DEPOSIT'\) return 'payment';/);
  assert.match(s, /if \(via === 'PHONE' \|\| via === 'WHATSAPP' \|\| via === 'IN_PERSON'\) return 'recorded';/);
  assert.match(s, /The workshop recorded on \$\{date\} that you agreed to the estimate\./);
  assert.match(s, /The work went ahead on your payment of \$\{date\}\./);
  const d = read('website/components/customer/ServiceDetail.tsx');
  assert.equal((d.match(/goAheadSentence\(item\.answer\.via, fmtDate\(item\.answer\.approvedAt\)\)/g) ?? []).length, 2);
  assert.doesNotMatch(d, /Thank you — you approved the estimate on \{/);
});

test('documents of a job done on the MD’s instruction never ask the customer to approve, nor say they did', async () => {
  const { estimateApprovalBox } = await import('../lib/pdf/document-props');
  const box = estimateApprovalBox({ approved: false, revised: false, extraWorkWaiting: false, continuedHow: 'MD_INSTRUCTION' });
  assert.equal(box.box?.eyebrow, 'WORK UNDER WAY');
  assert.doesNotMatch(box.box?.note ?? '', /approve/i);
  assert.equal(estimateApprovalBox({ approved: false, revised: false, extraWorkWaiting: false }).box, null, 'otherwise unchanged');
  const { asksToAgree } = await import('@ejo/utils/document-terms');
  assert.equal(asksToAgree('MD_INSTRUCTION'), false);
  assert.equal(asksToAgree('CUSTOMER_AGREED'), true);
  assert.equal(asksToAgree(null), true);
  assert.match(read('portal/lib/pdf/estimate-pdf.tsx'), /agreeLine=\{props\.agreeLine !== false\}/);
  assert.match(read('portal/lib/pdf/invoice-pdf.tsx'), /agreeLine=\{props\.agreeLine !== false\}/);
  assert.match(read('portal/lib/invoices.ts'), /agreeLine: asksToAgree\(inv\.jobCard\.continuedWithoutCustomerHow\)/, 'the invoice email');
  assert.match(read('portal/app/print/invoices/[id]/page.tsx'), /agreeLine=\{asksToAgree\(inv\.jobCard\.continuedWithoutCustomerHow\)\}/);
  assert.match(read('website/app/customer-portal/dashboard/services/jc/[id]/invoice/page.tsx'), /agreeLine=\{asksToAgree\(inv\.jobCard\.continuedWithoutCustomerHow\)\}/);
  const print = read('portal/components/print/EstimatePrintDocument.tsx');
  assert.match(print, /wentAhead \? WENT_AHEAD\.status : 'Approved'/);
  assert.match(print, /<DocumentTermsBlock terms=\{terms\} agreeLine=\{asksToAgree\(continuedHow\)\} \/>/);
  // The old link says "a newer one was sent to you" only when one was.
  const core = read('website/lib/estimate-approval-core.ts');
  assert.match(core, /const newer = await db\.estimateApprovalLink\.count\(\{ where: \{ estimateId: l\.estimateId, createdAt: \{ gt: l\.createdAt \} \} \}\);\s*return newer > 0 \? 'revoked' : 'not-waiting';/);
  assert.match(core, /if \(link\.revokedAt\) return \{ state: await revokedWhy\(prisma, link\) \};/);
});

test('LOW items: Terms-only change, frozen who pays, the continue key, a technician with a switched-on role, the refund chip', async () => {
  assert.match(read('website/lib/estimate-answer-words.ts'), /export const TERMS_CHANGED = 'Our Terms and Conditions have changed since you opened this page\./);
  assert.match(read('website/components/EstimateAnswerForm.tsx'), /now\.termsOnly \? 'Your total is unchanged' : 'Your new total'/);
  assert.match(read('portal/components/JobCardBillingPanel.tsx'), /if \(!settled && billing\.frozen\) \{/);
  assert.match(read('portal/lib/actions/estimate-billing.ts'), /frozen: openRevision \? revisionFreezesWhoPays\(openRevision\.number\) : null,/);
  assert.match(read('portal/app/(app)/roles/[id]/page.tsx'), /!isOwnerOnlyKey\(k\) && k !== CONTINUE_WITHOUT_APPROVAL/);
  const { continuesWithoutApproval } = await import('../lib/authz/catalogue');
  assert.equal(continuesWithoutApproval(['technician', 'receptionist'], ['receptionist']), false, 'a technician never, whatever else they hold');
  assert.equal(continuesWithoutApproval(['receptionist'], ['receptionist']), true);
  assert.match(read('portal/components/RefundsPanel.tsx'), /remaining <= 0 \? \(isCancelled \? 'Fully refunded' : refunded > 0 \? 'Refunded: nothing more is owed back' : 'Nothing owed back'\)/);
  // Both one-tap "Use the estimate as it is" forms (the job page and the release page) carry the version shown.
  for (const f of ['portal/app/(app)/workshop/job-cards/[id]/page.tsx', 'portal/app/(app)/workshop/job-cards/[id]/release/page.tsx']) {
    assert.match(read(f), /<input type="hidden" name="version" value=\{preparedVersionShown\} \/>/, f);
  }
  // Phone targets: 44 px.
  assert.match(read('portal/components/JobFlowPanel.tsx'), /const primary = 'min-h-11 /);
  assert.match(read('portal/components/JobFlowPanel.tsx'), /const secondary = 'min-h-11 /);
  assert.match(read('portal/components/WhatsAppLink.tsx'), /inline-flex min-h-11 items-center/);
  assert.match(read('portal/app/(app)/workshop/job-cards/[id]/page.tsx'), /className="flex min-h-11 w-full items-center justify-center[^"]*" data-testid="status-release-link"/);
  assert.match(read('portal/app/(app)/fleet/jobs/page.tsx'), /className="inline-flex min-h-11 items-center text-base font-semibold/);
  assert.match(read('portal/app/(app)/workshop/job-cards/page.tsx'), /href=\{`\/workshop\/job-cards\/\$\{jc\.id\}`\} className="inline-flex min-h-11 items-center/);
});
