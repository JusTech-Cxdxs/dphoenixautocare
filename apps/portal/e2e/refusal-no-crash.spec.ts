import { test, expect, type Page } from '@playwright/test';
import { AREAS, BOTH } from '../lib/authz/page-areas';
import { opensFor } from '../lib/authz/page-table';
import { E2E_PASSWORD, PEOPLE, SCOPE_ADMIN, SCOPE_MD, who, type Person } from './people';
import { BROKEN_PAGE_TEXT, signIn } from './helpers';
import { inEdition } from './edition';
import { scopePeopleOff, scopePeopleOn } from './scope';

/**
 * Signed in as every role in turn, every page the role may not open ends on "You don't have access to this page": no crash
 * screen, no Next error overlay, no server error, and no React error #310 in the browser log (a guard that threw while the page
 * streamed in used to cause it). The pages are the ones the access map names, so a page added to the map is covered at once;
 * `opensFor` is the same rule as the table in docs/ROLES_AND_ACCESS.md.
 */
test.describe.configure({ mode: 'serial' });
test.beforeAll(scopePeopleOn);
test.afterAll(scopePeopleOff);

const URLS = [...new Set([...AREAS, ...BOTH].map((a) => a.url))].filter((u) => inEdition(u) && !u.includes('['));
const ROLES: Person[] = [
  SCOPE_ADMIN,
  ...['receptionist', 'workshop-supervisor', 'technician', 'workshop-manager', 'finance-officer', 'customer-care', 'department-head', 'calendar-user', 'broadcaster', 'scheduling-admin']
    .map((r) => PEOPLE.find((p) => p.role === r)).filter((p): p is Person => Boolean(p)),
];
/** The pages in the browser (the rest are asked for directly): the first few that the role is refused, and always the shared ones. */
const IN_BROWSER = 8;

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

for (const person of ROLES) {
  test(`${person.role}: every page they may not open refuses cleanly`, async ({ page }) => {
    test.setTimeout(420_000);
    const errors = collectErrors(page);
    await page.context().clearCookies();
    await signIn(page, person.email, E2E_PASSWORD);
    const blocked = URLS.filter((u) => opensFor(person.role, u) === 'no');
    expect(blocked.length, `${person.role} is refused something`).toBeGreaterThan(0);

    const problems: string[] = [];
    for (const u of blocked) {
      const res = await page.request.get(u);
      const body = await res.text();
      if (res.status() >= 500) problems.push(`${u}: HTTP ${res.status()}`);
      else if (!(/\/access-denied/.test(res.url()) || body.includes('/access-denied'))) problems.push(`${u}: not refused (HTTP ${res.status()})`);
      if (BROKEN_PAGE_TEXT.some((t) => body.includes(t))) problems.push(`${u}: shows a crash text`);
    }
    expect(problems, problems.join('\n')).toEqual([]);

    for (const u of blocked.slice(0, IN_BROWSER)) {
      for (let i = 0; i < 2; i += 1) {
        await page.goto(u);
        await expect(page.getByRole('heading', { name: "You don't have access to this page" }), u).toBeVisible({ timeout: 20_000 });
        await expect(page.locator('nextjs-portal'), `${u}: error overlay`).toHaveCount(0);
        for (const t of BROKEN_PAGE_TEXT) await expect(page.locator('body'), `${u}: "${t}"`).not.toContainText(t, { timeout: 500 });
      }
    }
    const react310 = errors.filter((e) => /Minified React error #310|rendered more hooks/i.test(e));
    expect(react310, 'React error #310 in the browser log').toEqual([]);
  });
}

// The release page says so in plain words (it used to say "Page not found").
test('the release page refuses a person who may not release, in the words every refusal uses', async ({ page }) => {
  await page.context().clearCookies();
  await signIn(page, SCOPE_ADMIN.email, E2E_PASSWORD);
  await page.goto('/workshop/job-cards/does-not-matter/release');
  await expect(page.getByRole('heading', { name: "You don't have access to this page" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('heading', { name: 'Page not found' })).toHaveCount(0);
});

// The pages that send the person on (a page with no content of its own) must not do it by throwing a redirect while they stream in:
// that logged React error #310 in the browser, every time.
const MOVES: { person: Person; from: string; to: RegExp }[] = [
  { person: SCOPE_MD, from: '/data-exchange/new', to: /\/data-exchange$/ },
  { person: who('administrator'), from: '/data-exchange/new', to: /\/data-exchange$/ },
  { person: SCOPE_MD, from: '/users?add=1', to: /\/users\/new$/ },
  { person: SCOPE_ADMIN, from: '/workshop/customers', to: /\/crm$/ },
  { person: who('receptionist'), from: '/workshop/customers', to: /\/crm$/ },
];
for (const m of MOVES) {
  test(`${m.person.role} pastes ${m.from}: it moves on, with no React error #310`, async ({ page }) => {
    const errors = collectErrors(page);
    await page.context().clearCookies();
    await signIn(page, m.person.email, E2E_PASSWORD);
    for (let i = 0; i < 3; i += 1) {
      await page.goto(m.from);
      await expect(page).toHaveURL(m.to, { timeout: 20_000 });
      await expect(page.locator('nextjs-portal')).toHaveCount(0);
    }
    const bad = errors.filter((e) => /Minified React error #310|rendered more hooks/i.test(e));
    expect(bad, `React error #310 after ${m.from}`).toEqual([]);
  });
}
