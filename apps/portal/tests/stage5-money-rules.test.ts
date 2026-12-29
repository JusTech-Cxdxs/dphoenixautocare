/**
 * Stage 5 — the money rules.
 *
 *  28. Individuals pay at least the set share (default 80%) before release;
 *      the MD can release with less, giving a reason (in the history). The
 *      70% deposit before work stays behind its setting, off.
 *  29. Fleet credit: any number of payment days and a credit limit, easy to
 *      set; Owed and overdue for the MD; reminders before, on and after the
 *      due date (automatic email, one-tap WhatsApp), each one logged.
 *  30. Rework (comeback): linked to the original job; free or charged is the
 *      MD's decision; an unpaid original is flagged to the MD.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { jobFlowSteps } from '../lib/job-flow';
import { SNAPSHOT_ORDER, customerEligibility } from '../lib/recycle-bin/rules';
import { join } from 'node:path';
import {
  DEFAULT_RELEASE_MIN_PAID_PERCENT, FREE_REWORK_VIA, REWORK_CHARGE_LABEL, ageBand, daysOverdue, mayBeReworkOf, releaseMinPercent, releasePayment, releasePaymentText,
  owedRowMatches, reminderEmailable, reminderStage, reminderStageLabel,
} from '../lib/money-rules';
import { awaitingCreditLimit, isOnCredit, withinCreditLimit } from '../lib/credit-core';
import { paymentReminderWhen, renderCustomerPaymentReminderEmail } from '../lib/email-templates/customer-payment-reminder';
import { customerWhatsAppUrl, paymentReminderMessage } from '../lib/whatsapp-messages';
import { MD_ONLY_KEYS, OWNER_ONLY_KEYS, ROLE_GRANTS, decide, withheldFor, type Principal } from '../lib/authz/catalogue';

const ROOT = join(__dirname, '..', '..');
const REPO = join(ROOT, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const readRepo = (rel: string) => readFileSync(join(REPO, rel), 'utf8');
const naira = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function body(src: string, fn: string): string {
  const at = src.search(new RegExp(`(export )?async function ${fn}\\(`));
  assert.ok(at >= 0, `${fn} not found`);
  const next = src.indexOf('\nexport ', at + 10);
  return next === -1 ? src.slice(at) : src.slice(at, next);
}

const person = { customerType: 'INDIVIDUAL', minPaidPercent: 80, onCredit: false, withinLimit: true };
const company = { customerType: 'ORGANIZATION', minPaidPercent: 80 };

// ── 28. The release rule ────────────────────────────────────────────

test('individuals: at least 80% paid before release, compared in whole kobo', () => {
  assert.equal(DEFAULT_RELEASE_MIN_PAID_PERCENT, 80);
  const exact = releasePayment({ ...person, total: 100_000, paid: 80_000 });
  assert.equal(exact.kind, 'MIN_PAID');
  assert.equal(exact.met, true, '80% of ₦100,000.00 is exactly ₦80,000.00');
  assert.equal(exact.balance, 20_000);
  const short = releasePayment({ ...person, total: 100_000, paid: 79_999.99 });
  assert.equal(short.kind, 'BLOCKED');
  assert.equal(short.needed, 0.01, 'one kobo short');
  assert.equal(short.percentPaid, 79);
  // An odd total: 80% of ₦33,333.33 is ₦26,666.664, so ₦26,666.67 is needed (rounded up to the kobo).
  assert.equal(releasePayment({ ...person, total: 33_333.33, paid: 26_666.66 }).met, false);
  assert.equal(releasePayment({ ...person, total: 33_333.33, paid: 26_666.67 }).met, true);
  const full = releasePayment({ ...person, total: 50_000, paid: 50_000 });
  assert.equal(full.kind, 'FULL');
  assert.equal(full.balance, 0);
  assert.equal(releasePayment({ ...person, total: 0, paid: 0 }).kind, 'FULL', 'nothing to pay');
});

test('credit notes lower what is owed before the share is worked out', () => {
  const p = releasePayment({ ...person, total: 100_000, credited: 20_000, paid: 64_000 });
  assert.equal(p.owed, 80_000);
  assert.equal(p.met, true, '64,000 is 80% of 80,000');
  assert.equal(releasePayment({ ...person, total: 100_000, credited: 20_000, paid: 80_000 }).kind, 'FULL');
});

test('the share is a setting: 1–100, anything else means in full', () => {
  assert.equal(releaseMinPercent(80), 80);
  assert.equal(releaseMinPercent('70'), 70);
  for (const bad of [0, -5, 101, 'x', null, undefined, Number.NaN]) assert.equal(releaseMinPercent(bad), 100, String(bad));
  assert.equal(releasePayment({ ...person, minPaidPercent: 100, total: 1000, paid: 999.99 }).met, false);
  assert.equal(releasePayment({ ...person, minPaidPercent: 50, total: 1000, paid: 500 }).met, true);
});

test('organisations: on credit and within the limit, never by a share; over the limit only by the MD at release', () => {
  assert.equal(releasePayment({ ...company, total: 100_000, paid: 0, onCredit: true, withinLimit: true }).kind, 'CREDIT');
  // Over the limit stays blocked whoever approved the close: the MD's own tick at release (CREDIT_OVER_LIMIT) lets it go.
  assert.equal(releasePayment({ ...company, total: 100_000, paid: 0, onCredit: true, withinLimit: false }).kind, 'BLOCKED');
  const release = read('lib/actions/release.ts');
  assert.doesNotMatch(release, /closedOverLimit/);
  assert.match(release, /const overLimitTick = Boolean\(input\.overCreditLimit && view\.money\.onCredit && !view\.money\.withinLimit && !view\.money\.ruleMet\);\s*if \(overLimitTick && !\(await allows\('finance\.credit_terms\.set'\)\)\) throw new ReleaseError/);
  assert.match(release, /overLimitTick \? 'CREDIT_OVER_LIMIT' : 'MD_OVERRIDE'/);
  assert.match(release, /action: 'job_card\.release_over_credit_limit'/);
  assert.match(read('lib/actions/workshop.ts'), /if \(overCreditLimit && !\(await allows\('finance\.credit_terms\.set'\)\)\) \{/);
  assert.doesNotMatch(read('app/(app)/workshop/job-cards/[id]/page.tsx'), /a Manager can close it over the limit|only a Manager can close it/);
  const notOnCredit = releasePayment({ ...company, total: 100_000, paid: 90_000, onCredit: false, withinLimit: true });
  assert.equal(notOnCredit.kind, 'BLOCKED', 'a company not on credit pays in full, even at 90%');
  assert.equal(notOnCredit.needed, 10_000);
  assert.equal(releasePaymentText(notOnCredit, naira), '₦10,000.00 still to pay', 'never "at least 80%" for a company');
});

test('the release rule in words', () => {
  assert.equal(releasePaymentText(releasePayment({ ...person, total: 100_000, paid: 100_000 }), naira), 'Paid in full (₦100,000.00)');
  assert.equal(releasePaymentText(releasePayment({ ...person, total: 100_000, paid: 85_000 }), naira), '85% paid; ₦15,000.00 stays owed on the invoice');
  assert.equal(releasePaymentText(releasePayment({ ...person, total: 100_000, paid: 50_000 }), naira), '50% paid. At least 80% is needed before release: ₦30,000.00 more.');
  assert.equal(releasePaymentText(releasePayment({ ...company, total: 100_000, paid: 0, onCredit: true, withinLimit: true }), naira, 'Acme Logistics'), '₦100,000.00 on credit to Acme Logistics');
});

test('release: the rule on the server, the MD override with a reason in the history, the record of how it was met', () => {
  const src = read('lib/actions/release.ts');
  const view = body(src, 'getReleaseView');
  assert.match(view, /releasePayment\(/);
  assert.match(view, /creditedOnJobCard\(/, 'credit notes counted');
  const rel = body(src, 'releaseVehicle');
  assert.match(rel, /paymentOverrideReason/);
  assert.match(rel, /overrideReason\.length < 5\) throw/, 'a real reason, not a tick');
  assert.match(rel, /'job_card\.release_payment_override'/);
  assert.match(rel, /paymentRule/);
  assert.match(rel, /overrideReason/);
  const page = read('app/(app)/workshop/job-cards/[id]/release/page.tsx');
  assert.ok(page.includes('name="paymentOverrideReason"'));
  assert.ok(page.includes('minLength={5}'));
  // The setting, audited with the other billing settings; the 70% deposit before work stays off by default.
  const schema = readRepo('packages/database/prisma/schema.prisma');
  assert.match(schema, /releaseMinPaidPercent Int @default\(80\)/);
  assert.match(schema, /depositRequired\s+Boolean\s+@default\(false\)/);
  assert.match(body(read('lib/actions/organisation.ts'), 'updateBillingSettings'), /releaseMinPaidPercent < 1 \|\| releaseMinPaidPercent > 100/);
  assert.ok(read('app/(app)/organisation/page.tsx').includes('name="releaseMinPaidPercent"'));
});

test('a vehicle released owing leaves with its invoice due at once, so the reminders start', () => {
  const leave = body(read('lib/actions/workshop.ts'), 'leaveOnCredit');
  assert.match(leave, /paymentRule === 'MIN_PAID' \|\| release\?\.paymentRule === 'MD_OVERRIDE'/);
  assert.match(leave, /setInvoiceDueNow\(issued\.invoice\.id\)/);
  assert.match(read('lib/invoices.ts'), /export async function setInvoiceDueNow\(invoiceId: string\)/);
});

// ── 29. Fleet credit, Owed and overdue, reminders ───────────────────

test('reminder stages: 3 days before, on the day, 3 days after, then every 7 days', () => {
  const due = new Date('2026-12-10T09:00:00Z');
  const at = (iso: string) => reminderStage(due, new Date(iso));
  assert.equal(at('2026-12-06T09:00:00Z'), null, '4 days before: nothing yet');
  assert.equal(at('2026-12-07T09:00:00Z'), 'BEFORE');
  assert.equal(at('2026-12-09T22:30:00Z'), 'BEFORE', '23:30 in Lagos on the 9th: still the day before');
  assert.equal(at('2026-12-09T23:30:00Z'), 'DUE', '00:30 in Lagos on the 10th: the due date');
  assert.equal(at('2026-12-10T08:00:00Z'), 'DUE');
  assert.equal(at('2026-12-12T08:00:00Z'), 'DUE', '2 days late');
  assert.equal(at('2026-12-13T08:00:00Z'), 'AFTER_3');
  assert.equal(at('2026-12-19T08:00:00Z'), 'AFTER_3');
  assert.equal(at('2026-12-20T08:00:00Z'), 'AFTER_10');
  assert.equal(at('2026-12-27T08:00:00Z'), 'AFTER_17');
  assert.equal(reminderStageLabel('BEFORE'), 'Before the due date');
  assert.equal(reminderStageLabel('DUE'), 'On the due date');
  assert.equal(reminderStageLabel('AFTER_10'), '10 days overdue');
  assert.equal(reminderStageLabel('MANUAL'), 'Sent by staff');
});

test('days overdue are counted on Lagos calendar days', () => {
  const due = new Date('2026-12-10T12:00:00Z');
  assert.equal(daysOverdue(due, new Date('2026-12-10T22:59:00Z')), 0, '23:59 in Lagos: still the due date');
  assert.equal(daysOverdue(due, new Date('2026-12-10T23:00:00Z')), 1, 'midnight in Lagos: one day late');
  assert.equal(daysOverdue(due, new Date('2026-12-08T12:00:00Z')), -2);
});

test('the Owed and overdue age bands', () => {
  assert.equal(ageBand(-3), 'Not yet due');
  assert.equal(ageBand(0), 'Not yet due');
  assert.equal(ageBand(1), '1–30 days');
  assert.equal(ageBand(30), '1–30 days');
  assert.equal(ageBand(31), '31–60 days');
  assert.equal(ageBand(90), '61–90 days');
  assert.equal(ageBand(91), 'Over 90 days');
});

test('the reminder email and its WhatsApp text: when, how much, how to pay', () => {
  assert.deepEqual(paymentReminderWhen(-3, '11 November 2026'), { title: 'Due in 3 days', line: 'Payment is due on 11 November 2026, in 3 days.', tone: 'warning' });
  assert.equal(paymentReminderWhen(0, '11 November 2026').title, 'Due today');
  assert.equal(paymentReminderWhen(1, '11 November 2026').title, '1 day overdue');
  assert.equal(paymentReminderWhen(10, '11 November 2026').tone, 'danger');
  const html = renderCustomerPaymentReminderEmail({
    customerName: 'Acme Logistics', invoiceNumber: 'INV-2026-000014', jobNumber: 'JC-2026-000123', vehicleDescription: 'Toyota Hilux', issuedOn: '12 October 2026', dueOn: '11 November 2026', daysOverdue: 10,
    totalAmount: '₦124,700.00', balanceDue: '₦24,940.00', bankName: 'Example Bank', accountName: 'Example Workshop Ltd', accountNumber: '0123456789',
    dashboardUrl: 'https://www.example.com/customer-portal', logoUrl: 'https://www.example.com/logo.png', companyName: 'Example Workshop', branchName: 'Main branch',
  });
  for (const bit of ['Payment reminder', '₦24,940.00', '10 days overdue', 'INV-2026-000014 JC-2026-000123', '0123456789', 'Please do not reply']) assert.ok(html.includes(bit), bit);
  const text = paymentReminderMessage({
    customerName: 'Kemi Adeyemi', invoiceNumber: 'INV-2026-000014', jobNumber: 'JC-2026-000123', balance: 24940, dueOn: new Date('2026-11-11T10:00:00Z'), daysOverdue: 10,
    bank: { bankName: 'Example Bank', accountName: 'Example Workshop Ltd', accountNumber: '0123456789' }, portalUrl: 'https://www.example.com/p', workshop: { name: 'Example Workshop', phone: '0800 000 0000' },
  });
  assert.match(text, /^Hello Kemi,/);
  assert.ok(text.includes('It was due on 11 November 2026 and is now 10 days overdue.'));
  assert.ok(text.includes('Balance to pay: ₦24,940.00.'));
  assert.ok(text.includes('account 0123456789, quoting INV-2026-000014'));
  const noBank = paymentReminderMessage({ customerName: 'Acme Logistics', organisation: true, invoiceNumber: 'INV-1', jobNumber: 'JC-1', balance: 1, dueOn: new Date(), daysOverdue: -2, bank: null, portalUrl: null, workshop: { name: 'W', phone: null } });
  assert.match(noBank, /^Hello Acme Logistics,/);
  assert.ok(noBank.includes('in 2 days'));
  assert.ok(!noBank.includes('account'));
});

test('every reminder is logged on the invoice; the daily run sends each stage once', () => {
  const lib = read('lib/receivables.ts');
  const email = body(lib, 'emailPaymentReminder');
  assert.match(email, /tx\.invoiceReminder\.create\(/, 'logged before sending');
  assert.match(email, /autoKey: opts\.auto \? `\$\{invoiceId\}:\$\{opts\.stage\}` : null/, 'one automatic email per stage');
  assert.match(email, /code === 'P2002'/);
  assert.match(email, /invoiceReminder\.delete\(\{ where: \{ id: logId \} \}\)/, 'a failed send is tried again next day');
  const run = body(lib, 'sendDuePaymentReminders');
  assert.match(run, /m\.channel === 'EMAIL' && m\.stage === r\.stage/);
  assert.match(read('app/api/cron/pricing-alerts/route.ts'), /await sendDuePaymentReminders\(\)/);
  assert.match(read('app/api/cron/pricing-alerts/route.ts'), /recordJobRun\('payment-reminders', reminders\)/);
  assert.ok(read('lib/job-runs.ts').includes("key: 'payment-reminders'"));
  const actions = read('lib/actions/receivables.ts');
  const wa = body(actions, 'preparePaymentReminderWhatsApp');
  assert.match(wa, /channel: 'WHATSAPP', sentById: me\.id/);
  assert.match(wa, /'invoice\.payment_reminder_sent'/);
  assert.match(body(actions, 'emailPaymentReminderNow'), /'invoice\.payment_reminder_sent'/);
  // The schema: additive, one row per reminder.
  const schema = readRepo('packages/database/prisma/schema.prisma');
  assert.match(schema, /model InvoiceReminder \{/);
  assert.match(schema, /autoKey\s+String\?\s+@unique/);
  assert.match(schema, /@@map\("invoice_reminders"\)/);
});

test('Owed and overdue is the MD’s alone, on the page, in the actions and in the menu', () => {
  assert.ok(MD_ONLY_KEYS.includes('finance.receivables.view'));
  assert.ok(MD_ONLY_KEYS.includes('workshop.rework.decide'));
  const desk = withheldFor(['front-desk-admin'], null) ?? [];
  assert.ok(desk.includes('finance.receivables.view') && desk.includes('workshop.rework.decide'), 'held back from Front Desk (Admin)');
  assert.equal(withheldFor(['owner'], null), undefined, 'the MD has them');
  assert.equal(ROLE_GRANTS.owner?.['finance.receivables.view'], 'ALL');
  assert.match(read('app/(app)/workshop/owed/page.tsx'), /const refused = await layoutGuardRoute\('\/workshop\/owed'\);\s*if \(refused\) return refused;/);
  assert.ok(read('lib/authz/page-areas.ts').includes("{ url: '/workshop/owed', needs: ['finance.receivables.view'] }"), 'the page table');
  const actions = read('lib/actions/receivables.ts');
  for (const fn of ['getOwedAndOverdue', 'emailPaymentReminderNow', 'preparePaymentReminderWhatsApp']) assert.match(body(actions, fn), /authorize\(KEY/, fn);
  // The hub card follows the page rule (pageOpens), so only the MD sees it.
  assert.ok(read('app/(app)/workshop/page.tsx').includes("href: '/workshop/owed'"));
  const page = read('app/(app)/workshop/owed/page.tsx');
  for (const bit of ['By company', 'By invoice', 'Overdue only', 'Reminders sent', '<ReminderButtons']) assert.ok(page.includes(bit), bit);
});

test('fleet credit: any number of days up to 31, a limit, easy to set on the fleet page; credit notes counted in what is owed', () => {
  const form = read('components/crm/CreditTermsForm.tsx');
  assert.ok(form.includes('QUICK_TERMS_DAYS = [1, 2, 3, 7, 12, 14, 30, 31]'));
  assert.ok(form.includes('maxLength={2}'));
  assert.ok(read('app/(app)/fleet/[id]/page.tsx').includes('returnTo="fleet"'));
  assert.match(read('lib/actions/crm-form-handlers.ts'), /str\(f, 'returnTo'\) === 'fleet' \? `\/fleet\/\$\{encodeURIComponent\(id\)\}` : page\(id\)/, 'back to a fixed page only');
  // The one invoice reading (lib/receipt-money) takes approved credit notes off.
  assert.match(read('lib/credit.ts'), /invoiceMoney\(r\)/);
});

// ── 30. Rework ──────────────────────────────────────────────────────

test('rework: only a finished, collected job on the same vehicle', () => {
  assert.equal(mayBeReworkOf(null, 'v1'), 'No job card with that number was found.');
  assert.match(mayBeReworkOf({ vehicleId: 'v2', status: 'CLOSED' }, 'v1')!, /another vehicle/);
  assert.match(mayBeReworkOf({ vehicleId: 'v1', status: 'IN_PROGRESS' }, 'v1')!, /still open/);
  assert.equal(mayBeReworkOf({ vehicleId: 'v1', status: 'CHECKED_OUT' }, 'v1'), null);
  assert.equal(mayBeReworkOf({ vehicleId: 'v1', status: 'CLOSED' }, 'v1'), null);
  assert.deepEqual(Object.keys(REWORK_CHARGE_LABEL), ['FREE', 'CHARGED']);
});

test('rework: linked when opened, the MD told (and told plainly when the original is unpaid), invoiced only after the decision', () => {
  const create = body(read('lib/actions/workshop.ts'), 'createJobCard');
  assert.match(create, /findReworkOriginal\(input\.reworkOfJobNumber, input\.vehicleId\)/);
  assert.match(create, /reworkOfId: reworkOf\.id/);
  assert.match(create, /'job_card\.rework_opened'/);
  assert.match(create, /Rework opened, original not fully paid/);
  const decide = body(read('lib/actions/rework.ts'), 'decideRework');
  assert.match(decide, /authorize\('workshop\.rework\.decide', \{ branchId: j\.branchId \}/);
  assert.match(decide, /'job_card\.rework_decided'/);
  assert.match(decide, /billTo: 'CUSTOMER' \}, data: \{ billTo: 'INTERNAL'/, 'free: every line covered by us');
  assert.match(decide, /if \(j\.invoice\) throw/, 'not after the invoice');
  const inv = body(read('lib/invoices.ts'), 'issueInvoiceIn');
  assert.match(inv, /if \(rw\?\.reworkOfId && !rw\.reworkCharge\) return null;/, 'the invoice waits for the decision');
  // Stage 5: "Issue invoice" on an undecided rework says the MD decides first (never "refresh and try again").
  assert.match(read('lib/actions/invoices.ts'), /if \(jc\.reworkOfId && !jc\.reworkCharge\) throw new InvoiceActionError\('This is a rework: the MD decides first/);
  const panel = read('components/workshop/ReworkPanel.tsx');
  assert.ok(panel.includes('The original job is not fully paid'));
  assert.ok(panel.includes('Open a rework (comeback) for this job'));
  const schema = readRepo('packages/database/prisma/schema.prisma');
  assert.match(schema, /reworkOf\s+JobCard\?\s+@relation\("JobCardRework", fields: \[reworkOfId\], references: \[id\], onDelete: SetNull\)/);
});

// ── Review additions: every path to the gate, who holds what, the daily run ──

test('the 80% rule: individuals only; a fleet on credit leaves whatever is paid, within its limit', () => {
  // An individual is never "on credit": the share applies even if the flag were set.
  const flagged = releasePayment({ ...person, onCredit: true, total: 100_000, paid: 50_000 });
  assert.equal(flagged.kind, 'BLOCKED');
  assert.equal(flagged.needed, 30_000);
  // A fleet on credit is not held to the share: nothing paid, 10% paid, 79% paid all leave on credit within the limit.
  for (const paid of [0, 10_000, 79_000]) {
    const p = releasePayment({ ...company, total: 100_000, paid, onCredit: true, withinLimit: true });
    assert.equal(p.kind, 'CREDIT', String(paid));
    assert.equal(p.met, true);
    assert.equal(p.needed, 0);
  }
  // The share is only ever the setting: 70% set means 70% (the old deposit-before-work figure is not used here).
  assert.equal(releasePayment({ ...person, minPaidPercent: 70, total: 100_000, paid: 70_000 }).met, true);
  assert.equal(releasePayment({ ...person, minPaidPercent: 70, total: 100_000, paid: 69_999 }).met, false);
  // 79.99% is not 80%, and the percentage shown is never rounded up past the line.
  const nearly = releasePayment({ ...person, total: 100_000, paid: 79_999 });
  assert.equal(nearly.met, false);
  assert.equal(nearly.percentPaid, 79);
});

test('the 80% rule holds on every path to Checked Out: the release page, the release action, the close at release and a plain status change', () => {
  const rel = read('lib/actions/release.ts');
  // The release page reads the server's view; the form shows only to the MD, and the override only when the payment is all that is missing.
  const view = body(rel, 'getReleaseView');
  assert.match(view, /minPaidPercent: j\.branch\.businessUnit\.organisation\.releaseMinPaidPercent/);
  // Row 16: the MD alone, and with the quality check not passed both reasons may be needed at once.
  assert.match(view, /mayOverridePayment: md && !ruleMet && blockers\.some\(\(b\) => b\.startsWith\('Payment'\)\) && blockers\.every\(\(b\) => b\.startsWith\('Payment'\) \|\| b\.startsWith\('QC'\)\)/);
  const page = read('app/(app)/workshop/job-cards/[id]/release/page.tsx');
  assert.match(page, /\{!v\.released && \(v\.mayRelease \|\| v\.mayOverridePayment \|\| v\.mayOverrideQc\) \?/);
  // The action re-reads the view (never trusts the page), drops the payment blocker only for the credit tick or a real reason.
  const act = body(rel, 'releaseVehicle');
  assert.match(act, /const \{ job, user, md \} = await releasing\(jobCardId, 'release\.releaseVehicle'\)/);
  assert.match(act, /const view = await getReleaseView\(job\.id\)/);
  assert.match(act, /const overLimitTick = Boolean\(input\.overCreditLimit && view\.money\.onCredit && !view\.money\.withinLimit && !view\.money\.ruleMet\)/);
  assert.match(act, /const blockers = view\.blockers\.filter\(\(b\) => !\(\(overLimitTick \|\| overriding\) && b\.startsWith\('Payment'\)\) && !\(qcOverride && b\.startsWith\('QC'\)\)\)/);
  assert.match(act, /if \(blockers\.length\) throw new ReleaseError/);
  // The release record (with how the rule was met) is written BEFORE the close and the checkout, which check the money again.
  const recordAt = act.indexOf('tx.jobCardRelease.create(');
  assert.ok(recordAt > 0 && recordAt < act.indexOf('closeJobAlone(') && recordAt < act.indexOf('updateJobCardStatus('));
  assert.match(act, /prisma\.jobCardRelease\.delete\(\{ where: \{ id: created\.id \} \}\)/, 'a failed close or checkout undoes the release');
  const w = read('lib/actions/workshop.ts');
  // Close at release, the close request and the close approval all go through leaveOnCredit.
  assert.match(body(w, 'closeJobAlone'), /if \(!\(opts\?\.byRelease && inTheRelease\(jobCardId\)\)\) await authorize\(opts\?\.byRelease \? 'workshop\.vehicle\.release' : 'workshop\.job\.run_alone'/);
  assert.match(body(w, 'requestJobCardClose'), /if \(!paidInFull\(totalPaid, totalEstimate\)\) \{\s*await leaveOnCredit\(/);
  assert.match(body(w, 'approveCloseRequest'), /: await leaveOnCredit\(request\.jobCardId/);
  // A plain status change to Checked Out: the money first, then the MD, then the release record itself (the flag alone is not enough).
  const status = body(w, 'updateJobCardStatus');
  assert.match(status, /status === JobCardStatus\.CHECKED_OUT\s*&& jobCard\.status !== JobCardStatus\.CANCELLED\s*\) \{[\s\S]{0,600}await leaveOnCredit\(id, balanceDue\(totalEstimate, totalPaid\)/);
  assert.match(status, /return refuse\('workshop\.vehicle\.release', 'workshop\.updateJobCardStatus'/);
  assert.match(status, /const released = releasing \? await prisma\.jobCardRelease\.findUnique\(\{ where: \{ jobCardId: id \}, select: \{ id: true, qcOverrideReason: true \} \}\) : null;[\s\S]{0,300}if \(!released\) throw/);
  // leaveOnCredit: an individual (never on credit) leaves owing only after the MD's release with the share paid or the MD's reason.
  const leave = body(w, 'leaveOnCredit');
  assert.match(leave, /if \(!standing\.onCredit && !releasedOwing\) throw new WorkshopActionError\(o\.refusal\)/);
  assert.match(leave, /if \(o\.checkLimit && !standing\.withinLimit && !releasedOwing\)/);
  // The setting is an organisation setting, edited only through Billing & Tax.
  assert.match(read('lib/actions/organisation-form-handlers.ts'), /releaseMinPaidPercent: str\(formData, 'releaseMinPaidPercent'\) === '' \? undefined/);
});

test('the MD override is written to the activity history with the reason, the share paid and the share asked', () => {
  const act = body(read('lib/actions/release.ts'), 'releaseVehicle');
  assert.match(act, /const overriding = !view\.money\.ruleMet && !overLimitTick && overrideReason\.length > 0/);
  assert.match(act, /paymentRule === 'MD_OVERRIDE' \? overrideReason : null/);
  assert.match(act, /action: 'job_card\.release_payment_override', entityType: 'JobCard', entityId: job\.id, metadata: \{ reason: overrideReason, paid: view\.money\.paid, owed: view\.money\.balance, percentPaid: view\.money\.percentPaid, minPercent: view\.money\.minPercent \}/);
});

test('the owed list and the rework decision are the MD’s alone: no other role holds them by default, the Workshop Manager included', () => {
  for (const key of ['finance.receivables.view', 'workshop.rework.decide'] as const) {
    assert.equal(ROLE_GRANTS.owner?.[key], 'ALL', `owner: ${key}`);
    const holders = Object.entries(ROLE_GRANTS).filter(([, g]) => g?.[key]).map(([r]) => r).sort();
    // Front Desk (Admin) is given everything, then the MD-only keys are held back from it (withheldFor).
    assert.deepEqual(holders, ['front-desk-admin', 'owner'], key);
    assert.ok((withheldFor(['front-desk-admin'], null) ?? []).includes(key), `withheld from Front Desk: ${key}`);
    assert.ok((withheldFor(['front-desk-admin'], { frontDeskSeesMoney: true }, ['analytics', 'settings', 'it']) ?? []).includes(key), `whatever the MD grants: ${key}`);
    assert.equal(ROLE_GRANTS['workshop-manager']?.[key], undefined, `not the Workshop Manager: ${key}`);
  }
  const who = (roleSlugs: string[], extra: Partial<Principal> = {}): Principal => ({ userId: 'u', isSuperAdmin: false, roleSlugs, branchId: 'b1', departmentId: null, orgBranchIds: ['b1'], ...extra });
  for (const r of ['technician', 'workshop-manager', 'workshop-supervisor', 'receptionist', 'finance-officer']) {
    assert.equal(decide(who([r]), 'finance.receivables.view').allowed, false, `${r} does not see the owed list`);
    assert.equal(decide(who([r]), 'workshop.rework.decide', { branchId: 'b1' }).allowed, false, `${r} does not decide a rework`);
  }
  const desk = who(['front-desk-admin'], { withheld: withheldFor(['front-desk-admin'], null) });
  assert.equal(decide(desk, 'finance.receivables.view').allowed, false, 'Front Desk does not see the owed list');
  assert.equal(decide(desk, 'workshop.rework.decide', { branchId: 'b1' }).allowed, false, 'Front Desk does not decide a rework');
  assert.equal(decide(who(['owner']), 'finance.receivables.view').allowed, true);
  assert.equal(decide(who(['owner']), 'workshop.rework.decide', { branchId: 'b1' }).allowed, true);
  // Checked on the server: the page, every action, and the rework decision with the job's branch.
  assert.match(body(read('lib/actions/rework.ts'), 'decideRework'), /await seeJobCard\(j\.id, 'decideRework'\);\s*await authorize\('workshop\.rework\.decide'/);
  assert.match(body(read('lib/actions/rework.ts'), 'getReworkView'), /mayDecide: [^\n]*await allows\('workshop\.rework\.decide', \{ branchId: j\.branchId \}\)/);
});

test('the owed list only reaches invoices on Job Cards the person may see (jobReach)', () => {
  const actions = read('lib/actions/receivables.ts');
  assert.match(body(actions, 'getOwedAndOverdue'), /jobReach\(\), canRevealPrivate\(\), canFindPrivate\(\)\]\);[\s\S]{0,40}const all = await receivables\(\{ \.\.\.org, \.\.\.reach, jobCard: jobs,/);
  assert.doesNotMatch(actions, /reachWhere\('workshop\.job_card\.view'/);
  assert.match(body(actions, 'invoiceInReach'), /await seeJobCard\(inv\.jobCardId, where\)/);
});

test('the daily reminder run works with nobody signed in, and a reminder that fails is never logged as sent', () => {
  const lib = read('lib/receivables.ts');
  // Nothing that needs a signed-in person: names come from the invoice's own organisation and branch.
  for (const bad of ['getWorkshopOrgContext', 'whereIWork', 'requireUser', 'getPrincipal', 'getCurrentUser', "from '@/lib/auth'", 'authorize(']) assert.ok(!lib.includes(bad), bad);
  const email = body(lib, 'emailPaymentReminder');
  assert.match(email, /select: \{ organisationId: true, organisation: \{ select: \{ name: true \} \}, branch: \{ select: \{ name: true \} \}, customer: \{ select: \{ id: true, title: true, isPrivate: true/);
  assert.match(email, /companyName: org\.organisation\.name, branchName: org\.branch\.name/);
  assert.match(email, /if \(!reminderEmailable\(r\.email\)\) return \{ ok: false/, 'no address, or a placeholder: not sent, not logged');
  // The log row is removed when the send throws, and the result says it failed.
  assert.match(email, /catch \(err\) \{\s*if \(logId\) await prisma\.invoiceReminder\.delete\(\{ where: \{ id: logId \} \}\)[\s\S]{0,200}return \{ ok: false, reason: 'The email could not be sent/);
  // The run: today's stage, an address, not yet emailed at that stage; the rest are counted, not sent.
  const run = body(lib, 'sendDuePaymentReminders');
  assert.match(run, /rows\.filter\(\(r\) => r\.stage && r\.remindersOn && reminderEmailable\(r\.email\) && !r\.reminders\.some/);
  assert.match(run, /const batch = due\.slice\(done, done \+ REMINDER_BATCH\);/);
  assert.match(run, /sentById: null, auto: true/);
  // The cron route does no sign-in.
  const cron = read('app/api/cron/pricing-alerts/route.ts');
  for (const bad of ['getWorkshopOrgContext', 'whereIWork', 'requireUser']) assert.ok(!cron.includes(bad), `cron: ${bad}`);
});

test('a reminder goes only to a real address', () => {
  assert.equal(reminderEmailable('fleet@example.com'), true);
  assert.equal(reminderEmailable('a@example.com, b@example.com'), true);
  for (const no of [null, undefined, '', '   ', 'no-email@no-login.invalid', 'x@customer.INVALID', 'a@no-login.invalid, b@no-login.invalid']) assert.equal(reminderEmailable(no), false, String(no));
  assert.match(read('app/(app)/workshop/owed/page.tsx'), /canEmail=\{reminderEmailable\(r\.email\)\}/);
});

test('the one-tap WhatsApp reminder is a free wa.me link, logged with who and when before it is handed over', () => {
  const wa = body(read('lib/actions/receivables.ts'), 'preparePaymentReminderWhatsApp');
  const logAt = wa.indexOf('prisma.invoiceReminder.create(');
  assert.ok(logAt > 0 && logAt < wa.indexOf('whatsAppUrl: url'), 'logged before the link is returned');
  assert.match(wa, /const url = customerWhatsAppUrl\(/);
  assert.match(customerWhatsAppUrl({ phone: '0803 000 0000' }, 'Payment reminder') ?? '', /^https:\/\/wa\.me\/\d+\?text=Payment%20reminder$/, 'the free wa.me link, no paid API');
  assert.equal(customerWhatsAppUrl({ phone: null, altPhone: null }, 'x'), null);
});

test('rework: the MD alone is told, and an unpaid original is flagged even without an invoice', () => {
  const rw = read('lib/workshop/rework.ts');
  assert.match(rw, /export const REWORK_NOTICE_ROLES = \['owner'\] as const;/);
  const owed = body(rw, 'owedOnJob');
  assert.match(owed, /j\.invoice \? Number\(j\.invoice\.total\) - net\(j\.invoice\.creditNotes\) : jobCardTotals\(j\.estimate, billingOf\(j\)\)\.total/);
  const create = body(read('lib/actions/workshop.ts'), 'createJobCard');
  assert.match(create, /userIds: await mdPeopleOf\(org\.businessUnit\.organisationId\)/);
  assert.match(create, /\['Still owed on the original', nairaText\(reworkOf\.owed\)\]/);
  assert.match(read('components/workshop/ReworkPanel.tsx'), /v\.original\.unpaid \?/);
});

test('only the MD lets a fleet job go over its credit limit (on the server and on the page)', () => {
  const w = read('lib/actions/workshop.ts');
  assert.match(w, /export async function approveCloseRequest[\s\S]{0,4000}if \(overCreditLimit && !\(await allows\('finance\.credit_terms\.set'\)\)\) \{\s*throw new WorkshopActionError\('Only the MD can let a job go over the credit limit\.'\);/);
  const page = read('app/(app)/workshop/job-cards/[id]/page.tsx');
  assert.match(page, /mayGoOverCreditLimit \? \(\s*<label[^>]*>\s*<input type="checkbox" name="overCreditLimit" required \/>/);
  assert.match(page, /allows\('finance\.credit_terms\.set'\),\s*(\/\/[^\n]*\s*)*allows\(CONTINUE_WITHOUT_APPROVAL[^)]*\),\s*\]\);/);
  assert.match(page, /Over the credit limit: only the MD can let it go over, at the release\./);
});

test('a technician on a rework sees that the original is unpaid, never the amount', () => {
  const r = read('lib/actions/rework.ts');
  assert.match(r, /const handlesMoney = \(await allows\('workshop\.payment\.record'[\s\S]{0,120}\(await allows\('workshop\.rework\.decide'/);
  assert.match(r, /owed: handlesMoney \? owed : null, unpaid: owed > 0/);
  assert.equal(ROLE_GRANTS.technician?.['workshop.payment.record'], undefined);
  assert.match(read('components/workshop/ReworkPanel.tsx'), /v\.original\.owed !== null \?/);
});

// ── Phase 5: Stage 5 brought up to date with Phases 1 to 4 ─────────────

test('a free rework needs no customer approval: one press starts the work, nothing is charged, nothing is sent', () => {
  const rw = read('lib/actions/rework.ts');
  const start = body(rw, 'startFreeRework');
  assert.match(start, /if \(!j\.reworkOf \|\| j\.reworkCharge !== 'FREE'\) throw/, 'only a rework the MD made free');
  assert.match(start, /if \(!j\.estimate \|\| j\.estimate\.status !== 'MANAGER_APPROVED'\) throw/, 'the estimate is approved first');
  assert.match(start, /if \(j\.estimate\?\.customerApprovedVia === FREE_REWORK_VIA\) return;/, 'a double tap does nothing more');
  assert.match(start, /toKobo\(jobCardTotals\(money\.estimate, billingOf\(money\)\)\.total\) > 0\) throw/, 'nothing left charged to the customer');
  assert.match(start, /customerApprovedVia: FREE_REWORK_VIA/);
  assert.match(start, /status: JobCardStatus\.IN_PROGRESS, workStartedAt: new Date\(\)/);
  assert.match(start, /await revokeApprovalLinks\(tx, estimateId\);/, 'a link already sent stops working');
  assert.match(start, /'estimate\.customer_approval_not_needed'/, 'in the job history');
  assert.doesNotMatch(start, /sendEmail|whatsAppToCustomer|issueApprovalLink/, 'nothing goes to the customer');
  assert.equal(FREE_REWORK_VIA, 'FREE_REWORK');
  const panel = read('components/workshop/ReworkPanel.tsx');
  assert.ok(panel.includes('<SaveForm action={startFreeReworkFormAction}'), 'saving shows, and it cannot be sent twice');
  assert.ok(panel.includes('<SaveForm action={decideReworkFormAction}'));
  // The Client Portal does not show a free rework's start as the customer's own answer.
  assert.match(readRepo('apps/website/lib/customer-portal/data.ts'), /goAheadHow\(jc\.estimate\) !== 'free'/);
});

test('Owed and overdue pages at 25 or 50 with a search, and private clients follow Phase 2', () => {
  const page = read('app/(app)/workshop/owed/page.tsx');
  assert.ok(page.includes('readPaging(sp)'));
  assert.ok(page.includes('<ListPager basePath="/workshop/owed"'));
  assert.ok(page.includes('<LiveSearchInput'));
  const actions = read('lib/actions/receivables.ts');
  const get = body(actions, 'getOwedAndOverdue');
  assert.match(get, /\.\.\.\(find \? \{\} : \{ customer: \{ isPrivate: false \} \}\)/, 'not listed for someone who may not find private customers');
  assert.match(get, /new Date\(\), reveal\)/, 'named as this person may see them');
  for (const fn of ['emailPaymentReminderNow', 'preparePaymentReminderWhatsApp']) assert.match(body(actions, fn), /const refused = await privateContactRefusal\(inv\.customer\);/, fn);
  const lib = read('lib/receivables.ts');
  assert.match(lib, /customerName: customerName\(c, reveal\)/);
  assert.match(lib, /email: hidden \? null : c\.email, phone: hidden \? null : c\.phone/);
  // The daily run writes to a private client only when the MD switched reminders on for them.
  assert.match(body(lib, 'sendDuePaymentReminders'), /r\.stage && r\.remindersOn && reminderEmailable\(r\.email\)/);
  assert.match(lib, /remindersOn: !c\.isPrivate \|\| c\.privateReminders/);
  // The customer is greeted with their title (or the fleet's contact person).
  assert.match(body(lib, 'emailPaymentReminder'), /\.\.\.\(await addressee\(org\.customer\)\)/);
});

test('the credit terms form shows it is saving and cannot be sent twice; its tap targets are 44 px', () => {
  const form = read('components/crm/CreditTermsForm.tsx');
  assert.ok(form.includes('<SaveForm action={customerCreditTermsFormAction}'));
  assert.ok(form.includes('min-h-11 min-w-11'), 'the day chips');
});

test('Owed and overdue search: a private client is found only by Job Card number, P-number or workshop number without customer.private.find', () => {
  const row = { invoiceNumber: 'INV-2026-000041', jobNumber: 'JC-2026-000077', customerName: 'Adaeze Realname', companyName: null, plate: 'LAG123AA', isPrivate: true, privateRef: { privateNumber: 7, workshopNumber: 'DPX-V-0012' } };
  // Someone who may see but not find private clients (the Administrator) is shown the real name and plate: neither finds the row.
  for (const q of ['Adaeze', 'Realname', 'LAG123', 'INV-2026-000041']) assert.equal(owedRowMatches(row, q, false), false, q);
  for (const q of ['JC-2026-000077', '000077', 'P-0007', 'p7', 'P 7', 'DPX-V-0012']) assert.equal(owedRowMatches(row, q, false), true, q);
  assert.equal(owedRowMatches(row, 'P-0008', false), false);
  // The MD finds them by anything.
  for (const q of ['Adaeze', 'LAG123', 'INV-2026-000041']) assert.equal(owedRowMatches(row, q, true), true, q);
  // An ordinary customer: name, company, plate and numbers.
  const plain = { ...row, isPrivate: false, privateRef: null, companyName: 'Fleet Ltd' };
  for (const q of ['Adaeze', 'fleet', 'LAG123', 'INV-2026-000041']) assert.equal(owedRowMatches(plain, q, false), true, q);
  // The action uses it with the viewer's find permission.
  assert.match(read('lib/actions/receivables.ts'), /\(!q \|\| owedRowMatches\(r, q, find\)\)/);
});

// ── The owner's decision: credit terms are the MD's alone ──────────────

test('credit terms: an owner-only permission, held by the MD and by no other role, grant or Roles page', () => {
  const md = { userId: 'u', roleSlugs: ['owner'], isSuperAdmin: false } as unknown as Parameters<typeof decide>[0];
  assert.equal(decide(md, 'finance.credit_terms.set').allowed, true);
  for (const role of Object.keys(ROLE_GRANTS).filter((r) => r !== 'owner')) {
    const p = { userId: 'u', roleSlugs: [role], isSuperAdmin: false, extraGrants: { 'finance.credit_terms.set': 'ALL' } } as unknown as Parameters<typeof decide>[0];
    assert.equal(decide(p, 'finance.credit_terms.set').allowed, false, `${role}, even with the permission added to the role`);
  }
  assert.ok(OWNER_ONLY_KEYS.includes('finance.credit_terms.set'));
  assert.ok(MD_ONLY_KEYS.includes('finance.credit_terms.set'));
  assert.match(read('lib/actions/roles.ts'), /if \(isOwnerOnlyKey\(key\)\) throw new Error\('That decision is the MD’s alone and cannot be given to another role\.'\);/);
  assert.match(read('app/(app)/roles/[id]/page.tsx'), /!isOwnerOnlyKey\(k\)/);
});

test('credit terms: the server refuses all but the MD, during assist too; a limit is required; the history is saved with the change', () => {
  const fn = body(read('lib/actions/crm.ts'), 'setCustomerCreditTerms');
  assert.match(fn, /await refuseDuringAssist\('setCustomerCreditTerms'\);\s*await authorize\('finance\.credit_terms\.set'/);
  assert.doesNotMatch(fn, /workshop\.payment\.record|workshop\.close\.approve/);
  assert.match(fn, /if \(on && limit === null\) throw new CrmError\('Enter the credit limit: a company gets credit only up to a limit\.'\);/);
  assert.match(fn, /await prisma\.\$transaction\(async \(tx: Prisma\.TransactionClient\) => \{[\s\S]*FOR UPDATE[\s\S]*await tx\.customerCompany\.update\([\s\S]*await tx\.creditTermsChange\.create\(\{ data: \{ customerId: c\.id, changedById: me\.id, changedByName: who, changedAt: now, kind, fromDays, toDays, fromLimit, toLimit \} \}\);/);
  // The pages: the form and the history only for the MD; the terms as text for everyone who opens them.
  assert.match(read('lib/actions/crm.ts'), /async function mayGrantCredit\(\): Promise<boolean> \{\s*return allows\('finance\.credit_terms\.set'\);/);
  assert.match(read('lib/actions/fleet.ts'), /credit: await allows\('finance\.credit_terms\.set'\)/);
  const fleet = read('app/(app)/fleet/[id]/page.tsx');
  assert.doesNotMatch(fleet, /\{money \? <div><dt[^\n]*Credit limit/, 'the limit is shown whatever the money-totals setting');
  assert.match(fleet, /data-testid="fleet-terms-awaiting"/);
  assert.match(fleet, /<CreditTermsHistory rows=\{fleet\.creditHistory\} \/>/);
  assert.match(read('app/(app)/crm/customers/[id]/page.tsx'), /<CreditTermsHistory rows=\{a\.creditHistory\} \/>/);
});

/** Every source file of the portal that runs on the server or in the browser (no tests, no build output). */
function sourceFiles(dir = ROOT): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.next', '.test-out', 'tests', 'e2e', 'test-results', 'public'].includes(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

