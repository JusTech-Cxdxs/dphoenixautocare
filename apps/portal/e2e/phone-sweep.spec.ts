import { test, expect, type Page } from '@playwright/test';
import { E2E_PASSWORD, MATRIX_ADMIN, MATRIX_MD, PEOPLE, SWITCHABLE, type Person } from './people';
import { expectHealthy, gotoSettled, menuLinks, noSidewaysScroll, signIn, underLauncher } from './helpers';
import { db } from './db';
import { inEdition } from './edition';

/**
 * Phase 4, phone first: every page each role can open (its whole menu, as the role sees it), at the two
 * common phone widths, 360 and 390 px. On each one:
 *   - nothing scrolls sideways, and nothing is wider than the screen even where its overflow is hidden;
 *   - every button, field and fold-out in the page is at least 44 px tall (a thumb hits it);
 *   - nothing sits under the assistant's launcher once the page is scrolled to the end.
 * Read only: the pages are opened, never submitted.
 */

const WIDTHS = [360, 390] as const;
const ACCOUNTS: Person[] = [MATRIX_MD, MATRIX_ADMIN, ...PEOPLE.filter((p) => p !== SWITCHABLE)];
/** Pages reached from a hub card rather than the menu (Phase 5), swept for the person who may open them. */
const HUB_PAGES: Record<string, string[]> = {
  [MATRIX_MD.email]: ['/workshop/owed', '/workshop/owed?view=invoices', '/workshop/purchase-requests', '/workshop/purchase-requests?show=all', '/workshop/profit', '/workshop/profit?tab=cash', '/workshop/profit?tab=outstanding', '/install'],
  [MATRIX_ADMIN.email]: ['/workshop/purchase-requests?show=all'],
  'finance@e2e.test': ['/workshop/purchase-requests?show=all'],
};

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

/**
 * Content wider than the screen, even where an ancestor hides the overflow (the page itself then does not
 * scroll sideways, but the card's right edge, its text or buttons are cut off). A box inside a part meant
 * to scroll sideways (a wide table in its own scroll area) is fine; so is anything fixed to the screen.
 * Only the outermost box that sticks out is named.
 */
async function widerThanScreen(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const main = document.getElementById('main') ?? document.querySelector('main') ?? document.body;
    const w = document.documentElement.clientWidth;
    const scrolls = (el: Element | null): boolean => {
      for (let a = el; a && a !== main; a = a.parentElement) { const o = getComputedStyle(a).overflowX; if (o === 'auto' || o === 'scroll') return true; }
      return false;
    };
    const clipped = (el: Element | null): boolean => {
      for (let a = el; a && a !== main; a = a.parentElement) { const s = getComputedStyle(a); if ((s.clip && s.clip !== 'auto') || (s.position === 'absolute' && s.overflow === 'hidden' && a.getBoundingClientRect().width <= 1)) return true; }
      return false;
    };
    const out = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 && (r.right > w + 1 || r.left < -1); };
    const found: string[] = [];
    for (const el of main.querySelectorAll<HTMLElement>('*')) {
      if (found.length >= 6) break;
      if (!out(el) || el.checkVisibility?.() === false || el.closest('[aria-hidden="true"], [data-enyo-launcher]')) continue;
      // Text for screen readers only (a 1 px box with its contents clipped): nothing on screen, nothing to scroll.
      if (clipped(el)) continue;
      if (getComputedStyle(el).position === 'fixed' || scrolls(el.parentElement)) continue;
      if (el.parentElement && el.parentElement !== main && out(el.parentElement) && !scrolls(el.parentElement.parentElement)) continue;
      const r = el.getBoundingClientRect();
      const name = (el.getAttribute('data-testid') || el.getAttribute('aria-label') || el.textContent || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 50);
      found.push(`<${el.tagName.toLowerCase()}> ${name} (${Math.round(r.left)}–${Math.round(r.right)} px)`);
    }
    return found;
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
        for (const href of ['/dashboard', ...hrefs.filter((h) => h !== '/dashboard'), ...(HUB_PAGES[person.email] ?? [])]) {
          const res = await gotoSettled(page, href);
          expect(res?.status() ?? 0, `${href} status`).toBeLessThan(500);
          await expect(page, `${href} is in the menu, so it must open`).not.toHaveURL(/\/access-denied/);
          await expectHealthy(page, href);
          await noSidewaysScroll(page, `${href} at ${width} px`);
          const wide = await widerThanScreen(page);
          if (wide.length) problems.push(`${href} at ${width} px: wider than the screen: ${wide.join('; ')}`);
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
