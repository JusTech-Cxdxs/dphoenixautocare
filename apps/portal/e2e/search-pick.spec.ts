import { test, expect } from '@playwright/test';
import { SOLO_DESK, ORGANISATION_SLUG } from './people';
import { as } from './helpers';
import { db } from './db';
import { jcForm } from './workflows';

/**
 * A customer pressed in a search list while the results are arriving is the one chosen. The list used to jump (the
 * recent customers replaced by the results) between the press and the release, and the tap was lost without a word.
 */
const NAME = `Pick Me Slowly ${Date.now().toString(36)}`;
let customerId = '';

test.beforeAll(async () => {
  await db().user.updateMany({ where: { email: SOLO_DESK.email }, data: { isActive: true } });
  const org = await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true } });
  customerId = (await db().customer.create({ data: { organisationId: org.id, customerType: 'INDIVIDUAL', fullName: NAME, phone: '08030000123' }, select: { id: true } })).id;
});
test.afterAll(async () => {
  await db().customer.delete({ where: { id: customerId } }).catch(() => undefined);
  await db().user.updateMany({ where: { email: SOLO_DESK.email }, data: { isActive: false } });
});

test('a customer held down while the search results replace the list is still the one picked', async ({ page }) => {
  await as(page, SOLO_DESK);
  await page.goto('/workshop/job-cards');
  const form = jcForm(page, 'Open Job Card');
  const reveal = page.getByRole('button', { name: 'Open a new Job Card' });
  await expect(async () => {
    if (!(await form.isVisible()) && (await reveal.isVisible())) await reveal.click();
    await expect(form).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });

  const box = form.getByPlaceholder('Search by name, email, or phone…');
  await box.click();
  // The newest customer is at the top of "Recent customers".
  const option = page.locator('button[role="option"]').filter({ hasText: NAME });
  await expect(option).toBeVisible();
  // The answer to the search takes a moment, as on a phone, so it lands while the option is held down.
  await page.route('**/workshop/job-cards', async (route) => {
    if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 700));
    await route.continue();
  });
  const answer = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/workshop/job-cards'));
  await box.fill(NAME);
  await option.hover();
  await page.mouse.down();
  await answer;
  await page.waitForTimeout(300);
  await page.mouse.up();

  await expect(form.locator('input[name="customerId"]')).toHaveValue(customerId);
  await expect(box).toHaveValue(new RegExp(NAME));
  await expect(option).toHaveCount(0);
});
