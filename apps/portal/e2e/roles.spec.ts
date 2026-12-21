import { test, expect } from '@playwright/test';
import { E2E_PASSWORD, MASTER, who } from './people';
import { signIn } from './helpers';
import { INVENTORY_ENABLED, MULTI_BRANCH } from './edition';

/** What each role is shown — and that typing the address is refused just the same. */
const CASES: { role: string; sees: string[]; hidden: string[]; refused: string[] }[] = [
  { role: 'technician', sees: ['Dashboard', 'My jobs'], hidden: ['Workshop', 'Customers', 'Users', 'Roles', 'Business Analytics', 'Settings'], refused: ['/users', '/roles', '/analytics', '/settings'] },
  { role: 'receptionist', sees: ['Dashboard', 'Workshop'], hidden: ['Users', 'Roles', 'Settings'], refused: ['/users', '/permissions'] },
  // The Store only where the edition has it (edition.ts).
  ...(INVENTORY_ENABLED ? [{ role: 'store-manager', sees: ['Inventory'], hidden: ['Users', 'Roles'], refused: ['/users'] }] : []),
  // Branches only with several branches switched on (lib/modules.ts multiBranch); one workshop has Departments.
  { role: 'administrator', sees: ['Users', 'Roles', 'Permissions', 'Organisation', MULTI_BRANCH ? 'Branches' : 'Departments'], hidden: MULTI_BRANCH ? [] : ['Branches', 'Headquarters'], refused: [] },
];

for (const c of CASES) {
  test(`${c.role}: menu and direct addresses agree`, async ({ page }) => {
    await signIn(page, who(c.role).email, E2E_PASSWORD);
    const nav = page.getByRole('navigation', { name: 'Main' });
    for (const s of c.sees) await expect(nav.getByRole('link', { name: s, exact: true })).toBeVisible();
    for (const h of c.hidden) await expect(nav.getByRole('link', { name: h, exact: true })).toHaveCount(0);
    for (const url of c.refused) {
      await page.goto(url);
      await expect(page).toHaveURL(/\/access-denied/);
      await expect(page.getByRole('heading', { name: /don.t have access/ })).toBeVisible();
    }
  });
}

test('the platform account signs in and sees the IT control room and system settings, not the business', async ({ page }) => {
  await signIn(page, MASTER.email, MASTER.password);
  const nav = page.getByRole('navigation', { name: 'Main' });
  for (const s of ['IT control room', 'Settings']) await expect(nav.getByRole('link', { name: s, exact: true })).toBeVisible();
  for (const h of ['Users', 'Workshop', 'Business Analytics', 'Fleet']) await expect(nav.getByRole('link', { name: h, exact: true })).toHaveCount(0);
});
