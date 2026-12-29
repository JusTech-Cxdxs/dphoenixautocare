import { test, expect, type Page } from '@playwright/test';
import { CUSTOMER, SOLO_DESK, SOLO_OWNER, ORGANISATION_SLUG, who } from './people';
const REFUSED = "You don't have access to this page";
import { as, open, waitOutcome, latestMail, urlError } from './helpers';
import { db, freshVehicle } from './db';
import { expectStatus, jcForm, recordPayment } from './workflows';

/**
 * Stage 5, the money rules, as the two people who run D'Phoenix use them:
 *  - an individual pays at least 80% before release; with less, the MD can
 *    release giving a reason, which goes into the history;
 *  - a fleet company's payment days (one tap, or any number) and credit
 *    limit are set on its fleet page by the MD alone, every change in the
 *    history; others see them as text, and a replayed save is refused; no
 *    limit means no credit; its vehicle leaves on credit and the invoice
 *    shows the due date; over the limit is the MD's tick at release;
 *  - Owed and overdue (the MD only): by company and by invoice, days
 *    overdue, a reminder by email and by one-tap WhatsApp, each logged; the
 *    daily run emails the reminder due today, once;
 *  - a rework is opened from the finished job, linked both ways, flagged to
 *    the MD when the original is unpaid; the MD makes it free, and its
 *    invoice comes out at no charge; the work starts without the customer's
 *    approval (nothing is charged, nothing is sent).
 * Each new page and action is tried by the MD, the Administrator, the
 * Manager, Accounts, a technician and the receptionist: the MD has it, the
 * others get "You don't have access to this page" and see no way to it.
 * The new screens are checked at phone width.
 */
test.describe.configure({ mode: 'serial' });

const J = { url: '', id: '', number: '', plate: '', invoiceId: '', total: 0 }; // released on the MD's say-so
const K = { url: '', id: '', number: '', plate: '', invoiceId: '', total: 0 }; // released at 80%
const F = { url: '', id: '', number: '', plate: '', invoiceId: '', total: 0, customerId: '' }; // fleet, on credit
const R = { url: '', id: '', number: '' }; // the rework of J
const SAVE: { action: string; contentType: string; body: Buffer } = { action: '', contentType: '', body: Buffer.alloc(0) }; // the MD's credit-terms save, replayed by the others
const FLEET = { name: 'E2E Stage5 Haulage Limited', email: 'fleet.stage5@e2e.test', phone: '08031235555' };
const people = [SOLO_DESK.email, SOLO_OWNER.email];
const TECH_EMAIL = 'staff-e2e-solo-tech@no-login.invalid';
const BANK = { bankName: 'E2E Bank', bankAccountName: "D'Phoenix Autocare E2E", bankAccountNumber: '0123456789' };
const CRON = { authorization: `Bearer ${process.env.CRON_SECRET ?? 'e2e-cron-secret'}` };
const SHOTS = process.env.STAGE_SHOTS_DIR;
let techId = '';
let branchId = '';
let bankBefore: { bankName: string | null; bankAccountName: string | null; bankAccountNumber: string | null } | null = null;
let since = 0;
// The organisation's settings this file changes, put back afterwards so later files (whose workshop
// stories take a 70% deposit, as the e2e seed sets) start as they expect.
const ORG_SETTINGS = { estimateNeedsMdApproval: true, frontDeskSeesMoney: true, depositRequired: true, releaseMinPaidPercent: true, qcBy: true } as const;
const readOrgSettings = () => db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: ORG_SETTINGS });
let orgBefore: Awaited<ReturnType<typeof readOrgSettings>> | null = null;

test.beforeAll(async () => {
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: true } });
  const org = await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true } });
  techId = (await db().user.upsert({
    where: { email: TECH_EMAIL },
    create: { email: TECH_EMAIL, fullName: 'Bayo Bench', organisationId: org.id, accountType: 'EMPLOYEE', hasLogin: false, emailVerified: false, isActive: true },
    update: { isActive: true },
    select: { id: true },
  })).id;
  // The technician picker offers staff with the Technician role, never arbitrary staff records.
  const techRole = await db().role.findUniqueOrThrow({ where: { organisationId_slug: { organisationId: org.id, slug: 'technician' } }, select: { id: true } });
  await db().userRole.upsert({ where: { userId_roleId: { userId: techId, roleId: techRole.id } }, create: { userId: techId, roleId: techRole.id }, update: {} });
  orgBefore = await readOrgSettings();
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { estimateNeedsMdApproval: false, frontDeskSeesMoney: true, depositRequired: false, releaseMinPaidPercent: 80, qcBy: 'MD' } });
  const fleet = await db().customer.upsert({
    where: { email: FLEET.email },
    update: { customerType: 'ORGANIZATION', phone: FLEET.phone },
    create: { organisationId: org.id, customerType: 'ORGANIZATION', fullName: FLEET.name, email: FLEET.email, phone: FLEET.phone, address: '4 Creek Road, Apapa' },
  });
  await db().customerCompany.upsert({ where: { customerId: fleet.id }, update: { paymentTermsDays: null, creditLimit: null, creditApprovedAt: null, creditApprovedById: null }, create: { customerId: fleet.id, companyName: FLEET.name } });
  F.customerId = fleet.id;
  // The credit-terms history starts empty on each run (the test reads it back exactly).
  await db().creditTermsChange.deleteMany({ where: { customerId: fleet.id } });
  J.plate = (await freshVehicle('S5J')).plate;
  K.plate = (await freshVehicle('S5K')).plate;
  F.plate = (await freshVehicle('S5F', { customerEmail: FLEET.email })).plate;
  since = Date.now();
});
test.afterAll(async () => {
  if (orgBefore) await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: orgBefore });
  if (branchId && bankBefore) await db().branch.update({ where: { id: branchId }, data: bankBefore });
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: false } });
});

async function phone(page: Page, path: string, shot?: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, path);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over, `${path} fits a phone`).toBeLessThanOrEqual(1);
  if (SHOTS && shot) await page.screenshot({ path: `${SHOTS}/${shot}.png`, fullPage: true });
  await page.setViewportSize({ width: 1280, height: 800 });
}

async function openJob(page: Page, customer: string, plate: string, complaint: string): Promise<string> {
  await page.goto('/workshop/job-cards');
  const form = jcForm(page, 'Open Job Card');
  const reveal = page.getByRole('button', { name: 'Open a new Job Card' });
  if (await reveal.isVisible().catch(() => false)) {
    await expect(async () => {
      if (!(await form.isVisible()) && (await reveal.isVisible())) await reveal.click();
      await expect(form).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 30_000 });
  }
  await form.getByPlaceholder('Search by name, email, or phone…').fill(customer);
  const vehicle = form.locator('select[name="vehicleId"]');
  // A tap on the suggestion that lands while the list is redrawn chooses nobody (seen once): tap again until the
  // customer's vehicles are listed.
  await expect(async () => {
    if (!(await vehicle.isVisible())) await page.getByRole('option', { name: new RegExp(customer) }).first().click({ timeout: 5000 });
    await expect(vehicle.locator('option', { hasText: plate })).toHaveCount(1, { timeout: 5000 });
  }).toPass({ timeout: 45_000 });
  await vehicle.selectOption((await vehicle.locator('option', { hasText: plate }).first().getAttribute('value'))!);
  await form.locator('select[name="technicianId"]').selectOption(techId);
  await form.locator('input[name="mileageAtCheckIn"]').fill('72000');
  await form.locator('input[name="complaints"]').first().fill(complaint);
  await form.getByRole('button', { name: 'Open Job Card' }).click();
  await waitOutcome(page, /\/workshop\/job-cards\/[^/?]+\?status=job_card_created/);
  const url = new URL(page.url()).pathname;
  await acceptForTech(page);
  return url;
}

