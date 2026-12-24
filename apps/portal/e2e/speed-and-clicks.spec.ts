import { test, expect, type Locator, type Page } from '@playwright/test';
import { E2E_PASSWORD, P4_ADMIN, P4_MD, P4_TECH } from './people';
import { as, noSidewaysScroll, signIn, uniq, waitOutcome } from './helpers';
import { db } from './db';
import { fillCustomer } from './customer-form';
import { expectStatus, passQc, statusPanel } from './workflows';

/**
 * Phase 4: fast and easy, phone first (390 px, touch).
 *
 *  - The main lists page at 25 or 50 with a search, and the page and the search stay in the address.
 *  - A fast double tap makes ONE record: the walk-in, the payment, the estimate sent, the release.
 *  - The four daily jobs take a counted number of taps (asserted here; the PR lists before and after):
 *      checking a car in (a new walk-in, and a returning customer), writing and sending an estimate,
 *      recording a payment (bank transfer chosen already, cash one tap), releasing a vehicle (the MD only).
 *    A tap is one press; choosing from a dropdown is two (open it, pick). Typing is not counted.
 *  - Several roles on one person: what the roles allow together; the Front Desk still gives no login wider
 *    than Technician, checked on the server.
 *  - The staff pickers show the job title and the staff ID.
 */
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
test.describe.configure({ mode: 'serial' });

const TAG = uniq();
const people = [P4_MD.email, P4_ADMIN.email, P4_TECH.email];
const STAFF_ID = `P4T-${TAG.replace(/[^A-Z0-9]/gi, '').slice(-5).toUpperCase()}`;
const JOB_TITLE = 'Panel beater';
const digits = String(Date.now()).slice(-7);
const C = { name: `Speed Walkin ${TAG}`, phone: `0807${digits}`, plate: `SPD${digits.slice(-3)}AA`, jobId: '', customerId: '', vehicleId: '' };

/** Counts the taps of one job. */
class Taps {
  n = 0;
  readonly log: string[] = [];
  async tap(l: Locator, what: string) { await l.click(); this.n += 1; this.log.push(what); }
  async check(l: Locator, what: string) { await l.check(); this.n += 1; this.log.push(what); }
  /** A dropdown: open it, pick one (two taps). */
  async choose(select: Locator, value: string, what: string) { await select.selectOption(value); this.n += 2; this.log.push(`${what} (2)`); }
  get said() { return `${this.n} taps: ${this.log.join(', ')}`; }
}

/**
 * Tap to result on screen (round 2): from the tap until the result shows. The server answers in a few hundred ms;
 * the result used to wait 3.4–4 s for the page's next unrelated update (components/CommitNudge.tsx). Generous
 * ceilings, well under the old stall: 2 s for an answer on the same page (3 s for the double-tapped payment, two
 * requests in a row), 4 s for one that opens another page.
 */
async function timed(what: string, ceilingMs: number, tap: () => Promise<unknown>, shown: () => Promise<unknown>): Promise<number> {
  const t0 = Date.now();
  await tap();
  await shown();
  const ms = Date.now() - t0;
  test.info().annotations.push({ type: 'tap-to-result', description: `${what}: ${ms} ms (ceiling ${ceilingMs} ms)` });
  console.log(`tap-to-result ${what}: ${ms} ms (ceiling ${ceilingMs} ms)`);
  expect(ms, `${what}: ${ms} ms from the tap to the result on screen`).toBeLessThan(ceilingMs);
  return ms;
}

test.beforeAll(async () => {
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: true } });
  // The technician's staff record: a job title and a staff ID, for the pickers.
  const tech = await db().user.update({ where: { email: P4_TECH.email }, data: { employeeId: STAFF_ID } });
  await db().employeeProfile.upsert({ where: { userId: tech.id }, update: { jobTitle: JOB_TITLE }, create: { userId: tech.id, jobTitle: JOB_TITLE } });
});
test.afterAll(async () => {
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: false } });
});

