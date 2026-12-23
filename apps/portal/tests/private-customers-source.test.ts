import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ROLE_GRANTS, PERMISSIONS } from '../lib/authz/catalogue';
import { pageOpens } from '../lib/authz/page-areas';

/** Phase 2: private (VIP) customers and workshop numbers. Source-level leak checks and the permission shape. */
const PORTAL = join(__dirname, '..', '..', '..', '..', 'apps', 'portal');
const read = (p: string) => readFileSync(join(PORTAL, p), 'utf8');
function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (['node_modules', '.next', '.test-out', 'tests', 'e2e', 'test-results', 'prisma'].includes(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}
const sources = ['app', 'lib', 'components'].flatMap((d) => files(join(PORTAL, d)));
const rel = (p: string) => relative(PORTAL, p).replace(/\\/g, '/');

function braceEnd(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '{') depth++;
    else if (s[i] === '}' && --depth === 0) return i;
  }
  return -1;
}

test('every select that brings a customer\'s name brings the private flag with it', () => {
  const offenders: string[] = [];
  for (const f of sources) {
    const text = readFileSync(f, 'utf8');
    for (const m of text.matchAll(/\bcustomer\??:\s*\{\s*select:\s*\{/g)) {
      const open = m.index! + m[0].length - 1;
      const body = text.slice(open, braceEnd(text, open) + 1);
      if (/\bfullName:\s*true/.test(body) && !/\bisPrivate:\s*true/.test(body)) offenders.push(`${rel(f)}: ${body.slice(0, 80)}`);
    }
    for (const m of text.matchAll(/\bvehicle\??:\s*\{\s*select:\s*\{/g)) {
      const open = m.index! + m[0].length - 1;
      const body = text.slice(open, braceEnd(text, open) + 1);
      if (/\bplateNumber:\s*true/.test(body) && !(/\bisPrivate:\s*true/.test(body) && /\bworkshopNumber:\s*true/.test(body))) offenders.push(`${rel(f)}: ${body.slice(0, 80)}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('customer.private.view: the MD and the Administrator; customer.private.find: the MD only', () => {
  assert.ok('customer.private.view' in PERMISSIONS);
  assert.ok('customer.private.find' in PERMISSIONS);
  const grants = (slug: string) => new Set(Object.keys(ROLE_GRANTS[slug] ?? {}));
  assert.ok(grants('owner').has('customer.private.view'));
  assert.ok(grants('owner').has('customer.private.find'));
  assert.ok(grants('front-desk-admin').has('customer.private.view'));
  assert.ok(!grants('front-desk-admin').has('customer.private.find'));
  for (const slug of Object.keys(ROLE_GRANTS)) {
    if (slug === 'owner' || slug === 'front-desk-admin') continue;
    assert.ok(!grants(slug).has('customer.private.view'), `${slug} must not see private customers`);
    assert.ok(!grants(slug).has('customer.private.find'), `${slug} must not find private customers`);
  }
});

test('the quick check-in page needs both customer management and Job Card creation', () => {
  const both = new Set(['workshop.customer.manage', 'workshop.job_card.create']);
  const has = (slug: string) => { const g = new Set(Object.keys(ROLE_GRANTS[slug] ?? {})); return [...both].every((k) => g.has(k)); };
  assert.ok(has('owner'));
  assert.ok(has('front-desk-admin'));
  assert.ok(!has('technician'), 'a technician does not see quick check-in');
  assert.equal(typeof pageOpens, 'function');
  const areas = read('lib/authz/page-areas.ts');
  assert.match(areas, /'\/workshop\/walk-in',\s*needs: \['workshop\.customer\.manage', 'workshop\.job_card\.create'\]/);
  assert.match(read('app/(app)/workshop/walk-in/layout.tsx'), /workshop\.customer\.manage/);
  assert.match(read('app/(app)/workshop/walk-in/layout.tsx'), /workshop\.job_card\.create/);
  const action = read('lib/actions/walk-in.ts');
  assert.match(action, /workshop\.customer\.manage/);
  assert.match(action, /workshop\.job_card\.create/);
});

test('private numbers and workshop numbers are one UPDATE ... RETURNING inside the caller\'s transaction', () => {
  const src = read('lib/private-customers.ts');
  assert.match(src, /UPDATE "organisations" SET "privateClientSeq" = "privateClientSeq" \+ 1[^`]*RETURNING/);
  assert.match(src, /UPDATE "organisations" SET "vehicleNumberSeq" = "vehicleNumberSeq" \+ 1[^`]*RETURNING/);
  assert.match(src, /export async function nextPrivateNumber\(tx: Tx/);
  assert.match(src, /export async function nextWorkshopNumber\(tx: Tx/);
  const reg = read('lib/register-customer.ts');
  assert.match(reg, /nextPrivateNumber\(tx,/);
  assert.match(reg, /nextWorkshopNumber\(tx,/);
  assert.match(read('lib/actions/data-exchange.ts'), /nextWorkshopNumber\(tx, job\.organisationId\)/);
});

test('a private customer keeps their Client Portal, is never in a broadcast, and is reminded only when the MD says so', () => {
  const access = read('lib/customer-access.ts');
  assert.doesNotMatch(access, /customer\.isPrivate\) return/, 'a private customer is not cut off from the portal or its set-password link');
  assert.doesNotMatch(read('lib/register-customer.ts'), /portal: isPrivate/);
  const setPrivate = read('lib/actions/crm.ts').split('export async function setCustomerPrivate')[1]!.split('export async function setPrivateReminders')[0]!;
  assert.doesNotMatch(setPrivate, /isActive|customerSession|withdrawCustomerSetPasswordLinks/, 'marking private changes neither portal access nor sessions');
  const broadcast = read('lib/broadcast-delivery.ts');
  assert.equal((broadcast.match(/isPrivate: false/g) ?? []).length, 2, 'email and WhatsApp audiences both leave private customers out');
  assert.match(read('lib/service-reminders-core.ts'), /customer\.isPrivate && !vehicle\.customer\.privateReminders\) return;/);
  assert.doesNotMatch(read('../website/lib/customer-portal/session.ts'), /c\.isPrivate\) return/);
});

test('search, exports, bulk documents, the record picker and the audit trail leave private customers out unless found', () => {
  const search = read('lib/actions/search.ts');
  assert.match(search, /canFindPrivate/);
  assert.match(search, /isPrivate: false/);
  const kinds = read('lib/exports/kinds.ts');
  assert.ok((kinds.match(/withoutPrivateCustomers\(\)/g) ?? []).length >= 5);
  assert.match(kinds, /withoutPrivateVehicles\(\)/);
  assert.match(kinds, /hiddenCustomerIds/);
  assert.match(read('lib/exports/documents-server.ts'), /includePrivate/);
  assert.match(read('lib/mail/refs.ts'), /withoutPrivateCustomers\(\)/);
  assert.match(read('lib/record-resolver.ts'), /withoutPrivateCustomers\(\)/);
  assert.match(read('lib/actions/audit-logs.ts'), /privateAuditFence/);
  assert.match(read('lib/actions/vehicle-passport.ts'), /isPrivate && !reveal\) return null/);
});

test('plate-less vehicles are numbered and the number is shown wherever the plate is', () => {
  assert.match(read('lib/register-customer.ts'), /workshopNumber/);
  assert.match(read('lib/exports/kinds.ts'), /header: 'Workshop number'/);
  assert.match(read('lib/exports/kinds.ts'), /header: 'Plate'/);
  assert.match(read('app/(app)/organisation/page.tsx'), /data-testid="vehicle-prefix"/);
  assert.match(read('lib/actions/organisation.ts'), /updateVehicleNumberPrefix/);
});

test('every place that looks a customer up by name, phone or email for someone else leaves private customers out unless the person may find them', () => {
  // Each of these lists, pickers and autocompletes must carry the find rule (withoutPrivateCustomers, or the isPrivate: false filter).
  const guarded: [string, RegExp][] = [
    ['lib/actions/mail.ts', /withoutPrivateCustomers\(\)/],            // the mail recipient picker
    ['lib/actions/workshop.ts', /searchCustomers[\s\S]*withoutPrivateCustomers\(\)[\s\S]*listRecentCustomers[\s\S]*withoutPrivateCustomers\(\)/], // the Job Card and vehicle owner pickers
    ['lib/actions/crm.ts', /searchCrmCustomers[\s\S]*isPrivate: false/], // the broadcast / CRM picker
    ['lib/actions/data-requests.ts', /withoutPrivateCustomers\(\)/],    // the privacy desk's customer search
    ['lib/actions/support.ts', /withoutPrivateCustomers\(\)/],          // a support request linked to a customer by id or email
    ['lib/fleet-access.ts', /withoutPrivateCustomers\(\)[\s\S]*withoutPrivateCustomers\(\)/], // the fleet list and its names
    ['lib/mail/refs.ts', /withoutPrivateCustomers\(\)/],
    ['lib/record-resolver.ts', /withoutPrivateCustomers\(\)/],
    ['lib/actions/search.ts', /hidePrivate/],
    ['lib/broadcast-delivery.ts', /isPrivate: false/],
  ];
  for (const [file, rule] of guarded) assert.match(read(file), rule, `${file} leaves private customers out of its lookups`);
  assert.doesNotMatch(read('lib/actions/workshop.ts').split('export async function searchCustomers')[1]!.split('export type CreateCustomerInput')[0]!, /canRevealPrivate/, 'the pickers use the find permission (the MD), not the view permission');
});
