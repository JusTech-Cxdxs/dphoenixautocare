import { test, expect, type Page, type Route } from '@playwright/test';
import { as } from './helpers';

/**
 * Round 4: the page being left must never hijack the person's own navigation. The live check (/api/live/pulse)
 * can answer "signed out" while the person is already on their way to another page; the automatic redirect to
 * "Your session ended" used to win, so they landed on the sign-in page instead of where they were going (this is
 * what failed auth.spec's "forgot password": the test opened the used reset link straight after clearing the
 * cookies, and the dashboard it left sent the page to /signed-out). And a signed-out page left open must still go
 * to the sign-in page by itself, also after a leave that did not happen (a cancelled leave, a download, the
 * back/forward cache).
 */
test.describe.configure({ mode: 'serial' });

/** Signed in on the dashboard, its live check running; then the session is gone. */
async function signedInThenDropped(page: Page) {
  await as(page, 'receptionist');
  await page.goto('/dashboard');
  await expect(page.locator('main h1').filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 });
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.context().clearCookies();
}
/** Ask the page's live check to run now (it also runs when the connection comes back). */
const checkNow = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('online')));

test('the race, forced: the live check answers "signed out" after the person has set off; where they were going wins', async ({ page }) => {
  // Every live check is held until the navigation below is under way.
  const held: Route[] = [];
  await page.route('**/api/live/pulse', (r) => { held.push(r); });
  await signedInThenDropped(page);
  await checkNow(page);
  await expect.poll(() => held.length, { timeout: 15_000 }).toBeGreaterThan(0);
  // The person opens another page. While its request is on the way (the old page is still alive), the held
  // check is answered "signed out"; then, a moment later, the page they asked for comes.
  await page.route('**/forgot-password', async (r) => {
    if (r.request().resourceType() !== 'document') return r.continue();
    for (const h of held.splice(0)) await h.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ reason: 'signed_out' }) }).catch(() => undefined);
    await new Promise((done) => setTimeout(done, 1500));
    await r.continue();
  });
  await page.goto('/forgot-password').catch(() => undefined);
  await page.waitForLoadState('load').catch(() => undefined);
  await page.waitForTimeout(1500);
  await expect(page, 'the page the person opened, not "Your session ended"').toHaveURL(/\/forgot-password$/);
  await expect(page.getByLabel('Work email')).toBeVisible();
});

test('a signed-out page left open goes to the sign-in page by itself', async ({ page }) => {
  await signedInThenDropped(page);
  await checkNow(page);
  await expect(page).toHaveURL(/\/login\?error=signed_out/, { timeout: 20_000 });
});

test('after a leave that did not happen (cancelled), the next tap lets the sign-out through', async ({ page }) => {
  await signedInThenDropped(page);
  // The leave starts and is cancelled (as the unsaved-changes warning does): the page stays.
  await page.evaluate(() => window.dispatchEvent(new Event('beforeunload')));
  await checkNow(page);
  await page.waitForTimeout(2000);
  await expect(page, 'held while the page might be leaving').toHaveURL(/\/dashboard/);
  await page.mouse.click(5, 400);
  await expect(page).toHaveURL(/\/login\?error=signed_out/, { timeout: 20_000 });
});

test('after a download (a leave that never finishes) and back from the back/forward cache, the sign-out still comes', async ({ page }) => {
  await signedInThenDropped(page);
  // A download: the leave starts and nothing more happens; after the grace time the check runs again.
  await page.evaluate(() => window.dispatchEvent(new Event('beforeunload')));
  await checkNow(page);
  await page.waitForTimeout(2000);
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page).toHaveURL(/\/login\?error=signed_out/, { timeout: 25_000 });

  // The back/forward cache: hidden, then shown again with `persisted`.
  await signedInThenDropped(page);
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await checkNow(page);
  await page.waitForTimeout(2000);
  await expect(page).toHaveURL(/\/dashboard/);
  await page.evaluate(() => window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })));
  await expect(page).toHaveURL(/\/login\?error=signed_out/, { timeout: 20_000 });
});
