import { expect, test, type Page } from '@playwright/test';
import { as, BROKEN_PAGE_TEXT } from './helpers';
import { db } from './db';
import { REFUSE_DESK, who } from './people';

/**
 * The MD-only screens refuse the Front Desk and a technician cleanly, every
 * time: typed into the address bar, each of /organisation, /users, /roles
 * and /data-exchange ends on "You don't have access to this page", never on
 * the crash screen, and the browser logs no React error #310 ("rendered more
 * hooks than during the previous render"), which a section layout throwing
 * a redirect while the page streamed in used to cause.
 */

const URLS = ['/organisation', '/users', '/roles', '/data-exchange'];
const LOADS = 5;
const SIZES = [{ name: 'phone', viewport: { width: 390, height: 844 } }, { name: 'desktop', viewport: { width: 1366, height: 860 } }];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  await db().user.updateMany({ where: { email: REFUSE_DESK.email }, data: { isActive: true } });
});
test.afterAll(async () => {
  await db().user.updateMany({ where: { email: REFUSE_DESK.email }, data: { isActive: false } });
});

/** Every console error and uncaught page error from here on. */
function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

for (const size of SIZES) {
  for (const person of [REFUSE_DESK, who('technician')]) {
    test(`${person.role} on a ${size.name}: the MD-only screens refuse cleanly, ${LOADS} times each, with no React error #310 and no crash screen`, async ({ page }) => {
      test.setTimeout(300_000);
      await page.setViewportSize(size.viewport);
      await as(page, person);
      const errors = collectErrors(page);
      const crashes: string[] = [];
      for (const url of URLS) {
        for (let i = 0; i < LOADS; i++) {
          await page.goto(url);
          await expect(page).toHaveURL(/\/access-denied\?area=/, { timeout: 20_000 });
          await expect(page.getByRole('heading', { name: "You don't have access to this page" })).toBeVisible();
          // Long enough for a late client-side error to surface.
          await page.waitForTimeout(600);
          const text = await page.locator('body').innerText();
          const broken = BROKEN_PAGE_TEXT.find((t) => text.includes(t));
          if (broken) crashes.push(`${url} (load ${i + 1}): ${broken}`);
        }
      }
      expect(errors.filter((e) => /#310|Rendered more hooks/.test(e)), 'no React error #310 in the browser console').toEqual([]);
      expect(crashes, 'never the crash screen').toEqual([]);
    });
  }
}
