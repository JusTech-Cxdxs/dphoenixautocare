import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { decide, MD_ONLY_KEYS, withheldFor, type Principal } from '../lib/authz/catalogue';

/**
 * Front Desk (Admin) never opens the MD's areas: Users, Roles, the Recycle
 * bin and Data Exchange. The catalogue holds them back whatever the MD
 * grants, and no page or action in those areas lets a different permission
 * (such as recording payments) in through a side door.
 */
const APP = join(__dirname, '..', '..');
const src = (p: string) => readFileSync(join(APP, p), 'utf8');
const frontDesk = (grants: string[] = []): Principal => ({
  userId: 'u1', isSuperAdmin: false, roleSlugs: ['front-desk-admin'], branchId: 'b1', departmentId: null, organisationId: 'o1', orgBranchIds: ['b1'],
  withheld: withheldFor(['front-desk-admin'], { frontDeskSeesMoney: true }, grants),
});

test('the catalogue: Front Desk holds none of the MD-only permissions, with or without grants; the MD holds them all', () => {
  for (const grants of [[], ['analytics', 'settings', 'it']]) {
    for (const k of MD_ONLY_KEYS) assert.equal(decide(frontDesk(grants), k).allowed, false, `${k} (grants: ${grants.join(', ') || 'none'})`);
  }
  const md: Principal = { userId: 'u2', isSuperAdmin: false, roleSlugs: ['owner'], branchId: 'b1', departmentId: null, organisationId: 'o1', orgBranchIds: ['b1'] };
  for (const k of MD_ONLY_KEYS) assert.equal(decide(md, k).allowed, true, k);
  // Front Desk still records payments: that alone must not open Data Exchange.
  assert.equal(decide(frontDesk(), 'workshop.payment.record').allowed, true);
});

function pagesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(APP, dir))) {
    const p = join(dir, name);
    if (statSync(join(APP, p)).isDirectory()) out.push(...pagesUnder(p));
    else if (name === 'page.tsx' || name === 'route.ts') out.push(p);
  }
  return out;
}

test('every page and download in the MD areas is guarded by an MD-only permission (or by the action it calls)', () => {
  const MD_KEYS = /'(admin\.users\.manage|admin\.roles\.manage|admin\.recycle_bin\.manage|dataexchange\.[a-z_.]+)'/;
  const viaAction = /\b(importRowsPage|claimPart|getImportJob)\(/;
  const areas = ['users', 'roles', 'permissions', 'recycle-bin', 'data-exchange'].map((a) => `app/(app)/${a}`);
  const files = areas.flatMap(pagesUnder);
  assert.ok(files.length >= 20, 'the areas were found');
  for (const f of files) {
    const s = src(f);
    assert.ok(MD_KEYS.test(s) || viaAction.test(s), `${f} has an MD-only guard`);
    assert.ok(!/'workshop\.payment\.record'/.test(s), `${f}: recording payments never opens this page`);
  }
});

test('Data Exchange: Finance confirms import totals, but never through the Front Desk', () => {
  const actions = src('lib/actions/data-exchange.ts');
  assert.ok(!/allows\('workshop\.payment\.record'\)/.test(actions), 'Data Exchange asks financeConfirmsImports(), not the payment permission');
  assert.ok(!/authorize\('workshop\.payment\.record'/.test(actions), 'no payment permission lets anyone in');
  const server = src('lib/authz/server.ts');
  const fn = server.slice(server.indexOf('export async function financeConfirmsImports'), server.indexOf('export async function financeConfirmsImports') + 400);
  assert.match(fn, /withheld\?\.includes\('dataexchange\.import\.run'\)\) return false/);
});
