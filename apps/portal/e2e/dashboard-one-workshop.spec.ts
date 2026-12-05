import { test, expect, type Page } from '@playwright/test';
import { E2E_PASSWORD, MATRIX_ADMIN, MATRIX_MD, type Person } from './people';
import { gotoSettled, menuLinks, signIn, watchServerErrors } from './helpers';
import { db } from './db';
import { ASSISTED_SESSIONS, MULTI_BRANCH, SECURITY_ENABLED } from './edition';

/**
 * The dashboard of the one-workshop edition, for the MD and the Administrator:
 * no branch comparison, and every card and shortcut opens a page the person
 * may use. Nothing points at Security or Assisted sessions (switched off), and
 * the Administrator is never offered Users, Roles, the Recycle bin or Data
 * Exchange (the MD's).
 */
test.describe.configure({ mode: 'serial' });

const accounts = [MATRIX_MD.email, MATRIX_ADMIN.email];
test.beforeAll(async () => {
  await db().user.updateMany({ where: { email: { in: accounts } }, data: { isActive: true, accessGrants: [] } });
});
test.afterAll(async () => {
  await db().user.updateMany({ where: { email: { in: accounts } }, data: { isActive: false, accessGrants: [] } });
});

const OFF = [...(SECURITY_ENABLED ? [] : ['/security']), ...(ASSISTED_SESSIONS ? [] : ['/support/assist']), ...(MULTI_BRANCH ? [] : ['/headquarters', '/branches'])];
const MD_ONLY = ['/users', '/roles', '/permissions', '/recycle-bin', '/data-exchange'];
const under = (path: string, prefixes: string[]) => prefixes.some((p) => path === p || path.startsWith(`${p}/`));

async function dashboardLinks(page: Page): Promise<string[]> {
  const hrefs = await page.locator('main a[href^="/"]').evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).getAttribute('href') ?? ''));
  return [...new Set(hrefs.filter((h) => !h.startsWith('/#') && !h.startsWith('/api/')))];
}

for (const [label, person, leadership] of [['MD', MATRIX_MD, true], ['Administrator', MATRIX_ADMIN, false]] as [string, Person, boolean][]) {
  test(`the dashboard for the ${label}: one workshop, every card opens`, async ({ page }) => {
    test.setTimeout(240_000);
    const serverErrors = watchServerErrors(page);
    await page.context().clearCookies();
    await signIn(page, person.email, E2E_PASSWORD);
    await gotoSettled(page, '/dashboard');
    if (leadership) await expect(page.getByTestId('leadership-overview').getByRole('heading', { name: /at a glance/ })).toBeVisible({ timeout: 30_000 });
    else await expect(page.getByTestId('leadership-overview')).toHaveCount(0);
    // Let the streamed cards finish.
    await page.waitForLoadState('networkidle').catch(() => undefined);

    if (!MULTI_BRANCH) {
      await expect(page.getByText('Branches side by side')).toHaveCount(0);
      await expect(page.getByText(/every branch|all branches|per branch/i)).toHaveCount(0);
    }
    await expect(page.getByText('Assisted sessions')).toHaveCount(0);

    const links = await dashboardLinks(page);
    const menu = await menuLinks(page).evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).getAttribute('href') ?? ''));
    const problems: string[] = [];
    for (const h of [...links, ...menu]) {
      const path = h.split(/[?#]/)[0]!;
      if (under(path, OFF)) problems.push(`offers ${h}, which is switched off`);
      if (!leadership && under(path, MD_ONLY)) problems.push(`offers ${h}, which is the MD's`);
    }
    // Every card and shortcut opens: never "access denied", never an error or "not found".
    for (const h of links) {
      const res = await page.request.get(h);
      const body = await res.text();
      if (res.status() >= 400) problems.push(`${h}: HTTP ${res.status()}`);
      else if (/\/access-denied/.test(res.url()) || body.includes('/access-denied')) problems.push(`${h}: access denied`);
    }
    expect(problems, problems.join('\n')).toEqual([]);
    expect(serverErrors(), 'document responses ≥ 500').toEqual([]);
  });
}
