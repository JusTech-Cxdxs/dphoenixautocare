import { test, expect, type Page } from '@playwright/test';
import { decide, grantScopes, withheldFor, type PermissionKey, type Principal } from '../lib/authz/catalogue';
import { AREAS as ALL_AREAS, BOTH as ALL_BOTH, EVERYONE, SWITCHED_BY_MD } from '../lib/authz/page-areas';
import { opensForRoles } from '../lib/authz/page-table';
import { E2E_PASSWORD, MASTER, MATRIX_ADMIN, MATRIX_MD, who, type Person } from './people';
import { gotoSettled, menuLinks, signIn, watchServerErrors } from './helpers';
import { db } from './db';
import { inEdition, OFF_URL_PREFIXES, SECURITY_ENABLED } from './edition';

/**
 * Who sees what, signed in as each person in turn, on EVERY page:
 *
 *   MD (owner)        everything, Business Analytics and Settings included;
 *                     Users, Roles, the Recycle bin and Data Exchange are the MD's
 *   Administrator     the daily workshop and fleet work; no Users, Roles,
 *                     Recycle bin or Data Exchange (ever), and no Business
 *                     Analytics, settings or IT control room unless the MD
 *                     grants them
 *   Supervisor, Technician, Accounts (and Security, where that module is on):
 *                     their own work only
 *   Platform account  the IT control room and system settings only
 *
 * A blocked page typed into the address bar shows "You don't have access to
 * this page", never the page. The rules each check comes from are the
 * Authorization Catalogue's (lib/authz/catalogue.ts), and the business rules
 * above are pinned by name so a change to the catalogue cannot quietly change
 * them. The menu never offers a blocked page.
 */
test.describe.configure({ mode: 'serial' });

const AREAS = ALL_AREAS.filter((a) => inEdition(a.url));
const BOTH = ALL_BOTH.filter((a) => inEdition(a.url));
const PAGES = [...new Set([...AREAS.map((a) => a.url), ...BOTH.map((a) => a.url), ...EVERYONE])];

type Account = { label: string; email: string; password: string; roles: string[]; platform?: boolean; grants?: string[] };
const person = (label: string, p: Person, grants?: string[]): Account => ({ label, email: p.email, password: E2E_PASSWORD, roles: [p.role], grants });

const principal = (a: Account): Principal => ({
  userId: 'x', isSuperAdmin: Boolean(a.platform), roleSlugs: a.roles, branchId: 'b', departmentId: null,
  extraGrants: grantScopes(a.grants), withheld: a.platform ? undefined : withheldFor(a.roles, { frontDeskSeesMoney: true }, a.grants),
});
const may = (a: Account, url: string): boolean => {
  if (EVERYONE.includes(url)) return true;
  // A page the MD switches on or off for each role (the direct invoice): the organisation's list as seeded (the
  // defaults), as the server reads it (lib/authz/server, page-table opensForRoles).
  if (SWITCHED_BY_MD[url] && !a.platform && !a.roles.includes('owner')) return opensForRoles(a.roles, url);
  // A page listed in both maps needs the section's permission (any of) AND the pair's (all of).
  const both = BOTH.find((b) => b.url === url);
  const area = AREAS.find((x) => x.url === url);
  const allowedAll = !both || both.needs.every((k) => decide(principal(a), k).allowed);
  const allowedAny = !area || area.needs.some((k: PermissionKey) => decide(principal(a), k).allowed);
  return allowedAll && allowedAny;
};

const MD = person('MD', MATRIX_MD);
const ADMIN = person('Administrator', MATRIX_ADMIN);
const ADMIN_WITH_ANALYTICS = person('Administrator with Business Analytics granted', MATRIX_ADMIN, ['analytics']);
const PLATFORM: Account = { label: 'Platform account', email: MASTER.email, password: MASTER.password, roles: [], platform: true };
const ACCOUNTS: Account[] = [
  MD, ADMIN, ADMIN_WITH_ANALYTICS,
  person('Supervisor', who('workshop-supervisor')),
  person('Technician', who('technician')),
  person('Accounts', who('finance-officer')),
  ...(SECURITY_ENABLED ? [person('Security', who('security-officer'))] : []),
  PLATFORM,
];

