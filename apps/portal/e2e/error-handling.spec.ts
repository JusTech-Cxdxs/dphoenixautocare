import { test, expect, type Page } from '@playwright/test';
import { E2E_PASSWORD, OTHER_ORG_ADMIN, who } from './people';
import { as, gotoSettled, signIn } from './helpers';
import { db } from './db';
import { WEB, websiteUp } from './customer';

/**
 * Error references end to end: the number a person quotes is found on Audit
 * Logs → Error log by an administrator of their organisation, with what
 * happened, where, when and to whom; another organisation never sees it; a
 * failure in the browser is stored under the reference its screen shows;
 * and a missing record gets the calm, branded "Page not found".
 *
 * No test-only routes: the stored error is a fixture row written straight to
 * the throwaway test database, exactly as the error handler writes it.
 */

const tenDigits = () => String(1_000_000_000 + Math.floor(Math.random() * 8_999_999_999));

async function fixtureError(opts: { kind?: string; message?: string; path?: string } = {}) {
  const prisma = db();
  const admin = await prisma.user.findUniqueOrThrow({ where: { email: who('administrator').email }, select: { organisationId: true } });
  const frontDesk = await prisma.user.findUniqueOrThrow({ where: { email: who('receptionist').email }, select: { id: true } });
  const ref = tenDigits();
  await prisma.errorEvent.create({
    data: {
      ref, app: 'portal', organisationId: admin.organisationId, userId: frontDesk.id, method: 'GET',
      path: opts.path ?? '/workshop/job-cards/e2e-missing', route: '/workshop/job-cards/[id]', kind: opts.kind ?? 'render',
      name: 'TypeError', message: opts.message ?? "Cannot read properties of undefined (reading 'vehicle')", stack: 'TypeError: e2e fixture\n    at Page (page.js:1:1)',
    },
  });
  return ref;
}

test.describe('Error log', () => {
  test('an administrator finds a quoted reference: what, where, when, who, and what to do', async ({ page }) => {
    const ref = await fixtureError();
    await as(page, 'administrator');
    await gotoSettled(page, '/audit-logs');
    await page.getByRole('link', { name: 'Error log' }).click();
    await page.waitForURL(/\/audit-logs\/errors/);
    await expect(page.getByRole('heading', { level: 1, name: 'Error log' })).toBeVisible();
    await page.getByRole('textbox', { name: 'Reference' }).fill(`Reference: ${ref}`);
    await page.getByRole('button', { name: 'Search' }).click();
    await page.waitForURL(new RegExp(`ref=`));
    const row = page.locator('li').filter({ has: page.getByTestId('error-ref').filter({ hasText: ref }) });
    await expect(row).toHaveCount(1);
    await expect(row.getByText('Page failed to load').first()).toBeVisible();
    await expect(row.getByText('/workshop/job-cards/e2e-missing').first()).toBeVisible();
    await expect(row.getByRole('link', { name: who('receptionist').name })).toBeVisible();
    await expect(row.getByText('What to do')).toBeVisible();
    await expect(row.getByRole('button', { name: `Copy reference ${ref}` })).toBeVisible();
    await expect(row.getByText('(Lagos time)')).toBeVisible();
  });

  test('another organisation cannot see it, and a role without the audit trail is refused', async ({ page }) => {
    const ref = await fixtureError();
    await signIn(page, OTHER_ORG_ADMIN.email, E2E_PASSWORD);
    await gotoSettled(page, `/audit-logs/errors?ref=${ref}`);
    await expect(page.getByRole('status').filter({ hasText: `No error with reference ${ref}` })).toBeVisible();
    await expect(page.getByTestId('error-ref')).toHaveCount(0);

    await as(page, 'technician');
    await gotoSettled(page, '/audit-logs/errors');
    await expect(page).toHaveURL(/access-denied/);
  });

  test('a failure in the browser is stored under the reference its screen shows', async ({ page }) => {
    await as(page, 'administrator');
    await gotoSettled(page, '/dashboard');
    const ref = tenDigits();
    // What ErrorScreen sends when a page fails in the browser with no server digest.
    const status = await page.evaluate(async (r) => (await fetch('/api/error-report', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ref: r, name: 'TypeError', message: 'Failed to fetch', path: '/workshop' }),
    })).status, ref);
    expect(status).toBe(204);
    await expect.poll(async () => db().errorEvent.count({ where: { ref } }), { timeout: 15_000 }).toBe(1);
    await gotoSettled(page, `/audit-logs/errors?ref=${ref}`);
    const row = page.locator('li').filter({ has: page.getByTestId('error-ref').filter({ hasText: ref }) });
    await expect(row.getByText('Connection').first()).toBeVisible();
    await expect(row.getByRole('link', { name: who('administrator').name })).toBeVisible();
  });

  test('a report from another site is ignored', async ({ request }) => {
    const ref = tenDigits();
    const res = await request.post('/api/error-report', { headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, data: { ref, message: 'spam' } });
    expect(res.status()).toBe(204);
    await new Promise((r) => setTimeout(r, 1500));
    expect(await db().errorEvent.count({ where: { ref } })).toBe(0);
  });
});

test('a missing record shows the branded "Page not found", never an error screen', async ({ page }) => {
  await as(page, 'administrator');
  await page.goto('/workshop/job-cards/this-job-card-does-not-exist');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Back to the dashboard' })).toBeVisible();
  await expect(page.locator('body')).not.toContainText('Something went wrong');
  await page.getByRole('link', { name: 'Back to the dashboard' }).click();
  await page.waitForURL(/\/dashboard/, { waitUntil: 'commit' });
});

