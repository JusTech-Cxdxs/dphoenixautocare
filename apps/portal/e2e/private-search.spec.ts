import { test, expect, type Page } from '@playwright/test';
import { P2_ADMIN, P2_MD } from './people';
import { as, uniq } from './helpers';
import { db } from './db';
import { fillCustomer } from './customer-form';

/**
 * Phase 4, round 2: a search never confirms that someone is a private customer. For anyone who may not find
 * private customers (everyone but the MD; here the Administrator, who may see them on the record), a private
 * customer's real name, phone and plate match nothing in the Job Cards, Vehicles, Customers and Vehicle Service
 * lists. The record is still found by its own numbers: the Job Card number, the P-number, the workshop number.
 * The MD finds them by name.
 */
test.describe.configure({ mode: 'serial' });

const TAG = uniq();
const digits = String(Date.now()).slice(-6);
const P = { name: `Hiddensearch Vip ${TAG}`, phone: `0806${digits}1`, plate: `PRV${digits.slice(-3)}KJ`, vin: `PRVVIN${digits}${TAG.replace(/[^A-Z0-9]/gi, '').toUpperCase()}`.slice(0, 17), jobNumber: '', jobId: '', privateRef: '', workshopNumber: '' };
const F = { name: `Hiddenfleet Haulage ${TAG}`, phone: `0807${digits}2`, plate: `PFL${digits.slice(-3)}KJ` };
const people = [P2_MD.email, P2_ADMIN.email];

/** A walk-in checked in by the Administrator: the form once it holds still, filled, sent; returns the new Job Card id. */
async function walkIn(page: Page, c: { kind?: 'individual' | 'fleet'; name: string; phone: string; plate: string }) {
  await page.goto('/workshop/walk-in');
  const form = page.getByTestId('walk-in-form');
  await expect(async () => {
    await expect(form).toHaveCount(1);
    await page.waitForTimeout(700);
    await expect(form).toHaveCount(1);
    await expect(form).toBeVisible();
  }).toPass({ timeout: 30_000 });
  await fillCustomer(form, { kind: c.kind, name: c.name, phone: c.phone, isPrivate: true });
  await form.locator('input[name="make"]').fill('Lexus');
  await form.locator('input[name="model"]').fill('LX570');
  const plate = form.getByRole('group', { name: /Plate number/ }).locator('input[type="text"]').first();
  await plate.click();
  await page.keyboard.type(c.plate);
  await form.locator('input[name="complaints"]').first().fill('Air conditioning');
  for (const box of await form.locator('[data-testid="check-in-ticks"] input[type="checkbox"]').all()) if (!(await box.isChecked()) && (await box.isEnabled())) await box.check();
  await form.getByRole('button', { name: 'Check in and open the Job Card' }).click();
  await page.waitForURL(/\/workshop\/job-cards\/[^/?]+\?status=job_card_created/, { timeout: 60_000 });
  return new URL(page.url()).pathname.split('/').pop()!;
}

test.beforeAll(async () => {
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: true } });
});
test.afterAll(async () => {
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: false } });
});

/** A list page, searched; once it has finished loading. */
async function search(page: Page, path: string, q: string) {
  await page.goto(`${path}?q=${encodeURIComponent(q)}`);
  await expect(page.locator('main h1').filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 });
  await page.waitForLoadState('networkidle').catch(() => undefined);
}
const main = (page: Page) => page.locator('main').filter({ visible: true }).first();

test('the Administrator checks in a private client with a plate', async ({ page }) => {
  await as(page, P2_ADMIN);
  const id = await walkIn(page, P);
  const job = await db().jobCard.findUniqueOrThrow({ where: { id }, select: { jobNumber: true, customer: { select: { isPrivate: true, privateNumber: true } }, vehicle: { select: { workshopNumber: true, plateNumber: true } } } });
  expect(job.customer.isPrivate).toBe(true);
  expect(job.vehicle.plateNumber).toBeTruthy();
  P.jobNumber = job.jobNumber;
  P.jobId = id;
  P.privateRef = `P-${String(job.customer.privateNumber).padStart(4, '0')}`;
  P.workshopNumber = job.vehicle.workshopNumber!;
});