/** The business rules, by name: whatever the catalogue says, these hold. */
const MUST: { who: Account; url: string; allowed: boolean }[] = [
  ...['/analytics', '/settings', '/roles', '/users', '/users/new', '/it', '/audit-logs', '/workshop/job-cards', '/fleet', '/notifications/broadcasts', '/recycle-bin', '/data-exchange', '/data-exchange/exports'].map((url) => ({ who: MD, url, allowed: true })),
  ...['/workshop/job-cards', '/workshop/customers', '/workshop/vehicles', '/fleet', '/crm', '/notifications/broadcasts', '/schedule'].map((url) => ({ who: ADMIN, url, allowed: true })),
  // The MD's: people, roles, the Recycle bin and Data Exchange (imports and exports).
  ...['/users', '/users/new', '/roles', '/permissions', '/recycle-bin', '/data-exchange', '/data-exchange/exports', '/data-exchange/new'].map((url) => ({ who: ADMIN, url, allowed: false })),
  ...['/analytics', '/settings', '/organisation', '/it', '/audit-logs', '/enyo/models'].map((url) => ({ who: ADMIN, url, allowed: false })),
  // Phase 5: Owed and overdue is the MD's alone (the Administrator never has it, whatever else is granted).
  { who: MD, url: '/workshop/owed', allowed: true },
  { who: ADMIN, url: '/workshop/owed', allowed: false },
  ...ACCOUNTS.filter((a) => ['Supervisor', 'Technician', 'Accounts'].includes(a.label)).map((who) => ({ who, url: '/workshop/owed', allowed: false })),
  // Stage 6: Purchase Requests for those who work them (the MD, the Administrator, Accounts); profit and cash for the MD alone.
  { who: MD, url: '/workshop/purchase-requests', allowed: true },
  { who: MD, url: '/workshop/profit', allowed: true },
  { who: ADMIN, url: '/workshop/purchase-requests', allowed: true },
  { who: ADMIN, url: '/workshop/profit', allowed: false },
  ...ACCOUNTS.filter((a) => a.label === 'Accounts').flatMap((who) => [{ who, url: '/workshop/purchase-requests', allowed: true }, { who, url: '/workshop/profit', allowed: false }]),
  ...ACCOUNTS.filter((a) => ['Supervisor', 'Technician'].includes(a.label)).flatMap((who) => ['/workshop/purchase-requests', '/workshop/profit'].map((url) => ({ who, url, allowed: false }))),
  { who: ADMIN_WITH_ANALYTICS, url: '/analytics', allowed: true },
  { who: ADMIN_WITH_ANALYTICS, url: '/settings', allowed: false },
  // Not even with every grant: the MD's areas stay the MD's.
  ...['/users', '/roles', '/recycle-bin', '/data-exchange'].map((url) => ({ who: person('Administrator with every grant', MATRIX_ADMIN, ['analytics', 'settings', 'it']), url, allowed: false })),
  ...['/it', '/settings', '/audit-logs'].map((url) => ({ who: PLATFORM, url, allowed: true })),
  ...['/analytics', '/workshop/job-cards', '/users', '/fleet', '/crm', '/notifications/broadcasts', '/recycle-bin', '/data-exchange'].map((url) => ({ who: PLATFORM, url, allowed: false })),
  ...ACCOUNTS.filter((a) => ['Supervisor', 'Technician', 'Accounts', 'Security'].includes(a.label)).flatMap((who) => ['/analytics', '/settings', '/users', '/it', '/notifications/broadcasts'].map((url) => ({ who, url, allowed: false }))),
  // Stage 6: the profit and cash reports are the MD's alone; a technician never opens Purchase Requests.
  { who: MD, url: '/workshop/profit', allowed: true },
  ...ACCOUNTS.filter((a) => a !== MD).map((who) => ({ who, url: '/workshop/profit', allowed: false })),
  { who: ADMIN, url: '/workshop/purchase-requests', allowed: true },
  ...ACCOUNTS.filter((a) => a.label === 'Technician').map((who) => ({ who, url: '/workshop/purchase-requests', allowed: false })),
];

test('the business rules agree with the catalogue', () => {
  const wrong = MUST.filter((m) => inEdition(m.url) && may(m.who, m.url) !== m.allowed).map((m) => `${m.who.label} ${m.url}: expected ${m.allowed ? 'allowed' : 'blocked'}`);
  expect(wrong, wrong.join('\n')).toEqual([]);
});

// The owner's decision (Stage 5): a company's credit terms are the MD's alone, whatever else is granted.
test('only the MD sets a company’s credit terms: no other role, not even with the permission granted', () => {
  const everyGrant = person('Administrator with every grant', MATRIX_ADMIN, ['analytics', 'settings', 'it', 'finance.credit_terms.set']);
  const others = [...ACCOUNTS.filter((a) => a !== MD), everyGrant, person('Manager', who('workshop-manager'), ['finance.credit_terms.set'])];
  expect(decide(principal(MD), 'finance.credit_terms.set').allowed).toBe(true);
  const wrong = others.filter((a) => decide(principal(a), 'finance.credit_terms.set').allowed).map((a) => a.label);
  expect(wrong, wrong.join('\n')).toEqual([]);
});

