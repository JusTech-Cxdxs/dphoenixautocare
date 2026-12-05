import { test, expect } from '@playwright/test';
import { E2E_PASSWORD, who } from './people';
import { signIn } from './helpers';
import { MULTI_BRANCH, ROADMAP_ENABLED, ROADMAP_OFF } from './edition';

test('one workshop: Departments lists the workshop\'s departments with their people, and adds one', async ({ page }) => {
  test.skip(MULTI_BRANCH, 'several branches: the organisation structure below');
  await signIn(page, who('administrator').email, E2E_PASSWORD);
  await page.goto('/structure');
  await expect(page.getByRole('heading', { name: 'Departments', level: 1 })).toBeVisible();
  const list = page.getByTestId('department-list');
  await expect(list.getByText('Workshop', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Departments' }).getByText(/branch/i)).toHaveCount(0);
  const name = `Front Office ${Date.now() % 10000}`;
  await page.getByRole('textbox', { name: 'New department' }).fill(name);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByText('Department added.')).toBeVisible();
  await expect(list.getByText(name, { exact: true })).toBeVisible();
});

test('organisation structure: departments are real, added and protected', async ({ page }) => {
  test.skip(!MULTI_BRANCH, 'one workshop: Departments above');
  await signIn(page, who('administrator').email, E2E_PASSWORD);
  await page.goto('/structure');
  await expect(page.getByRole('heading', { name: 'Organisation structure' })).toBeVisible();
  await expect(page.locator('article').getByText('Cars and SUVs').first()).toBeVisible();
  const name = `Customer Care ${Date.now() % 10000}`;
  // Settings are read first: the add form opens on purpose.
  await page.getByText('+ Add a department').first().click();
  await page.getByRole('textbox', { name: /New department in/ }).first().fill(name);
  await page.getByRole('button', { name: 'Add', exact: true }).first().click();
  await expect(page.getByText('Department added.')).toBeVisible();
  await expect(page.getByText(name)).toBeVisible();
  // A system department cannot be switched off (no button at all on the branch page) — the Workshop, as the D'Phoenix edition has no Store.
  await page.getByRole('link', { name: 'Manage →' }).first().click();
  const workshop = page.getByRole('listitem').filter({ hasText: /^Workshop/ });
  await expect(workshop.getByRole('button', { name: 'Switch off' })).toHaveCount(0);
});

test('roadmap: every signed-in person sees what is coming next', async ({ page }) => {
  test.skip(!ROADMAP_ENABLED, ROADMAP_OFF);
  await signIn(page, who('technician').email, E2E_PASSWORD);
  await page.getByRole('link', { name: /HR & People/ }).click();
  await expect(page.getByRole('heading', { name: 'HR & People' })).toBeVisible();
  await expect(page.getByText(/Clock in, clock out/)).toBeVisible();
  await page.goto('/payroll');
  await expect(page).toHaveURL(/\/roadmap\/payroll/);
});
