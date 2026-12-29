import { test, expect, type Page, type Request } from '@playwright/test';
import { CUSTOMER, PORTAL_CUSTOMER, SOLO_DESK, SOLO_OWNER, ORGANISATION_SLUG } from './people';
import { as, open, waitOutcome } from './helpers';
import { db, freshVehicle } from './db';
import { jcForm, recordPayment } from './workflows';
import { customerSignedIn, portal, websiteUp } from './customer';

/**
 * Flexible but documented (the owner's list, Phase 5): warn, do not block; record who, when and why.
 *  - Rows 17 and 18: a payment from check-in is an advance held for that job (never used elsewhere, refused on the
 *    server); more than the balance is one tap and kept as the customer's credit, used on another of their jobs.
 *  - Row 28: the MD cancels alone, and the history says so.
 *  - Rows 16 and 27: with the quality check not passed only the MD releases, with a reason; "Owner collected" is one
 *    tap; the MD gives and takes back the right to release.
 *  - Extra A: a sold car moves to its new owner; the seller still sees it as they knew it in the Client Portal.
 *  - The MD's page of skipped steps; anyone else gets "You don't have access to this page".
 */
test.describe.configure({ mode: 'serial' });

const REFUSED = "You don't have access to this page";
const S = { branchId: '', deskId: '', ownerId: '', customerId: '', depositWas: true };
const people = [SOLO_DESK.email, SOLO_OWNER.email];
const LINES = [{ description: 'Brake pads, front', amount: 12000 }, { description: 'Fitting labour', amount: 5500 }]; // ₦17,500

test.beforeAll(async () => {
  const prisma = db();
  await prisma.user.updateMany({ where: { email: { in: people } }, data: { isActive: true } });
  const desk = await prisma.user.findUniqueOrThrow({ where: { email: SOLO_DESK.email }, select: { id: true, branchId: true } });
  S.deskId = desk.id;
  S.ownerId = (await prisma.user.findUniqueOrThrow({ where: { email: SOLO_OWNER.email }, select: { id: true } })).id;
  S.branchId = desk.branchId ?? (await prisma.branch.findFirstOrThrow({ where: { businessUnit: { organisation: { slug: ORGANISATION_SLUG } }, type: 'WORKSHOP' }, orderBy: { createdAt: 'asc' }, select: { id: true } })).id;
  S.customerId = (await prisma.customer.findUniqueOrThrow({ where: { email: CUSTOMER.email }, select: { id: true } })).id;
  const org = await prisma.organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { depositRequired: true } });
  S.depositWas = org.depositRequired;
  await prisma.organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { depositRequired: false } });
});
test.afterAll(async () => {
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { depositRequired: S.depositWas } });
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: false } });
});

type Job = { id: string; url: string; number: string };

/** A job of the customer: checked in with no estimate yet, or on an estimate the customer approved. */
async function job(tag: string, o: { approved?: boolean; status?: 'CHECKED_IN' | 'IN_PROGRESS' | 'READY_FOR_COLLECTION'; customerId?: string; vehicleId?: string } = {}): Promise<Job> {
  const prisma = db();
  const vehicleId = o.vehicleId ?? (await freshVehicle(tag, { customerEmail: CUSTOMER.email })).id;
  const number = `JC-E2E-FX-${tag}-${Date.now().toString(36).toUpperCase()}`;
  const now = new Date();
  const jc = await prisma.jobCard.create({
    data: {
      branchId: S.branchId, customerId: o.customerId ?? S.customerId, vehicleId, createdById: S.deskId, jobNumber: number,
      status: o.status ?? (o.approved ? 'IN_PROGRESS' : 'CHECKED_IN'), mileageAtCheckIn: 64000, ...(o.approved ? { workStartedAt: now } : {}),
      complaints: { create: [{ sequenceNumber: 1, description: 'Brakes squeal' }] },
      ...(o.approved ? {
        estimate: {
          create: {
            createdById: S.deskId, status: 'MANAGER_APPROVED', managerApprovedAt: now, managerApprovedById: S.ownerId, vatRate: 0,
            customerNotifiedAt: now, customerApprovedAt: now, customerApprovedVia: 'IN_PERSON', customerApprovedTotal: 17500, customerApprovedByStaffId: S.deskId,
            lineItems: { create: LINES.map((l) => ({ type: 'LABOUR' as const, description: l.description, quantity: 1, unitPrice: l.amount, amount: l.amount, enteredById: S.deskId })) },
          },
        },
      } : {}),
    },
    select: { id: true },
  });
  return { id: jc.id, url: `/workshop/job-cards/${jc.id}`, number };
}