const accounts = [MATRIX_MD.email, MATRIX_ADMIN.email];
test.beforeAll(async () => {
  await db().user.updateMany({ where: { email: { in: accounts } }, data: { isActive: true, accessGrants: [] } });
});
test.afterAll(async () => {
  await db().user.updateMany({ where: { email: { in: accounts } }, data: { isActive: false, accessGrants: [] } });
});

async function opened(page: Page, url: string): Promise<'allowed' | 'blocked' | 'not found' | string> {
  const res = await page.request.get(url);
  const body = await res.text();
  if (res.status() >= 500) return `HTTP ${res.status()}`;
  if (/\/login|\/signed-out/.test(new URL(res.url()).pathname)) return 'signed out';
  if (/\/access-denied/.test(res.url()) || body.includes('/access-denied')) return 'blocked';
  if (res.status() === 404) return 'not found';
  return 'allowed';
}

for (const acct of ACCOUNTS) {
  test(`who sees what: ${acct.label}`, async ({ page }) => {
    test.setTimeout(300_000);
    const serverErrors = watchServerErrors(page);
    await db().user.updateMany({ where: { email: acct.email }, data: { accessGrants: acct.grants ?? [] } });
    await page.context().clearCookies();
    await signIn(page, acct.email, acct.password);

    const problems: string[] = [];
    for (const url of PAGES) {
      const want = may(acct, url) ? 'allowed' : 'blocked';
      const got = await opened(page, url);
      if (got !== want) problems.push(`${url}: ${got}, expected ${want}`);
    }
    // One blocked page in the browser: the plain words, never the page.
    const blocked = PAGES.find((u) => !may(acct, u));
    if (blocked) {
      await gotoSettled(page, blocked);
      await expect(page.getByRole('heading', { name: "You don't have access to this page" })).toBeVisible();
    }
    // The menu offers no blocked page.
    await gotoSettled(page, '/dashboard');
    const hrefs = await menuLinks(page).evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).getAttribute('href') ?? ''));
    for (const h of new Set(hrefs)) {
      const path = h.split(/[?#]/)[0]!;
      if (PAGES.includes(path) && !may(acct, path)) problems.push(`menu offers ${path}`);
    }
    // Switched-off parts of the app are not found, for everyone.
    // (Checked in the browser: "Page not found" can stream after a loading screen, with status 200.)
    for (const off of OFF_URL_PREFIXES.filter((u) => ['/branches', '/headquarters', '/security', '/support/assist'].includes(u))) {
      await gotoSettled(page, off);
      const answer = page.getByRole('heading', { name: 'Page not found' }).or(page.getByRole('heading', { name: "You don't have access to this page" }));
      const gone = await answer.first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
      if (!gone) problems.push(`${off}: opened, but it is switched off in this edition`);
    }
    expect(problems, problems.join('\n')).toEqual([]);
    expect(serverErrors(), 'document responses ≥ 500').toEqual([]);
    await db().user.updateMany({ where: { email: acct.email }, data: { accessGrants: [] } });
  });
}

test('the API refuses what the page refuses: the platform account and the fleet report', async ({ page }) => {
  await page.context().clearCookies();
  await signIn(page, MASTER.email, MASTER.password);
  const fleet = await db().customer.findFirst({ where: { customerType: 'ORGANIZATION' }, select: { id: true } });
  test.skip(!fleet, 'no client company to ask for');
  const res = await page.request.get(`/api/fleet/${fleet!.id}/report?format=pdf`);
  expect(res.status(), 'the platform account gets no fleet report').toBeGreaterThanOrEqual(400);
});

test('the Administrator still prints and shares one record, but takes no lists out', async ({ page }) => {
  await db().user.updateMany({ where: { email: MATRIX_ADMIN.email }, data: { isActive: true, accessGrants: [] } });
  await page.context().clearCookies();
  await signIn(page, MATRIX_ADMIN.email, E2E_PASSWORD);
  const fleet = await db().customer.findFirst({ where: { customerType: 'ORGANIZATION' }, select: { id: true } });
  if (fleet) {
    const report = await page.request.get(`/api/fleet/${fleet.id}/report?format=pdf`);
    expect(report.status(), 'one fleet report, printed by the Administrator').toBe(200);
  }
  const template = await page.request.get('/data-exchange/templates/customers');
  expect(template.status(), 'no Data Exchange template for the Administrator').toBeGreaterThanOrEqual(400);
});
