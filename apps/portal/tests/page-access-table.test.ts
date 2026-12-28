/**
 * The page-by-role table (docs/ROLES_AND_ACCESS.md) is worked out from the code, and the code is checked against itself:
 *
 *  - every page of the staff portal (app/(app)/**\/page.tsx) has an access rule in lib/authz/page-areas.ts, or is open to
 *    everyone on purpose; a page added without one fails here;
 *  - the guard each page calls agrees with that rule (the same permissions), so the page, the menu, the hub cards and the
 *    table never tell different stories;
 *  - the table in the docs is exactly what the code gives (WRITE_ROLE_TABLE=1 rewrites it);
 *  - every printed page and PDF checks the money / contact permissions it shows.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { EVERYONE, RECORD_PAGES, SWITCHED_BY_MD, ruleFor } from '../lib/authz/page-areas';
import { opensFor, opensForRoles, renderPageTable, TABLE_ROLES } from '../lib/authz/page-table';
import { decide, NEVER_CONTINUES_WITHOUT_APPROVAL, PERMISSIONS, withheldFor, type PermissionKey } from '../lib/authz/catalogue';

const portal = join(__dirname, '..', '..');
const root = join(portal, 'app', '(app)');
const docs = join(portal, '..', '..', 'docs', 'ROLES_AND_ACCESS.md');

function pagesUnder(dir: string, name: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? pagesUnder(p, name) : f === name ? [p] : [];
  });
}
const urlOf = (file: string): string => '/' + relative(root, file).split(sep).slice(0, -1).filter((s) => !(s.startsWith('(') && s.endsWith(')'))).join('/');
const FILES = pagesUnder(root, 'page.tsx').sort();
const PAGES = FILES.map(urlOf).map((u) => (u === '/' ? '/' : u));

/** Pages every signed-in person may open, on purpose, that are not in the "everyone" list of the map: each says why. */
const OPEN_ON_PURPOSE: Record<string, string> = {
  '/access-denied': 'where a refusal lands',
  '/support/features': 'the guide: each card inside is offered by the same rule as its page',
  '/support/help/[id]': 'a help article',
  '/profile/enyo': 'the person’s own assistant preferences',
  '/reminders/new': 'the person’s own reminders',
  '/reminders/[id]/edit': 'the person’s own reminders',
  '/security': 'the Security hub: opens for people who may see it, else sends to exit passes (this module is off in this edition)',
  '/security/exit-passes': 'every staff member’s own exit passes (module off in this edition)', '/security/exit-passes/new': 'own exit pass', '/security/exit-passes/[id]': 'own exit pass',
  '/security/my-visitors': 'the person’s own expected visitors (module off in this edition)',
  '/roadmap': 'the roadmap, read by everyone (off in this edition)', '/roadmap/[module]': 'the roadmap, read by everyone (off in this edition)',
  '/support/assist': 'checks the person’s own assisted-session invitation (off in this edition)',
  '/support/speak-up': 'every staff member may raise a concern (off in this edition)',
  '/mail': 'the person’s own mailbox', '/mail/compose': 'the person’s own mailbox', '/mail/connect': 'the person’s own mailbox', '/mail/consent': 'the person’s own mailbox', '/mail/settings': 'the person’s own mailbox',
};

test('every page of the staff portal has an access rule, or is open to everyone on purpose', () => {
  const missing = PAGES.filter((u) => !ruleFor(u) && !EVERYONE.includes(u) && !(u in OPEN_ON_PURPOSE));
  assert.deepEqual(missing, [], `pages with no rule in lib/authz/page-areas.ts (add one, or say why it is open to everyone):\n${missing.join('\n')}`);
  // The reverse: a rule for a page that does not exist is a stale line.
  const real = new Set(PAGES);
  const asPattern = (u: string) => u.replace(/\[[^\]]+\]/g, '[x]');
  const realPatterns = new Set(PAGES.map(asPattern));
  const stale = RECORD_PAGES.map((r) => r.url).filter((u) => !real.has(u) && !realPatterns.has(asPattern(u)));
  assert.deepEqual(stale, [], `record rules for pages that do not exist:\n${stale.join('\n')}`);
});

/** The permissions a page's guard names, from its source. null: no guard call found. */
function guardOf(src: string): { route?: string; any: string[]; all: string[] } | null {
  const route = /layoutGuardRoute\('([^']+)'/.exec(src);
  if (route) return { route: route[1], any: [], all: [] };
  const any = /layoutGuardAny\(\[([^\]]*)\]/.exec(src);
  const one = /layoutGuard(?:OrganisationWide)?\('([a-z_.]+)'/.exec(src);
  const keys = (list: string) => [...list.matchAll(/'([a-z_.]+)'/g)].map((m) => m[1]!);
  if (any) return { any: keys(any[1]!), all: [] };
  if (one) return { any: [one[1]!], all: [] };
  return null;
}