test('for the Administrator, the real name, phone and plate match nothing; the record\'s own numbers find it', async ({ page }) => {
  test.skip(!P.jobNumber, 'needs the check-in above');
  await as(page, P2_ADMIN);
  // Found by its own numbers (and this proves each list had loaded).
  await search(page, '/workshop/job-cards', P.jobNumber);
  await expect(main(page)).toContainText(P.jobNumber);
  await search(page, '/workshop/job-cards', P.privateRef);
  await expect(main(page), 'the P-number finds the job').toContainText(P.jobNumber);
  await search(page, '/workshop/vehicles', P.workshopNumber);
  await expect(main(page), 'the workshop number finds the vehicle').toContainText(P.workshopNumber);
  // Never by the private client's own details.
  for (const q of [P.name, P.phone, P.plate, 'Hiddensearch']) {
    await search(page, '/workshop/job-cards', q);
    await expect(main(page), `Job Cards, "${q}"`).not.toContainText(P.jobNumber);
    await search(page, '/workshop/vehicles', q);
    await expect(main(page), `Vehicles, "${q}"`).not.toContainText(P.workshopNumber);
    await search(page, '/crm', q);
    await expect(main(page), `Customers, "${q}"`).not.toContainText(P.name);
    await expect(main(page), `Customers, "${q}"`).not.toContainText(P.privateRef);
    await search(page, '/workshop/vehicle-service', q);
    await expect(main(page), `Vehicle Service, "${q}"`).not.toContainText(P.workshopNumber);
  }
});

test('the MD finds the private client by name and by plate', async ({ page }) => {
  test.skip(!P.jobNumber, 'needs the check-in above');
  await as(page, P2_MD);
  await search(page, '/workshop/job-cards', P.name);
  await expect(main(page)).toContainText(P.jobNumber);
  await search(page, '/workshop/job-cards', P.plate);
  await expect(main(page)).toContainText(P.jobNumber);
  await search(page, '/crm', P.name);
  await expect(main(page)).toContainText(P.name);
});

/**
 * Round 3: the Service Tracker searched in code on the name and plate it showed, and the Administrator (who sees a
 * private client's real name, but may not find them) found them by it. The car is made a finished service seven
 * months ago (straight in the database: the search is what is tested here), so it is on the tracker.
 */
test('the Service Tracker: for the Administrator and the Front Desk, the name, phone, plate and VIN find nothing; the Job Card number does', async ({ page }) => {
  test.skip(!P.jobId, 'needs the check-in above');
  const left = new Date(Date.now() - 210 * 24 * 60 * 60 * 1000);
  const job = await db().jobCard.update({ where: { id: P.jobId }, data: { isService: true, status: 'CHECKED_OUT', checkedOutAt: left, mileageAtCheckIn: 40_000 }, select: { vehicleId: true } });
  await db().customerVehicle.update({ where: { id: job.vehicleId }, data: { chassisNumber: P.vin, mileage: 40_000 } });
  for (const who of [P2_ADMIN, 'receptionist'] as const) {
    await as(page, who);
    await search(page, '/workshop/service-tracker', P.jobNumber);
    await expect(main(page), `${typeof who === 'string' ? who : 'Administrator'}: the Job Card number finds it`).toContainText(P.jobNumber);
    await search(page, '/workshop/service-tracker', P.privateRef);
    await expect(main(page), 'the P-number finds it').toContainText(P.jobNumber);
    for (const q of [P.name, 'Hiddensearch', P.phone, P.plate, P.vin]) {
      await search(page, '/workshop/service-tracker', q);
      await expect(main(page), `Service Tracker, "${q}"`).not.toContainText(P.jobNumber);
    }
  }
  // The MD finds them by name and by plate (the control).
  await as(page, P2_MD);
  for (const q of [P.name, P.plate, P.vin]) {
    await search(page, '/workshop/service-tracker', q);
    await expect(main(page), `MD, "${q}"`).toContainText(P.jobNumber);
  }
});

test('Fleet: a private fleet company is not found by its name, phone or plate by the Administrator; the MD finds it', async ({ page }) => {
  await as(page, P2_ADMIN);
  const id = await walkIn(page, { kind: 'fleet', ...F });
  const job = await db().jobCard.findUniqueOrThrow({ where: { id }, select: { customer: { select: { isPrivate: true, customerType: true } } } });
  expect(job.customer).toEqual({ isPrivate: true, customerType: 'ORGANIZATION' });
  for (const q of [F.name, 'Hiddenfleet', F.phone, F.plate]) {
    await search(page, '/fleet', q);
    await expect(main(page), `Fleet, "${q}"`).not.toContainText(F.name);
    await expect(main(page), `Fleet, "${q}"`).not.toContainText(F.plate);
  }
  await as(page, P2_MD);
  for (const q of [F.name, F.plate]) {
    await search(page, '/fleet', q);
    await expect(main(page), `MD, Fleet, "${q}"`).toContainText(F.name);
  }
});
