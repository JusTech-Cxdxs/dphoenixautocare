import { test, expect, type Page } from '@playwright/test';
import { E2E_PASSWORD, MATRIX_ADMIN, MATRIX_MD, PEOPLE, SWITCHABLE, type Person } from './people';
import { expectHealthy, gotoSettled, menuLinks, noSidewaysScroll, signIn, underLauncher } from './helpers';
import { db } from './db';
import { inEdition } from './edition';

/**
 * Phase 4, phone first: every page each role can open (its whole menu, as the role sees it), at the two
 * common phone widths, 360 and 390 px. On each one:
 *   - nothing scrolls sideways;
 *   - every button, field and fold-out in the page is at least 44 px tall (a thumb hits it);
 *   - nothing sits under the assistant's launcher once the page is scrolled to the end.
 * Read only: the pages are opened, never submitted.
 */

const WIDTHS = [360, 390] as const;
const ACCOUNTS: Person[] = [MATRIX_MD, MATRIX_ADMIN, ...PEOPLE.filter((p) => p !== SWITCHABLE)];

test.describe.configure({ mode: 'parallel' });

/** The controls in the page smaller than 44 px (named with their text or label), checkboxes and radios aside: their label is the target. */
async function smallTaps(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const main = document.getElementById('main') ?? document.querySelector('main') ?? document.body;
    return [...main.querySelectorAll<HTMLElement>('button, summary, [role="button"], select, input:not([type=hidden], [type=checkbox], [type=radio], [type=range], [type=color], [type=file])')]
      .filter((el) => !el.closest('[data-enyo-launcher], [aria-hidden="true"], [hidden]') && el.checkVisibility?.() !== false)
      .filter((el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 1 && r.height > 1 && cs.visibility !== 'hidden' && cs.display !== 'none' && r.height < 43.5; })
      .map((el) => `${(el.getAttribute('aria-label') || el.textContent || el.getAttribute('name') || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 50)} (${Math.round(el.getBoundingClientRect().height)} px)`);
  });
}

for (const person of ACCOUNTS) {
  test(`phone sweep — ${person.role}${person.extraRoles?.length ? ` + ${person.extraRoles.join(' + ')}` : ''} (${person.email.split('@')[0]})`, async ({ page }) => {
    test.setTimeout(600_000);
    // The MD's and the Administrator's matrix accounts are switched off between the specs that use them.
    const switchedOff = [MATRIX_MD, MATRIX_ADMIN].includes(person);
    if (switchedOff) await db().user.updateMany({ where: { email: person.email }, data: { isActive: true } });
    try {
      // The menu as the role sees it, read on a wide screen (on a phone it is a drawer).
      await page.setViewportSize({ width: 1280, height: 900 });
      await signIn(page, person.email, E2E_PASSWORD);
      const menu = menuLinks(page);
      await expect(menu.first()).toBeVisible();
      const hrefs = [...new Set(await menu.evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).getAttribute('href') ?? '')))]
        .filter((h) => h.startsWith('/') && inEdition(h));
      expect(hrefs.length, 'menu entries').toBeGreaterThan(0);
      const problems: string[] = [];
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 800 });
        for (const href of ['/dashboard', ...hrefs.filter((h) => h !== '/dashboard')]) {
          const res = await gotoSettled(page, href);
          expect(res?.status() ?? 0, `${href} status`).toBeLessThan(500);
          await expect(page, `${href} is in the menu, so it must open`).not.toHaveURL(/\/access-denied/);
          await expectHealthy(page, href);
          await noSidewaysScroll(page, `${href} at ${width} px`);
          const small = await smallTaps(page);
          if (small.length) problems.push(`${href} at ${width} px: smaller than 44 px: ${small.slice(0, 6).join('; ')}`);
          if (await page.locator('[data-enyo-launcher]').count()) {
            const under = await underLauncher(page);
            if (under.length) problems.push(`${href} at ${width} px: under the assistant: ${under.join('; ')}`);
          }
        }
      }
      expect(problems, problems.join('\n')).toEqual([]);
    } finally {
      if (switchedOff) await db().user.updateMany({ where: { email: person.email }, data: { isActive: false } });
    }
  });
}
