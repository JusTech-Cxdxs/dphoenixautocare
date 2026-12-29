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
  // The owner's rule of 28 December: the full deposit starts the job; anything else is recorded only.
  const sent = { totalKobo: 1_750_000, depositKobo: 1_225_000 };
  const base = { waiting: true, depositKobo: 1_225_000, totalKobo: 1_750_000, sent };
  assert.deepEqual(c.paymentGoesAhead({ ...base, paidAfterKobo: 1_225_000 }), { goesAhead: true, holdsPrice: true, why: 'started' }, 'the deposit in full');
  assert.deepEqual(c.paymentGoesAhead({ ...base, paidAfterKobo: 1_750_000 }).goesAhead, true, 'more than the deposit');
  assert.deepEqual(c.paymentGoesAhead({ ...base, paidAfterKobo: 1_224_999 }), { goesAhead: false, holdsPrice: false, why: 'short' }, 'a kobo short: recorded only');
  assert.equal(c.paymentGoesAhead({ ...base, depositKobo: 0, paidAfterKobo: 1_750_000, sent: { ...sent, depositKobo: 0 } }).why, 'no-deposit', 'no deposit required: recorded only, even paid in full');
  assert.equal(c.paymentGoesAhead({ ...base, waiting: false, paidAfterKobo: 1_225_000 }).why, 'not-waiting');
  assert.equal(c.paymentGoesAhead({ ...base, totalKobo: 1_800_000, depositKobo: 1_260_000, paidAfterKobo: 1_260_000 }).why, 'changed', 'the estimate changed since it was sent');
  // Round 5 (LOW): the deposit lowered since it was sent, the price unchanged: the deposit asked for still starts the job.
  assert.equal(c.paymentGoesAhead({ ...base, depositKobo: 875_000, paidAfterKobo: 1_225_000 }).why, 'started', 'the deposit lowered since it was sent: the deposit asked for is paid');
  assert.equal(c.paymentGoesAhead({ ...base, depositKobo: 875_000, paidAfterKobo: 875_000 }).why, 'short', 'the deposit lowered: the lower one alone is not what was asked');
  assert.equal(c.paymentGoesAhead({ ...base, depositKobo: 0, paidAfterKobo: 1_225_000 }).why, 'started', 'the deposit switched off since it was sent: the deposit asked for is paid');
  assert.equal(c.paymentGoesAhead({ ...base, depositKobo: 1_400_000, paidAfterKobo: 1_225_000 }).why, 'short', 'the deposit raised since it was sent: the lower one asked is not the full deposit now');
  assert.equal(c.paymentGoesAhead({ ...base, depositKobo: 1_400_000, paidAfterKobo: 1_400_000 }).why, 'started', 'the raised deposit in full (the price unchanged): the job starts');
  assert.equal(c.paymentGoesAhead({ ...base, paidAfterKobo: 1_225_000, sent: null }).why, 'changed', 'not known what was sent: recorded only');
  assert.deepEqual(c.sentFigures({ total: 17500, deposit: 12250 }), sent);
  assert.equal(c.sentFigures({ deposit: 1 }), null);
  assert.equal(c.sentFigures(null), null);
  assert.equal(c.PAYMENT_RECORDED_STILL_WAITING, 'Payment recorded. The job is still waiting for the customer.');
  assert.equal(c.startedOnPaymentWords(1, 'Accounts Person'), 'Started on a payment: ₦1.00 received, recorded by Accounts Person');
  assert.equal(c.historyActionOf({ action: 'estimate.customer_approved', metadata: { via: 'DEPOSIT' } }), 'estimate.started_on_payment', 'older entries read right too');
  assert.equal(c.historyActionOf({ action: 'estimate.customer_approved', metadata: { via: 'LINK' } }), 'estimate.customer_approved');
  const pay = read('portal/lib/actions/workshop.ts');
  assert.match(pay, /action: STARTED_ON_PAYMENT_ACTION, entityType: 'JobCard', entityId: jobCardId, metadata: \{ via: STARTED_ON_PAYMENT_VIA, amount: roundedAmount/);
  // Net payments (after refunds), all of them, read under the Job Card lock; the figures as sent from the history entry.
  const rp = pay.slice(pay.indexOf('async function recordPaymentNow'));
  assert.match(rp, /await lockExisting\(tx, 'jobCard', \[jobCardId\][\s\S]*const paidNow = paidNet\(now\.payments, now\.refunds\);[\s\S]*const afterNow = [\s\S]*const ahead = paymentGoesAhead\(\{[\s\S]{0,200}paidAfterKobo: toKobo\(afterNow\)/);
  assert.match(rp, /action: 'estimate\.customer_notified' \}, orderBy: \{ createdAt: 'desc' \}/);
  assert.match(rp, /sent: sentFigures\(sent\?\.metadata\)/);
  assert.match(pay, /metadata: \{ total: t\.total, deposit: t\.minimumDeposit \}/, 'what was sent is kept when it is sent');
  // Recorded only: no approval stored, no price kept, the person told the job still waits.
  assert.match(rp, /if \(approvesNow\) \{[\s\S]{0,600}customerApprovedVia: STARTED_ON_PAYMENT_VIA/);
  assert.match(rp, /stillWaiting: waiting && !approvesNow,/);
  assert.match(read('portal/lib/actions/workshop-form-handlers.ts'), /if \(stillWaiting\) redirect\(`\/workshop\/job-cards\/\$\{encodeURIComponent\(jobCardId\)\}\?status=payment_still_waiting#payment-still-waiting`\);/);
  assert.match(read('portal/app/(app)/workshop/job-cards/[id]/page.tsx'), /message=\{continueOffered \? PAYMENT_RECORDED_CONTINUE : PAYMENT_RECORDED_STILL_WAITING\}/);
  assert.doesNotMatch(pay, /action: 'estimate\.customer_approved', entityType: 'JobCard', entityId: jobCardId, metadata: \{ via: 'DEPOSIT'/);
  // Every place that words it.
  const page = read('portal/app/(app)/workshop/job-cards/[id]/page.tsx');
  assert.match(page, /goAheadHow\(estimate\) === 'payment' \? <span className="font-medium" data-testid="started-on-payment">\{startedOnPaymentWords\(/);
  // The history's words live in lib/activity-labels.ts (Stage 6), read through historyActionOf.
  assert.match(read('portal/lib/activity-labels.ts'), /'estimate\.started_on_payment': 'Started on a payment \(not the customer’s approval\)'/);
  assert.match(page, /actionLabel: workshopActionLabel\(historyActionOf\(entry\)\) \?\? securityActionLabel\(entry\.action\)/);
  assert.match(read('portal/components/print/EstimatePrintDocument.tsx'), /'estimate\.started_on_payment': 'Started on a payment/);
  assert.match(read('portal/app/print/job-cards/[id]/estimate/page.tsx'), /action: historyActionOf\(e\)/);
  assert.match(read('portal/lib/job-flow.ts'), /how === 'payment' \? 'Started on a payment \(not the customer’s approval\)'/);
  assert.match(read('portal/lib/exports/kinds.ts'), /answer: e\.customerDeclinedAt \? 'Declined' : GO_AHEAD_WORDS\[goAheadHow\(e\)\]/);
  assert.match(read('portal/lib/exports/kinds.ts'), /payment: 'Started on a payment'/);
  assert.match(read('portal/lib/enyo/tools/records.ts'), /customerApproved: approvedByCustomer/);
  assert.match(read('portal/lib/enyo/guide.ts'), /It is not the customer’s approval: the job shows “Started on a payment”/);
  assert.match(read('portal/lib/enyo/guide.ts'), /A smaller payment, or one where no deposit is required, is recorded only: the job keeps waiting for the customer/);
  assert.doesNotMatch(read('portal/lib/enyo/guide.ts'), /paying at the counter counts as their approval/);
});

test('the Client Portal words the go-ahead by how it was given', async () => {
  const s = read('website/lib/customer-portal/status.ts');
  assert.match(s, /how === 'payment' \? 'payment'/);
  assert.match(s, /how === 'recorded' \? 'recorded' : 'approved'/);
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
  assert.match(print, /wentAhead \? WENT_AHEAD\.status : estimateStatusWords\(goAhead, Boolean\(started\)\)/);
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

test('preparing and issuing invoices: the MD switches it for each role; the default is who issued them before; refused on every route', async () => {
  const c = await import('../lib/authz/catalogue');
  assert.deepEqual([...c.INVOICE_ROLES_BY_DEFAULT].sort(), ['finance-officer', 'front-desk-admin', 'workshop-manager']);
  assert.ok(c.ROLE_GRANTS.owner?.[c.INVOICE_ISSUE], 'the MD always');
  for (const [slug, g] of Object.entries(c.ROLE_GRANTS)) if (slug !== 'owner') assert.equal(g?.[c.INVOICE_ISSUE], undefined, `${slug}: only by the organisation's list`);
  assert.equal(c.issuesInvoices(['finance-officer'], undefined), true, 'Accounts by default');
  assert.equal(c.issuesInvoices(['workshop-manager'], undefined), true, 'the Manager by default');
  assert.equal(c.issuesInvoices(['front-desk-admin'], undefined), true, 'the Front Desk by default');
  assert.equal(c.issuesInvoices(['finance-officer'], ['front-desk-admin']), false, 'Accounts switched off');
  assert.equal(c.issuesInvoices(['receptionist'], ['receptionist']), true, 'switched on');
  assert.equal(c.issuesInvoices(['technician'], ['technician']), false, 'never a technician');
  assert.equal(c.issuesInvoices(['technician', 'finance-officer'], undefined), false, 'nor someone who also works on the vehicle');
  assert.ok(c.isOwnerOnlyKey('admin.approval_switches.set'), 'the switch is the MD’s alone');
  // No one gains or loses it on the day: the roles that issued invoices on main (payment.record or close.approve).
  const before = Object.keys(c.ROLE_GRANTS).filter((s) => s !== 'owner' && (c.ROLE_GRANTS[s]?.['workshop.payment.record'] || c.ROLE_GRANTS[s]?.['workshop.close.approve'])).sort();
  assert.deepEqual(before, [...c.INVOICE_ROLES_BY_DEFAULT].sort());
  const schema = read('../packages/database/prisma/schema.prisma');
  assert.match(schema, /invoiceRoles String\[\] @default\(\["finance-officer", "front-desk-admin", "workshop-manager"\]\)/);
  const sql = read('../scripts/predeploy/0034-invoice-roles.sql');
  assert.match(sql, /IF EXISTS \(SELECT 1 FROM information_schema\.columns WHERE table_schema = 'public' AND table_name = 'organisations' AND column_name = 'invoiceRoles'\) THEN\s*RETURN;/, 'once: a later deploy never switches a role back on');
  assert.match(sql, /p\."key" IN \('workshop\.payment\.record', 'workshop\.close\.approve'\)/, 'roles given those rights keep it');
  assert.match(sql, new RegExp(c.NEVER_CONTINUES_WITHOUT_APPROVAL.map((x) => `'${x}'`).join(', ')), 'never a role that works on the vehicle');
  // The server: granted from the organisation's list; every route asks for it.
  assert.match(read('portal/lib/authz/server.ts'), /issuesInvoices\([\s\S]{0,140}u\.organisation\.invoiceRoles\)\) \{\s*granted\[INVOICE_ISSUE\] = 'ALL';/);
  const inv = read('portal/lib/actions/invoices.ts');
  assert.match(inv.slice(inv.indexOf('async function requireBiller')), /await authorize\(INVOICE_ISSUE, undefined, where, /);
  assert.match(inv.slice(inv.indexOf('export async function canIssueInvoices')), /if \(!\(await allows\(INVOICE_ISSUE\)\)\) return false;/);
  const prep = read('portal/lib/actions/prepare-invoice.ts');
  assert.match(prep.slice(prep.indexOf('async function requirePreparer')), /await authorize\(INVOICE_ISSUE, undefined, where, /);
  assert.match(read('portal/lib/invoices.ts'), /if \(!\(await allows\(INVOICE_ISSUE\)\)\) return INVOICE_FIRST_SWITCHED_OFF;\s*try \{\s*const issued = await ensureInvoice\(jobCardId, issuedById\);/, 'check-out, close and release');
  assert.match(read('portal/lib/actions/workshop.ts'), /!\(await allows\(INVOICE_ISSUE\)\)\) throw new WorkshopActionError\(INVOICE_FIRST_SWITCHED_OFF\);\s*const issued = await ensureInvoice\(jobCardId, userId\);/, 'leaving on credit');
  assert.match(read('portal/app/(app)/workshop/job-cards/[id]/invoice/page.tsx'), /const switchedOff = await layoutGuard\(INVOICE_ISSUE, /);
  // The Roles screen: beside the other switch, the same MD-only key, compare-and-set and history.
  const roles = read('portal/lib/actions/roles.ts');
  assert.match(roles, /invoice: \{ column: 'invoiceRoles', key: INVOICE_ISSUE,/);
  assert.match(roles, /await authorize\('admin\.approval_switches\.set', undefined, `roles\.\$\{which\}_switch`, 'Only the MD switches this for a role\.'\);/);
  assert.match(roles, /updateMany\(\{ where: \{ id: role\.organisationId, \[column\]: \{ equals: list \} \}, data: \{ \[column\]: next \} \}\)/);
  assert.match(roles, /action: on \? 'role\.permission_granted' : 'role\.permission_revoked'[\s\S]{0,200}key: SWITCH\[which\]\.key/);
  assert.match(roles, /if \(key === INVOICE_ISSUE\) throw new Error/, 'not given in the role editor');
  assert.match(read('portal/app/(app)/roles/page.tsx'), /id="invoice-roles" testId="invoice-roles" rowTestId="invoice-role"[\s\S]{0,200}roles=\{invoiceRoles\} action=\{setInvoiceRoleFormAction\}/);
});
