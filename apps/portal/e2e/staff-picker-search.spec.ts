import { test, expect, type Page } from '@playwright/test';
import { CUSTOMER, SOLO_DESK, ORGANISATION_SLUG } from './people';
import { as } from './helpers';
import { db, freshVehicle } from './db';
import { jcForm } from './workflows';

/**
 * Wherever a person is picked (technician, examined by, QC, supervisor,
 * collector…), a few letters of the name filter the staff list, on a phone
 * (a tap opens a sheet) and on a desktop (a click opens the search). The
 * name is always picked from the staff list: never typed freehand, never
 * scrolled for.
 */
test.describe.configure({ mode: 'serial' });

const TECH = { email: 'staff-e2e-solo-tech@no-login.invalid', name: 'Bayo Bench' };
const OTHER = { email: 'staff-e2e-picker-other@no-login.invalid', name: 'Kelechi Panelbeater' };
let techId = '';
let plate = '';

test.beforeAll(async () => {
  await db().user.updateMany({ where: { email: SOLO_DESK.email }, data: { isActive: true } });
  const org = await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true } });
  for (const p of [TECH, OTHER]) {
    const u = await db().user.upsert({
      where: { email: p.email },
      create: { email: p.email, fullName: p.name, organisationId: org.id, accountType: 'EMPLOYEE', hasLogin: false, emailVerified: false, isActive: true },
      update: { isActive: true },
      select: { id: true },
    });
    if (p === TECH) techId = u.id;
  }
  // The technician picker lists people by their Technician role only (a staff record's role is chosen, never typed):
  // the person to find holds that role, the other does not.
  const techRole = await db().role.findUniqueOrThrow({ where: { organisationId_slug: { organisationId: org.id, slug: 'technician' } }, select: { id: true } });
  await db().userRole.upsert({ where: { userId_roleId: { userId: techId, roleId: techRole.id } }, create: { userId: techId, roleId: techRole.id }, update: {} });
  plate = (await freshVehicle('PICK')).plate;
});
test.afterAll(async () => {
  await db().user.updateMany({ where: { email: SOLO_DESK.email }, data: { isActive: false } });
});

async function newJobForm(page: Page) {
  await page.goto('/workshop/job-cards');
  const form = jcForm(page, 'Open Job Card');
  const reveal = page.getByRole('button', { name: 'Open a new Job Card' });
  // On a phone the form starts folded behind a button: wait for one or the other before deciding.
  await expect(form.or(reveal).first()).toBeVisible();
  if (await reveal.isVisible()) {
    await expect(async () => {
      if (!(await form.isVisible()) && (await reveal.isVisible())) await reveal.click();
      await expect(form).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 30_000 });
  }
  await form.getByPlaceholder('Search by name, email, or phone…').fill(CUSTOMER.name);
  await page.getByRole('option', { name: new RegExp(CUSTOMER.name) }).first().click();
  const vehicle = form.locator('select[name="vehicleId"]');
  await expect(vehicle.locator('option', { hasText: plate })).toHaveCount(1);
  await vehicle.selectOption((await vehicle.locator('option', { hasText: plate }).first().getAttribute('value'))!);
  return form;
}

async function searchAndPick(page: Page, open: () => Promise<void>) {
  await open();
  const sheet = page.getByTestId('select-search');
  await expect(sheet).toBeVisible();
  const box = sheet.getByPlaceholder('Type a few letters of the name…');
  await expect(box).toBeFocused();
  await box.fill('bay');
  const options = sheet.getByRole('option');
  await expect(options.filter({ hasText: TECH.name })).toHaveCount(1);
  await expect(options.filter({ hasText: OTHER.name })).toHaveCount(0);
  // Every name left on the list has those letters.
  for (const text of await options.allInnerTexts()) expect(text.toLowerCase()).toContain('bay');
  await options.filter({ hasText: TECH.name }).click();
  await expect(sheet).toHaveCount(0);
}

test('desktop: the technician on a new job is found by typing a few letters of the name', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await as(page, SOLO_DESK);
  const form = await newJobForm(page);
  const picker = form.locator('#job-card-technician');
  await expect(picker).toHaveAttribute('data-search', 'person');
  await searchAndPick(page, () => picker.click());
  await expect(picker).toHaveValue(techId);
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('a tap opens a sheet with a name search; the name is picked from the list', async ({ page }) => {
    await as(page, SOLO_DESK);
    const form = await newJobForm(page);
    const picker = form.locator('#job-card-technician');
    await picker.scrollIntoViewIfNeeded();
    await searchAndPick(page, () => picker.tap());
    await expect(picker).toHaveValue(techId);
    // The sheet fits the phone.
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  });
});
