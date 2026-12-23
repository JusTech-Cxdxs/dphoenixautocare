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
const P = { name: `Hiddensearch Vip ${TAG}`, phone: `0806${digits}1`, plate: `PRV${digits.slice(-3)}KJ`, jobNumber: '', privateRef: '', workshopNumber: '' };
const people = [P2_MD.email, P2_ADMIN.email];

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
  await page.goto('/workshop/walk-in');
  const form = page.getByTestId('walk-in-form');
  await expect(async () => {
    await expect(form).toHaveCount(1);
    await page.waitForTimeout(700);
    await expect(form).toHaveCount(1);
    await expect(form).toBeVisible();
  }).toPass({ timeout: 30_000 });
  await fillCustomer(form, { name: P.name, phone: P.phone, isPrivate: true });
  await form.locator('input[name="make"]').fill('Lexus');
  await form.locator('input[name="model"]').fill('LX570');
  const plate = form.getByRole('group', { name: /Plate number/ }).locator('input[type="text"]').first();
  await plate.click();
  await page.keyboard.type(P.plate);
  await form.locator('input[name="complaints"]').first().fill('Air conditioning');
  for (const box of await form.locator('[data-testid="check-in-ticks"] input[type="checkbox"]').all()) if (!(await box.isChecked()) && (await box.isEnabled())) await box.check();
  await form.getByRole('button', { name: 'Check in and open the Job Card' }).click();
  await page.waitForURL(/\/workshop\/job-cards\/[^/?]+\?status=job_card_created/, { timeout: 60_000 });
  const id = new URL(page.url()).pathname.split('/').pop()!;
  const job = await db().jobCard.findUniqueOrThrow({ where: { id }, select: { jobNumber: true, customer: { select: { isPrivate: true, privateNumber: true } }, vehicle: { select: { workshopNumber: true, plateNumber: true } } } });
  expect(job.customer.isPrivate).toBe(true);
  expect(job.vehicle.plateNumber).toBeTruthy();
  P.jobNumber = job.jobNumber;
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
