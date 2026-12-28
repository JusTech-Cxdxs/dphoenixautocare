import { test, expect, type Page } from '@playwright/test';
import { as, expectHealthy, open, uniq } from './helpers';

/**
 * Round 7: a "Page not found" page that refreshes itself must not break.
 *
 * The full run caught a technician opening a vehicle they are not on (/vehicles/<vin>) and getting "Something went
 * wrong on this page". Cause: the live counts had changed since the last page (the technician's earlier pages), so
 * the page refreshed itself as it opened, and a refresh of a "Page not found" page in a section without its own
 * loading screen breaks Next's router (React error #310). Forced here every time: the page is refreshed just
 * after it has loaded.
 *
 * Fixed: every record page that can say "not found" has its own loading screen, like the Job Card and customer
 * pages; the background checks are plain GET routes, and a self-refresh waits until the page has loaded; and the
 * last safety net (CrashNet) loads the page again once before it shows its message. Because that reload would
 * hide a failure from the eye, each test also checks that the router never failed (no React error #310).
 */

const errors = (page: Page) => {
  const seen: string[] = [];
  page.on('pageerror', (e) => seen.push(String(e)));
  return seen;
};

test('a technician opens a vehicle they are not on and the page refreshes itself as it opens: it still says "Page not found"', async ({ page }) => {
  const seen = errors(page);
  await as(page, 'technician');
  await open(page, '/dashboard');
  // The refresh the live counts make, made here every time, 0.4 s after the page has loaded (the counts need about
  // that long). Not left to the counts themselves: "Page not found" has no menu around it, so the part that counts
  // goes away a moment after the page opens and only sometimes refreshes it first (6 of 18 loads). At this moment the
  // version before the fix broke on 3 of 5 loads. Next keeps its router on window.next.
  await page.addInitScript(() => {
    window.addEventListener('load', () => setTimeout(() => {
      (window as unknown as { next: { router: { refresh: () => void } } }).next.router.refresh();
    }, 400));
  });
  for (let i = 0; i < 5; i += 1) {
    const vin = `E2ENOSUCH${uniq()}${i}`;
    const refreshed = page.waitForResponse((r) => r.url().includes(`/vehicles/${vin}`) && r.url().includes('_rsc='));
    await page.goto(`/vehicles/${vin}`);
    await refreshed; // the page refreshed itself
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await expectHealthy(page);
  }
  expect(seen.filter((e) => /#310|Rendered more hooks/.test(e)), 'the router did not fail').toEqual([]);
});

const RECORD_PAGES = [
  '/vehicles/E2ENOSUCHVIN', '/data-requests/nosuch', '/news/nosuch', '/plant/shipments/nosuch', '/plant/qa/nosuch', '/plant/line/nosuch',
  '/plant/kits/nosuch', '/plant/pdi/nosuch', '/data-exchange/sap/nosuch', '/data-exchange/exports/nosuch', '/data-exchange/cutover/nosuch',
  '/data-exchange/imports/nosuch', '/workshop/job-cards/nosuch', '/crm/customers/nosuch', '/fleet/nosuch',
];

test('every record page that says "not found" survives a refresh', async ({ page }) => {
  test.setTimeout(240_000);
  const seen = errors(page);
  await as(page, 'administrator');
  for (const url of RECORD_PAGES) {
    await open(page, url);
    const answer = page.getByRole('heading', { name: /Page not found|You don't have access to this page/ });
    await expect(answer.first(), url).toBeVisible();
    // The same refresh the live counts make (router.refresh); Next keeps its router on window.next.
    const here = new URL(page.url()).pathname;
    const refreshed = here.startsWith('/access-denied') ? null : page.waitForResponse((r) => r.url().includes(here) && r.url().includes('_rsc='));
    await page.evaluate(() => (window as unknown as { next: { router: { refresh: () => void } } }).next.router.refresh());
    if (refreshed) await refreshed;
    await expect(answer.first(), `${url} after a refresh`).toBeVisible();
    await expectHealthy(page, url);
  }
  expect(seen.filter((e) => /#310|Rendered more hooks/.test(e)), 'the router did not fail').toEqual([]);
});

test('the last safety net: when the router fails, the page is loaded again once; a second failure within a minute shows the message', async ({ page }) => {
  await as(page, 'receptionist');
  await open(page, '/dashboard');
  await page.evaluate(() => sessionStorage.removeItem('ejo.crash-net.reloaded'));
  // Stand-in for the built-in "Application error" page Next.js shows when its router fails.
  const fail = () => page.evaluate(() => { document.documentElement.id = '__next_error__'; });

  const reloaded = page.waitForEvent('load');
  await fail();
  await reloaded;
  await expect(page.locator('#ejo-crash-net')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();

  await fail();
  await expect(page.locator('#ejo-crash-net').getByRole('heading', { name: 'Something went wrong on this page' })).toBeVisible();
  await expect(page.getByTestId('error-reference')).not.toBeEmpty();
});