/** Type an amount in the payment form and press Record payment (no wait: a warning may come back). */
async function pressPayment(page: Page, amount: number) {
  const form = jcForm(page, 'Record payment');
  await form.locator('select').first().selectOption('OTHER');
  await form.getByPlaceholder('Enter amount').fill(String(amount));
  await form.locator('input[name="method"][value="BANK_TRANSFER"]').check();
  await form.getByRole('button', { name: 'Record payment' }).click();
}

/** Row 27: the MD gives the Front Desk the right to release, and takes it back. */
async function giveRight(page: Page) {
  await open(page, '/workshop/release-right');
  const give = page.getByTestId('release-right-give');
  await give.locator('select[name="userId"]').evaluate((el, v) => { (el as HTMLSelectElement).value = v; }, S.deskId);
  await give.getByRole('button', { name: 'Give the right to release' }).click();
  await waitOutcome(page, /status=given/);
  await expect(page.getByTestId('release-right-holder').filter({ hasText: SOLO_DESK.name })).toBeVisible();
}
async function takeBackRight(page: Page) {
  await open(page, '/workshop/release-right');
  await page.getByTestId('release-right-holder').filter({ hasText: SOLO_DESK.name }).getByRole('button', { name: 'Take back' }).click();
  await waitOutcome(page, /status=taken-back/);
  await expect(page.getByTestId('release-right-holder').filter({ hasText: SOLO_DESK.name })).toHaveCount(0);
}

const paid = async (id: string, method?: 'CUSTOMER_CREDIT') => Number((await db().payment.aggregate({ where: { jobCardId: id, ...(method ? { method } : {}) }, _sum: { amount: true } }))._sum.amount ?? 0);
const J = { advance: null as Job | null, over: null as Job | null, other: null as Job | null };
let CREDIT_PRESS: Request | null = null;

test('row 17: a payment at check-in, with no estimate yet, is an advance held for that job, never credit', async ({ page }) => {
  J.advance = await job('ADV');
  await as(page, SOLO_DESK);
  await open(page, J.advance.url);
  await recordPayment(page, 5000);
  await expect(page.getByTestId('job-advance-held')).toContainText('Advance held for this job: ₦5,000.00');
  await expect(page.getByTestId('job-customer-credit')).toHaveCount(0);
  expect(await paid(J.advance.id)).toBe(5000);
  // Nothing started by itself.
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: J.advance.id }, select: { status: true } })).status).toBe('CHECKED_IN');
});

test('row 18: more than the balance is one tap naming the extra, and the extra is kept as the customer’s credit', async ({ page }) => {
  J.over = await job('OVR', { approved: true });
  await as(page, SOLO_DESK);
  await open(page, J.over.url);
  await pressPayment(page, 20000);
  const warning = page.getByTestId('one-tap-warning');
  await expect(warning).toBeVisible();
  await expect(warning).toContainText('₦2,500.00 more than the balance (₦17,500.00)');
  await expect(warning).toContainText('kept as the customer’s credit, never as sales');
  expect(await paid(J.over.id), 'nothing is recorded before the tap').toBe(0);
  await page.getByTestId('one-tap-continue').click();
  await expect(page.getByTestId('job-customer-credit')).toContainText('Customer’s credit: ₦2,500.00');
  expect(await paid(J.over.id)).toBe(20000);
  expect(await db().auditLog.count({ where: { action: 'step.skipped', entityId: J.over.id, metadata: { path: ['kind'], equals: 'overpayment' } } })).toBe(1);
});

test('row 18: the credit is used on another job of the same customer in one tap; the advance is never offered', async ({ page }) => {
  J.other = await job('USE', { approved: true });
  await as(page, SOLO_DESK);
  await open(page, J.other.url);
  const use = page.getByTestId('use-customer-credit');
  await expect(use, 'the credit only: the advance held for another job is not offered').toHaveCount(1);
  await expect(use).toContainText('Use ₦2,500.00 of it here');
  const [press] = await Promise.all([
    page.waitForRequest((q) => q.method() === 'POST' && Boolean(q.headers()['next-action']), { timeout: 60_000 }),
    use.click(),
  ]);
  CREDIT_PRESS = press;
  await expect(page.getByTestId('use-customer-credit')).toHaveCount(0);
  expect(await paid(J.other.id, 'CUSTOMER_CREDIT')).toBe(2500);
  const refund = await db().refund.findFirstOrThrow({ where: { jobCardId: J.over!.id, method: 'CUSTOMER_CREDIT' }, select: { amount: true, paidToName: true } });
  expect(Number(refund.amount)).toBe(2500);
  expect(refund.paidToName).toContain(J.other.number);
});