/** The walk-in form once the page holds still (a streamed page can briefly hold two copies) and can be used. */
async function readyWalkIn(page: Page) {
  await page.goto('/workshop/walk-in');
  const form = page.getByTestId('walk-in-form');
  await expect(async () => {
    await expect(form).toHaveCount(1);
    await page.waitForTimeout(500);
    await expect(form).toHaveCount(1);
    await expect(form.getByRole('button', { name: 'Check in and open the Job Card' })).toBeEnabled();
  }).toPass({ timeout: 30_000 });
  return form;
}

/** Ticks every required box not ticked yet (the customer's tick boxes, kept as they are: required). */
async function tickRequired(scope: Locator, taps: Taps): Promise<number> {
  const boxes = scope.locator('[data-testid="check-in-ticks"] input[type="checkbox"]');
  let ticked = 0;
  for (const box of await boxes.all()) {
    if ((await box.isChecked()) || !(await box.isEnabled())) continue;
    const required = await box.evaluate((el) => (el as HTMLInputElement).required || el.closest('[data-required]') !== null || /required|\*/i.test(el.closest('label')?.textContent ?? ''));
    if (!required) continue;
    await taps.check(box, 'tick box');
    ticked += 1;
  }
  return ticked;
}

/** The Job Order on the Job Card: opened, everything present in one tap, the boxes, saved. */
async function jobOrder(page: Page, taps: Taps) {
  await taps.tap(page.getByTestId('check-in-open').filter({ visible: true }), 'open the Job Order');
  await page.waitForURL(/\/check-in$/);
  const form = page.getByTestId('check-in-form').filter({ visible: true });
  await expect(form.getByRole('button', { name: 'Save the Job Order' })).toBeEnabled({ timeout: 30_000 });
  await taps.tap(page.getByTestId('inventory-all-present').filter({ visible: true }), 'everything is present');
  await expect(page.getByTestId('inventory-left').filter({ visible: true })).toHaveText('All answered.');
  await form.getByLabel('Odometer (km)').fill('51230');
  const ticks = await tickRequired(form, taps);
  await taps.tap(form.getByRole('button', { name: 'Save the Job Order' }), 'save the Job Order');
  await expect(form.getByText('Job Order saved.')).toBeVisible({ timeout: 45_000 });
  return ticks;
}