test('the guard each page calls agrees with its rule in the access map', () => {
  const problems: string[] = [];
  for (const file of FILES) {
    const url = urlOf(file);
    const g = guardOf(readFileSync(file, 'utf8'));
    if (!g) continue;
    const rule = ruleFor(url);
    if (g.route) {
      const norm = (u: string) => u.replace(/\[[^\]]+\]/g, '[x]');
      if (norm(g.route) !== norm(url)) problems.push(`${url}: guards the address ${g.route}`);
      continue;
    }
    if (!rule) { problems.push(`${url}: has a guard (${g.any.join(', ')}) but no rule in page-areas`); continue; }
    const want = [...rule.any].sort().join(',');
    const have = [...g.any].sort().join(',');
    if (rule.any.length && want !== have && !rule.all.length) problems.push(`${url}: the page asks for ${have}, the map says ${want}`);
  }
  assert.deepEqual(problems, [], problems.join('\n'));
});

const BEGIN = '<!-- page-table:begin (generated: WRITE_ROLE_TABLE=1 npm test --workspace=apps/portal) -->';
const END = '<!-- page-table:end -->';

test('the page-by-role table in docs/ROLES_AND_ACCESS.md is what the code says', () => {
  const table = renderPageTable(PAGES);
  const text = readFileSync(docs, 'utf8');
  const has = text.includes(BEGIN) && text.includes(END);
  const block = `${BEGIN}\n\n${table}\n\n${END}`;
  if (process.env.WRITE_ROLE_TABLE === '1') {
    const next = has ? text.slice(0, text.indexOf(BEGIN)) + block + text.slice(text.indexOf(END) + END.length) : text;
    if (next !== text) writeFileSync(docs, next);
    assert.ok(has, 'add the two markers to docs/ROLES_AND_ACCESS.md where the table belongs');
    return;
  }
  assert.ok(has, 'docs/ROLES_AND_ACCESS.md has no generated page table: run WRITE_ROLE_TABLE=1 npm test');
  const current = text.slice(text.indexOf(BEGIN), text.indexOf(END) + END.length);
  assert.equal(current, block, 'the table in docs/ROLES_AND_ACCESS.md is out of date: run WRITE_ROLE_TABLE=1 npm test --workspace=apps/portal, and read the diff');
});

test('the business rules hold in the table, by name', () => {
  const opens = (role: string, url: string) => opensFor(role, url);
  // MD and Administrator keep everything the daily work needs; the MD's own areas stay the MD's.
  for (const url of ['/workshop/job-cards', '/workshop/customers', '/workshop/vehicles', '/workshop/refunds', '/workshop/custody', '/workshop/service-tracker', '/fleet', '/crm']) {
    assert.equal(opens('owner', url), 'yes', `MD ${url}`);
    assert.equal(opens('front-desk-admin', url), 'yes', `Administrator ${url}`);
  }
  for (const url of ['/users', '/roles', '/recycle-bin', '/data-exchange']) assert.equal(opens('front-desk-admin', url), 'no', `Administrator ${url}`);
  assert.equal(opens('front-desk-admin', '/workshop/job-cards/[id]/release'), 'no', 'release is the MD’s alone');
  assert.equal(opens('owner', '/workshop/job-cards/[id]/release'), 'yes');
  // A technician works only their own jobs: no customer or vehicle lists, no custody, refunds, tracker, CRM, fleet, check-in, release.
  for (const url of ['/workshop/customers', '/workshop/vehicles', '/workshop/custody', '/workshop/vehicle-service-custody', '/workshop/refunds', '/workshop/service-tracker', '/crm', '/fleet', '/workshop/job-cards/[id]/check-in', '/workshop/job-cards/[id]/release', '/workshop/job-cards/[id]/revisions']) {
    assert.equal(opens('technician', url), 'no', `technician ${url}`);
  }
  for (const url of ['/workshop/job-cards', '/workshop/job-cards/[id]', '/workshop/job-cards/[id]/examination', '/workshop/vehicle-service/[id]/inspection']) assert.equal(opens('technician', url), 'yes', `technician ${url}`);
  assert.equal(opens('technician', '/vehicles/[vin]'), 'own jobs');
  // A supervisor sees the jobs they supervise; no customer or vehicle lists either.
  for (const url of ['/workshop/customers', '/workshop/vehicles', '/workshop/custody', '/workshop/refunds']) assert.equal(opens('workshop-supervisor', url), 'no', `supervisor ${url}`);
  assert.equal(opens('workshop-supervisor', '/vehicles/[vin]'), 'own jobs');
  // Accounts: money, refunds and jobs; no customer or vehicle lists.
  assert.equal(opens('finance-officer', '/workshop/refunds'), 'yes');
  for (const url of ['/workshop/customers', '/workshop/vehicles']) assert.equal(opens('finance-officer', url), 'no', `accounts ${url}`);
  assert.equal(opens('finance-officer', '/vehicles/[vin]'), 'no', 'no vehicle page for Accounts');
  // The table covers every role the roles page offers, and the platform account.
  assert.ok(TABLE_ROLES.length >= 18);
});