test('a company’s credit terms leave only through the MD’s save: every write to the company row, its delete, upsert, nested write or raw SQL is known', () => {
  // Any way the customer_companies row (and with it the terms) is written or removed, in any form.
  const WRITE = /customerCompany\??\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(|customerCompany\s*:\s*\{\s*(create|connectOrCreate|update|upsert|delete|disconnect|set)\b|customer_companies/g;
  const found: string[] = [];
  for (const file of sourceFiles()) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(WRITE)) found.push(`${file.slice(ROOT.length + 1)}: ${m[0].replace(/\s+/g, ' ')}`);
  }
  // Each one, and why it cannot take the terms away without the history.
  const KNOWN: Record<string, string> = {
    'lib/actions/crm.ts: customerCompany.update(': 'setCustomerCreditTerms itself, with its history row in the same transaction',
    'lib/actions/crm.ts: customerCompany.upsert(': 'updateCustomer keeps the row (name and tax ID only; the terms are not in its data)',
    'lib/actions/crm.ts: customerCompany.delete(': 'updateCustomer, refused while the row has any terms (checked below)',
    'lib/actions/crm.ts: customer_companies': 'the row locks (FOR UPDATE) in updateCustomer and setCustomerCreditTerms',
    'lib/credit-lock.ts: customer_companies': 'the company credit lock (FOR UPDATE NOWAIT): reads and locks the row, never writes it',
    'lib/actions/data-exchange.ts: customerCompany.createMany(': 'new customers only, with a name and tax ID (never terms)',
    'lib/workshop/demo/load.ts: customerCompany.update(': 'the demo workshop loader (sample data, not a person’s edit)',
    'lib/workshop/demo/load.ts: customerCompany.create(': 'the demo workshop loader (sample data, not a person’s edit)',
    'lib/demo/people-load.ts: customerCompany: { create': 'demo customers created with a company name only',
    'lib/workshop/demo/load.ts: customerCompany: { create': 'the demo workshop loader (sample data, not a person’s edit)',
  };
  const unknown = [...new Set(found)].filter((f) => !(f in KNOWN));
  assert.deepEqual(unknown, [], 'a new way to write or remove the company row: make sure it keeps the terms, then list it here');
  assert.doesNotMatch(read('lib/actions/data-exchange.ts'), /paymentTermsDays|creditLimit|creditApproved/);
  // updateCustomer: no edit removes a company with credit terms or makes it an individual, checked on the locked row.
  const edit = body(read('lib/actions/crm.ts'), 'updateCustomer');
  assert.match(edit, /tx\.customerCompany\.upsert\(\{ where: \{ customerId: before\.id \}, create: \{ customerId: before\.id, companyName, taxId \}, update: \{ companyName, taxId \} \}\)/, 'the edit writes the name and tax ID only, never the terms');
  assert.doesNotMatch(edit, /creditApproved(At|ById)\s*:(?!\s*Date \| null)/, 'never writes the approval (it only reads it, typed)');
  const guard = edit.indexOf('if (!companyName && company) {');
  assert.ok(guard > 0 && guard < edit.indexOf('tx.customerCompany.delete('), 'the guard comes before the delete, in the same transaction');
  // Terms that give credit hold it; terms that give none leave with the company, with a REMOVED history row (LOW 6).
  assert.match(edit, /SELECT "paymentTermsDays", "creditLimit", "creditApprovedAt" FROM "customer_companies" WHERE "customerId" = \$\{before\.id\} FOR UPDATE`;\s*if \(held && isOnCredit\('ORGANIZATION', held\)\) throw new CrmError\(KEEPS_CREDIT_TERMS\);/);
  assert.match(body(read('lib/actions/crm.ts'), 'setCustomerCreditTerms'), /SELECT "id" FROM "customer_companies" WHERE "customerId" = \$\{c\.id\} FOR UPDATE/);
  // The Recycle bin: a company with terms is never binned; the history goes into the bin with the customer and comes back.
  assert.deepEqual(customerEligibility({ jobCards: 0, vehicleServices: 0, warranties: 0, warrantyClaims: 0, gateExits: 0, roadTests: 0, signedIn: false, creditTerms: true }).eligible, false);
  const bin = read('lib/recycle-bin/server.ts');
  assert.match(bin, /NOT: \{ customerCompany: \{ is: \{ OR: \[\{ paymentTermsDays: \{ not: null \} \}, \{ creditLimit: \{ not: null \} \}\] \} \} \}/);
  assert.equal((bin.match(/'creditTermsChange'\)/g) ?? []).length, 2, 'both snapshots keep the history');
  assert.ok(SNAPSHOT_ORDER.Customer.includes('creditTermsChange'));
});

test('no terms, or days with no limit (rows from before), means no credit: pay in full before release', () => {
  const approved = new Date();
  assert.equal(isOnCredit('ORGANIZATION', null), false);
  assert.equal(isOnCredit('ORGANIZATION', { paymentTermsDays: 30, creditLimit: 500000, creditApprovedAt: approved }), true);
  assert.equal(isOnCredit('ORGANIZATION', { paymentTermsDays: 30, creditLimit: null, creditApprovedAt: approved }), false, 'days with no limit: no credit');
  assert.equal(awaitingCreditLimit('ORGANIZATION', { paymentTermsDays: 30, creditLimit: null, creditApprovedAt: approved }), true);
  assert.equal(awaitingCreditLimit('ORGANIZATION', { paymentTermsDays: 30, creditLimit: 0, creditApprovedAt: approved }), false);
  assert.equal(withinCreditLimit(1, null), false, 'no limit never fits');
  const notOnCredit = releasePayment({ ...company, total: 100_000, paid: 99_000, onCredit: false, withinLimit: true });
  assert.equal(notOnCredit.met, false);
});

// ── Never charge more than the customer agreed to (one shared rule) ──

test('the price agreed: a table of the shared rule (lib/approved-price-core priceVerdict)', async () => {
  const { priceVerdict, agreedKobo, workHasStarted } = await import('../lib/approved-price-core');
  const at = new Date('2026-03-01T09:00:00Z');
  const base = { rework: true, status: 'IN_PROGRESS', workStartedAt: at as Date | null, approvedAt: null as Date | null, approvedVia: null as string | null, approvedTotal: null as unknown, mdInstruction: false as boolean };
  const K = (n: number) => n * 100;
  type Row = [string, Partial<typeof base>, number, number, 'charge' | 'line' | 'invoice', 'ok' | 'refused' | 'asks-again'];
  const rows: Row[] = [
    // Reworks: no approval, an approval while free, or one with no price kept count as ₦0.
    ['rework, started by a skipped step, undecided, no approval: Charged', {}, 0, 17_500, 'charge', 'refused'],
    ['rework, started free (no approval needed): Charged', { approvedAt: at, approvedVia: 'FREE_REWORK', approvedTotal: 0 }, 0, 17_500, 'charge', 'refused'],
    ['rework, approved ₦0 by phone while free, started: Charged', { approvedAt: at, approvedVia: 'PHONE', approvedTotal: 0 }, 0, 17_500, 'charge', 'refused'],
    ['rework, approved ₦0 by the emailed link, started: Charged', { approvedAt: at, approvedVia: 'LINK', approvedTotal: '0.00' }, 0, 17_500, 'charge', 'refused'],
    ['rework, approved ₦0 in the client portal, started: Charged', { approvedAt: at, approvedVia: 'PORTAL', approvedTotal: 0 }, 0, 17_500, 'charge', 'refused'],
    ['rework, approved before the price was kept, started: Charged', { approvedAt: at, approvedVia: 'PHONE', approvedTotal: null }, 0, 17_500, 'charge', 'refused'],
    ['rework, approved ₦17,500, then Free, then Charged again, started', { approvedAt: at, approvedVia: 'PHONE', approvedTotal: 17_500 }, 0, 17_500, 'charge', 'ok'],
    ['rework, approved ₦17,500, Charged to ₦17,500.01', { approvedAt: at, approvedVia: 'PHONE', approvedTotal: 17_500 }, 0, 17_500.01, 'charge', 'refused'],
    ['rework, not started, approved ₦0: Charged asks the customer again', { status: 'AWAITING_CUSTOMER_APPROVAL', workStartedAt: null, approvedAt: at, approvedVia: 'PHONE', approvedTotal: 0 }, 0, 17_500, 'charge', 'asks-again'],
    ['rework, not started, no approval: Charged', { status: 'CHECKED_IN', workStartedAt: null }, 0, 17_500, 'charge', 'ok'],
    ['rework, status before the work but workStartedAt set (a step skipped back): started', { status: 'AWAITING_CUSTOMER_APPROVAL', approvedAt: null }, 0, 17_500, 'charge', 'refused'],
    ['rework, a line moved to the customer after a ₦0 approval, started', { approvedAt: at, approvedVia: 'LINK', approvedTotal: 0 }, 0, 15_000, 'line', 'refused'],
    ['rework invoice above the approved ₦0', { approvedAt: at, approvedVia: 'PHONE', approvedTotal: 0 }, 17_500, 17_500, 'invoice', 'refused'],
    ['rework invoice at ₦0', { approvedAt: at, approvedVia: 'FREE_REWORK', approvedTotal: 0 }, 0, 0, 'invoice', 'ok'],
    ['rework invoice within the approved ₦17,500', { approvedAt: at, approvedVia: 'PORTAL', approvedTotal: 17_500 }, 17_500, 17_500, 'invoice', 'ok'],
    // Ordinary jobs.
    ['job, approved ₦2,500 in the portal: goodwill ₦15,000 moved to the customer', { rework: false, approvedAt: at, approvedVia: 'PORTAL', approvedTotal: 2_500 }, 2_500, 17_500, 'line', 'refused'],
    ['job, approved ₦17,500: a line made goodwill (lower)', { rework: false, approvedAt: at, approvedVia: 'PHONE', approvedTotal: 17_500 }, 17_500, 2_500, 'line', 'ok'],
    ['job, approved ₦17,500, lowered, then moved back up to ₦17,500', { rework: false, approvedAt: at, approvedVia: 'PHONE', approvedTotal: 17_500 }, 2_500, 17_500, 'line', 'ok'],
    ['job, not approved yet: any change', { rework: false, status: 'AWAITING_CUSTOMER_APPROVAL', workStartedAt: null }, 2_500, 17_500, 'line', 'ok'],
    ['job, approval step skipped (no approval), started: any change (the owner’s decision)', { rework: false }, 2_500, 17_500, 'line', 'ok'],
    ['job, approved before the price was kept: reads as the total before the change; up refused', { rework: false, approvedAt: at, approvedVia: 'PHONE', approvedTotal: null }, 2_500, 17_500, 'line', 'refused'],
    ['job, approved before the price was kept: the same total is fine', { rework: false, approvedAt: at, approvedVia: 'PHONE', approvedTotal: null }, 17_500, 17_500, 'line', 'ok'],
    // Stage 5 (the owner's rule): the invoice is the last check on an ordinary job too; never above the approved price.
    ['job invoice: never above what the customer approved', { rework: false, approvedAt: at, approvedVia: 'PHONE', approvedTotal: 2_500 }, 17_500, 17_500, 'invoice', 'refused'],
    ['job invoice: within what the customer approved', { rework: false, approvedAt: at, approvedVia: 'PHONE', approvedTotal: 17_500 }, 17_500, 17_500, 'invoice', 'ok'],
    ['job invoice after the MD’s instruction: no price limit', { rework: false, approvedAt: null, approvedVia: null, approvedTotal: null, mdInstruction: true }, 17_500, 17_500, 'invoice', 'ok'],
  ];
  for (const [name, over, before, after, change, want] of rows) {
    const v = priceVerdict({ ...base, ...over }, { beforeKobo: K(before), afterKobo: K(after), change });
    const got = !v.ok ? 'refused' : v.clearApproval ? 'asks-again' : 'ok';
    assert.equal(got, want, name);
    if (!v.ok) assert.ok(v.reason.length > 20, `${name}: says why`);
  }
  assert.equal(agreedKobo({ ...base, approvedAt: at, approvedVia: 'PHONE', approvedTotal: '17500.00' }, 0), 1_750_000);
  assert.equal(workHasStarted({ status: 'CHECKED_IN', workStartedAt: null }), false);
  assert.equal(workHasStarted({ status: 'QUALITY_CHECK', workStartedAt: null }), true, 'a later status counts, however it got there');
  const ordinary = priceVerdict({ ...base, rework: false, approvedAt: at, approvedVia: 'PORTAL', approvedTotal: 2_500 }, { beforeKobo: K(2_500), afterKobo: K(17_500), change: 'line' });
  assert.ok(!ordinary.ok && ordinary.reason.includes('Extra work found'), 'the way to a higher price is named');
});

test('every approval keeps the price agreed, in its own transaction; a revision keeps the new total the customer was shown', () => {
  assert.match(read('lib/actions/customer-approval.ts'), /claimed\(won, [^;]+;[\s\S]{0,600}const kept = await keepApprovedPrice\(tx, estimateId, estimatePrice\);\s*if \(!shown \|\| !shownMatches\(shown\.totalKobo, kept\)/);
  assert.match(read('lib/actions/workshop.ts'), /customerApprovedVia: STARTED_ON_PAYMENT_VIA[\s\S]{0,300}if \(ahead\.holdsPrice\) await keepApprovedPrice\(tx, now\.estimate!\.id, estimatePrice\);/);
  assert.match(readRepo('apps/website/lib/estimate-approval-core.ts'), /if \(set\.count !== 1\) throw new Refused\('answered'\);[\s\S]{0,300}const kept = await keepApprovedPrice\(tx, estimateId, estimatePrice\);\s*if \(!shownMatches\(o\.shown\?\.totalKobo, kept\)\) throw new Refused\('changed'\);/);
  assert.match(readRepo('apps/website/lib/estimate-revision-core.ts'), /answerEstimateRevision\(tx, \{[^}]*priceOf: estimatePrice, shown: o\.shown, matches: shownMatches \}\)/);
  assert.match(read('lib/actions/estimate-revisions.ts'), /answerEstimateRevision\(tx, \{[^}]*priceOf: estimatePrice, shown, matches: shownMatches \}\)/);
  const rev = readRepo('packages/database/src/estimate-revision.ts');
  assert.doesNotMatch(rev, /agreedBefore \+ change/, 'never a sum of differences');
  assert.match(rev, /const agreed = r2\(Math\.max\(0, priceAfter \? o\.priceOf\(priceAfter\) : 0\)\);\s*if \(Math\.round\(agreed \* 100\) !== Math\.round\(prices\.after \* 100\)\) throw new RevisionAnswerRefused\('changed'\);/);
  assert.match(rev, /data: \{ version: rev\.number, customerApprovedTotal: agreed \}/);
  assert.match(read('lib/actions/rework.ts'), /customerApprovedVia: FREE_REWORK_VIA, customerApprovedTotal: 0,/);
  // Sending the estimate back clears the price with the approval.
  assert.match(read('lib/customer-approval.ts'), /customerApprovedTotal: null,\n\} as const;/);
  assert.match(readRepo('packages/database/prisma/schema.prisma'), /customerApprovedTotal     Decimal\?  @db\.Decimal\(12, 2\)/);
});

test('the decision, the line change and the invoice all ask the shared rule, inside the Job Card lock', () => {
  const rw = read('lib/actions/rework.ts');
  const decide = body(rw, 'decideRework');
  assert.match(decide, /await lockExisting\(tx, 'jobCard', \[j\.id\][^;]*;\s*await tx\.\$queryRaw`SELECT "id" FROM "estimates" WHERE "jobCardId" = \$\{j\.id\} FOR UPDATE`;/);
  assert.match(decide, /return withinApprovedPrice\(tx, j\.id, 'charge', async \(\) => \{/);
  assert.match(decide, /if \(setAside\) await writeAuditLog\(\{[^}]*action: 'estimate\.customer_approval_set_aside'/);
  assert.doesNotMatch(rw, /mayCharge: j\.estimate\?\.customerApprovedVia/, 'no marker test left');
  assert.match(rw, /mayCharge: charged\.ok,/);
  const bill = body(read('lib/actions/estimate-billing.ts'), 'setEstimateLineBillTo');
  assert.match(bill, /await lockExisting\(tx, 'jobCard', \[jc\.id\]\);[\s\S]{0,1200}return withinApprovedPrice\(tx, jc\.id, 'line', async \(\) => \{/);
  assert.doesNotMatch(bill, /FREE_REWORK_VIA/);
  const inv = body(read('lib/invoices.ts'), 'issueInvoiceIn');
  assert.match(inv, /const verdict = priceVerdict\([\s\S]{0,400}change: 'invoice' \}/);
  assert.ok(inv.indexOf('priceVerdict(') < inv.indexOf('tx.invoice.create('), 'checked before the invoice is made');
  const shared = read('lib/approved-price.ts');
  assert.match(shared, /const beforeKobo = await priceKoboOf\(tx, s\.estimateId\);[\s\S]*await apply\(\);\s*const afterKobo = await priceKoboOf\(tx, s\.estimateId\);/);
  assert.match(shared, /if \(!verdict\.ok\) throw new PriceAboveApproved\(verdict\.reason\);/);
  assert.match(shared, /await revokeApprovalLinks\(tx, s\.estimateId\);/, 'an open link is withdrawn when the approval is set aside');
  const panel = read('components/workshop/ReworkPanel.tsx');
  assert.match(panel, /\{v\.mayCharge \? <label className=\{pill\}><input type="radio" name="charge" value="CHARGED"/, 'Charged offered only when the server would accept it');
  assert.match(panel, /data-testid="rework-charge-refused">\{v\.chargeRefusal\}/);
  // A free rework takes no extra work; a covered line asked off in a revision counts at what the customer paid for it (₦0).
  const revs = read('lib/actions/estimate-revisions.ts');
  assert.match(body(revs, 'startEstimateRevision'), /if \(j\.reworkOfId && j\.reworkCharge === 'FREE'\) throw new RevisionError/);
  assert.match(body(revs, 'askToRemoveApprovedLine'), /const customerPays = isCustomerLine\(line\) \?/);
  // Never "the customer approved" on a free start; overpaid money stays visible.
  const flow = jobFlowSteps({
    status: 'IN_PROGRESS', createdAt: new Date(), inspectedAt: null, inspectionSkippedReason: null, inspectedByName: null, needsSignOff: false, supervisorSignedAt: null, supervisorName: null,
    technicianSignedAt: null, technicianName: null, workStartedAt: new Date(), readyForCollectionAt: null, checkedOutAt: null, closedAt: null, collectedByName: null,
    estimate: { status: 'MANAGER_APPROVED', managerApprovedAt: new Date(), customerNotifiedAt: null, customerApprovedAt: new Date(), customerApprovedVia: 'FREE_REWORK' },
  } as unknown as Parameters<typeof jobFlowSteps>[0]);
  assert.equal(flow.find((x) => x.key === 'approved')!.detail, 'Not needed: a free rework (nothing is charged)');
  assert.match(read('app/(app)/workshop/job-cards/[id]/page.tsx'), /OVERPAID: 'Paid more than owed — refund or credit due'/);
});

// ── What is owed covers every unpaid invoice: no cap before the paid ones are dropped ──

test('the database picks the unpaid invoices before any limit, with the same sum as invoiceMoney, in whole kobo', () => {
  const sql = read('lib/unpaid-invoices.ts');
  // Each amount in whole kobo, never below 0 (toKobo then Math.max(0, …)).
  assert.match(sql, /const kobo = \(col: Prisma\.Sql\) => Prisma\.sql`GREATEST\(ROUND\(\$\{col\} \* 100\), 0\)`;/);
  // total − min(total, approved credit notes) − max(0, payments − refunds), as owedFigures.
  assert.match(sql, /- LEAST\(\$\{kobo\(Prisma\.sql`i\."total"`\)\}, COALESCE\(\(SELECT SUM\(\$\{kobo\(Prisma\.sql`c\."amount"`\)\}\) FROM "credit_notes" c WHERE c\."invoiceId" = i\."id" AND c\."status" = 'APPROVED'\), 0\)\)/);
  assert.match(sql, /- GREATEST\(\s*COALESCE\(\(SELECT SUM\([^`]*`p\."amount"`\)\}\) FROM "payments" p WHERE p\."jobCardId" = i\."jobCardId"\), 0\)\s*- COALESCE\(\(SELECT SUM\([^`]*`r\."amount"`\)\}\) FROM "refunds" r WHERE r\."jobCardId" = i\."jobCardId"\), 0\),\s*0\)/);
  assert.match(sql, /WHERE \$\{scopeSql\(scope\)\} AND \$\{BALANCE_KOBO_SQL\} > 0`/);
  assert.match(sql, /j\."status" <> 'CANCELLED'/);
  assert.doesNotMatch(sql, /LIMIT|take:/, 'no cap on the unpaid invoices');
  // No stored "paid" column that could drift from the payments.
  assert.doesNotMatch(read('../../packages/database/prisma/schema.prisma').match(/model Invoice \{[\s\S]*?\n\}/)![0], /paidTotal|isPaid|paidAt\b|balance\s+Decimal/);
});

test('Owed, the credit limit and the reminder run read every unpaid invoice; the run works through all in batches', () => {
  const rec = read('lib/receivables.ts');
  const list = body(rec, 'receivables');
  assert.match(list, /const unpaid = await unpaidInvoiceBalances\(unpaidScope\(where, dueBy\)\);/);
  assert.match(list, /\{ id: \{ in: \[\.\.\.unpaid\.keys\(\)\] \} \}/);
  assert.doesNotMatch(list, /take:/, 'no cap on the rows');
  // Each row read with invoiceMoney, the same rule the database picked it by.
  assert.match(rec, /const \{ credited, paidToDate: paid, balance \} = invoiceMoney\(r\);/);
  const owed = body(read('lib/credit.ts'), 'owedOnInvoices');
  assert.match(owed, /await unpaidInvoiceBalances\(\{ customerId \}\)/);
  assert.doesNotMatch(owed, /take:/, 'no cap on a customer’s invoices');
  const run = body(rec, 'sendDuePaymentReminders');
  assert.doesNotMatch(run, /slice\(0, 200\)/, 'no 200 cap');
  assert.match(run, /while \(done < due\.length\) \{\s*if \(Date\.now\(\) - started > budgetMs\) break;/);
  assert.match(run, /if \(left > 0\) logFailure\('Payment reminders stopped for time; the rest go on the next run'/);
  assert.match(run, /return \{ checked: rows\.length, sent, skipped, failed, left \};/);
  // Once per stage, still: the unique autoKey on each automatic email.
  assert.match(rec, /autoKey: opts\.auto \? `\$\{invoiceId\}:\$\{opts\.stage\}` : null/);
  // The stage reached stays reached until the next one: a missed day is sent on the next run.
  assert.equal(reminderStage(new Date('2026-03-10T09:00:00Z'), new Date('2026-03-11T09:00:00Z')), 'DUE');
  assert.equal(reminderStage(new Date('2026-03-10T09:00:00Z'), new Date('2026-03-15T09:00:00Z')), 'AFTER_3');
  // The Owed page shows the exact figures it counted (the browser test reads them).
  assert.match(read('app/(app)/workshop/owed/page.tsx'), /data-owed=\{t\.owed\} data-overdue=\{t\.overdue\} data-invoices=\{t\.invoices\}/);
});

// ── The tester's findings on 87bf66c ──

test('M1: the MD’s release with less paid, and over the limit, are in the job’s history and on the release record; money-only', async () => {
  const page = read('app/(app)/workshop/job-cards/[id]/page.tsx');
  const labels = read('lib/activity-labels.ts'); // Stage 6 shares the trail's words with the news bar
  assert.match(labels, /'job_card\.release_payment_override': 'Released with less paid than the rule asks \(the MD\)'/);
  assert.match(labels, /'job_card\.release_over_credit_limit': 'Released over the company’s credit limit \(the MD\)'/);
  assert.match(page, /case 'job_card\.release_payment_override':[\s\S]{0,400}`Paid \$\{formatNaira\(meta\.paid\)\}`[\s\S]{0,200}`owed \$\{formatNaira\(meta\.owed\)\}`[\s\S]{0,300}Reason: \$\{meta\.reason\}/);
  const rel = read('app/(app)/workshop/job-cards/[id]/release/page.tsx');
  assert.match(rel, /data-testid="release-record-money"/);
  assert.match(read('lib/actions/release.ts'), /paidAtRelease: rel\.paidAtRelease == null \? null : Number\(rel\.paidAtRelease\), owedAtRelease: rel\.owedAtRelease == null \? null : Number\(rel\.owedAtRelease\), overrideReason: rel\.overrideReason/);
  // Someone who may not see money never gets the entries; the figures leave every other entry.
  const { historyWithoutMoney } = await import('../lib/authz/redact');
  const out = historyWithoutMoney([
    { action: 'job_card.release_payment_override', metadata: { reason: 'r', paid: 1, owed: 2 } },
    { action: 'job_card.release_over_credit_limit', metadata: { owed: 2, owedIncludingThis: 3, limit: 1 } },
    { action: 'job_card.released', metadata: { collectedBy: 'Ada', paymentRule: 'MD_OVERRIDE', paid: 1, owed: 2, percentPaid: 50 } },
  ]);
  assert.deepEqual(out.map((e) => e.action), ['job_card.released']);
  // How it was paid leaves too: "Released by the MD with less paid" is the money rule, not the release.
  assert.deepEqual(out[0]!.metadata, { collectedBy: 'Ada' });
});

test('M2: every "paid" is payments less refunds, from one function; a refund matched by a credit note is no debt', async () => {
  const { paidNet, invoiceFigures } = await import('@ejo/utils/billing');
  assert.equal(paidNet([{ amount: '100000' }], [{ amount: '20000' }]), 80000);
  assert.equal(paidNet([{ amount: 1000 }], [{ amount: 4000 }]), 0, 'never below ₦0');
  assert.equal(paidNet([{ amount: 0.1 }, { amount: 0.2 }]), 0.3, 'to the kobo');
  // ₦100,000 invoiced and paid, ₦20,000 refunded: ₦20,000 owed again. With a matching ₦20,000 credit note: nothing.
  assert.equal(invoiceFigures({ total: 100000, payments: [{ amount: 100000 }], refunds: [{ amount: 20000 }] }).balance, 20000);
  assert.equal(invoiceFigures({ total: 100000, creditNotes: [{ amount: 20000 }], payments: [{ amount: 100000 }], refunds: [{ amount: 20000 }] }).balance, 0);
  const ws = read('lib/actions/workshop.ts');
  for (const line of [
    /const totalPaid = paidNet\(jobCard\.payments, jobCard\.refunds\);\s*if \(!paidInFull\(totalPaid, totalEstimate\)\) \{\s*await leaveOnCredit\(id,/, // checkout
    /const alreadyPaid = paidNet\(jobCard\.payments, jobCard\.refunds\);/, // a payment
    /const paidNow = paidNet\(now\.payments, now\.refunds\);/, // a payment, under the lock
    /const totalPaid = paidNet\(jobCard\.payments, jobCard\.refunds\);\s*if \(!paidInFull\(totalPaid, totalEstimate\)\) \{\s*await leaveOnCredit\(jobCardId,/, // the close
    /const owedPaid = paidNet\(money\?\.payments \?\? \[\], money\?\.refunds \?\? \[\]\);/, // approving a close
  ]) assert.match(ws, line);
  assert.doesNotMatch(ws, /const (totalPaid|alreadyPaid|paidNow|owedPaid) = [^;]*payments\.reduce/, 'no gross sum left behind');
  assert.match(read('lib/actions/release.ts'), /const paid = paidNet\(j\.payments, j\.refunds\);/);
  assert.match(read('lib/customer-approval.ts'), /const paid = paidNet\(jc\.payments, jc\.refunds\);/);
  // A balance left at release always gets an invoice with a due date (leaveOnCredit: issue it, then the due date).
  const leave = body(ws, 'leaveOnCredit');
  assert.match(leave, /const issued = await ensureInvoice\(jobCardId, userId\);[\s\S]*if \(standing\.onCredit\) await setInvoiceDueDate\(issued\.invoice\.id, standing\.paymentTermsDays \?\? 0\);\s*else await setInvoiceDueNow\(issued\.invoice\.id\);/);
  // Owed never says "pay before collection" for a vehicle that has gone.
  assert.match(read('app/(app)/workshop/owed/page.tsx'), /released \? 'Due now \(the vehicle has left\)' : 'Pay before collection'/);
});

test('M3: overdue from the day after the due date on the Lagos calendar, everywhere', async () => {
  const { isOverdue, daysOverdue: lagos } = await import('../lib/credit-core');
  assert.equal(daysOverdue, lagos, 'one rule: money-rules re-exports credit-core’s');
  const due = new Date('2026-03-10T08:00:00Z'); // 09:00 in Lagos
  assert.equal(isOverdue({ dueDate: due, balance: 1 }, new Date('2026-03-10T22:30:00Z')), false, 'the evening of the due date (23:30 Lagos)');
  assert.equal(isOverdue({ dueDate: due, balance: 1 }, new Date('2026-03-10T23:30:00Z')), true, '00:30 the next day in Lagos');
  assert.equal(isOverdue({ dueDate: due, balance: 0 }, new Date('2026-03-20T08:00:00Z')), false, 'nothing owed');
  assert.match(read('lib/exports/kinds.ts'), /daysOverdue\(r\.dueDate, new Date\(now\)\) > 0/);
  assert.match(read('lib/master-analytics.ts'), /daysOverdue\(x\.j\.dueDate, now\) > 0/);
});

test('LOW: one email for identical reminder posts; credit terms 1–31 days in digits, a limit above ₦0, removal its own choice', () => {
  const rec = body(read('lib/receivables.ts'), 'emailPaymentReminder');
  assert.match(rec, /await tx\.\$queryRaw`SELECT "id" FROM "invoices" WHERE "id" = \$\{invoiceId\} FOR UPDATE`;\s*if \(!opts\.auto && \(await tx\.invoiceReminder\.findFirst\(\{ where: \{ invoiceId, channel: 'EMAIL', sentAt: \{ gte: new Date\(Date\.now\(\) - SAME_REMINDER_MS\) \} \}/);
  const crm = body(read('lib/actions/crm.ts'), 'setCustomerCreditTerms');
  assert.match(crm, /const on = !input\.remove;/);
  assert.match(crm, /days < 1 \|\| days > MAX_TERMS_DAYS/);
  assert.match(crm, /if \(on && limit === 0\) throw new CrmError\('A credit limit of ₦0 gives no credit/);
  const h = body(read('lib/actions/crm-form-handlers.ts'), 'customerCreditTermsFormAction');
  assert.match(h, /const daysNumber = \/\^\\d\{1,3\}\$\/\.test\(days\) \? Number\(days\)/, 'digits only: "1e2" is not 100');
  assert.match(h, /done\(to, remove \? 'credit_removed' : 'credit_saved'\);/);
  const form = read('components/crm/CreditTermsForm.tsx');
  assert.match(form, /pattern="\(\[1-9\]\|\[12\]\[0-9\]\|3\[01\]\)"/);
  assert.match(form, /data-testid="credit-terms-remove"[\s\S]{0,300}name="remove" value="true"/);
  assert.doesNotMatch(form, /0 days switches credit off/);
});

test('LOW: the share paid before release is the MD’s alone; invisible reasons are blank; one full stop; the private reminders label', () => {
  assert.ok(OWNER_ONLY_KEYS.includes('finance.release_rule.set' as never));
  assert.ok(MD_ONLY_KEYS.includes('finance.release_rule.set' as never));
  const md: Principal = { userId: 'u', roleSlugs: ['owner'], isSuperAdmin: false } as Principal;
  assert.equal(decide(md, 'finance.release_rule.set' as never).allowed, true);
  for (const role of ['administrator', 'front-desk-admin', 'branch-administrator', 'workshop-manager', 'finance-officer']) {
    const p = { userId: 'u', roleSlugs: [role], isSuperAdmin: false, extraGrants: { 'finance.release_rule.set': 'ALL' } } as unknown as Principal;
    assert.equal(decide(p, 'finance.release_rule.set' as never).allowed, false, role);
  }
  const org = read('lib/actions/organisation.ts');
  assert.match(org, /if \(releaseMinPaidPercent !== before\.releaseMinPaidPercent && !\(await allows\('finance\.release_rule\.set'\)\)\) \{\s*throw new OrganisationActionError\('Only the MD changes the share/);
  assert.match(read('app/(app)/organisation/page.tsx'), /\{maySetReleaseShare \? \([\s\S]{0,1500}data-testid="release-share-text"/);
  const rel = read('lib/actions/release.ts');
  assert.match(rel, /const overrideReason = typedText\(input\.paymentOverrideReason, 300\);/, 'blank by visibleText, saved as typed');
  assert.match(rel, /`Payment: \$\{moneyText\.replace\(\/\\\.\+\$\/, ''\)\}\. \$\{overLimit \? 'Record a payment first, or tick “Let it go over the credit limit”\.' : 'Record the payment first\.'\}`/);
  assert.match(read('app/(app)/crm/customers/[id]/page.tsx'), /Service and payment reminders: \{c\.privateReminders \? 'on' : 'off'\}/);
  assert.match(read('../../.gitignore'), /^\/test-results\/$/m);
});

// ── A refund is owed again on a Vehicle Service too: paid less refunds everywhere ──

test('the Vehicle Service page, payment check (also under its lock), check-out, close, cancellation and prints use paid less refunds', () => {
  const page = read('app/(app)/workshop/vehicle-service/[id]/page.tsx');
  assert.match(page, /const paidTotal = paidNet\(payments, refunds\);/);
  assert.match(page, /const isPaidInFull = paidInFull\(paidTotal, estimateTotal\);/);
  assert.doesNotMatch(page, /estimateTotal - paymentsTotal/, 'no balance from gross payments');
  assert.match(page, /key: 'REMAINING', label: `Remaining balance \(\$\{formatNaira\(balanceLeft\)\}\)`/);
  const vs = read('lib/actions/vehicle-service.ts');
  assert.match(vs, /function servicePaymentPosition[\s\S]{0,700}const paid = paidNet\(service\.payments, service\.refunds\);/);
  const pay = read('lib/actions/vehicle-service-payment.ts');
  assert.match(pay, /const alreadyPaid = paidNet\(service\.payments, service\.refunds\);/);
  assert.match(pay, /const paidNow = paidNet\(now\.payments, now\.refunds\);/, 'decided again under the lock with refunds');
  assert.match(read('lib/actions/sourcing.ts'), /const paid = paidNet\(service\.payments, service\.refunds\);/);
  assert.match(read('components/print/EstimatePrintDocument.tsx'), /const totalPaid = paidNet\(payments, refunded > 0 \? \[\{ amount: refunded \}\] : \[\]\);/);
  for (const f of ['app/print/job-cards/[id]/estimate/page.tsx', 'app/print/vehicle-service/[id]/estimate/page.tsx']) assert.match(read(f), /refunded=\{refunded\}/, f);
  assert.match(read('app/print/vehicle-service/[id]/page.tsx'), /const netPaid = paidNet\(payments, refunds\);/);
  // The cancellation texts and the refund it authorises: what is still held.
  assert.match(read('app/(app)/workshop/job-cards/[id]/page.tsx'), /The customer has paid \{formatNaira\(paidTotal\)\}/);
  assert.match(page, /The customer has paid \{formatNaira\(paidTotal\)\}/);
});

// ── One balance rule for every "owed" figure: credit notes count everywhere ──

test('Owed, the fleet page, the dashboard and Analytics, the CRM customer, the export and the invoice agree: a credit note, a refund, a part payment and an overpaid job', async () => {
  const { invoiceFigures } = await import('@ejo/utils/billing');
  const { owedOnJob, jobsBehind, jobsTotal } = await import('../lib/fleet');
  const { computeMasterAnalytics, jobMoney } = await import('../lib/master-analytics');
  const { customerMoney, crmJobOwed } = await import('../lib/crm');
  const at = new Date('2026-11-02T10:00:00Z');
  const done = new Date('2026-11-03T10:00:00Z');
  const now = new Date('2026-11-20T10:00:00Z');
  const m = (amount: number) => ({ at, amount });
  // ₦40,000 with a ₦15,000 credit note and ₦5,000 paid (₦20,000 owed); ₦30,000 paid in full then ₦10,000 refunded
  // (₦10,000 owed); ₦20,000 with ₦25,000 paid (overpaid: nothing owed, ₦5,000 to give back).
  const cases = [
    { id: 'a', total: 40000, credited: 15000, payments: [m(5000)], refunds: [], owed: 20000 },
    { id: 'b', total: 30000, credited: 0, payments: [m(30000)], refunds: [m(10000)], owed: 10000 },
    { id: 'c', total: 20000, credited: 0, payments: [m(25000)], refunds: [], owed: 0 },
  ];
  for (const c of cases) {
    const invoice = { total: c.total, credited: c.credited };
    const owedSql = invoiceFigures({ total: c.total, creditNotes: [{ amount: c.credited }], payments: c.payments, refunds: c.refunds }).balance;
    assert.equal(owedSql, c.owed, `${c.id}: the invoice / Owed / export rule`);
    const fleet = owedOnJob({ id: c.id, number: c.id, source: 'JOB_CARD', vehicleId: null, openedAt: at, finishedAt: done, status: 'CHECKED_OUT', open: false, cancelled: false, service: false, mileage: null, summary: '', billed: c.total, payments: c.payments, refunds: c.refunds, invoice });
    assert.equal(fleet, c.owed, `${c.id}: the fleet page`);
    const job = { kind: 'JC' as const, id: c.id, number: c.id, customer: 'Co', status: 'CHECKED_OUT', openedAt: at, finishedAt: done, cancelled: false, lines: [{ type: 'LABOUR', amount: c.total, billTo: 'CUSTOMER' }], partsCost: 0, partsIssuedWithoutCost: 0, subletCost: 0, payments: c.payments, refunds: c.refunds, invoice };
    assert.equal(Math.max(0, jobMoney(job).owed), c.owed, `${c.id}: the dashboard and Analytics`);
    assert.equal(crmJobOwed({ kind: 'JC', id: c.id, receivedAt: at, finishedAt: done, cancelled: false, customerBilled: c.total, payments: c.payments, refunds: c.refunds, invoice }), c.owed, `${c.id}: the CRM customer`);
  }
  const fleetJobs = cases.map((c) => ({ id: c.id, number: c.id, source: 'JOB_CARD' as const, vehicleId: null, openedAt: at, finishedAt: done, status: 'CHECKED_OUT', open: false, cancelled: false, service: false, mileage: null, summary: '', billed: c.total, payments: c.payments, refunds: c.refunds, invoice: { total: c.total, credited: c.credited } }));
  assert.equal(jobsTotal(jobsBehind(fleetJobs, [], 'owed', now)), 30000, 'fleet: Still owed');
  const jobs = cases.map((c) => ({ kind: 'JC' as const, id: c.id, number: c.id, customer: 'Co', status: 'CHECKED_OUT', openedAt: at, finishedAt: done, cancelled: false, lines: [{ type: 'LABOUR', amount: c.total, billTo: 'CUSTOMER' }], partsCost: 0, partsIssuedWithoutCost: 0, subletCost: 0, payments: c.payments, refunds: c.refunds, invoice: { total: c.total, credited: c.credited } }));
  const a = computeMasterAnalytics({ jobs, purchases: [], settlements: [], from: new Date('2026-11-01T00:00:00Z'), to: now, now });
  assert.equal(a.position.receivables, 30000, '"Owed on finished jobs" and Receivables');
  assert.equal(a.position.receivableJobs, 2);
  const crm = customerMoney(cases.map((c) => ({ kind: 'JC' as const, id: c.id, receivedAt: at, finishedAt: done, cancelled: false, customerBilled: c.total, payments: c.payments, refunds: c.refunds, invoice: { total: c.total, credited: c.credited } })), now);
  assert.equal(crm.outstanding, 30000, 'the CRM customer page');
  // The export reads its balance (and its Owing / Overdue state and filters) from the same rule.
  const exp = read('lib/exports/kinds.ts');
  assert.match(exp, /const f = invoiceFigures\(\{ total: r\.total, creditNotes: r\.creditNotes, payments: r\.jobCard\.payments, refunds: r\.jobCard\.refunds \}\);/);
  assert.match(exp, /creditNotes: \{ where: \{ status: 'APPROVED' \}, select: \{ amount: true \} \},/);
  assert.match(exp, /\{ header: 'Due date', type: 'date', width: 12, get: \(r\) => r\.dueDate \}/, 'the Lagos day');
  // The printed estimate (the organisation's copy) too: credit notes, then paid less refunds.
  assert.match(read('components/print/EstimatePrintDocument.tsx'), /const balance = invoiceFigures\(\{ total, creditNotes: credited > 0 \? \[\{ amount: credited \}\] : \[\], payments: \[\{ amount: totalPaid \}\] \}\)\.balance;/);
  assert.match(read('app/print/job-cards/[id]/estimate/page.tsx'), /credited=\{await creditedOnJobCard\(id\)\}/);
});

// ── The MD's release with less paid, or over a credit limit, reaches no one without the money right ──

test('one shared rule hides money-only history from anyone without workshop.job_card.money, on every surface that reads it', async () => {
  const { isMoneyOnlyAction, moneyOnlyActionsWhere, historyWithoutMoney, withoutMoneyKeys, MONEY_ACTION_PREFIXES } = await import('../lib/authz/redact');
  for (const a of ['job_card.release_payment_override', 'job_card.release_over_credit_limit', 'payment.recorded', 'refund.recorded', 'credit.closed_over_limit', 'credit_note.approved', 'invoice.issued']) assert.ok(isMoneyOnlyAction(a), a);
  for (const a of ['job_card.released', 'job_card.status_changed', 'job_card.rework_requested', 'estimate.submitted']) assert.equal(isMoneyOnlyAction(a), false, a);
  // The database filter is the same list.
  assert.deepEqual(moneyOnlyActionsWhere().OR.map((o) => ('action' in o ? o.action.startsWith : null)), [...MONEY_ACTION_PREFIXES]);
  assert.ok(moneyOnlyActionsWhere({ journal: true }).OR.some((o) => 'entityType' in o && o.entityType.in.includes('db:Payment') && o.entityType.in.includes('db:Refund') && o.entityType.in.includes('db:Invoice') && o.entityType.in.includes('db:CreditNote')));
  // The release stays in the job's history, without how it was paid: "Released by the MD with less paid" is never shown.
  const history = historyWithoutMoney([
    { action: 'job_card.released', metadata: { collectedBy: 'Driver', paymentRule: 'MD_OVERRIDE', paid: 10000, owed: 40000 } },
    { action: 'job_card.release_payment_override', metadata: { reason: 'Known customer', paid: 10000, owed: 40000, percentPaid: 20, minPercent: 70 } },
    { action: 'job_card.release_over_credit_limit', metadata: { company: 'Co', owedIncludingThis: 900000, limit: 500000 } },
  ]);
  assert.deepEqual(history, [{ action: 'job_card.released', metadata: { collectedBy: 'Driver' } }]);
  assert.deepEqual(withoutMoneyKeys({ after: { paymentRule: 'CREDIT_OVER_LIMIT', overrideReason: 'x', paidAtRelease: '1', owedAtRelease: '2', collectedByName: 'D' } }), { after: { collectedByName: 'D' } });
  // Every surface reads it: the job and service history, the activity feed (bell, Latest ticker, morning brief, notifications
  // page), the audit trail and its export, a customer's activity; and the release record is the MD's alone.
  const feed = read('lib/actions/notifications.ts');
  assert.match(feed, /const seesMoney = m\.isMaster \|\| \(await allows\('workshop\.job_card\.money'\)/);
  assert.match(feed, /\.\.\.\(seesMoney \? \[\] : \[moneyOnlyActionsWhere\(\)\]\)\]/);
  assert.match(feed, /seesMoney \? r\.metadata : withoutMoneyKeys\(r\.metadata\)/);
  const audit = read('lib/actions/audit-logs.ts');
  assert.match(audit, /\.\.\.\(seesMoney \? \[\] : \[\{ NOT: moneyOnlyActionsWhere\(\{ journal: true \}\) \}\]\)/);
  assert.match(audit, /metadata: withoutMoneyKeys\(r\.metadata\)/);
  assert.match(read('lib/exports/kinds.ts'), /getAuditLogPage/, 'the audit export reads the audit page');
  const crm = read('lib/actions/crm.ts');
  assert.match(crm, /\.\.\.\(seesMoney \? \{\} : \{ NOT: moneyOnlyActionsWhere\(\) \}\)/);
  assert.match(read('lib/actions/workshop.ts'), /return \(await allows\('workshop\.job_card\.money'\)\) \? trail : historyWithoutMoney\(trail\);/);
  assert.match(read('lib/actions/vehicle-service.ts'), /return \(await allows\('workshop\.job_card\.money'\)\) \? trail : historyWithoutMoney\(trail\);/);
  assert.match(read('lib/actions/release.ts'), /if \(!md && !\(await holdsReleaseRight\(me\.id, j\.branchId\)\)\) return null;/);
  // Search reads no history; the bell, the ticker and the brief all read the activity feed.
  assert.doesNotMatch(read('lib/actions/search.ts'), /auditLog\.findMany/);
  assert.match(read('lib/brief/collect.ts'), /getActivityFeed\(/);
  assert.match(feed, /getActivityFeed\(\{ unreadOnly: true, take: 100 \}\)/, 'the summary behind the bell and the ticker');
});

// ── LOW 4 to 9: reasons and names that only look written, leftover credit rows, wordless refusals, the over-limit message ──

test('a reason or a company name that only looks written is refused: at least one letter or digit', async () => {
  const { visibleText } = await import('@ejo/utils/customer-name');
  for (const blank of ['\u3164\u3164\u3164\u3164\u3164', '\u2800\u2800\u2800\u2800\u2800', '\uFE0F\uFE0F\uFE0F\uFE0F\uFE0F', '\u115F\u1160\u115F\u1160\u115F', '\uFFA0\uFFA0\uFFA0\uFFA0\uFFA0', '\u034F\u034F\u034F\u034F\u034F', '\u200B\u200C\u200D\u2060\uFEFF\u00AD', ' \u3164 \u2800 \uFE0F ', '..., !!']) {
    assert.equal(visibleText(blank), '', JSON.stringify(blank));
  }
  assert.equal(visibleText('  Long-standing\u200B customer\u3164 '), 'Long-standing customer');
  assert.equal(visibleText('Ọlá Motors Ltd'), 'Ọlá Motors Ltd');
  assert.equal(visibleText('12'), '12');
  assert.equal(visibleText('abcdef', 3), 'abc');
  // The same rule everywhere a reason or a name is read.
  const { cleanName, cleanOptional } = await import('../lib/crm');
  assert.throws(() => cleanName('\u3164\u3164\u200B', 'Company name'), /Company name is required/);
  assert.equal(cleanOptional('\u2800\u2800', 160, 'Company name'), null);
  const { skipReasonProblem, skipsAStep, SKIP_REASON_NEEDED } = await import('../lib/job-card-status-rules');
  assert.ok(skipsAStep('CHECKED_IN' as never, 'READY_FOR_COLLECTION' as never));
  // Flexible but documented: the reason is optional (who and when are kept).
  assert.equal(skipReasonProblem('CHECKED_IN' as never, 'READY_FOR_COLLECTION' as never, '\u3164\u3164\u3164\u3164'), null);
  assert.equal(typeof SKIP_REASON_NEEDED, 'string');
  assert.equal(skipReasonProblem('CHECKED_IN' as never, 'READY_FOR_COLLECTION' as never, 'Customer waiting'), null);
  assert.match(read('lib/job-card-status-rules.ts'), /the reason is optional; who and when are always kept/);
  // Saved as typed (typedText), blank by the same check (tests/stage5-tester-r3).
  assert.match(read('lib/actions/estimate-revisions.ts'), /const clean = \(s: unknown, max: number\) => typedText\(s, max\);/);
  assert.match(read('lib/actions/credit-notes.ts'), /const reason = typedText\(reasonRaw, 300\);/);
  assert.match(read('lib/actions/workshop.ts'), /if \(isReworkTransition && !visibleText\(reworkReason\)\) reworkReason = 'No reason given';/);
  assert.match(read('lib/crm.ts'), /const squash = \(s: string\) => typedText\(s\);/);
});

test('leftover credit rows: the MD is shown Remove credit for any terms, and terms that give no credit never hold a company back', () => {
  const form = read('components/crm/CreditTermsForm.tsx');
  assert.match(form, /\{days !== null \|\| limit !== null \? \(/);
  const crm = read('lib/actions/crm.ts');
  assert.match(crm, /if \(held && isOnCredit\('ORGANIZATION', held\)\) throw new CrmError\(KEEPS_CREDIT_TERMS\);/);
  assert.match(crm, /kind: 'REMOVED', fromDays: held\.paymentTermsDays, toDays: null/);
  assert.match(crm, /audit\(me\.id, before, 'credit_terms_removed', \{[^}]*\}[^}]*\}[^}]*\}, unusable: true \}\)/);
});

test('a forged check-out by someone who may not release is refused before any money rule, in words without money', () => {
  const w = read('lib/actions/workshop.ts');
  const refusal = w.indexOf("return refuse('workshop.vehicle.release', 'workshop.updateJobCardStatus', 'Releasing the vehicle is the MD’s.');");
  const money = w.indexOf('refusal: await payBeforeLeaving(id),');
  assert.ok(refusal > 0 && money > 0 && refusal < money, 'the release right is checked first');
});

test('over the credit limit, the release says by how much, against what, and what the MD can do', () => {
  const rel = read('lib/actions/release.ts');
  assert.match(rel, /would owe \$\{naira\(credit!\.owedIncludingThis\)\} on its unpaid invoices, over its credit limit of \$\{naira\(credit!\.limit \?\? 0\)\}/);
  assert.match(rel, /Record a payment first, or tick “Let it go over the credit limit”\./);
  // Two of the company's vehicles at once: each counts the other's unpaid invoice and its own balance once (lib/credit).
  assert.match(read('lib/credit.ts'), /const others = invoices\.filter\(\(i\) => i\.jobCardId !== jobCardId\)/);
});

// ── An approval counts only for the figures on the screen of the person approving ──

test('the figure a form carried must match to the kobo; a missing or forged one, or other Terms, is no match', async () => {
  const { shownKobo, shownMatches, shownTermsMatch, shownTermsVersion, ESTIMATE_CHANGED } = await import('@ejo/utils/billing');
  assert.equal(shownKobo(2_500), '250000');
  assert.equal(shownKobo(17_500.005), '1750001');
  assert.equal(shownKobo(-10_000), '-1000000');
  assert.ok(shownMatches('250000', 2_500));
  assert.ok(!shownMatches('250000', 17_500), 'the ₦2,500 page approving a ₦17,500 estimate');
  assert.ok(!shownMatches('250001', 2_500), 'one kobo out');
  for (const forged of [undefined, null, '', ' 250000', '2500.00', '250000x', 250000, '1e5', '9'.repeat(16)]) assert.ok(!shownMatches(forged, 2_500), `refused: ${String(forged)}`);
  assert.ok(shownTermsMatch('3', 3));
  assert.ok(shownTermsMatch('', null), 'no Terms shown, none apply');
  assert.ok(!shownTermsMatch('2', 3), 'older Terms on the page');
  assert.ok(!shownTermsMatch(undefined, null), 'a page from before the check carries none: asked to look again');
  assert.equal(shownTermsVersion(undefined), '');
  assert.equal(ESTIMATE_CHANGED, 'The estimate has changed since you opened this page. Please check the new total.');
});

test('a revision shows its change and the new total; moving the line it takes off changes both, so the old page is refused', async () => {
  // The built package's own module (packages/database, `npm run build`): the code the apps run, without a database.
  type Prices = (tx: unknown, id: string, priceOf: (e: never) => number) => Promise<{ before: number; after: number; change: number } | null>;
  const { revisionPrices } = (await import(join(REPO, 'packages/database/dist/estimate-revision.js'))) as { revisionPrices: Prices };
  const { estimatePrice, shownKobo, shownMatches } = await import('@ejo/utils/billing');
  const org = { vatEnabled: false, vatRate: 0 };
  const lines = [
    { id: 'approved', amount: 10_000, discountAmount: null, billTo: 'CUSTOMER' },
    { id: 'goodwill', amount: 10_000, discountAmount: null, billTo: 'GOODWILL' },
  ];
  const estimate = () => ({ id: 'e1', discountAmount: 0, vatRate: null, customerApprovedAt: new Date(), customerApprovedVia: 'PORTAL', customerApprovedTotal: 10_000, lineItems: lines.map((l) => ({ ...l })), jobCard: { branch: { businessUnit: { organisation: org } } } });
  const tx = {
    estimateRevision: { findUnique: async () => ({ estimateId: 'e1', removals: [{ id: 'approved', description: 'Old part', amount: 10_000, reason: 'Not needed' }], lines: [{ amount: 12_000 }] }) },
    estimate: { findUnique: async () => estimate() },
  };
  const shown = await revisionPrices(tx, 'r1', estimatePrice);
  assert.deepEqual(shown, { before: 10_000, after: 12_000, change: 2_000 });
  const form = { changeKobo: shownKobo(shown!.change), newTotalKobo: shownKobo(shown!.after) };
  // The Administrator moves the line being taken off to Goodwill after the page was opened: the new total is the same,
  // the change is not, so the approval from the old page is refused (it would otherwise agree to ₦22,000).
  lines[0]!.billTo = 'GOODWILL';
  const now = (await revisionPrices(tx, 'r1', estimatePrice))!;
  assert.deepEqual(now, { before: 0, after: 12_000, change: 12_000 });
  assert.ok(shownMatches(form.newTotalKobo, now.after));
  assert.ok(!shownMatches(form.changeKobo, now.change), 'the change shown no longer applies');
  // With a discount and VAT the new total is the invoice's own calculation.
  const vat = { vatEnabled: true, vatRate: 7.5 };
  const tx2 = { ...tx, estimate: { findUnique: async () => ({ ...estimate(), discountAmount: 1_000, jobCard: { branch: { businessUnit: { organisation: vat } } } }) } };
  lines[0]!.billTo = 'CUSTOMER';
  const withVat = (await revisionPrices(tx2, 'r1', estimatePrice))!;
  assert.deepEqual(withVat, { before: 9_675, after: 11_825, change: 2_150 });
});

test('every approval route compares what was shown under the Job Card lock, before anything is stored; a decline needs none', () => {
  const web = readRepo('apps/website/lib/estimate-approval-core.ts');
  const answer = body(web, 'recordEstimateAnswer');
  // After the lock and the link claim (undone with the rest when refused), before the approval is written.
  const lock = answer.indexOf('FOR UPDATE');
  const claim = answer.indexOf('estimateApprovalLink.updateMany({ where: { tokenHash');
  const check = answer.indexOf("throw new Refused('changed'");
  const write = answer.indexOf('tx.estimate.updateMany({\n          where: { id: estimateId, status: \'MANAGER_APPROVED\'');
  assert.ok(lock > 0 && claim > lock && check > claim && write > check, 'lock, claim, check, write');
  assert.match(answer, /if \(o\.answer === 'approve' && wentAhead\(jc\.estimate\)\) return \{[^}]*repeat: true/, 'a repeated press still gets the same thanks');
  assert.match(answer, /shownTermsMatch\(o\.shown\.termsVersion, agreed\)/, 'the Terms on the page must be the version recorded');
  assert.match(web, /changed: ESTIMATE_CHANGED,/);
  const actions = readRepo('apps/website/lib/estimate-approval.ts');
  // The refusal itself carries the figures that apply now (read under the lock), so nothing depends on a refresh.
  assert.match(actions, /const changed = \(message: string, now: ShownNow \| undefined\): AnswerState => \(\{ ok: false, message: now\?\.kind === 'estimate' && now\.termsOnly \? TERMS_CHANGED : message, reload: true, \.\.\.\(now \? \{ now \} : \{\}\) \}\);/);
  assert.equal((actions.match(/changed\((LINK|REVISION)_PROBLEM\.changed, r?v?\.now\)/g) ?? []).length, 4, 'every route sends the figures back');
  assert.match(answer, /throw new Refused\('changed', \{ kind: 'estimate', total, fields: \{ totalKobo: shownKobo\(total\), termsVersion: shownTermsVersion\(agreed\) \}, termsOnly: Boolean\(o\.shown\) && shownMatches\(o\.shown!\.totalKobo, total\) \}\);/);
  assert.match(readRepo('packages/database/src/estimate-revision.ts'), /throw new RevisionAnswerRefused\('changed', prices \? \{ change: prices\.change, after: prices\.after \} : undefined\);/);
  const form = readRepo('apps/website/components/EstimateAnswerForm.tsx');
  assert.match(form, /const fields = now\?\.fields \?\? shown;/, 'the next Approve carries the figures the refusal returned');
  assert.match(form, /data-testid="estimate-changed-now"/, 'and the customer reads them at once');
  // The page is still read again, a few times, until the page as drawn (an effect: after the commit) shows them.
  assert.match(form, /if \(!reload \|\| shownKey === nowKey\) return;\s*router\.refresh\(\);/);
  assert.match(form, /if \(\+\+tries > 5\) clearInterval\(again\); else router\.refresh\(\);/);
  assert.doesNotMatch(form, /\.current = JSON\.stringify\(shown/, 'never a figure written while drawing');
  assert.match(form, /<Fragment key=\{JSON\.stringify\(fields\)\}><input type="hidden" name="shownTotalKobo" value=\{fields\.totalKobo\}/);
  assert.match(form, /\{hidden\}\{shownFields\}<input type="hidden" name="answer" value="approve" \/>\s*<button/);
  assert.doesNotMatch(form, /\{hidden\}\{shownFields\}<input type="hidden" name="answer" value="decline"/, 'a decline carries no figure');
  // The revision: checked inside answerEstimateRevision, before the new lines go on.
  const rev = readRepo('packages/database/src/estimate-revision.ts');
  assert.ok(rev.indexOf("o.matches(o.shown.changeKobo, prices.change)") < rev.indexOf('await tx.estimateLineItem.create('), 'checked before anything changes');
  // Staff: by phone or WhatsApp, the payment that is the go-ahead, and a revision answer.
  const phone = body(read('lib/actions/customer-approval.ts'), 'recordCustomerApprovalByPhone');
  assert.match(phone, /shownTermsMatch\(shown\.termsVersion, await agreedTermsVersion\(estimateId, tx\)\)\) throw new CustomerApprovalError\(ESTIMATE_CHANGED_STAFF\);/);
  assert.match(read('lib/actions/workshop.ts'), /if \(approvesNow && !shownMatches\(shownTotalKobo, jobCardTotals\(now\.estimate, billingOf\(now\)\)\.total\)\) throw new WorkshopActionError\(ESTIMATE_CHANGED_STAFF\);/);
  assert.match(body(read('lib/actions/estimate-revisions.ts'), 'recordEstimateRevisionAnswer'), /if \(err\.reason === 'changed'\) throw new RevisionError\(ESTIMATE_CHANGED_STAFF\);/);
  const page = read('app/(app)/workshop/job-cards/[id]/page.tsx');
  assert.equal((page.match(/<input type="hidden" name="shownTotalKobo" value=\{shownTotal\} \/>/g) ?? []).length, 2, 'the phone approval and the payment form');
});

test('while a revision is open, who pays for a line cannot change (a line, or the rework decision), with the way out', async () => {
  const { revisionFreezesWhoPays } = await import('../lib/workshop/revisions');
  const words = revisionFreezesWhoPays(2);
  assert.match(words, /^Revision 1 is open on this job, so who pays for a line cannot change until the customer answers it or it is withdrawn/);
  assert.match(words, /withdraw the revision \(Estimate versions, then Withdraw\)/);
  const { isPlainMessage } = await import('../lib/errors');
  assert.ok(isPlainMessage(revisionFreezesWhoPays(99)), 'shown as it is, not as an error with a reference');
  const { ESTIMATE_CHANGED_STAFF } = await import('../lib/approved-price-core');
  assert.ok(isPlainMessage(ESTIMATE_CHANGED_STAFF));
  const bill = body(read('lib/actions/estimate-billing.ts'), 'setEstimateLineBillTo');
  assert.ok(bill.indexOf("status: { in: [...OPEN_REVISION_STATUSES] }") > bill.indexOf("lockExisting(tx, 'jobCard', [jc.id])"), 'read under the Job Card lock');
  assert.ok(bill.indexOf('revisionFreezesWhoPays(open.number)') < bill.indexOf('withinApprovedPrice('), 'before the line moves');
  assert.match(body(read('lib/actions/rework.ts'), 'decideRework'), /if \(openRevision\) throw new ReworkError\(revisionFreezesWhoPays\(openRevision\.number\)\);\s*const moved/);
});

// ── One company's credit, one release at a time ──

test('release, close and check-out hold the company credit lock (company first, then the Job Card) until the step is saved', () => {
  const lock = read('lib/credit-lock.ts');
  assert.match(lock, /SELECT "id" FROM "customer_companies" WHERE "id" = \$\{company\.id\} FOR UPDATE NOWAIT/, 'the company row, without holding a connection while waiting');
  assert.match(lock, /if \(mine\?\.has\(customerId\)\) return fn\(\);/, 'taken once per step: a nested close or check-out finds it held');
  assert.match(lock, /if \(locked \|\| !lockNotAvailable\(err\)\) throw err;/, 'only a lock that was not available is tried again, never the step itself');
  const rel = read('lib/actions/release.ts');
  assert.match(body(rel, 'releaseVehicle'), /await withJobCreditLock\(job\.id, \(\) => releaseVehicleNow\(job, user, md, input\)\);/);
  const ws = read('lib/actions/workshop.ts');
  assert.match(body(ws, 'updateJobCardStatus'), /return status === JobCardStatus\.CHECKED_OUT \? withJobCreditLock\(id, go\) : go\(\);/);
  assert.match(body(ws, 'closeJobAlone'), /return withJobCreditLock\(jobCardId, \(\) => closeJobAloneNow\(/);
  assert.match(body(ws, 'requestJobCardClose'), /return withJobCreditLock\(jobCardId, \(\) => requestJobCardCloseNow\(/);
  assert.match(body(ws, 'approveCloseRequest'), /return withCompanyCreditLock\(r\?\.jobCard\.customerId, \(\) => approveCloseRequestNow\(/);
  assert.match(body(ws, 'leaveOnCredit'), /return withJobCreditLock\(jobCardId, \(\) => leaveOnCreditNow\(/);
  // Never taken inside a transaction that already holds a Job Card lock (that would be the other order).
  for (const [src, name] of [[ws, 'workshop.ts'], [rel, 'release.ts']] as const) {
    for (const m of src.matchAll(/\$transaction\(async \(tx[^)]*\) => \{([\s\S]*?)\n  \}\)/g)) assert.doesNotMatch(m[1]!, /with(Job|Company)CreditLock\(/, `${name}: no credit lock inside a transaction`);
  }
  // The MD's change of terms locks the same row, so it waits for a release in progress (and a release waits for it).
  assert.match(body(read('lib/actions/crm.ts'), 'setCustomerCreditTerms'), /SELECT "id" FROM "customer_companies" WHERE "customerId" = \$\{c\.id\} FOR UPDATE/);
});

test('Enyo tells staff what is owed by the one balance rule: credit notes and refunds count, in the words and the numbers', async () => {
  const { jobMoneyFigures, nextStep, paymentPosition } = await import('../lib/enyo/next-step');
  // ₦40,000 invoiced, a ₦15,000 credit note, ₦5,000 paid: ₦20,000 owed (Enyo said ₦35,000 before).
  const a = jobMoneyFigures({ total: 40_000, creditNotes: [{ amount: 15_000 }], payments: [{ amount: 5_000 }], refunds: [] });
  assert.deepEqual(a, { total: 40_000, credited: 15_000, owed: 25_000, paidIn: 5_000, refunded: 0, netPaid: 5_000, balance: 20_000 });
  const ready = { kind: 'JC' as const, status: 'READY_FOR_COLLECTION', approvalStatus: 'APPROVED', hasTechnician: true, technicianAccepted: 'ACCEPTED', estimateStatus: 'MANAGER_APPROVED', customerNotified: true, depositFraction: 0, customerApproved: true };
  assert.equal(nextStep({ ...ready, total: a.owed, paid: a.netPaid }), 'Ready for collection. ₦20,000 is still to be paid, then the close can be requested.');
  assert.equal(paymentPosition(a.owed, a.netPaid, 0).balance, 20_000);
  // Paid in full, then ₦10,000 refunded: ₦10,000 owed again.
  const b = jobMoneyFigures({ total: 30_000, creditNotes: [], payments: [{ amount: 30_000 }], refunds: [{ amount: 10_000 }] });
  assert.equal(b.balance, 10_000);
  assert.equal(nextStep({ ...ready, total: b.owed, paid: b.netPaid }), 'Ready for collection. ₦10,000 is still to be paid, then the close can be requested.');
  // A credit note larger than the total never makes the customer owe less than nothing.
  const c = jobMoneyFigures({ total: 20_000, creditNotes: [{ amount: 25_000 }], payments: [], refunds: [] });
  assert.equal(c.owed, 0);
  assert.equal(c.balance, 0);
  const tool = read('lib/enyo/tools/records.ts');
  assert.match(tool, /const credited = await creditedOnJobCard\(jc\.id\);\s*const m = jobMoneyFigures\(/);
  assert.match(tool, /total: m\.owed, paid: netPaid/, 'the next step reads the same figure');
  assert.doesNotMatch(tool, /paymentPosition\(owes, netPaid/);
});

test('Analytics and the dashboard: a finished job not invoiced yet owes its real total, discount and VAT included', async () => {
  const { computeMasterAnalytics, jobMoney } = await import('../lib/master-analytics');
  const { jobCardTotals } = await import('../lib/estimate-billing');
  const at = new Date('2026-11-02T10:00:00Z');
  const done = new Date('2026-11-03T10:00:00Z');
  // ₦20,000 of work, a ₦2,000 discount, VAT at 7.5%: ₦19,350 billed; ₦5,000 paid, so ₦14,350 owed (not ₦15,000).
  const estimate = { discountAmount: 2_000, vatRate: 7.5, lineItems: [{ amount: 20_000, billTo: 'CUSTOMER', discountAmount: 0 }] };
  const billed = jobCardTotals(estimate, { vatEnabled: true, vatRate: 7.5 }).total;
  assert.equal(billed, 19_350);
  const job = { kind: 'JC' as const, id: 'd', number: 'd', customer: 'Co', status: 'COMPLETED', openedAt: at, finishedAt: done, cancelled: false, lines: [{ type: 'LABOUR', amount: 20_000, billTo: 'CUSTOMER' }], partsCost: 0, partsIssuedWithoutCost: 0, subletCost: 0, payments: [{ at, amount: 5_000 }], refunds: [], invoice: null, billed };
  assert.equal(jobMoney(job).owed, 14_350);
  const a = computeMasterAnalytics({ jobs: [job], purchases: [], settlements: [], from: new Date('2026-11-01T00:00:00Z'), to: new Date('2026-12-01T00:00:00Z'), now: new Date('2026-11-20T10:00:00Z') });
  assert.equal(a.position.receivables, 14_350, 'the receivables (Analytics, the dashboard) read the same figure');
  const src = read('lib/actions/master-analytics.ts');
  assert.match(src, /billed: jobCardTotals\(j\.estimate, billingOf\(j\)\)\.total,/);
  assert.match(src, /estimate: \{ select: \{ discountAmount: true, vatRate: true, lineItems: \{ select: \{ type: true, amount: true, billTo: true, discountAmount: true \} \} \} \}, \.\.\.JOB_CARD_BILLING_SELECT,/);
});

test('the money keys are exact: a close on credit loses its figures, a harmless "limit" stays', async () => {
  const { withoutMoneyKeys } = await import('../lib/authz/redact');
  const closed = { from: 'READY_FOR_COLLECTION', to: 'CLOSED', onCredit: { balance: 60_000, owedIncludingThis: 60_000, limit: 100_000 } };
  assert.deepEqual(withoutMoneyKeys(closed), { from: 'READY_FOR_COLLECTION', to: 'CLOSED' });
  assert.deepEqual(withoutMoneyKeys({ rows: 500, limit: 50, filters: { limit: 10 } }), { rows: 500, limit: 50, filters: { limit: 10 } });
  assert.deepEqual(withoutMoneyKeys({ creditLimit: 100_000, paymentTermsDays: 30, company: 'Co' }), { company: 'Co' });
  // Every place a credit limit is written to the history: inside onCredit, or on a money-only action.
  const ws = read('lib/actions/workshop.ts');
  assert.match(ws, /onCredit: \{ balance: credit\.balance, owedIncludingThis: credit\.owedIncludingThis, limit: credit\.limit \}/);
  assert.match(ws, /action: 'credit\.closed_over_limit'[^\n]*limit: credit\.limit/);
  assert.match(read('lib/actions/release.ts'), /action: 'job_card\.release_over_credit_limit'/);
});