// ── A page that fails while it is on screen ─────────────────────────
//
// React error #310 ("rendered more hooks than during the previous render")
// and the like happen while a page draws. These checks make a real drawing
// failure on a "Page not found" page, in the browser, with no test-only code
// in the apps: one component on the page, then Next.js's own router (which
// otherwise leaves Next.js's built-in "Application error" page).

/** The nearest component (class) drawing `selector` fails on its next draw. */
async function crashPart(page: Page, selector: string) {
  await page.locator(selector).first().waitFor();
  await page.evaluate((sel) => {
    const node = document.querySelector(sel) as (Element & Record<string, unknown>) | null;
    const key = node && Object.keys(node).find((k) => k.startsWith('__reactFiber$'));
    type Fiber = { tag: number; return: Fiber | null; stateNode: { render: () => unknown; forceUpdate: () => void; constructor: { getDerivedStateFromError?: unknown } } };
    let f = (key ? node![key] : null) as Fiber | null;
    // A part of the page, not one of the error boundaries around it.
    while (f && !(f.tag === 1 && !f.stateNode.constructor.getDerivedStateFromError)) f = f.return;
    if (!f) throw new Error(`nothing drawn by React above ${sel}`);
    f.stateNode.render = () => { throw new Error('E2E: a page failed while drawing'); };
    f.stateNode.forceUpdate();
  }, selector);
}

/** Next.js's own router fails on its next draw (the case its built-in error page is for). */
async function crashRouter(page: Page) {
  await page.locator('h1').first().waitFor();
  await page.evaluate(() => {
    const node = document.querySelector('h1') as (Element & Record<string, unknown>) | null;
    const key = node && Object.keys(node).find((k) => k.startsWith('__reactFiber$'));
    type Fiber = { tag: number; return: Fiber | null; memoizedState: { queue?: { dispatch?: (a: unknown) => void } } | null };
    const chain: Fiber[] = [];
    for (let f = (key ? node![key] : null) as Fiber | null; f; f = f.return) chain.push(f);
    // The outermost class is Next.js's last-resort boundary; the router is the first component with state inside it.
    let outer = -1;
    chain.forEach((f, i) => { if (f.tag === 1) outer = i; });
    for (let i = outer - 1; i >= 0; i--) {
      const dispatch = chain[i]!.tag === 0 ? chain[i]!.memoizedState?.queue?.dispatch : undefined;
      if (dispatch) { dispatch(() => { throw new Error('E2E: the router failed while drawing'); }); return; }
    }
    throw new Error('router not found');
  });
}

async function expectPlainErrorScreen(page: Page, home: string) {
  await expect(page.getByRole('heading', { name: /^Something went wrong/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Go back' })).toBeVisible();
  await expect(page.getByRole('link', { name: home })).toBeVisible();
  await expect(page.getByText(/Application error/)).toBeHidden();
  await expect(page.getByText('E2E: ')).toBeHidden();
  await expect(page.getByTestId('error-reference')).toHaveText(/^\d{10}$/);
}

test.describe('a page that fails while it is on screen: plain words, "Go back" and a home link, never a blank page', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('staff portal: a failure on "Page not found"', async ({ page }) => {
    await as(page, 'administrator');
    await gotoSettled(page, '/dashboard');
    await page.goto('/this-page-does-not-exist-e2e');
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await crashPart(page, 'main h1');
    await expectPlainErrorScreen(page, 'Back to the dashboard');
    // The details go to the error log under the reference shown, never on screen.
    const ref = (await page.getByTestId('error-reference').textContent())!.trim();
    await expect.poll(async () => db().errorEvent.count({ where: { ref } }), { timeout: 15_000 }).toBe(1);
    await page.getByRole('button', { name: 'Go back' }).click();
    await page.waitForURL(/\/dashboard/);
  });

  test('staff portal: the router itself fails on "Page not found"', async ({ page }) => {
    await as(page, 'administrator');
    await gotoSettled(page, '/dashboard');
    await page.goto('/this-page-does-not-exist-e2e');
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    // Round 7: the first time, the safety net loads the page again (the page opens normally afresh) ...
    await page.evaluate(() => sessionStorage.removeItem('ejo.crash-net.reloaded'));
    const reloaded = page.waitForEvent('load');
    await crashRouter(page);
    await reloaded;
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await expect(page.locator('#ejo-crash-net')).toHaveCount(0);
    // ... and if the router fails again within a minute, it shows the plain message.
    await crashRouter(page);
    await expectPlainErrorScreen(page, 'Back to the dashboard');
    await page.getByRole('button', { name: 'Go back' }).click();
    await page.waitForURL(/\/dashboard/);
    await expect(page.getByRole('heading', { name: /^Something went wrong/ })).toHaveCount(0);
  });

  test('customer website: a failure on "Page not found", and the router failing', async ({ page, request }) => {
    test.skip(!(await websiteUp(request)), 'the customer website is not running');
    await page.goto(`${WEB}/this-page-does-not-exist-e2e`);
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await crashPart(page, 'main h1');
    await expectPlainErrorScreen(page, 'Back to the home page');

    await page.goto(`${WEB}/this-page-does-not-exist-e2e`);
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    // Loaded again once (round 7), then the plain message if the router fails again within a minute.
    await page.evaluate(() => sessionStorage.removeItem('ejo.crash-net.reloaded'));
    const reloaded = page.waitForEvent('load');
    await crashRouter(page);
    await reloaded;
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await crashRouter(page);
    await expectPlainErrorScreen(page, 'Back to the home page');
  });
});