async function acceptForTech(page: Page) {
  const accept = page.getByTestId('technician-answer').getByRole('button', { name: /^Accept for / });
  if (await accept.isVisible().catch(() => false)) { await accept.click(); await waitOutcome(page, /status=technician-accepted/); }
}

async function writeAndApprove(page: Page, description: string, price: number) {
  const editor = page.getByTestId('estimate-editor');
  await expect(editor).toBeVisible();
  await editor.getByLabel('Line 1 description').fill(description);
  await editor.getByLabel('Line 1 quantity').fill('1');
  await editor.getByLabel('Line 1 unit price').fill(String(price));
  await editor.getByRole('button', { name: 'Save estimate' }).click();
  await expect(editor.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Approve estimate', exact: true }).click();
  await waitOutcome(page, /status=estimate-approved-alone/);
}

async function writeAndSend(page: Page, description: string, price: number) {
  await writeAndApprove(page, description, price);
  await page.getByRole('button', { name: 'Send estimate', exact: true }).click();
  await expect(page.getByTestId('estimate-sent')).toBeVisible();
}

/** The work is done and QC passed (Stage 3 covers those screens): ready for collection. */
async function readyForCollection(jobCardId: string) {
  await db().jobCard.update({ where: { id: jobCardId }, data: { status: 'READY_FOR_COLLECTION', completedAt: new Date() } });
  await db().jobCardQualityCheck.upsert({
    where: { jobCardId },
    create: { jobCardId, checkedByName: SOLO_OWNER.name, submittedAt: new Date(), passedAt: new Date(), mileageOut: 72010 },
    update: { passedAt: new Date() },
  });
}

async function issueInvoice(page: Page, x: { url: string; id: string; invoiceId: string; total: number }) {
  await open(page, x.url);
  // These jobs jump to Ready from the sent estimate (written straight in), with no answer from the customer: the
  // invoice is then prepared, here from the estimate as it is (one tap); an approved job has the plain Issue button.
  const plain = page.getByRole('button', { name: 'Issue invoice', exact: true });
  const asIs = page.getByTestId('prepare-invoice-panel').getByRole('button', { name: /^Use the estimate as it is/ });
  await plain.or(asIs).first().click();
  await waitOutcome(page, /status=invoice-issued/);
  const inv = await db().invoice.findFirstOrThrow({ where: { jobCardId: x.id }, select: { id: true, total: true } });
  x.invoiceId = inv.id;
  x.total = Number(inv.total);
}

const share = (total: number, pct: number) => Math.ceil(total * pct) / 100;

test('the release rule is a setting: at least 80% of the invoice, for individual customers', async ({ page }) => {
  await as(page, SOLO_OWNER);
  await open(page, '/organisation');
  await expect(page.getByTestId('release-rule-setting')).toContainText('At least 80% of the invoice');
  await open(page, '/organisation?editBilling=true');
  await expect(page.locator('input[name="releaseMinPaidPercent"]')).toHaveValue('80');
  // The 70% deposit before work stays off in this edition.
  expect((await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { depositRequired: true } })).depositRequired).toBe(false);
});

test('the share paid before release is the MD’s alone: the Organisation Administrator sees it as text, and a change from them is refused', async ({ page }) => {
  await as(page, 'administrator');
  await open(page, '/organisation?editBilling=true');
  await expect(page.getByTestId('release-share-text')).toHaveText(/80% \(set by the MD\)/);
  await expect(page.locator('input[name="releaseMinPaidPercent"]')).toHaveCount(0);
  // Saving the rest of billing works and leaves the share alone.
  await page.getByRole('button', { name: 'Save Billing & Tax' }).click();
  await page.waitForURL(/status=billing-updated/);
  // The same save with the share field put back into the form (as a forged post would) is refused on the server.
  await open(page, '/organisation?editBilling=true');
  await page.getByRole('button', { name: 'Save Billing & Tax' }).evaluate((button) => {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = 'releaseMinPaidPercent';
    input.value = '50';
    button.closest('form')!.appendChild(input);
  });
  await page.getByRole('button', { name: 'Save Billing & Tax' }).click();
  await page.waitForURL(/error=/);
  expect(urlError(page), 'refused in plain words').toContain('Only the MD changes the share');
  expect((await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { releaseMinPaidPercent: true } })).releaseMinPaidPercent).toBe(80);
});