test('every printed page and PDF checks what it shows: money and contact details are cut for people who may not see them', () => {
  const printRoot = join(portal, 'app', 'print');
  const prints = pagesUnder(printRoot, 'page.tsx');
  assert.ok(prints.length > 0);
  // Printed pages with no money or contact details: the data call checks the person (sign-in and what they may reach) — the
  // security passes and warranty prints belong to modules that are off in this edition, the label pages check the print permission.
  const open = new Set(['contractor-pass', 'exit-pass', 'road-test', 'vehicle-exit', 'visitor-pass', 'warranty', 'warranty-claims', 'vehicle-inspections', 'vehicle-traveller', 'pdi-certificate', 'vehicle-label', 'vehicle-labels']);
  const unguarded = prints.filter((f) => !readFileSync(f, 'utf8').includes('printGuard(') && !relative(printRoot, f).split(sep).some((s) => open.has(s)));
  assert.deepEqual(unguarded.map((f) => relative(portal, f)), [], 'print pages with no access check');
  // The documents that carry prices say so in their guard.
  for (const p of ['job-cards/[id]/page.tsx', 'job-cards/[id]/estimate/page.tsx', 'job-cards/[id]/release/page.tsx', 'invoices/[id]/page.tsx', 'receipts/[id]/page.tsx', 'refunds/[id]/page.tsx', 'vehicle-service/[id]/page.tsx', 'vehicle-service/[id]/estimate/page.tsx']) {
    const f = join(printRoot, p);
    assert.ok(existsSync(f), p);
    assert.match(readFileSync(f, 'utf8'), /printGuard\(\{[^}]*(workshop\.job_card\.money|workshop\.vehicle\.release)/, `${p} needs the money permission`);
  }
  const pdf = readFileSync(join(portal, 'app', 'api', 'documents', 'pdf', 'route.ts'), 'utf8');
  assert.match(pdf, /workshop\.job_card\.money/);
  assert.match(pdf, /workshop\.customer\.contact/);
});

test('a person with several roles gets what their roles allow together (the union): every permission, every page, release still the MD’s', () => {
  const slugs = TABLE_ROLES.map((r) => r.slug);
  const principal = (roles: string[]) => ({ userId: 'x', isSuperAdmin: false, roleSlugs: roles, branchId: 'b', departmentId: null, withheld: withheldFor(roles, { frontDeskSeesMoney: true }, []) });
  const keys = Object.keys(PERMISSIONS) as PermissionKey[];
  const offKeys: string[] = [];
  const lostPages: string[] = [];
  // "If MD" (Phase 5: only once the MD switches it on for the role) is not a page the role opens by itself.
  const opensAlone = (slug: string, url: string) => !['no', 'off', 'switched'].includes(opensFor(slug, url));
  for (let i = 0; i < slugs.length; i++) for (let j = i + 1; j < slugs.length; j++) {
    const [a, b] = [slugs[i]!, slugs[j]!];
    // Every permission either role allows, the pair allows; nothing neither allows.
    for (const k of keys) {
      const either = decide(principal([a]), k).allowed || decide(principal([b]), k).allowed;
      if (decide(principal([a, b]), k).allowed !== either) offKeys.push(`${a} + ${b}: ${k}`);
    }
    // Every page either role opens, the pair opens. (A page needing two permissions opens for a pair holding one each: that is the union too.)
    for (const url of PAGES) {
      if (!(opensAlone(a, url) || opensAlone(b, url)) || opensForRoles([a, b], url)) continue;
      // Known, and narrower rather than wider: "own jobs" pages for a role that sees only its own jobs, paired with a role that
      // sees every job card but not the page (Accounts): the pair sees no vehicle page rather than every vehicle's.
      if (url === '/vehicles/[vin]' && [a, b].some((r) => opensFor(r, url) === 'own jobs')) continue;
      // The owner's rule, narrower on purpose: a page the MD switches for each role (the direct invoice) never opens for
      // someone who also holds a role that works on the vehicle (a technician, the IT administrator), whatever else they hold.
      if (SWITCHED_BY_MD[url] && [a, b].some((r) => NEVER_CONTINUES_WITHOUT_APPROVAL.includes(r))) continue;
      lostPages.push(`${a} + ${b}: ${url}`);
    }
  }
  assert.deepEqual(offKeys.slice(0, 20), [], `${offKeys.length} permissions disagree with the union of the two roles`);
  assert.deepEqual(lostPages.slice(0, 20), [], `${lostPages.length} pages a role opens are lost when it is paired`);
  // Release stays the MD's: no pair of roles without the MD opens it.
  for (const a of slugs) for (const b of slugs) if (a !== 'owner' && b !== 'owner') assert.equal(opensForRoles([a, b], '/workshop/job-cards/[id]/release'), false, `${a} + ${b} must not release`);
});
