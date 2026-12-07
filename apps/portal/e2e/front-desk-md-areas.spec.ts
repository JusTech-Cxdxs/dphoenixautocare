import { test, expect, type Page } from '@playwright/test';
import { E2E_PASSWORD, MATRIX_ADMIN, MATRIX_MD } from './people';
import { gotoSettled, menuLinks, signIn } from './helpers';
import { db } from './db';
import { inEdition } from './edition';

/**
 * Front Desk (Admin) never opens the MD's areas: Users, Roles, the Recycle
 * bin and Data Exchange. Checked on every page of those areas, including an
 * import's own page and its download (an invoice-history import, the kind
 * Finance confirms: the Front Desk records payments, but that never opens
 * Data Exchange), the menu and the dashboard. The MD still opens them all.
 */
test.describe.configure({ mode: 'serial' });

const STAMP = String(Date.now()).slice(-8);
const ids = { job: '', role: '' };
const accounts = [MATRIX_MD.email, MATRIX_ADMIN.email];

const pages = () => [
  '/users', '/users/new', '/roles', `/roles/${ids.role}`, '/permissions', '/recycle-bin',
  '/data-exchange', '/data-exchange/new', '/data-exchange/exports', '/data-exchange/timeline',
  '/data-exchange/cutover', '/data-exchange/documents', `/data-exchange/imports/${ids.job}`,
].filter((u) => inEdition(u));

async function opened(page: Page, url: string): Promise<string> {
  const res = await page.request.get(url);
  const body = await res.text();
  if (res.status() >= 500) return `HTTP ${res.status()}`;
  if (/\/login|\/signed-out/.test(new URL(res.url()).pathname)) return 'signed out';
  if (/\/access-denied/.test(res.url()) || body.includes('/access-denied')) return 'blocked';
  if (res.status() === 404) return 'not found';
  return 'allowed';
}

test.beforeAll(async () => {
  await db().user.updateMany({ where: { email: { in: accounts } }, data: { isActive: true, accessGrants: [] } });
  const md = await db().user.findUniqueOrThrow({ where: { email: MATRIX_MD.email }, select: { id: true, organisationId: true } });
  ids.job = (await db().importJob.create({
    data: {
      number: `IMP-E2E-FD-${STAMP}`, organisationId: md.organisationId!, entity: 'invoices', fileName: `invoices-${STAMP}.xlsx`,
      fileSha256: `e2e-fd-${STAMP}`.padEnd(64, '0'), headers: ['Invoice', 'Amount'], mapping: {}, status: 'COMPLETED',
      completedAt: new Date(), createdById: md.id, goodRows: 1, createdRows: 1, totals: { loaded: { value: 1000 } },
    },
    select: { id: true },
  })).id;
  ids.role = (await db().role.findFirstOrThrow({ where: { slug: 'technician', organisationId: md.organisationId! }, select: { id: true } })).id;
});

test.afterAll(async () => {
  if (ids.job) await db().importJob.delete({ where: { id: ids.job } }).catch(() => undefined);
  await db().user.updateMany({ where: { email: { in: accounts } }, data: { isActive: false, accessGrants: [] } });
});

test('Front Desk: Users, Roles, the Recycle bin and Data Exchange are blocked, even with every grant', async ({ page }) => {
  test.setTimeout(180_000);
  for (const grants of [[], ['analytics', 'settings', 'it']]) {
    await db().user.updateMany({ where: { email: MATRIX_ADMIN.email }, data: { accessGrants: grants } });
    await page.context().clearCookies();
    await signIn(page, MATRIX_ADMIN.email, E2E_PASSWORD);
    const problems: string[] = [];
    for (const url of pages()) {
      const got = await opened(page, url);
      if (got !== 'blocked' && got !== 'not found') problems.push(`${url}: ${got} (grants: ${grants.join(', ') || 'none'})`);
    }
    // The import's rows download answers nothing either.
    const rows = await page.request.get(`/data-exchange/imports/${ids.job}/rows?kind=all`);
    if (rows.status() < 400) problems.push(`import rows download: HTTP ${rows.status()}`);
    const template = await page.request.get('/data-exchange/templates/customers');
    if (template.status() < 400) problems.push(`Data Exchange template: HTTP ${template.status()}`);
    expect(problems, problems.join('\n')).toEqual([]);

    // In the browser: the plain words, never the page.
    await gotoSettled(page, `/data-exchange/imports/${ids.job}`);
    await expect(page.getByRole('heading', { name: "You don't have access to this page" })).toBeVisible();

    // The menu and the dashboard offer none of it.
    await gotoSettled(page, '/dashboard');
    const hrefs = await menuLinks(page).evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).getAttribute('href') ?? ''));
    const offered = hrefs.filter((h) => /^\/(users|roles|permissions|recycle-bin|data-exchange)(\/|$|\?)/.test(h));
    expect(offered, `menu offers: ${offered.join(', ')}`).toEqual([]);
    await expect(page.getByText(`IMP-E2E-FD-${STAMP}`)).toHaveCount(0);
    await expect(page.locator('a[href^="/data-exchange"]')).toHaveCount(0);
  }
  await db().user.updateMany({ where: { email: MATRIX_ADMIN.email }, data: { accessGrants: [] } });
});

test('the MD opens all of them', async ({ page }) => {
  test.setTimeout(120_000);
  await page.context().clearCookies();
  await signIn(page, MATRIX_MD.email, E2E_PASSWORD);
  const problems: string[] = [];
  for (const url of pages()) {
    const got = await opened(page, url);
    if (got !== 'allowed') problems.push(`${url}: ${got}`);
  }
  expect(problems, problems.join('\n')).toEqual([]);
});