test('row 18: an advance sent by a forged request to be used elsewhere is refused on the server', async ({ page }) => {
  expect(CREDIT_PRESS, 'a press was captured in the test before').not.toBeNull();
  await as(page, SOLO_DESK);
  await open(page, J.other!.url);
  const field = (name: string, value: string, body: string) => body.replace(new RegExp(`(name="(?:_?\\d+_)?${name}"\r?\n\r?\n)[^\r\n]*`), `$1${value}`);
  const body = field('fromJobCardId', J.advance!.id, CREDIT_PRESS!.postDataBuffer()!.toString('latin1'));
  expect(body).toContain(J.advance!.id);
  const res = await page.request.post(J.other!.url, {
    headers: { 'next-action': CREDIT_PRESS!.headers()['next-action']!, 'content-type': CREDIT_PRESS!.headers()['content-type']!, accept: 'text/x-component', connection: 'close' },
    data: Buffer.from(body, 'latin1'), maxRedirects: 0, timeout: 60_000,
  });
  expect(res.status()).toBeLessThan(500);
  expect(await paid(J.other!.id, 'CUSTOMER_CREDIT'), 'nothing more is moved').toBe(2500);
  expect(await db().refund.count({ where: { jobCardId: J.advance!.id } }), 'the advance stays with its job').toBe(0);
});