test('an individual with 50% paid: blocked; the MD releases with a reason, written to the history', async ({ page }) => {
  await as(page, SOLO_DESK);
  J.url = await openJob(page, CUSTOMER.name, J.plate, 'Engine knocking');
  J.id = J.url.split('/').pop()!;
  J.number = (await db().jobCard.findUniqueOrThrow({ where: { id: J.id }, select: { jobNumber: true } })).jobNumber;
  await writeAndSend(page, 'Engine mount replacement', 100000);
  await readyForCollection(J.id);
  await issueInvoice(page, J);
  await recordPayment(page, share(J.total, 50), 'BANK_TRANSFER', 'Half now');

  // Front Desk never releases; the MD sees why it is blocked and may release with a reason.
  await as(page, SOLO_OWNER);
  await open(page, `${J.url}/release`);
  await expect(page.getByTestId('release-blocked')).toContainText('At least 80% is needed before release');
  const override = page.getByTestId('release-override');
  await expect(override).toContainText('50% paid');
  const form = page.getByTestId('release-form');
  await form.getByLabel('Name of the person collecting the vehicle').fill('Ada Customer');
  // A reason made only of invisible characters is no reason: refused, and the message has one full stop.
  await page.locator('#release-override-reason').fill('\u200B\u200C\u200D\u2060\uFEFF\u00AD\u200B');
  await form.getByRole('button', { name: 'Release the vehicle' }).click();
  await page.waitForURL(/error=/);
  expect(urlError(page)).toContain('Record the payment first');
  expect(urlError(page)).not.toContain('..');
  expect(await db().jobCardRelease.count({ where: { jobCardId: J.id } })).toBe(0);
  await page.getByTestId('release-form').getByLabel('Name of the person collecting the vehicle').fill('Ada Customer');
  await page.locator('#release-override-reason').fill('Long-standing customer; balance promised by Friday');
  await page.getByTestId('release-form').getByRole('button', { name: 'Release the vehicle' }).click();
  await waitOutcome(page, /status=released/);
  await expectStatus(page, 'Checked Out');
  // Who, when, the amount paid, the amount owed and the reason: in the job's history and on the release record.
  const owedText = (J.total - share(J.total, 50)).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const paidText = share(J.total, 50).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const entry = page.locator('li', { hasText: 'Released with less paid than the rule asks (the MD)' }).first();
  await expect(entry).toContainText(`Paid ₦${paidText}`);
  await expect(entry).toContainText(`owed ₦${owedText}`);
  await expect(entry).toContainText('Reason: Long-standing customer; balance promised by Friday');
  await expect(entry).toContainText(SOLO_OWNER.name);
  await open(page, `${J.url}/release`);
  await expect(page.getByTestId('release-record-money')).toContainText(`paid ₦${paidText}, owed ₦${owedText}. Reason: Long-standing customer; balance promised by Friday`);
  // Someone who may not see money (a technician, here put on the job) never sees the entry or its figures.
  const tech = await db().user.findUniqueOrThrow({ where: { email: who('technician').email }, select: { id: true } });
  const before = await db().jobCard.findUniqueOrThrow({ where: { id: J.id }, select: { assignedTechnicianId: true } });
  await db().jobCard.update({ where: { id: J.id }, data: { assignedTechnicianId: tech.id } });
  await as(page, 'technician');
  await open(page, J.url);
  await expect(page.getByText('Engine knocking').first()).toBeVisible();
  await expect(page.locator('li', { hasText: 'Released with less paid than the rule asks' })).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(`₦${owedText}`);
  await expect(page.locator('main')).not.toContainText('balance promised by Friday');
  // The release itself stays in the history, without how it was paid.
  await expect(page.locator('li', { hasText: 'Collected by Ada Customer' }).first()).toBeVisible();
  await expect(page.locator('main')).not.toContainText('Released by the MD with less paid');
  // Nor anywhere else: the Latest ticker, the bell's list, the notifications page and the release record.
  const OVERRIDE = /less paid|payment override|over (the )?(company’s )?credit limit|balance promised by Friday/i;
  await open(page, '/notifications');
  await expect(page.locator('main')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(OVERRIDE);
  await expect(page.locator('section[aria-label="Latest updates"]')).not.toContainText(OVERRIDE);
  await page.goto(`${J.url}/release`);
  await expect(page.locator('body')).not.toContainText(OVERRIDE);
  await db().jobCard.update({ where: { id: J.id }, data: { assignedTechnicianId: before.assignedTechnicianId } });
  // The IT Administrator reads the audit trail but not money: the override, its figures and the payments are not in it.
  await as(page, 'it-administrator');
  await open(page, `/audit-logs?q=${encodeURIComponent(J.number)}`);
  await expect(page.locator('main')).toContainText(/Job card released/i);
  await expect(page.locator('main')).not.toContainText(OVERRIDE);
  await expect(page.locator('main')).not.toContainText(`₦${owedText}`);
  await as(page, SOLO_OWNER);
  const rel = await db().jobCardRelease.findUniqueOrThrow({ where: { jobCardId: J.id } });
  expect(rel.paymentRule).toBe('MD_OVERRIDE');
  expect(rel.overrideReason).toBe('Long-standing customer; balance promised by Friday');
  expect(Number(rel.owedAtRelease)).toBeCloseTo(J.total - share(J.total, 50), 2);
  const log = await db().auditLog.findFirstOrThrow({ where: { action: 'job_card.release_payment_override', entityId: J.id } });
  expect((log.metadata as { reason: string }).reason).toBe('Long-standing customer; balance promised by Friday');
  // The balance stays owed on the invoice, due now (so the reminders start).
  const inv = await db().invoice.findUniqueOrThrow({ where: { id: J.invoiceId }, select: { dueDate: true } });
  expect(inv.dueDate).toBeTruthy();
});

test('an individual with exactly 80% paid is released without an override; the rest stays owed', async ({ page }) => {
  await as(page, SOLO_DESK);
  K.url = await openJob(page, CUSTOMER.name, K.plate, 'Gearbox noise');
  K.id = K.url.split('/').pop()!;
  K.number = (await db().jobCard.findUniqueOrThrow({ where: { id: K.id }, select: { jobNumber: true } })).jobNumber;
  await writeAndSend(page, 'Gearbox service', 50000);
  await readyForCollection(K.id);
  await issueInvoice(page, K);
  await recordPayment(page, share(K.total, 80), 'CASH', 'Eighty per cent');

  await as(page, SOLO_OWNER);
  await open(page, `${K.url}/release`);
  await expect(page.getByTestId('release-blocked')).toHaveCount(0);
  await expect(page.getByTestId('release-override')).toHaveCount(0);
  await expect(page.getByTestId('release-min-paid')).toContainText('80% paid');
  await phone(page, `${K.url}/release`, 'stage5-release-80');
  const form = page.getByTestId('release-form');
  await form.getByLabel('Name of the person collecting the vehicle').fill('Ada Customer');
  await form.getByRole('button', { name: 'Release the vehicle' }).click();
  await waitOutcome(page, /status=released/);
  const rel = await db().jobCardRelease.findUniqueOrThrow({ where: { jobCardId: K.id } });
  expect(rel.paymentRule).toBe('MIN_PAID');
  expect(rel.overrideReason).toBeNull();
});

test('a refund is owed again: paid in full, ₦20,000 refunded; the job card asks for it, and the release leaves an invoice with a due date', async ({ page }) => {
  test.setTimeout(240_000);
  const plate = (await freshVehicle('S5Q')).plate;
  await as(page, SOLO_DESK);
  const url = await openJob(page, CUSTOMER.name, plate, 'Brake judder');
  const id = url.split('/').pop()!;
  await writeAndSend(page, 'Brake discs and pads', 100000);
  await readyForCollection(id);
  await recordPayment(page, 'FULL', 'BANK_TRANSFER', 'In full');
  const paid = (await db().payment.findMany({ where: { jobCardId: id }, select: { amount: true } })).reduce((t, p) => t + Number(p.amount), 0);
  const refund = Math.round(paid * 20) / 100; // 20% back to the customer
  const md = await db().user.findUniqueOrThrow({ where: { email: SOLO_OWNER.email }, select: { id: true } });
  await db().refund.create({ data: { referenceNumber: `RF-S5Q-${Date.now()}`, jobCardId: id, amount: refund, method: 'BANK_TRANSFER', paidToName: CUSTOMER.name, reason: 'Overcharged for pads', recordedById: md.id } });
  expect(await db().invoice.count({ where: { jobCardId: id } }), 'no invoice yet').toBe(0);
  // The job card: not "paid in full"; it shows what came back and asks for the balance.
  await open(page, url);
  await expect(page.getByText('Paid in full — nothing further to record.')).toHaveCount(0);
  await expect(page.getByTestId('paid-less-refunds')).toBeVisible();
  await expect(jcForm(page, 'Record payment')).toBeVisible();
  // Released at 80% paid (the rule met): the balance leaves on an invoice with a due date, so it reaches Owed and the reminders.
  await as(page, SOLO_OWNER);
  await open(page, `${url}/release`);
  // The job went to Ready with no answer from the customer (written straight in): the invoice comes first, one tap here.
  await expect(page.getByTestId('release-blocked')).toContainText('Issue the invoice first');
  await page.getByRole('button', { name: /^Use the estimate as it is/ }).click();
  await waitOutcome(page, /status=invoice-issued/);
  await open(page, `${url}/release`);
  const form = page.getByTestId('release-form');
  await form.getByLabel('Name of the person collecting the vehicle').fill('Ada Customer');
  await form.getByRole('button', { name: 'Release the vehicle' }).click();
  await waitOutcome(page, /status=released/);
  const rel = await db().jobCardRelease.findUniqueOrThrow({ where: { jobCardId: id } });
  expect(rel.paymentRule).toBe('MIN_PAID');
  expect(Number(rel.owedAtRelease)).toBeCloseTo(refund, 2);
  const inv = await db().invoice.findUniqueOrThrow({ where: { jobCardId: id }, select: { invoiceNumber: true, dueDate: true } });
  expect(inv.dueDate, 'the invoice has a due date').toBeTruthy();
  await open(page, `/workshop/owed?view=invoice&q=${encodeURIComponent(inv.invoiceNumber)}`);
  const row = page.locator(`[data-testid="owed-invoice"][data-invoice="${inv.invoiceNumber}"]`);
  await expect(row.getByTestId('owed-balance')).toHaveText(`₦${refund.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
  await expect(row.getByTestId('owed-late')).not.toHaveText('Pay before collection');
});

test('fleet credit (the MD only): payment days by one tap or any number, and a credit limit, on the fleet page; every change in the history', async ({ page }) => {
  await as(page, SOLO_OWNER);
  await open(page, `/fleet/${F.customerId}`);
  await expect(page.getByTestId('fleet-terms-days')).toHaveText('Not on credit');
  const form = page.getByTestId('credit-terms-form');
  await form.getByTestId('terms-chip-12').click();
  await expect(form.getByTestId('terms-days')).toHaveValue('12');
  // A limit is required with the days (no limit would be no credit).
  await expect(form.getByTestId('terms-limit')).toHaveAttribute('required', '');
  await form.getByTestId('terms-limit').fill('500000');
  await form.getByRole('button', { name: 'Save credit terms' }).click();
  await waitOutcome(page, /status=credit_saved/);
  await expect(page.getByTestId('fleet-terms-days')).toHaveText('12 days');
  await expect(page.getByTestId('fleet-terms-limit')).toHaveText('₦500,000.00');
  // Any number of days, typed. The save is captured, to be replayed by every other role below.
  await page.getByText('Change payment days or credit limit').click();
  await page.getByTestId('terms-days').fill('31');
  const press = page.waitForRequest((r) => r.method() === 'POST' && Boolean(r.headers()['next-action']), { timeout: 60_000 });
  await page.getByTestId('credit-terms-form').getByRole('button', { name: 'Save credit terms' }).click();
  const sample = await press;
  SAVE.action = sample.headers()['next-action']!;
  SAVE.contentType = sample.headers()['content-type']!;
  SAVE.body = sample.postDataBuffer()!;
  await waitOutcome(page, /status=credit_saved/);
  await expect(page.getByTestId('fleet-terms-days')).toHaveText('31 days');
  const c = await db().customerCompany.findUniqueOrThrow({ where: { customerId: F.customerId } });
  expect(c.paymentTermsDays).toBe(31);
  expect(Number(c.creditLimit)).toBe(500000);
  expect(await db().auditLog.count({ where: { entityId: F.customerId, action: { contains: 'credit_terms_set' } } })).toBeGreaterThanOrEqual(2);
  // The history: who, when, both fields before and after, saved with each change.
  const changes = await db().creditTermsChange.findMany({ where: { customerId: F.customerId }, orderBy: { changedAt: 'asc' } });
  expect(changes.map((x) => [x.kind, x.fromDays, x.toDays, x.fromLimit === null ? null : Number(x.fromLimit), Number(x.toLimit)])).toEqual([
    ['SET', null, 12, null, 500000],
    ['CHANGED', 12, 31, 500000, 500000],
  ]);
  const md = await db().user.findUniqueOrThrow({ where: { email: SOLO_OWNER.email }, select: { id: true } });
  expect(changes.every((x) => x.changedById === md.id)).toBe(true);
  await expect(page.getByTestId('credit-terms-change')).toHaveCount(2);
  await expect(page.getByTestId('credit-terms-change').first()).toContainText('Payment days: 12 days → 31 days');
  // The customer page carries the same history for the MD.
  await open(page, `/crm/customers/${F.customerId}`);
  await expect(page.getByTestId('credit-terms-change')).toHaveCount(2);
  await phone(page, `/fleet/${F.customerId}`, 'stage5-fleet-terms');
});

test('the fleet vehicle leaves on credit; the invoice shows the due date', async ({ page }) => {
  await as(page, SOLO_DESK);
  F.url = await openJob(page, FLEET.name, F.plate, 'Brake judder');
  F.id = F.url.split('/').pop()!;
  F.number = (await db().jobCard.findUniqueOrThrow({ where: { id: F.id }, select: { jobNumber: true } })).jobNumber;
  await writeAndSend(page, 'Front discs and pads', 120000);
  await readyForCollection(F.id);
  await issueInvoice(page, F);
  const inv = await db().invoice.findUniqueOrThrow({ where: { id: F.invoiceId }, select: { dueDate: true, issuedAt: true } });
  expect(inv.dueDate!.getTime() - inv.issuedAt.getTime()).toBe(31 * 86_400_000);

  await as(page, SOLO_OWNER);
  await open(page, `${F.url}/release`);
  await expect(page.getByTestId('release-summary')).toContainText(`on credit to ${FLEET.name}`);
  await expect(page.getByTestId('release-over-limit')).toHaveCount(0);

  // Days with no limit (a row from before the MD-only rule): no credit, it pays in full before release.
  await db().customerCompany.update({ where: { customerId: F.customerId }, data: { creditLimit: null } });
  await open(page, `${F.url}/release`);
  await expect(page.getByTestId('release-summary')).not.toContainText('on credit');
  await expect(page.getByTestId('release-summary')).toContainText('still to pay');
  await expect(page.getByTestId('release-over-limit')).toHaveCount(0);
  await open(page, `/fleet/${F.customerId}`);
  await expect(page.getByTestId('fleet-terms-awaiting')).toContainText('until the MD sets a credit limit');
  await as(page, SOLO_DESK);
  await open(page, `/fleet/${F.customerId}`);
  await expect(page.getByTestId('fleet-terms-awaiting')).toBeVisible();
  await expect(page.getByTestId('fleet-terms-limit')).toHaveText('Not set');

  // Over the limit: the MD's own tick at release, recorded.
  await db().customerCompany.update({ where: { customerId: F.customerId }, data: { creditLimit: 1000 } });
  await as(page, SOLO_OWNER);
  await open(page, `${F.url}/release`);
  await expect(page.getByTestId('release-summary')).not.toContainText('on credit');
  const form = page.getByTestId('release-form');
  await form.getByLabel('Name of the person collecting the vehicle').fill('Fleet Driver');
  await form.getByTestId('release-over-limit').locator('input[name="overCreditLimit"]').check();
  await form.getByRole('button', { name: 'Release the vehicle' }).click();
  await waitOutcome(page, /status=released/);
  expect((await db().jobCardRelease.findUniqueOrThrow({ where: { jobCardId: F.id } })).paymentRule).toBe('CREDIT_OVER_LIMIT');
  expect(await db().auditLog.count({ where: { entityId: F.id, action: 'job_card.release_over_credit_limit' } })).toBe(1);
  await db().customerCompany.update({ where: { customerId: F.customerId }, data: { creditLimit: 500000 } });
  const res = await page.goto(`/print/invoices/${F.invoiceId}`);
  expect(res?.status()).toBe(200);
  await expect(page.getByText(/Payment due by/).first()).toBeVisible();
});

test('Owed and overdue: the MD only; by company and by invoice; a reminder by email and by WhatsApp, each logged', async ({ page, request }) => {
  // The fleet invoice is 4 days past its due date; the branch has its bank details.
  await db().invoice.update({ where: { id: F.invoiceId }, data: { dueDate: new Date(Date.now() - 4 * 86_400_000) } });
  const branch = await db().jobCard.findUniqueOrThrow({ where: { id: F.id }, select: { branchId: true, branch: { select: { bankName: true, bankAccountName: true, bankAccountNumber: true } } } });
  branchId = branch.branchId;
  bankBefore = branch.branch;
  await db().branch.update({ where: { id: branchId }, data: BANK });

  // The Administrator (Front Desk) is turned away: no card on the hub, and a pasted link is refused.
  await as(page, SOLO_DESK);
  await open(page, '/workshop/owed');
  await expect(page.getByRole('heading', { name: REFUSED })).toBeVisible();
  await expect(page.getByTestId('owed-company-row')).toHaveCount(0);
  await open(page, '/workshop');
  await expect(page.getByRole('link', { name: /Owed and overdue/ })).toHaveCount(0);

  await as(page, SOLO_OWNER);
  await open(page, '/workshop');
  await page.getByRole('link', { name: /Owed and overdue/ }).first().click();
  await page.waitForURL(/\/workshop\/owed/);
  const company = page.getByTestId('owed-company-row').filter({ hasText: FLEET.name });
  await expect(company).toContainText('31 days');
  await expect(company).toContainText('4 days overdue');
  await expect(page.getByTestId('owed-company-row').filter({ hasText: CUSTOMER.name })).toHaveCount(1);
  await expect(page.getByTestId('owed-pager')).toBeVisible();
  // The search narrows the list (by name, company, plate, invoice or job number), kept in the address.
  await page.getByTestId('owed-search').locator('input[name="q"]').fill(F.plate);
  await page.waitForURL(/[?&]q=/);
  await expect(page.getByTestId('owed-company-row').filter({ hasText: FLEET.name })).toHaveCount(1);
  await expect(page.getByTestId('owed-company-row').filter({ hasText: CUSTOMER.name })).toHaveCount(0);
  // By invoice: a page of 25 at a time (the demo data has more than that); the search finds this one by its number.
  await open(page, '/workshop/owed?view=invoice&size=25');
  await expect(page.getByTestId('owed-pager')).toBeVisible();
  expect(await page.locator('[data-testid="owed-invoice"][data-invoice]').count()).toBeLessThanOrEqual(25);
  await open(page, `/workshop/owed?view=invoice&size=25&q=${encodeURIComponent(F.number)}`);
  const fNumber = (await db().invoice.findUniqueOrThrow({ where: { id: F.invoiceId }, select: { invoiceNumber: true } })).invoiceNumber;
  await expect(page.locator(`[data-testid="owed-invoice"][data-invoice="${fNumber}"]`)).toHaveCount(1);
  await expect(page.locator('[data-testid="owed-invoice"][data-invoice]')).toHaveCount(1);
  await open(page, '/workshop/owed');
  await phone(page, '/workshop/owed', 'stage5-owed-by-company');

  await company.getByTestId('owed-company-open').click();
  await page.waitForURL(/customer=/);
  const card = page.locator(`[data-testid="owed-invoice"][data-invoice]`).first();
  await expect(card).toContainText(F.number);
  await expect(card.getByTestId('owed-late')).toHaveText('4 days overdue');
  await expect(card.getByTestId('owed-no-reminders')).toBeVisible();

  const emailPress = page.waitForRequest((q) => q.method() === 'POST' && Boolean(q.headers()['next-action']), { timeout: 60_000 });
  await card.getByRole('button', { name: 'Email reminder' }).click();
  // The same post twice more at the same moment (a double tap, a resend): still one email.
  const pressed = await emailPress;
  const again = () => page.request.post(page.url(), {
    headers: { 'next-action': pressed.headers()['next-action']!, 'content-type': pressed.headers()['content-type'] ?? 'text/plain;charset=UTF-8', accept: 'text/x-component', connection: 'close' },
    data: pressed.postDataBuffer() ?? undefined, maxRedirects: 0, timeout: 60_000,
  });
  await Promise.all([again(), again()]);
  await expect(card.getByTestId('reminder-email-result')).toContainText(`Reminder emailed to ${FLEET.email}`);
  expect(await db().invoiceReminder.count({ where: { invoiceId: F.invoiceId, channel: 'EMAIL' } }), 'one email for three identical posts').toBe(1);
  const mail = await latestMail(request, FLEET.email, /Payment reminder: invoice .*4 days overdue/, { since });
  expect(mail.html).toContain('0123456789');
  await card.getByRole('button', { name: 'Remind on WhatsApp' }).click();
  const wa = card.getByTestId('reminder-whatsapp-open');
  await expect(wa).toBeVisible();
  const href = (await wa.getAttribute('href'))!;
  expect(href).toMatch(/^https:\/\/(wa\.me|api\.whatsapp\.com)\//);
  expect(decodeURIComponent(href)).toContain('4 days overdue');

  const logged = await db().invoiceReminder.findMany({ where: { invoiceId: F.invoiceId }, orderBy: { sentAt: 'asc' } });
  expect(logged.map((r) => r.channel)).toEqual(['EMAIL', 'WHATSAPP']);
  expect(logged.every((r) => r.stage === 'AFTER_3' && r.sentById)).toBe(true);
  await open(page, `/workshop/owed?customer=${F.customerId}`);
  const history = page.getByTestId('owed-reminder');
  await expect(history).toHaveCount(2);
  await expect(history.first()).toContainText(`by ${SOLO_OWNER.name}`);
  await phone(page, `/workshop/owed?customer=${F.customerId}`, 'stage5-owed-invoice');
});

test('the daily run emails the reminder due today, once per stage, and logs it', async ({ request }) => {
  const run = async () => {
    const res = await request.get('/api/cron/pricing-alerts', { headers: CRON, timeout: 120_000 });
    expect(res.status()).toBe(200);
  };
  await run();
  for (const x of [J, K]) {
    const auto = await db().invoiceReminder.findMany({ where: { invoiceId: x.invoiceId, sentById: null } });
    expect(auto.map((r) => [r.channel, r.stage, r.autoKey])).toEqual([['EMAIL', 'DUE', `${x.invoiceId}:DUE`]]);
  }
  // The fleet invoice already had this stage's email from the MD: not sent again.
  expect(await db().invoiceReminder.count({ where: { invoiceId: F.invoiceId, channel: 'EMAIL' } })).toBe(1);
  await latestMail(request, CUSTOMER.email, /Payment reminder: invoice .*due today/, { since });
  await run();
  expect(await db().invoiceReminder.count({ where: { invoiceId: { in: [J.invoiceId, K.invoiceId] }, sentById: null } })).toBe(2);
  const job = await db().auditLog.findFirst({ where: { action: 'system.job_run', entityId: 'payment-reminders' }, orderBy: { createdAt: 'desc' } });
  expect(job).toBeTruthy();
});

test('rework: opened from the finished job, linked both ways, the unpaid original flagged; the MD makes it free', async ({ page, request }) => {
  await as(page, SOLO_DESK);
  // A comeback can only be of a finished job on the same vehicle.
  await open(page, J.url);
  await page.getByTestId('open-rework').click();
  await page.waitForURL(/rework=/);
  const form = jcForm(page, 'Open Job Card');
  await expect(form.locator('#job-card-rework-of')).toHaveValue(J.number);
  await form.locator('#job-card-rework-of').fill(F.number);
  await form.locator('select[name="technicianId"]').selectOption(techId);
  await form.locator('input[name="complaints"]').first().fill(`Comeback after job card ${J.number}: knocking again`);
  await form.getByRole('button', { name: 'Open Job Card' }).click();
  // Refused: the server sends the form back with its reason (waitOutcome would treat that as a failure).
  await page.waitForURL(/error=/);
  expect(urlError(page)).toContain('That job card is for another vehicle');
  await expect(page.getByText('That job card is for another vehicle')).toBeVisible();

  await open(page, J.url);
  await page.getByTestId('open-rework').click();
  await page.waitForURL(/rework=/);
  const again = jcForm(page, 'Open Job Card');
  await again.locator('select[name="technicianId"]').selectOption(techId);
  await again.locator('input[name="mileageAtCheckIn"]').fill('72100');
  await again.locator('input[name="complaints"]').first().fill(`Comeback after job card ${J.number}: knocking again`);
  await again.getByRole('button', { name: 'Open Job Card' }).click();
  await waitOutcome(page, /\/workshop\/job-cards\/[^/?]+\?status=job_card_created/);
  R.url = new URL(page.url()).pathname;
  R.id = R.url.split('/').pop()!;
  const r = await db().jobCard.findUniqueOrThrow({ where: { id: R.id }, select: { jobNumber: true, reworkOfId: true } });
  R.number = r.jobNumber;
  expect(r.reworkOfId).toBe(J.id);
  await acceptForTech(page);
  await expect(page.getByTestId('rework-of')).toContainText(`Rework (comeback) of job card ${J.number}`);
  await expect(page.getByTestId('rework-original-unpaid')).toContainText('not fully paid');
  await expect(page.getByTestId('rework-undecided')).toBeVisible();
  await expect(page.getByTestId('rework-decide')).toHaveCount(0); // Front Desk does not decide
  await latestMail(request, SOLO_OWNER.email, new RegExp(`Rework opened, original not fully paid: job card ${R.number}`), { since });

  await as(page, SOLO_OWNER);
  await open(page, R.url);
  const decide = page.getByTestId('rework-decide');
  await decide.getByTestId('rework-free').check();
  await decide.getByTestId('rework-note').fill('Same fault, our fitting');
  // The decision is captured, to be replayed later as Charged (the server must refuse it once the free work started).
  const decidePress = page.waitForRequest((q) => q.method() === 'POST' && Boolean(q.headers()['next-action']), { timeout: 60_000 });
  await decide.getByRole('button', { name: 'Save decision' }).click();
  const decided = await decidePress;
  const asCharged = Buffer.from(decided.postDataBuffer()!.toString('latin1').replace(/(name="(?:_?\d+_)?charge"\r?\n\r?\n)FREE/, '$1CHARGED'), 'latin1');
  expect(asCharged.toString('latin1'), `the decision body: ${decided.postDataBuffer()!.toString('latin1').slice(0, 1500)}`).toContain('CHARGED');
  const replayCharged = () => page.request.post(R.url, {
    headers: { 'next-action': decided.headers()['next-action']!, 'content-type': decided.headers()['content-type']!, accept: 'text/x-component', connection: 'close' },
    data: asCharged, maxRedirects: 0, timeout: 60_000,
  });
  await waitOutcome(page, /status=rework_decided/);
  await expect(page.getByTestId('rework-decision')).toContainText('Free (our workmanship)');
  await expect(page.getByTestId('rework-decision')).toContainText(SOLO_OWNER.name);
  expect(await db().auditLog.count({ where: { entityId: R.id, action: 'job_card.rework_decided' } })).toBe(1);
  await phone(page, R.url, 'stage5-rework');

  // A free rework needs no customer approval: nothing is sent; one press starts the work.
  await as(page, SOLO_DESK);
  await open(page, R.url);
  await writeAndApprove(page, 'Refit engine mount', 15000);
  await expect(page.getByRole('button', { name: 'Send estimate', exact: true })).toHaveCount(0);
  const mailsBefore = await db().auditLog.count({ where: { entityId: R.id, action: { contains: 'notified' } } });
  await page.getByTestId('rework-start-free-button').click();
  await waitOutcome(page, /status=rework_started/);
  await expectStatus(page, 'In Progress');
  await expect(page.getByTestId('rework-started-free')).toBeVisible();
  await expect(page.getByTestId('rework-start-free')).toHaveCount(0);
  const est = await db().estimate.findUniqueOrThrow({ where: { jobCardId: R.id }, select: { customerApprovedVia: true, customerNotifiedAt: true } });
  expect(est).toEqual({ customerApprovedVia: 'FREE_REWORK', customerNotifiedAt: null });
  expect(await db().auditLog.count({ where: { entityId: R.id, action: 'estimate.customer_approval_not_needed' } })).toBe(1);
  expect(await db().auditLog.count({ where: { entityId: R.id, action: { contains: 'notified' } } })).toBe(mailsBefore);
  await phone(page, R.url, 'stage5-rework-started');
  // Never "the customer approved": nobody asked them.
  await expect(page.locator('main')).not.toContainText('The customer approved');

  // Started free, it stays free. Nothing must charge the customer: no invoice, no email, every line covered by us.
  const stillFree = async (label: string) => {
    expect((await db().jobCard.findUniqueOrThrow({ where: { id: R.id }, select: { reworkCharge: true } })).reworkCharge, label).toBe('FREE');
    expect(await db().invoice.count({ where: { jobCardId: R.id } }), `${label}: no invoice`).toBe(0);
    expect(await db().auditLog.count({ where: { entityId: R.id, action: { contains: 'invoice' } } }), `${label}: no invoice issued or emailed`).toBe(0);
    const ls = await db().estimateLineItem.findMany({ where: { estimate: { jobCardId: R.id } }, select: { billTo: true } });
    expect(ls.every((l) => l.billTo === 'INTERNAL'), `${label}: every line covered by us`).toBe(true);
  };
  await as(page, SOLO_OWNER);
  for (const stage of ['In progress', 'Ready for collection']) {
    if (stage === 'Ready for collection') await readyForCollection(R.id);
    // On screen: the MD gets no Charged choice, and is told why.
    await open(page, R.url);
    await expect(page.getByTestId('rework-decide'), stage).toHaveCount(0);
    await expect(page.getByTestId('rework-charged'), stage).toHaveCount(0);
    await expect(page.getByTestId('rework-started-free'), stage).toContainText('The work started as a free rework, without asking the customer: they have approved no price.');
    await expect(page.getByTestId('rework-charge-refused'), stage).toContainText('the customer never approved a price, so it cannot be charged now. Open a new job card for work the customer should pay for.');
    // Replayed as Charged: refused on the server, with the same words.
    const res = await replayCharged();
    expect(res.status(), stage).toBeLessThan(500);
    const back = decodeURIComponent(res.headers()['x-action-redirect'] ?? res.headers()['location'] ?? '');
    expect(back, `${stage}: refused in plain words`).toContain('the customer never approved a price, so it cannot be charged now');
    await stillFree(`${stage}, replayed`);
  }
  expect(await db().auditLog.count({ where: { entityId: R.id, action: 'job_card.rework_decided' } }), 'no second decision recorded').toBe(1);

  // The guard where money leaves: even if a line were billed to the customer behind the panel's back (here straight in
  // the database), the invoice of work started without approval charges nothing above the ₦0 agreed: it is refused.
  await db().jobCard.update({ where: { id: R.id }, data: { reworkCharge: 'CHARGED' } });
  await db().estimateLineItem.updateMany({ where: { estimate: { jobCardId: R.id } }, data: { billTo: 'CUSTOMER' } });
  await open(page, R.url);
  await page.getByRole('button', { name: 'Issue invoice' }).click();
  await page.waitForURL(/error=/);
  // Never "the customer approved" when they did not: the refusal says no agreed price is on record.
  expect(urlError(page)).toContain('no price the customer agreed to is on record for it, so nothing can be invoiced');
  expect(await db().invoice.count({ where: { jobCardId: R.id } })).toBe(0);
  await db().jobCard.update({ where: { id: R.id }, data: { reworkCharge: 'FREE' } });

  // The work and its invoice: every line covered by us, no charge.
  const x = { url: R.url, id: R.id, invoiceId: '', total: -1 };
  await issueInvoice(page, x);
  expect(x.total).toBe(0);
  const lines = await db().estimateLineItem.findMany({ where: { estimate: { jobCardId: R.id } }, select: { billTo: true, billToNote: true } });
  expect(lines.every((l) => l.billTo === 'INTERNAL' && (l.billToNote ?? '').includes(`Rework of job card ${J.number}: free`))).toBe(true);

  // The original shows where it came back.
  await open(page, J.url);
  await expect(page.getByTestId('rework-comebacks')).toContainText(`job card ${R.number} (free)`);
});

test('each new page and action, by role: the MD has it; the Administrator, Manager, Accounts, a technician and the receptionist do not', async ({ page }) => {
  test.setTimeout(300_000);
  test.skip(!R.id || !J.id, 'needs the jobs above');
  // The MD: the owed page (and its card on the hub), the fleet's credit terms, the rework decision.
  await as(page, SOLO_OWNER);
  await open(page, '/workshop');
  await expect(page.getByRole('link', { name: /Owed and overdue/ }).first()).toBeVisible();
  await open(page, '/workshop/owed');
  await expect(page.getByRole('heading', { name: REFUSED })).toHaveCount(0);
  await expect(page.getByTestId('owed-company-row').first()).toBeVisible();
  await open(page, `/fleet/${F.customerId}`);
  await expect(page.getByTestId('credit-terms-form')).toHaveCount(1);
  // Everyone else: refused on a pasted link, and no way to it on the hub.
  for (const role of ['front-desk-admin', 'workshop-manager', 'finance-officer', 'technician', 'receptionist']) {
    await as(page, role === 'front-desk-admin' ? SOLO_DESK : role);
    await open(page, '/workshop/owed');
    await expect(page.getByRole('heading', { name: REFUSED }), role).toBeVisible();
    await expect(page.getByTestId('owed-company-row'), role).toHaveCount(0);
    await expect(page.getByTestId('reminder-buttons'), role).toHaveCount(0);
    await open(page, `/workshop/owed?customer=${F.customerId}&view=invoice`);
    await expect(page.getByRole('heading', { name: REFUSED }), role).toBeVisible();
    await open(page, '/workshop');
    await expect(page.getByRole('link', { name: /Owed and overdue/ }), role).toHaveCount(0);
    // The rework decision is the MD's: nobody else gets the form (a job they cannot reach is refused outright).
    await open(page, R.url);
    await expect(page.getByTestId('rework-decide'), role).toHaveCount(0);
    // Credit terms: the MD alone. The Administrator and the Manager see them as plain text, with no form, button or
    // history; Accounts and the technician have no fleet page (no crm.view).
    await open(page, `/fleet/${F.customerId}`);
    await expect(page.getByTestId('credit-terms-form'), role).toHaveCount(0);
    await expect(page.getByTestId('credit-terms-history'), role).toHaveCount(0);
    await expect(page.getByText(/Put on credit|Change payment days or credit limit/), role).toHaveCount(0);
    if (['front-desk-admin', 'workshop-manager'].includes(role)) {
      await expect(page.getByTestId('fleet-terms-days'), role).toHaveText('31 days');
      await expect(page.getByTestId('fleet-terms-limit'), role).toHaveText('₦500,000.00');
      await open(page, `/crm/customers/${F.customerId}`);
      await expect(page.getByTestId('account-terms-days'), role).toHaveText('31 days');
      await expect(page.getByTestId('credit-terms-form'), role).toHaveCount(0);
      await expect(page.getByText(/Put on credit|Change credit terms/), role).toHaveCount(0);
    }
    if (['finance-officer', 'technician'].includes(role)) await expect(page.getByRole('heading', { name: REFUSED }), role).toBeVisible();
  }
  // With money totals off for the Front Desk, the Administrator still sees the terms (the setting hides totals only).
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { frontDeskSeesMoney: false } });
  await as(page, SOLO_DESK);
  await open(page, `/fleet/${F.customerId}`);
  await expect(page.getByTestId('fleet-terms-days')).toHaveText('31 days');
  await expect(page.getByTestId('fleet-terms-limit')).toHaveText('₦500,000.00');
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { frontDeskSeesMoney: true } });
});

test('the MD’s credit-terms save, replayed by every other role, is refused on the server: nothing changes, nothing is recorded', async ({ page }) => {
  test.setTimeout(240_000);
  test.skip(!SAVE.action, 'needs the MD’s save above');
  // Different terms in the database, so a replay that got through (31 days) would show.
  await db().customerCompany.update({ where: { customerId: F.customerId }, data: { paymentTermsDays: 30 } });
  const history = () => db().creditTermsChange.count({ where: { customerId: F.customerId } });
  const audits = () => db().auditLog.count({ where: { entityId: F.customerId, action: { startsWith: 'credit_terms_' } } });
  const before = { history: await history(), audits: await audits() };
  // `connection: close`: the server closes an idle connection after 5 seconds, and signing in between two replays takes
  // about that long, so a kept one could be gone as the replay was sent (ECONNRESET, never reaching the server).
  const replay = () => page.request.post(`/fleet/${F.customerId}`, {
    headers: { 'next-action': SAVE.action, 'content-type': SAVE.contentType, accept: 'text/x-component', connection: 'close' },
    data: SAVE.body, maxRedirects: 0, timeout: 60_000,
  });
  for (const role of ['front-desk-admin', 'workshop-manager', 'finance-officer', 'technician', 'receptionist', 'customer-care', 'workshop-supervisor']) {
    await as(page, role === 'front-desk-admin' ? SOLO_DESK : role);
    const res = await replay();
    expect(res.status(), role).toBeLessThan(500);
    const c = await db().customerCompany.findUniqueOrThrow({ where: { customerId: F.customerId } });
    expect(c.paymentTermsDays, `${role}: the terms are unchanged`).toBe(30);
    expect(await history(), `${role}: no history row`).toBe(before.history);
    expect(await audits(), `${role}: no audit entry`).toBe(before.audits);
  }
  // The MD's own replay goes through, and is recorded.
  await as(page, SOLO_OWNER);
  await replay();
  expect((await db().customerCompany.findUniqueOrThrow({ where: { customerId: F.customerId } })).paymentTermsDays).toBe(31);
  expect(await history()).toBe(before.history + 1);

  // Even the MD's save takes whole days from 1 to 31, in digits, and a limit above ₦0; anything else is refused
  // in plain words and changes nothing (the form's own checks are passed by in a replay).
  const field = (name: string, to: string) => {
    const text = SAVE.body.toString('latin1');
    const re = new RegExp(`(name="(?:_?\\d+_)?${name}"\\r?\\n\\r?\\n)[^\\r\\n]*`);
    expect(re.test(text), `${name} in the captured save`).toBe(true);
    return Buffer.from(text.replace(re, `$1${to}`), 'latin1');
  };
  const saved = { history: await history(), terms: await db().customerCompany.findUniqueOrThrow({ where: { customerId: F.customerId }, select: { paymentTermsDays: true, creditLimit: true } }) };
  for (const [name, to, words] of [
    ['paymentTermsDays', '1e2', 'whole number from 1 to 31'], ['paymentTermsDays', '32', 'whole number from 1 to 31'], ['paymentTermsDays', '0', 'whole number from 1 to 31'],
    ['paymentTermsDays', '0x1F', 'whole number from 1 to 31'], ['creditLimit', '0', 'A credit limit of ₦0 gives no credit'], ['creditLimit', '5e5', 'in naira, in digits'],
  ] as const) {
    const res = await page.request.post(`/fleet/${F.customerId}`, {
      headers: { 'next-action': SAVE.action, 'content-type': SAVE.contentType, accept: 'text/x-component', connection: 'close' },
      data: field(name, to), maxRedirects: 0, timeout: 60_000,
    });
    const back = decodeURIComponent(res.headers()['x-action-redirect'] ?? res.headers()['location'] ?? '');
    expect(back, `${name}=${to}: refused in plain words`).toContain(words);
    expect(await db().customerCompany.findUniqueOrThrow({ where: { customerId: F.customerId }, select: { paymentTermsDays: true, creditLimit: true } }), `${name}=${to}: unchanged`).toEqual(saved.terms);
    expect(await history(), `${name}=${to}: no history row`).toBe(saved.history);
  }
  // A row set before the 31-day rule stays as it is, and shows as it is.
  await db().customerCompany.update({ where: { customerId: F.customerId }, data: { paymentTermsDays: 45 } });
  await open(page, `/fleet/${F.customerId}`);
  await expect(page.getByTestId('fleet-terms-days')).toHaveText('45 days');
  await db().customerCompany.update({ where: { customerId: F.customerId }, data: { paymentTermsDays: 31 } });
});

test('an edit never takes a company’s credit terms away: clearing its company name or making it an individual is refused, on screen and replayed; once the MD removes the terms, the edit works', async ({ page }) => {
  test.setTimeout(600_000);
  test.skip(!F.customerId, 'needs the fleet above');
  const MESSAGE = 'This company has credit terms, so it stays a company';
  // Everyone who may edit a customer: the Administrator, the Manager, the receptionist, the Organisation and Branch
  // Administrators and the customer care lead.
  const EDITORS = ['front-desk-admin', 'workshop-manager', 'receptionist', 'administrator', 'branch-administrator', 'customer-care-lead'];
  const EDIT: { action: string; contentType: string; body: Buffer } = { action: '', contentType: '', body: Buffer.alloc(0) };
  const history = () => db().creditTermsChange.count({ where: { customerId: F.customerId } });
  const h0 = await history();
  // Nothing half-saved: the company row, its terms, the customer's type and name, and the history all as they were.
  const unchanged = async (label: string) => {
    const t = await db().customerCompany.findUnique({ where: { customerId: F.customerId }, select: { companyName: true, paymentTermsDays: true, creditLimit: true } });
    expect(t?.companyName, `${label}: the company record stays`).toBe(FLEET.name);
    expect(t?.paymentTermsDays, `${label}: the days stay`).toBe(31);
    expect(Number(t?.creditLimit), `${label}: the limit stays`).toBe(500000);
    const c = await db().customer.findUniqueOrThrow({ where: { id: F.customerId }, select: { customerType: true, fullName: true } });
    expect(c.customerType, `${label}: still a company`).toBe('ORGANIZATION');
    expect(c.fullName, `${label}: the name is not half-saved`).toBe(FLEET.name);
    expect(await history(), `${label}: no history row`).toBe(h0);
  };
  const editForm = () => page.locator('form', { has: page.locator('#ed-type') });
  const save = async () => {
    const press = page.waitForRequest((r) => r.method() === 'POST' && Boolean(r.headers()['next-action']), { timeout: 60_000 });
    await editForm().getByRole('button', { name: 'Save changes' }).click();
    return press;
  };
  for (const role of EDITORS) {
    await as(page, role === 'front-desk-admin' ? SOLO_DESK : role);
    // Clearing "Company name (if different)".
    await open(page, `/crm/customers/${F.customerId}?edit=1`);
    await editForm().locator('#ed-company').fill('');
    const req = await save();
    if (!EDIT.action) Object.assign(EDIT, { action: req.headers()['next-action']!, contentType: req.headers()['content-type']!, body: req.postDataBuffer()! });
    await expect(page.getByRole('alert').filter({ hasText: MESSAGE }), role).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: MESSAGE }), role).toContainText('The MD removes the credit terms first');
    await unchanged(`${role}, name cleared`);
    // Changing the type to Individual.
    await open(page, `/crm/customers/${F.customerId}?edit=1`);
    await editForm().locator('#ed-type').selectOption('INDIVIDUAL');
    await save();
    await expect(page.getByRole('alert').filter({ hasText: MESSAGE }), role).toBeVisible();
    await unchanged(`${role}, made an individual`);
  }
  // The same request, replayed by each of them: refused the same way.
  for (const role of EDITORS) {
    await as(page, role === 'front-desk-admin' ? SOLO_DESK : role);
    const res = await page.request.post(`/crm/customers/${F.customerId}`, {
      headers: { 'next-action': EDIT.action, 'content-type': EDIT.contentType, accept: 'text/x-component', connection: 'close' },
      data: EDIT.body, maxRedirects: 0, timeout: 60_000,
    });
    expect(res.status(), role).toBeLessThan(500);
    expect(await res.text(), `${role}: the plain reason`).toContain('The MD removes the credit terms first');
    await unchanged(`${role}, replayed`);
  }
  // The MD removes the terms: one REMOVED row, both fields before and after.
  await as(page, SOLO_OWNER);
  await open(page, `/fleet/${F.customerId}`);
  await page.getByText('Change payment days or credit limit').click();
  // Removing credit is its own button, not a 0 typed in the days.
  await page.getByTestId('credit-terms-remove').getByRole('button', { name: 'Remove credit' }).click();
  await waitOutcome(page, /status=credit_removed/);
  await expect(page.getByTestId('fleet-terms-days')).toHaveText('Not on credit');
  expect(await history()).toBe(h0 + 1);
  const removed = await db().creditTermsChange.findFirstOrThrow({ where: { customerId: F.customerId }, orderBy: { changedAt: 'desc' } });
  expect([removed.kind, removed.fromDays, removed.toDays, Number(removed.fromLimit), removed.toLimit]).toEqual(['REMOVED', 31, null, 500000, null]);
  // Now the edit works as it always did.
  await as(page, SOLO_DESK);
  await open(page, `/crm/customers/${F.customerId}?edit=1`);
  await editForm().locator('#ed-company').fill('');
  await save();
  await page.waitForURL(/status=saved/);
  expect(await db().customerCompany.findUnique({ where: { customerId: F.customerId } })).toBeNull();
  expect(await history(), 'the history stays').toBe(h0 + 1);
  // Put the company record back for the next run.
  await db().customerCompany.create({ data: { customerId: F.customerId, companyName: FLEET.name } });
});
