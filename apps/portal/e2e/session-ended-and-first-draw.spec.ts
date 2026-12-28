import { test, expect, type Page } from '@playwright/test';
import { E2E_PASSWORD, who } from './people';
import { signIn } from './helpers';
import { db } from './db';

/**
 * Phase 4, round 8: three things the tester found while the session ends or the page first draws.
 *
 * 1. The session ends on the server (signed out elsewhere, password changed) and the person taps a menu link: they go
 *    straight to the sign-in page with the plain "signed out" message. Before: "Something went wrong on this page"
 *    for about 6 seconds (the next page failed on its own sign-in check; only the live check moved them on).
 * 2. A password link that was already used, opened in a browser that still holds an old session cookie, shows its
 *    own page ("This link can’t be used"). Before: the middleware saw the cookie, sent the person to the dashboard and
 *    from there to sign-in, so they never learned the link was spent.
 * 3. The dashboard's first drawing in the browser equals the server's (no React #418). Before: on every load after
 *    the first, the notifications kept from the last visit were drawn into the part of the page that went live
 *    last, the drawings differed, and React threw that part away and drew it again (7 of 8 loads).
 */

test.describe.configure({ mode: 'serial' });

/** Records whether "Something went wrong on this page" is ever on screen, in any document this page opens. */
async function watchForError(page: Page) {
  const seen: string[] = [];
  await page.exposeFunction('__sawPageError', (where: string) => { seen.push(where); });
  await page.addInitScript(() => {
    const look = () => {
      if ((document.body?.innerText || '').includes('Something went wrong on this page')) (window as unknown as { __sawPageError: (w: string) => void }).__sawPageError(location.pathname);
    };
    new MutationObserver(look).observe(document, { childList: true, subtree: true, characterData: true });
  });
  return seen;
}

async function endSessionsOnServer(email: string) {
  const user = await db().user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  await db().session.deleteMany({ where: { userId: user.id } });
}

test('Session ended on the server, then a tap in the menu: straight to sign-in with the "signed out" message, no error page', async ({ page }) => {
  const person = who('receptionist');
  await signIn(page, person.email, E2E_PASSWORD);
  const errors = await watchForError(page);
  await page.goto('/dashboard');
  const link = page.locator('nav a[href="/notifications"]').filter({ visible: true }).first();
  await expect(link).toBeVisible();

  await page.waitForLoadState('networkidle');
  await endSessionsOnServer(person.email);
  const t0 = Date.now();
  // The tap, at once (before the page's own live check, every few seconds, notices the session has ended).
  await link.evaluate((a: HTMLAnchorElement) => a.click());
  await page.waitForURL(/\/login\?error=signed_out/, { timeout: 5_000 });
  const ms = Date.now() - t0;
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  expect(errors, 'the error page was never on screen').toEqual([]);
  expect(ms, `from the tap to the sign-in page: ${ms} ms`).toBeLessThan(3_000);
});

test('A used password link opened with an old session cookie shows "This link can’t be used", signed in or not', async ({ page }) => {
  const person = who('receptionist');
  // The emailed link: the sign-in service checks the token and, for a used or expired one, sends the browser on to
  // /reset-password?error=INVALID_TOKEN.
  const usedLink = '/api/auth/reset-password/e2e-used-or-expired-token?callbackURL=%2Freset-password';

  // (a) Still signed in, in this browser.
  await signIn(page, person.email, E2E_PASSWORD);
  await page.goto(usedLink);
  await expect(page).toHaveURL(/\/reset-password\?error=INVALID_TOKEN/);
  await expect(page.getByRole('heading', { name: 'This link can’t be used' })).toBeVisible();

  // (b) The session ended on the server (the password was reset elsewhere); the old cookie is still in the browser.
  await endSessionsOnServer(person.email);
  await page.goto(usedLink);
  await expect(page).toHaveURL(/\/reset-password\?error=INVALID_TOKEN/);
  await expect(page.getByRole('heading', { name: 'This link can’t be used' })).toBeVisible();

  // A sign-in page is still skipped for someone signed in: only the password link always shows its own page.
  await signIn(page, person.email, E2E_PASSWORD);
  await page.goto('/login');
  await expect(page).toHaveURL(/\/dashboard/);
});

test('Dashboard: the first drawing in the browser equals the server’s on every load (no React #418)', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => { if (/#418|#423|#425|Hydration/i.test(String(e))) problems.push(String(e).slice(0, 160)); });
  page.on('console', (m) => { if (m.type() === 'error' && /#418|#423|#425|Hydration/i.test(m.text())) problems.push(m.text().slice(0, 160)); });
  await signIn(page, who('administrator').email, E2E_PASSWORD);
  for (let i = 0; i < 4; i++) {
    // From the second load on, the notifications kept from the last visit are there when the page goes live.
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'What’s new' })).toBeVisible();
    await page.waitForLoadState('networkidle');
  }
  const kept = await page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('ejo.notifications.')).length);
  expect(kept, 'the notifications from the last visit were kept (the case that used to differ)').toBeGreaterThan(0);
  expect(problems, 'no hydration mismatch').toEqual([]);
});
