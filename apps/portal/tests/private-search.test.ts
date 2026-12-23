import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { privateNumberMatch, searchFenceFor, typedPrivateNumber } from '../lib/private-mask';

/**
 * Phase 4, round 2: a search never confirms that someone is a private customer. For a viewer who may not
 * find private customers (everyone but the MD), a private customer's name, phone, email and plate are never
 * matched; the record is still found by its own numbers (the job, the P-number, the workshop number).
 */
const PORTAL = join(__dirname, '..', '..', '..', '..', 'apps', 'portal');
function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (['node_modules', '.next', '.test-out', 'tests', 'e2e', 'test-results', 'prisma'].includes(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}
const rel = (p: string) => relative(PORTAL, p).replace(/\\/g, '/');

test('the search fence: nothing for someone who may find private customers; private customers and their vehicles left out for anyone else', () => {
  assert.deepEqual(searchFenceFor(true), { customer: {}, vehicle: {} });
  assert.deepEqual(searchFenceFor(false), { customer: { isPrivate: false }, vehicle: { isPrivate: false, NOT: { customer: { isPrivate: true } } } });
});

test('a P-number typed into a search is read however it is written; nothing else is', () => {
  for (const [typed, n] of [['P-0001', 1], ['p1', 1], ['P 12', 12], [' p-000123 ', 123], ['P0042', 42]] as const) assert.equal(typedPrivateNumber(typed), n, typed);
  for (const typed of ['', 'P', 'P-', 'P-0000', 'PX-1', 'Peter', '0001', 'P-1234567', 'JC-2026-000001', null, undefined]) assert.equal(typedPrivateNumber(typed), null, String(typed));
  assert.deepEqual(privateNumberMatch('P-0007'), [{ isPrivate: true, privateNumber: 7 }]);
  assert.deepEqual(privateNumberMatch('Ada'), []);
});

// The query builders that put a customer's name or a vehicle's plate or VIN into a search. Each one carries the
// fence (privateSearchFence, spread in as `.customer` / `.vehicle`), or the whole query leaves private customers out.
const WHOLE_QUERY_FENCED: Record<string, string> = {
  // Exports leave private customers and their vehicles out altogether (withoutPrivateCustomers / withoutPrivateVehicles).
  'lib/exports/kinds.ts': 'withoutPrivate',
};
test('every search on a customer\'s name or a vehicle\'s plate or VIN carries the private-customer fence', () => {
  const offenders: string[] = [];
  for (const f of ['app', 'lib', 'components'].flatMap((d) => files(join(PORTAL, d)))) {
    const text = readFileSync(f, 'utf8');
    const name = rel(f);
    for (const m of text.matchAll(/\{ (customer|vehicle): \{ (fullName|phone|email|plateNumber|chassisNumber): \{ (contains|startsWith|equals):[^}]*\}([^}]*)\}/g)) {
      const rest = m[4] ?? '';
      if (/privateSearchFence|\b(f|fence)\.(customer|vehicle)\b|isPrivate: false/.test(rest)) continue;
      const whole = WHOLE_QUERY_FENCED[name];
      if (whole && text.includes(whole)) continue;
      offenders.push(`${name}: ${m[0].slice(0, 90)}`);
    }
  }
  assert.deepEqual(offenders, []);
});