test('checking a car in, a new walk-in: 4 taps and the customer’s tick boxes (was 7); a double tap opens ONE Job Card', async ({ page }) => {
  await as(page, P4_ADMIN);
  const taps = new Taps();
  const form = await readyWalkIn(page);
  await noSidewaysScroll(page);
  await fillCustomer(form, { name: C.name, phone: C.phone });
  await form.locator('input[name="make"]').fill('Toyota');
  await form.locator('input[name="model"]').fill('Camry');
  const plate = form.getByRole('group', { name: /Plate number/ }).locator('input[type="text"]').first();
  await plate.click();
  await page.keyboard.type(C.plate);
  await form.locator('input[name="complaints"]').first().fill('Brakes squeal');
  const ticks = await tickRequired(form, taps);
  // A fast double tap: the button greys out on the first ("Checking in…"), and the server answers a repeat once.
  const button = form.getByRole('button', { name: 'Check in and open the Job Card' });
  await timed('check in (walk-in)', 4000, () => button.dblclick(), async () => {
    await page.waitForURL(/\/workshop\/job-cards\/[^/?]+\?status=job_card_created/, { timeout: 60_000 });
    await expect(page.locator('main h1').filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
  });
  taps.n += 1; taps.log.push('check in (double tapped)');
  C.jobId = /\/workshop\/job-cards\/([^/?#]+)/.exec(page.url())![1]!;
  const c = await db().customer.findFirstOrThrow({ where: { fullName: C.name }, select: { id: true, vehicles: { select: { id: true } } } });
  C.customerId = c.id;
  C.vehicleId = c.vehicles[0]!.id;
  expect(await db().customer.count({ where: { fullName: C.name } }), 'one customer').toBe(1);
  expect(await db().jobCard.count({ where: { customerId: C.customerId } }), 'one Job Card from the double tap').toBe(1);
  const ticksLater = await jobOrder(page, taps);
  expect(taps.n, taps.said).toBe(4 + ticks + ticksLater);
});

test('writing and sending an estimate: 2 taps (was 3: save, approve, send); a double tap sends it once', async ({ page }) => {
  await as(page, P4_ADMIN);
  await page.goto(`/workshop/job-cards/${C.jobId}`);
  const taps = new Taps();
  const editor = page.getByTestId('estimate-editor').filter({ visible: true });
  await expect(editor).toBeVisible({ timeout: 60_000 });
  await editor.getByLabel('Line 1 description').fill('Front brake pads (set)');
  await editor.getByLabel('Line 1 quantity').fill('1');
  await editor.getByLabel('Line 1 unit price').fill('45000');
  await expect(editor.getByRole('button', { name: 'Save estimate' })).toBeEnabled();
  await timed('save estimate', 2000, () => taps.tap(editor.getByRole('button', { name: 'Save estimate' }), 'save the estimate'), () => expect(editor.getByRole('button', { name: 'Saved', exact: true })).toBeVisible({ timeout: 45_000 }));
  const send = page.getByTestId('approve-and-send').filter({ visible: true });
  await expect(send).toBeEnabled();
  await timed('approve and send', 2000, () => send.dblclick(), () => expect(page.getByTestId('estimate-approved-sent')).toBeVisible({ timeout: 60_000 }));
  taps.n += 1; taps.log.push('approve and send (double tapped)');
  await page.waitForURL(/status=estimate-approved-sent/, { timeout: 60_000 });
  expect(new URL(page.url()).searchParams.get('error'), 'no error from the second tap').toBeNull();
  await expect(page.getByTestId('estimate-approved-sent')).toBeVisible();
  const est = await db().estimate.findUniqueOrThrow({ where: { jobCardId: C.jobId }, select: { status: true, customerNotifiedAt: true } });
  expect(est.status).toBe('MANAGER_APPROVED');
  expect(est.customerNotifiedAt).not.toBeNull();
  expect(await db().auditLog.count({ where: { entityId: C.jobId, action: { contains: 'notif' } } }), 'told once').toBeLessThanOrEqual(1);
  expect(taps.n, taps.said).toBe(2);
});

test('recording a payment: bank transfer is chosen already, the reference is optional, 3 taps (cash 4, was 5); a double tap records ONE payment', async ({ page }) => {
  await as(page, P4_ADMIN);
  await page.goto(`/workshop/job-cards/${C.jobId}`);
  const pay = page.locator('form').filter({ visible: true }).filter({ has: page.getByRole('button', { name: 'Record payment' }) });
  await expect(pay.getByRole('button', { name: 'Record payment' })).toBeEnabled({ timeout: 60_000 });
  await noSidewaysScroll(page);
  // Bank transfer first and chosen; Cash is the other pill.
  const methods = pay.getByTestId('payment-method');
  await expect(methods.locator('label').first()).toHaveText('Bank transfer');
  await expect(methods.locator('input[value="BANK_TRANSFER"]')).toBeChecked();
  await expect(methods.locator('input[value="CASH"]')).not.toBeChecked();
  await expect(pay.getByPlaceholder('Transfer reference or note (optional)')).toBeVisible();
  const taps = new Taps();
  const amount = pay.locator('select').first();
  const values = await amount.locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  // Paid in full, so the vehicle may go (an individual pays everything before release).
  await taps.choose(amount, values.includes('FULL') ? 'FULL' : values.find((v) => v && v !== 'OTHER')!, 'the amount');
  await pay.getByPlaceholder('Transfer reference or note (optional)').fill(`TRF-${TAG}`);
  // Double tapped on purpose (one payment must come of it): the page runs the two taps one after the other, the
  // second refused, and the result shows after both. A single tap shows in about 0.4 s; the ceiling allows two.
  await timed('record payment (double tap)', 3000, () => pay.getByRole('button', { name: 'Record payment' }).dblclick(), () => expect(page.getByText('Paid in full — nothing further to record.').filter({ visible: true }).first()).toBeVisible({ timeout: 45_000 }));
  taps.n += 1; taps.log.push('record payment (double tapped)');
  await expect.poll(() => db().payment.count({ where: { jobCardId: C.jobId } }), { timeout: 45_000 }).toBe(1);
  await page.waitForTimeout(1500);
  expect(await db().payment.count({ where: { jobCardId: C.jobId } }), 'one payment from the double tap').toBe(1);
  const p = await db().payment.findFirstOrThrow({ where: { jobCardId: C.jobId }, select: { method: true, notes: true } });
  expect(p.method).toBe('BANK_TRANSFER');
  expect(p.notes).toContain(`TRF-${TAG}`);
  expect(taps.n, taps.said).toBe(3);
});

test('releasing a vehicle: the MD only, 2 taps (the collector’s name is filled in already); a double tap releases once', async ({ page }) => {
  // The job moves on (not counted): the customer's yes, work done, QC by the MD, ready for collection.
  await as(page, P4_ADMIN);
  await page.goto(`/workshop/job-cards/${C.jobId}`);
  const status = (await db().jobCard.findUniqueOrThrow({ where: { id: C.jobId }, select: { status: true } })).status;
  if (status === 'AWAITING_CUSTOMER_APPROVAL') {
    await page.getByRole('link', { name: 'Move to another step, or skip one' }).filter({ visible: true }).click();
    await page.waitForURL(/editStatus=true/);
    const move = statusPanel(page).locator('form').filter({ has: page.getByLabel('New status') });
    await move.getByLabel('New status').selectOption('IN_PROGRESS');
    await move.getByLabel('Reason, if this skips a step').fill('Customer said yes on the phone');
    await move.getByRole('button', { name: 'Update status' }).click();
    await expectStatus(page, 'In Progress');
  }
  await page.goto(`/workshop/job-cards/${C.jobId}`);
  await page.getByTestId('flow-send-to-qc').filter({ visible: true }).getByRole('button', { name: 'Work done: send to QC' }).click();
  await waitOutcome(page, /status=flow-qc-sent/);
  await as(page, P4_MD);
  await passQc(page, C.jobId);
  await as(page, P4_ADMIN);
  await page.goto(`/workshop/job-cards/${C.jobId}`);
  await page.getByTestId('flow-ready').filter({ visible: true }).getByRole('button', { name: 'QC passed: ready for collection' }).click();
  await waitOutcome(page, /status=flow-ready/);
  // The Administrator has no release: not on the page, and the address answers no.
  await expect(page.getByTestId('status-release-link')).toHaveCount(0);
  await expect(page.getByTestId('flow-release')).toHaveCount(0);
  await page.goto(`/workshop/job-cards/${C.jobId}/release`);
  await expect(page.getByRole('heading', { name: "You don't have access to this page" })).toBeVisible();

  await as(page, P4_MD);
  await page.goto(`/workshop/job-cards/${C.jobId}`);
  const taps = new Taps();
  // One tap; a tap made while the page is still starting up can be lost, so it is made again until the page opens.
  const openRelease = page.getByTestId('flow-release').or(page.getByTestId('status-release-link')).filter({ visible: true }).first();
  await expect(async () => {
    await openRelease.click({ timeout: 5_000 });
    await page.waitForURL(/\/release$/, { timeout: 8_000 });
  }).toPass({ timeout: 45_000 });
  taps.n += 1; taps.log.push('open the release');
  const release = page.getByTestId('release-form').filter({ visible: true });
  await expect(release.getByLabel('Name of the person collecting the vehicle')).not.toHaveValue('');
  await expect(release.getByRole('button', { name: 'Release the vehicle' })).toBeEnabled();
  await timed('release', 4000, () => release.getByRole('button', { name: 'Release the vehicle' }).dblclick(), () => waitOutcome(page, /status=released/));
  taps.n += 1; taps.log.push('release (double tapped)');
  expect(await db().jobCardRelease.count({ where: { jobCardId: C.jobId } }), 'one release').toBe(1);
  expect(taps.n, taps.said).toBe(2);
});

test('checking a car in, a returning customer: found by phone, their vehicle chosen already, 5 taps and the tick boxes (was 8)', async ({ page }) => {
  await as(page, P4_ADMIN);
  const taps = new Taps();
  const form = await readyWalkIn(page);
  await form.getByTestId('walk-in-lookup-phone').fill(C.phone);
  const results = form.getByTestId('walk-in-lookup-results');
  await expect(results).toContainText(C.name);
  await taps.tap(results.getByTestId('walk-in-use-customer').first(), 'use this customer');
  await expect(form.getByTestId('walk-in-pick-vehicle')).toBeChecked();
  await form.locator('input[name="complaints"]').first().fill('Service due');
  const ticks = await tickRequired(form, taps);
  await taps.tap(form.getByRole('button', { name: 'Check in and open the Job Card' }), 'check in');
  await page.waitForURL(/\/workshop\/job-cards\/[^/?]+\?status=job_card_created/, { timeout: 60_000 });
  expect(await db().customerVehicle.count({ where: { customerId: C.customerId } }), 'no second vehicle').toBe(1);
  const ticksLater = await jobOrder(page, taps);
  expect(taps.n, taps.said).toBe(5 + ticks + ticksLater);
});

test('the main lists page at 25 or 50, with a search, and the page and the search stay in the address', async ({ page }) => {
  // Thirty vehicles of one customer, found by a word in their make.
  const make = `Pager${TAG.replace(/[^A-Za-z0-9]/g, '')}`;
  const owner = await db().customer.findUniqueOrThrow({ where: { id: C.customerId }, select: { id: true } });
  const me = await db().user.findUniqueOrThrow({ where: { email: P4_ADMIN.email }, select: { id: true } });
  await db().customerVehicle.createMany({ data: Array.from({ length: 30 }, (_, i) => ({ customerId: owner.id, make, model: `M${i}`, vehicleType: 'PASSENGER' as const, plateNumber: `PG${digits.slice(-3)}${String(i).padStart(2, '0')}X`.slice(0, 10), createdById: me.id })) });
  await as(page, P4_ADMIN);
  await page.goto(`/workshop/vehicles?q=${make}`);
  const pager = page.getByTestId('vehicles-pager').filter({ visible: true });
  await expect(pager.getByTestId('vehicles-pager-range')).toContainText('1–25 of 30');
  await noSidewaysScroll(page);
  await pager.getByTestId('vehicles-pager-next').click();
  await page.waitForURL((u) => u.searchParams.get('page') === '2' && u.searchParams.get('q') === make);
  await expect(page.getByTestId('vehicles-pager-range').filter({ visible: true })).toContainText('26–30 of 30');
  // 50 a page: everything on one, the search kept.
  await page.getByTestId('vehicles-pager').filter({ visible: true }).getByRole('link', { name: '50 per page' }).click();
  await page.waitForURL((u) => u.searchParams.get('size') === '50' && u.searchParams.get('q') === make && !u.searchParams.has('page'));
  await expect(page.getByTestId('vehicles-pager-range').filter({ visible: true })).toContainText('1–30 of 30');

  // Job Cards and Staff records have the same pager; every list keeps its search in the address.
  for (const [url, id, q] of [['/workshop/job-cards', 'job-cards-pager', C.plate.slice(0, 6)], ['/workshop/staff', 'staff-pager', STAFF_ID]] as const) {
    await page.goto(`${url}?q=${encodeURIComponent(q)}`);
    await expect(page.getByTestId(id).filter({ visible: true })).toBeVisible({ timeout: 30_000 });
    expect(new URL(page.url()).searchParams.get('q')).toBe(q);
    await noSidewaysScroll(page);
  }
  // Customers (25 a page): found by name, the search in the address.
  await page.goto(`/crm?q=${encodeURIComponent(C.name)}`);
  await expect(page.getByText(C.name).filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 });
  expect(new URL(page.url()).searchParams.get('q')).toBe(C.name);
  await noSidewaysScroll(page);
  // Staff records find a person by their staff ID.
  await page.goto(`/workshop/staff?q=${STAFF_ID}`);
  await expect(page.getByTestId('staff-record-id').filter({ visible: true })).toContainText(STAFF_ID);
  await expect(page.getByText(P4_TECH.name).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(JOB_TITLE).filter({ visible: true }).first()).toBeVisible();
  // The MD's Users list pages too.
  await as(page, P4_MD);
  await page.goto('/users');
  await expect(page.getByTestId('users-pager').filter({ visible: true })).toBeVisible();
  await noSidewaysScroll(page);
});

test('the staff pickers show the job title and the staff ID', async ({ page }) => {
  await as(page, P4_ADMIN);
  const form = await readyWalkIn(page);
  const pick = form.locator('#walkin-technician');
  await expect(pick).toHaveCount(1);
  const label = (await pick.locator('option').allTextContents()).find((t) => t.startsWith(P4_TECH.name));
  expect(label, 'the technician is offered').toBeTruthy();
  expect(label).toContain(JOB_TITLE);
  expect(label).toContain(STAFF_ID);
});

/** A job of the technician's own with a car that has a VIN: one of theirs, or another job lent to them for the check. */
async function ownJob(techId: string, organisationId: string): Promise<{ vin: string; restore: () => Promise<void> } | null> {
  const vinLike = (v: string | null | undefined) => Boolean(v && /^(?=.*\d)[A-Z0-9]{6,25}$/.test(v.toUpperCase().replace(/[^A-Z0-9]/g, '')));
  const mine = await db().jobCard.findMany({ where: { assignedTechnicianId: techId, vehicle: { chassisNumber: { not: null }, isPrivate: false } }, select: { vehicle: { select: { chassisNumber: true } } }, take: 20 });
  const own = mine.find((j) => vinLike(j.vehicle.chassisNumber));
  if (own) return { vin: own.vehicle.chassisNumber!, restore: async () => undefined };
  const lent = (await db().jobCard.findMany({ where: { branch: { businessUnit: { organisationId } }, status: { notIn: ['CANCELLED'] }, vehicle: { chassisNumber: { not: null }, isPrivate: false, customer: { isPrivate: false } } }, select: { id: true, assignedTechnicianId: true, vehicle: { select: { chassisNumber: true } } }, take: 50 })).find((j) => vinLike(j.vehicle.chassisNumber));
  if (!lent) return null;
  await db().jobCard.update({ where: { id: lent.id }, data: { assignedTechnicianId: techId } });
  return { vin: lent.vehicle.chassisNumber!, restore: async () => { await db().jobCard.update({ where: { id: lent.id }, data: { assignedTechnicianId: lent.assignedTechnicianId } }); } };
}

test('several roles on one person: what the roles allow together; the Front Desk still gives no login wider than Technician', async ({ page }) => {
  // The technician also does Accounts: their own jobs and the refunds, and still no customer list.
  const tech = await db().user.findUniqueOrThrow({ where: { email: P4_TECH.email }, select: { id: true, organisationId: true } });
  const accounts = await db().role.findFirstOrThrow({ where: { organisationId: tech.organisationId!, slug: 'finance-officer' }, select: { id: true } });
  await db().userRole.upsert({ where: { userId_roleId: { userId: tech.id, roleId: accounts.id } }, update: {}, create: { userId: tech.id, roleId: accounts.id } });
  try {
    await signIn(page, P4_TECH.email, E2E_PASSWORD);
    await page.goto('/workshop/job-cards');
    await expect(page.locator('main h1').filter({ visible: true }).first()).toBeVisible();
    await expect(page).not.toHaveURL(/access-denied/);
    await page.goto('/workshop/refunds');
    await expect(page.getByRole('heading', { name: "You don't have access to this page" })).toHaveCount(0);
    await expect(page.locator('main h1').filter({ visible: true }).first()).toBeVisible();
    await page.goto('/workshop/customers');
    await expect(page.getByRole('heading', { name: "You don't have access to this page" })).toBeVisible();
    await page.goto('/workshop/job-cards/x/release');
    await expect(page.getByRole('heading', { name: "You don't have access to this page" }).or(page.getByText(/not found/i)).first()).toBeVisible();
    // Roles add up for vehicles too (round 2): the page of a car on one of THEIR jobs opens, as it does for a
    // technician alone; a car on someone else's job does not (Accounts alone opens no vehicle page).
    const theirs = await ownJob(tech.id, tech.organisationId!);
    if (theirs) {
      await page.goto(`/vehicles/${encodeURIComponent(theirs.vin)}`);
      await expect(page.getByRole('heading', { name: "You don't have access to this page" })).toHaveCount(0);
      await expect(page.locator('main h1').filter({ visible: true }).first()).toContainText(theirs.vin);
      const other = await db().jobCard.findFirst({ where: { branch: { businessUnit: { organisationId: tech.organisationId! } }, vehicle: { chassisNumber: { not: null }, isPrivate: false, jobCards: { none: { OR: [{ assignedTechnicianId: tech.id }, { supervisorId: tech.id }, { createdById: tech.id }] } }, vehicleServices: { none: { OR: [{ assignedTechnicianId: tech.id }, { createdById: tech.id }] } } } }, select: { vehicle: { select: { chassisNumber: true } } } });
      if (other?.vehicle.chassisNumber) {
        await page.goto(`/vehicles/${encodeURIComponent(other.vehicle.chassisNumber)}`);
        await expect(page.getByRole('heading', { name: "You don't have access to this page" }).or(page.getByText(/not found|could not be found/i)).first()).toBeVisible();
      }
      await theirs.restore();
    }
  } finally {
    await db().userRole.deleteMany({ where: { userId: tech.id, roleId: accounts.id } });
  }

  // The Front Desk gives no role wider than Technician, as the main role or under "Also does", with or without a
  // login (round 2): the form offers Technician alone, and the server refuses a forged wider role.
  await as(page, P4_ADMIN);
  await page.goto('/workshop/staff');
  const add = page.getByTestId('add-staff-record').filter({ visible: true });
  await expect(add.getByRole('button', { name: 'Add the staff record' })).toBeEnabled({ timeout: 30_000 });
  const offered = (await add.getByTestId('staff-record-role').locator('option').allInnerTexts()).map((t) => t.trim()).filter((t) => t && !/^Choose|^No role/.test(t));
  expect(offered, 'the Front Desk is offered Technician alone').toEqual(['Technician']);
  await expect(add.getByTestId('staff-record-also')).toHaveCount(0);
  const name = `Twohats Staff ${TAG}`;
  // Each forged role on a freshly loaded form, so one refusal's message is never read as the next one's.
  const forge = async (slug: string) => {
    const role = await db().role.findFirstOrThrow({ where: { organisationId: tech.organisationId!, slug }, select: { id: true, name: true } });
    await page.goto('/workshop/staff');
    await expect(add.getByRole('button', { name: 'Add the staff record' })).toBeEnabled({ timeout: 30_000 });
    await expect(add.getByRole('alert')).toHaveCount(0);
    await add.getByLabel('Full name').fill(name);
    await add.getByTestId('staff-record-role').selectOption({ label: 'Technician' });
    await add.evaluate((f, id) => { (f.querySelectorAll('input[data-forged]')).forEach((x) => x.remove()); const i = document.createElement('input'); i.type = 'hidden'; i.name = 'roleIds'; i.value = id; i.dataset.forged = '1'; (f.querySelector('form') ?? f).appendChild(i); }, role.id);
    await add.getByRole('button', { name: 'Add the staff record' }).click();
    return role.name;
  };
  // The MD's own role, and roles wider than Technician (a manager, finance), without a login: each refused, nothing saved.
  await forge('owner');
  await expect(add.getByRole('alert')).toContainText('Only the MD gives the Owner / MD role');
  for (const slug of ['workshop-manager', 'finance-officer', 'executive']) {
    if (!(await db().role.count({ where: { organisationId: tech.organisationId!, slug } }))) continue;
    const label = await forge(slug);
    // Refused: wider than Technician (or, for a role this organisation has not switched on, not in the list at all).
    await expect(add.getByRole('alert')).toContainText(new RegExp(`Only the MD gives the ${label} role|${label} is switched off|Choose a role from the list`));
  }
  expect(await db().user.count({ where: { fullName: name } }), 'nothing saved').toBe(0);

  // The MD (who manages people) is offered the other roles under "Also does".
  await as(page, P4_MD);
  await page.goto('/workshop/staff');
  const mdAdd = page.getByTestId('add-staff-record').filter({ visible: true });
  await expect(mdAdd.getByTestId('staff-record-also')).toBeVisible({ timeout: 30_000 });
  const mdOffered = (await mdAdd.getByTestId('staff-record-role').locator('option').allInnerTexts()).map((t) => t.trim()).filter((t) => t && !/^Choose|^No role/.test(t));
  expect(mdOffered.length, `the MD is offered more than Technician (${mdOffered.join(', ')})`).toBeGreaterThan(1);
});
