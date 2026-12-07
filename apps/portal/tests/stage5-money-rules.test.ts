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
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_RELEASE_MIN_PAID_PERCENT, REWORK_CHARGE_LABEL, ageBand, daysOverdue, mayBeReworkOf, releaseMinPercent, releasePayment, releasePaymentText,
  reminderStage, reminderStageLabel,
} from '../lib/money-rules';
import { paymentReminderWhen, renderCustomerPaymentReminderEmail } from '../lib/email-templates/customer-payment-reminder';
import { paymentReminderMessage } from '../lib/whatsapp-messages';
import { MD_ONLY_KEYS, ROLE_GRANTS, withheldFor } from '../lib/authz/catalogue';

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

test('organisations: on credit and within the limit (or closed over it by the MD), never by a share', () => {
  assert.equal(releasePayment({ ...company, total: 100_000, paid: 0, onCredit: true, withinLimit: true }).kind, 'CREDIT');
  assert.equal(releasePayment({ ...company, total: 100_000, paid: 0, onCredit: true, withinLimit: false }).kind, 'BLOCKED');
  assert.equal(releasePayment({ ...company, total: 100_000, paid: 0, onCredit: true, withinLimit: false, closedOverLimit: true }).kind, 'CREDIT');
  const notOnCredit = releasePayment({ ...company, total: 100_000, paid: 90_000, onCredit: false, withinLimit: true });
  assert.equal(notOnCredit.kind, 'BLOCKED', 'a company not on credit pays in full, even at 90%');
  assert.equal(notOnCredit.needed, 10_000);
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
  assert.match(email, /prisma\.invoiceReminder\.create\(/, 'logged before sending');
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
  assert.match(read('app/(app)/workshop/owed/page.tsx'), /guardPage\('finance\.receivables\.view'/);
  const actions = read('lib/actions/receivables.ts');
  for (const fn of ['getOwedAndOverdue', 'emailPaymentReminderNow', 'preparePaymentReminderWhatsApp']) assert.match(body(actions, fn), /authorize\(KEY/, fn);
  assert.match(read('app/(app)/workshop/page.tsx'), /allows\('finance\.receivables\.view'\)/);
  const page = read('app/(app)/workshop/owed/page.tsx');
  for (const bit of ['By company', 'By invoice', 'Overdue only', 'Reminders sent', '<ReminderButtons']) assert.ok(page.includes(bit), bit);
});

test('fleet credit: any number of days, a limit, easy to set on the fleet page; credit notes counted in what is owed', () => {
  const form = read('components/crm/CreditTermsForm.tsx');
  assert.ok(form.includes('QUICK_TERMS_DAYS = [1, 2, 3, 7, 12, 14, 30, 31]'));
  assert.ok(form.includes('max="365"'));
  assert.ok(read('app/(app)/fleet/[id]/page.tsx').includes('returnTo="fleet"'));
  assert.match(read('lib/actions/crm-form-handlers.ts'), /str\(f, 'returnTo'\) === 'fleet' \? `\/fleet\/\$\{encodeURIComponent\(id\)\}` : page\(id\)/, 'back to a fixed page only');
  assert.match(read('lib/credit.ts'), /Number\(r\.total\) - net\(r\.creditNotes\) - paid/);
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
  const inv = body(read('lib/invoices.ts'), 'ensureInvoice');
  assert.match(inv, /if \(rw\?\.reworkOfId && !rw\.reworkCharge\) return null;/, 'the invoice waits for the decision');
  const panel = read('components/workshop/ReworkPanel.tsx');
  assert.ok(panel.includes('The original job is not fully paid'));
  assert.ok(panel.includes('Open a rework (comeback) for this job'));
  const schema = readRepo('packages/database/prisma/schema.prisma');
  assert.match(schema, /reworkOf\s+JobCard\?\s+@relation\("JobCardRework", fields: \[reworkOfId\], references: \[id\], onDelete: SetNull\)/);
});