test('row 28: the MD cancels a job alone, and its history says so; the Front Desk still asks a second person', async ({ page }) => {
  const j = await job('CNL');
  await as(page, SOLO_OWNER);
  await open(page, j.url);
  await expect(page.getByTestId('cancel-who-decides')).toContainText('As the MD you cancel it alone');
  await page.locator('#jc-cancel-reason').fill('The customer called to cancel');
  await page.getByRole('button', { name: 'Cancel the job' }).click();
  await expect.poll(async () => (await db().jobCard.findUniqueOrThrow({ where: { id: j.id }, select: { status: true } })).status, { timeout: 30_000 }).toBe('CANCELLED');
  // The history line is written once the cancellation is done.
  await expect.poll(() => db().auditLog.count({ where: { action: 'job_card.md_alone', entityId: j.id } }), { timeout: 30_000 }).toBe(1);
  await open(page, j.url);
  await expect(page.getByText('Done by the MD alone').filter({ visible: true }).first()).toBeVisible();
  const k = await job('CNL2');
  await as(page, SOLO_DESK);
  await open(page, k.url);
  await expect(page.getByRole('button', { name: 'Request cancellation' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel the job' })).toHaveCount(0);
});

test('rows 16 and 27: the quality check not passed, only the MD releases, with a reason; "Owner collected" is one tap', async ({ page }) => {
  const j = await job('QCR', { approved: true, status: 'READY_FOR_COLLECTION' });
  await db().jobCard.update({ where: { id: j.id }, data: { completedAt: new Date() } });
  // The check was started and never finished.
  await db().jobCardQualityCheck.upsert({ where: { jobCardId: j.id }, create: { jobCardId: j.id, checkedByName: SOLO_DESK.name }, update: { passedAt: null, submittedAt: null } });
  await as(page, SOLO_DESK);
  await open(page, j.url);
  await page.getByRole('button', { name: 'Issue invoice', exact: true }).click();
  await waitOutcome(page, /status=invoice-issued/);
  await recordPayment(page, 'FULL');
  // Releasing is the MD's: the Front Desk is refused the page.
  await open(page, `/workshop/job-cards/${j.id}/release`);
  await expect(page.getByText(REFUSED)).toBeVisible();
  // Row 27: given the right for the days the MD is away, the Front Desk releases an ordinary car only; this one waits.
  await as(page, SOLO_OWNER);
  await giveRight(page);
  await as(page, SOLO_DESK);
  await open(page, `/workshop/job-cards/${j.id}/release`);
  await expect(page.getByTestId('release-md-only')).toContainText('Only the MD can release this car');
  await expect(page.getByTestId('release-form')).toHaveCount(0);
  await as(page, SOLO_OWNER);
  await takeBackRight(page);
  await open(page, `/workshop/job-cards/${j.id}/release`);
  const override = page.getByTestId('release-qc-override');
  await expect(override).toContainText('Not checked');
  await override.locator('textarea').fill('The customer needs the car today; brakes booked for Monday');
  await page.getByTestId('release-owner-collected').click();
  await waitOutcome(page, /status=released/);
  await expect(page.locator('main')).toContainText('QC not passed. Not checked');
  await open(page, `/workshop/job-cards/${j.id}/release`);
  await expect(page.getByTestId('release-done')).toContainText('collected by the owner');
  await expect(page.getByTestId('release-record-qc')).toContainText('Released by the MD with the quality check not passed');
  expect(await db().auditLog.count({ where: { action: 'step.skipped', entityId: j.id, metadata: { path: ['kind'], equals: 'qc-release' } } })).toBe(1);
  // The print says what was not checked, never that it passed.
  await open(page, `/print/job-cards/${j.id}/release`);
  await expect(page.locator('body')).toContainText('Not checked');
  await expect(page.locator('body')).not.toContainText(/QC passed|Quality check passed/i);
});

test('row 27: the right to release is the MD’s page only; the Front Desk cannot open it', async ({ page }) => {
  await as(page, SOLO_DESK);
  await open(page, '/workshop/release-right');
  await expect(page.getByText(REFUSED)).toBeVisible();
});

test('extra A: a sold car moves to its new owner; the seller still sees it as they knew it, never its new plate', async ({ page, request }) => {
  test.skip(!(await websiteUp(request)), 'the website is not running');
  const prisma = db();
  const seller = await prisma.customer.findUniqueOrThrow({ where: { email: PORTAL_CUSTOMER.email }, select: { id: true, organisationId: true } });
  const stamp = Date.now().toString(36).toUpperCase().slice(-5);
  const buyerName = `Bola Buyer ${stamp}`;
  const buyer = await prisma.customer.create({ data: { organisationId: seller.organisationId, fullName: buyerName, customerType: 'INDIVIDUAL' }, select: { id: true } });
  const oldPlate = `OLD-${stamp}`;
  const newPlate = `NEW-${stamp}`;
  const car = await prisma.customerVehicle.create({ data: { customerId: seller.id, make: 'Honda', model: 'Accord', year: 2014, vehicleType: 'PASSENGER', plateNumber: oldPlate, mileage: 90000 }, select: { id: true } });
  const old = await job('OWN', { approved: true, status: 'IN_PROGRESS', customerId: seller.id, vehicleId: car.id });
  await prisma.jobCard.update({ where: { id: old.id }, data: { status: 'CHECKED_OUT', checkedOutAt: new Date() } });

  await as(page, SOLO_DESK);
  await open(page, `/workshop/vehicles/${car.id}/edit`);
  const panel = page.getByTestId('new-owner');
  await panel.locator('summary').click();
  await panel.getByRole('combobox').fill(buyerName);
  await page.getByRole('option', { name: new RegExp(buyerName) }).first().click();
  await panel.getByTestId('new-owner-save').click();
  await waitOutcome(page, /status=owner_changed/);
  await expect(page.getByTestId('owner-changed')).toBeVisible();
  expect((await prisma.customerVehicle.findUniqueOrThrow({ where: { id: car.id }, select: { customerId: true } })).customerId).toBe(buyer.id);
  expect((await prisma.jobCard.findUniqueOrThrow({ where: { id: old.id }, select: { customerId: true } })).customerId, 'the old job stays the seller’s').toBe(seller.id);
  // The new owner gives it a new plate.
  await prisma.customerVehicle.update({ where: { id: car.id }, data: { plateNumber: newPlate } });

  // The seller's old job, in the workshop and in their Client Portal: the plate they knew, never the new one.
  await open(page, old.url);
  await expect(page.locator('main')).toContainText(oldPlate);
  await expect(page.locator('main')).not.toContainText(newPlate);
  await customerSignedIn(page, PORTAL_CUSTOMER);
  await page.goto(portal(`/dashboard/services/jc/${old.id}`));
  await expect(page.locator('main')).toContainText(oldPlate);
  await expect(page.locator('main')).not.toContainText(newPlate);
  await page.goto(portal('/dashboard/services'));
  await expect(page.locator('main')).not.toContainText(newPlate);
});

test('the MD’s page of skipped steps lists what was gone past, by whom; anyone else is refused', async ({ page }) => {
  await as(page, SOLO_OWNER);
  await open(page, '/workshop');
  await expect(page.getByRole('link', { name: /Skipped steps/ }).filter({ visible: true })).toHaveCount(1);
  await open(page, '/workshop/skipped');
  const rows = page.getByTestId('skipped-steps').getByTestId('skipped-step');
  await expect(rows.filter({ hasText: 'Recorded more than the balance' }).filter({ hasText: J.over!.number }).first()).toContainText(SOLO_DESK.name);
  await expect(rows.filter({ hasText: 'Released the car with the quality check not passed' }).first()).toContainText(SOLO_OWNER.name);
  await expect(rows.filter({ hasText: 'Cancelled by the MD alone' }).first()).toBeVisible();
  await as(page, SOLO_DESK);
  await open(page, '/workshop');
  await expect(page.getByRole('link', { name: /Skipped steps/ }).filter({ visible: true })).toHaveCount(0);
  await open(page, '/workshop/skipped');
  await expect(page.getByText(REFUSED)).toBeVisible();
});
