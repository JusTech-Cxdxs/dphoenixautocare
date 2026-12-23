/**
 * The clean start: empty the live database once, start fresh, and never a
 * demo again.
 *
 *  1. scripts/reset/empty-application-tables.sql empties every table of the
 *     application (every Prisma model) and nothing else, in one transaction,
 *     through the audit trail's own maintenance switch.
 *  2. The first install (scripts/first-install.js) makes the real
 *     organisation and the platform account only on a database with no
 *     organisation, before the demo step, and never silently.
 *  3. The demo is made, loaded, refreshed or added to only while BOTH
 *     DEMO_STAFF_PASSWORD is set AND DEMO_LOAD is not "off" — every way in.
 *  4. Numbers on a fresh database start at 1: the platform account never
 *     takes a staff number.
 * The whole thing end to end: e2e/clean-start.spec.ts (on a reset copy).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { demoLoadAllowed, demoOffReason, pulseEnabled } from '../lib/demo/pulse-core';
import { formatEmployeeId, uniqueBranchPrefixes } from '../lib/employee-id';

const ROOT = join(__dirname, '..', '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const noComments = (sql: string) => sql.replace(/--.*$/gm, '');

/** Every table the schema makes: each model's @@map name (or its own name). */
function schemaTables(): string[] {
  const schema = read('packages/database/prisma/schema.prisma');
  const out: string[] = [];
  for (const m of schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) out.push(/@@map\("([^"]+)"\)/.exec(m[2]!)?.[1] ?? m[1]!);
  return out;
}

/** The names between the -- tables:begin and -- tables:end markers of the reset script. */
function resetList(): string[] {
  const sql = read('scripts/reset/empty-application-tables.sql');
  const block = sql.slice(sql.indexOf('-- tables:begin'), sql.indexOf('-- tables:end'));
  return [...block.matchAll(/^\s*'([a-z0-9_]+)',?\s*$/gm)].map((m) => m[1]!);
}

test('the reset script names every table of the schema — a model added to schema.prisma but missing from the list fails here', () => {
  const tables = schemaTables();
  assert.ok(tables.length >= 150, `the schema has ${tables.length} models`);
  const list = resetList();
  const missing = tables.filter((t) => !list.includes(t));
  assert.deepEqual(missing, [], `add these tables to scripts/reset/empty-application-tables.sql: ${missing.join(', ')}`);
  // Sorted, no repeats, plain table names only.
  assert.deepEqual(list, [...new Set(list)].sort());
  for (const t of list) assert.match(t, /^[a-z][a-z0-9_]*$/);
  // The sign-in tables (Better Auth, staff and Client Portal) are in it.
  for (const t of ['users', 'sessions', 'accounts', 'verifications', 'customer_sessions', 'customer_accounts', 'customer_verifications', 'audit_logs', 'organisations', 'demo_records']) assert.ok(list.includes(t), t);
});

test('the reset script empties only the listed public tables, in one transaction, through the audit maintenance switch; nothing of Supabase, cron, Vault or storage; nothing dropped', () => {
  const raw = read('scripts/reset/empty-application-tables.sql');
  const sql = noComments(raw);
  // It begins by saying what it does and what it never touches.
  assert.match(raw.slice(0, 400), /EMPTY THE APPLICATION'S TABLES/);
  assert.match(raw, /WHAT IT NEVER TOUCHES[\s\S]*"cron" schema[\s\S]*Vault[\s\S]*"storage"[\s\S]*extensions/);
  // One transaction, the guard switched on for it only (no trigger disabled).
  assert.equal(sql.match(/^BEGIN;/gm)?.length, 1);
  assert.equal(sql.match(/^COMMIT;/gm)?.length, 1);
  assert.match(sql, /SET LOCAL ejo\.audit_maintenance = 'on';/);
  assert.ok(sql.indexOf("SET LOCAL ejo.audit_maintenance = 'on';") < sql.indexOf('TRUNCATE'));
  assert.doesNotMatch(sql, /DISABLE\s+TRIGGER|session_replication_role/i);
  // The guard the switch opens is the real one (BEFORE TRUNCATE, allowed only with the setting on).
  const guard = read('scripts/postdeploy/0005-audit-log-append-only.sql');
  assert.match(guard, /current_setting\('ejo\.audit_maintenance', true\) = 'on'/);
  assert.match(guard, /BEFORE TRUNCATE ON "audit_logs"/);
  // TRUNCATE … RESTART IDENTITY CASCADE, of public.<listed table> only, and a stop if CASCADE would reach another table.
  assert.match(sql, /'TRUNCATE TABLE '[\s\S]*format\('public\.%I', n\)[\s\S]*' RESTART IDENTITY CASCADE'/);
  assert.match(sql, /RAISE EXCEPTION 'Stopped, nothing was emptied/);
  assert.match(sql, /to_regclass\(format\('public\.%I', n\)\) IS NOT NULL/);
  // Never anything else.
  assert.doesNotMatch(sql, /\b(DROP|DELETE\s+FROM|ALTER\s+TABLE|ALTER\s+EXTENSION|cron\.|vault\.|storage\.|auth\.|realtime\.)/i);
  assert.equal(sql.match(/TRUNCATE/g)?.length, 1);
  // Ends with the check: every public table and its rows.
  assert.match(sql.trim().split(/;\s*$/m).filter(Boolean).pop()!, /SELECT t\.tablename AS table_name[\s\S]*FROM pg_tables t\s+WHERE t\.schemaname = 'public'/);
});

test('the first install runs only on a database with no organisation, and an empty database without the platform account settings stops the deploy with the reason', () => {
  const requireJs = createRequire(__filename);
  const { firstInstallPlan } = requireJs(join(ROOT, 'scripts', 'first-install.js')) as { firstInstallPlan: (n: number, env?: Record<string, string | undefined>) => { action: string; why: string } };
  const env = { MASTER_ADMIN_EMAIL: 'platform@e2e.test', MASTER_ADMIN_PASSWORD: 'not-a-real-one' };
  assert.equal(firstInstallPlan(1, env).action, 'skip');
  assert.equal(firstInstallPlan(2, {}).action, 'skip', 'an existing database is never touched, whatever is set');
  assert.match(firstInstallPlan(2, env).why, /already has 2 organisations; nothing is created or changed/);
  assert.equal(firstInstallPlan(0, env).action, 'install');
  const fail = firstInstallPlan(0, { MASTER_ADMIN_EMAIL: 'platform@e2e.test', MASTER_ADMIN_PASSWORD: '  ' });
  assert.equal(fail.action, 'fail');
  assert.match(fail.why, /MASTER_ADMIN_PASSWORD is not set/);
  assert.match(firstInstallPlan(0, {}).why, /MASTER_ADMIN_EMAIL and MASTER_ADMIN_PASSWORD are not set/);

  const src = read('scripts/first-install.js');
  // What it makes: the seed (organisation, workshop, departments, roles, platform account), every role, the post-deploy SQL once more.
  assert.ok(src.indexOf("plan.action === 'skip'") < src.indexOf('npx tsx packages/database/prisma/seed.ts'), 'decides before writing anything');
  assert.match(src, /scripts\/v24-roles\.sql/);
  assert.match(src, /applyPostdeploySql\(\)/);
  assert.match(src, /SELECT count\(\*\)::int AS n FROM "organisations"/);
  // Loud, never silent: a failure exits non-zero.
  assert.equal(src.match(/process\.exit\(1\)/g)?.length, 4);
  assert.doesNotMatch(src, /console\.[a-z]+\([^)]*(MASTER_ADMIN_PASSWORD|MASTER_ADMIN_EMAIL)\s*\}/);

  // The deploy: schema → post-deploy SQL → first install → (gated) demo. A failed first install stops it.
  const deploy = read('scripts/db-push-if-vercel.js');
  const i = (s: string) => { const at = deploy.indexOf(s); assert.ok(at > 0, s); return at; };
  assert.ok(i('execSync(`npx prisma db push') < i('applyPostdeploySql();'));
  assert.ok(i('applyPostdeploySql();') < i("execSync('node scripts/first-install.js'"));
  assert.ok(i("execSync('node scripts/first-install.js'") < i('npx tsx apps/portal/scripts/demo-people.ts'));
  assert.match(deploy, /first install did not finish[\s\S]{0,120}process\.exit\(1\)/);
  // vercel:portal still runs the deploy step before the build (and the seed step after it, which only adds what is missing).
  const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
  assert.match(pkg.scripts['vercel:portal']!, /node scripts\/db-push-if-vercel\.js && node scripts\/seed-if-vercel\.js && npm run build --workspace=apps\/portal/);
});

test('the demo is switched on only while BOTH DEMO_STAFF_PASSWORD is set AND DEMO_LOAD is not off; the deploy keeps the same rule', () => {
  const pw = 'set-for-the-test';
  assert.equal(demoLoadAllowed({ DEMO_STAFF_PASSWORD: pw }), true, 'today\'s live settings: the demo keeps working');
  assert.equal(demoLoadAllowed({ DEMO_STAFF_PASSWORD: pw, DEMO_LOAD: 'on' }), true);
  assert.equal(demoLoadAllowed({ DEMO_STAFF_PASSWORD: pw, DEMO_LOAD: ' OFF ' }), false);
  assert.equal(demoLoadAllowed({}), false);
  assert.equal(demoLoadAllowed({ DEMO_STAFF_PASSWORD: '   ' }), false);
  assert.equal(demoLoadAllowed({ DEMO_LOAD: 'on' }), false);
  assert.equal(demoOffReason({ DEMO_STAFF_PASSWORD: pw }), null);
  assert.match(demoOffReason({})!, /DEMO_STAFF_PASSWORD is not set/);
  assert.match(demoOffReason({ DEMO_STAFF_PASSWORD: pw, DEMO_LOAD: 'off' })!, /DEMO_LOAD=off/);
  // The daily pulse follows it.
  assert.equal(pulseEnabled({}), false);
  assert.equal(pulseEnabled({ DEMO_STAFF_PASSWORD: pw, DEMO_LOAD: 'off' }), false);
  assert.equal(pulseEnabled({ DEMO_STAFF_PASSWORD: pw }), true);

  // The deploy (plain JavaScript) has the same two conditions, checked before it runs anything of the demo.
  const deploy = read('scripts/db-push-if-vercel.js');
  assert.match(deploy, /const demoLoadOff = \(process\.env\.DEMO_LOAD \|\| ''\)\.trim\(\)\.toLowerCase\(\) === 'off';/);
  assert.match(deploy, /const demoPasswordSet = \(process\.env\.DEMO_STAFF_PASSWORD \|\| ''\)\.trim\(\) !== '';/);
  assert.match(deploy, /if \(demoLoadOff\) \{[\s\S]*?\} else if \(demoPasswordSet\) \{[\s\S]*demo-people\.ts[\s\S]*demo-ensure\.ts[\s\S]*\} else \{/);
  assert.doesNotMatch(deploy, /if \(process\.env\.DEMO_STAFF_PASSWORD\)/);
  // Same truth table as the TypeScript rule.
  for (const env of [{}, { DEMO_STAFF_PASSWORD: pw }, { DEMO_STAFF_PASSWORD: pw, DEMO_LOAD: 'off' }, { DEMO_LOAD: 'off' }, { DEMO_STAFF_PASSWORD: ' ' }] as Record<string, string>[]) {
    const js = (env.DEMO_LOAD || '').trim().toLowerCase() !== 'off' && (env.DEMO_STAFF_PASSWORD || '').trim() !== '';
    assert.equal(js, demoLoadAllowed(env), JSON.stringify(env));
  }
});

test('every way a demo is made, loaded, refreshed or added to checks the switch first', () => {
  const body = (src: string, fn: string) => { const at = src.indexOf(`export async function ${fn}(`); assert.ok(at >= 0, fn); const next = src.indexOf('\nexport ', at + 10); return src.slice(at, next < 0 ? undefined : next); };
  // The platform console: make, mark, load/refresh — refused while switched off; removing and unmarking still work.
  const consoleSrc = read('apps/portal/lib/actions/demo-console.ts');
  for (const fn of ['createDemoOrganisationNow', 'refreshDemoNow']) {
    const b = body(consoleSrc, fn);
    assert.ok(b.indexOf('if (!demoLoadAllowed()) return fail(demoOffReason()!);') > 0, fn);
    assert.ok(b.indexOf('if (!demoLoadAllowed())') < Math.max(b.indexOf('ensureDemoOrganisation('), b.indexOf('loadDemoPeople(')), `${fn} checks before it writes`);
  }
  const mark = body(consoleSrc, 'setDemoOrganisation');
  assert.ok(mark.indexOf('if (isDemo && !demoLoadAllowed()) return fail(demoOffReason()!);') > 0 && mark.indexOf('if (isDemo && !demoLoadAllowed())') < mark.indexOf('markDemoOrganisation('));
  assert.doesNotMatch(body(consoleSrc, 'removeDemoNow'), /demoLoadAllowed/);
  assert.match(consoleSrc, /loadOn: demoLoadAllowed\(\), offReason: demoOffReason\(\)/);
  // The assembly plant's demo.
  const plant = body(read('apps/portal/lib/actions/plant-demo.ts'), 'loadPlantDemoNow');
  assert.ok(plant.indexOf('if (!demoLoadAllowed()) return fail(demoOffReason()!);') > 0 && plant.indexOf('demoLoadAllowed') < plant.indexOf('loadPlantDemo('));
  // The deploy's scripts and the npm demo scripts.
  const people = read('apps/portal/scripts/demo-people.ts');
  assert.ok(people.indexOf('if (!demoLoadAllowed())') > 0 && people.indexOf('if (!demoLoadAllowed())') < people.indexOf('const orgs = await demoOrganisations('));
  const ensure = read('apps/portal/scripts/demo-ensure.ts');
  assert.ok(ensure.indexOf('if (!demoLoadAllowed())') > 0 && ensure.indexOf('if (!demoLoadAllowed())') < ensure.indexOf('loadWorkshopDemo(org.id'));
  assert.doesNotMatch(ensure, /process\.env\.DEMO_LOAD/);
  const reset = read('apps/portal/scripts/demo-reset.ts');
  assert.ok(reset.indexOf('if (!demoLoadAllowed() && !remove)') > 0 && reset.indexOf('if (!demoLoadAllowed() && !remove)') < reset.indexOf('loadDemoPeople('));
  assert.match(reset, /const orgs = demoLoadAllowed\(\)\s*\? await demoOrganisations\(slug\)/, 'switched off, --remove never makes or marks a demo organisation');
  // The daily pulse: the morning job, the dashboard, the deploy and npm run demo:pulse all go through pulseEnabled.
  const pulse = read('apps/portal/lib/demo/pulse.ts');
  assert.match(pulse, /export async function runDemoPulse\([\s\S]*?if \(!pulseEnabled\(env\)\) return result\('off'\)/);
  assert.match(pulse, /export async function runDemoPulseForAll\([\s\S]*?if \(!pulseEnabled\(env\)\) return \[\];/);
  assert.match(pulse, /export async function ensureDemoPulse\([\s\S]*?if \(!organisationId \|\| !pulseEnabled\(\)\) return;/);
  assert.match(read('apps/portal/app/api/cron/pricing-alerts/route.ts'), /runDemoPulseForAll\(\)/);
  assert.match(read('apps/portal/scripts/demo-pulse.ts'), /runDemoPulseForAll\(at\)/);
  // Nothing else in the portal makes or loads a demo.
  const core = read('apps/portal/lib/demo/pulse-core.ts');
  assert.match(core, /\(env\.DEMO_STAFF_PASSWORD \?\? ''\)\.trim\(\) !== '' && \(env\.DEMO_LOAD \?\? ''\)\.trim\(\)\.toLowerCase\(\) !== 'off'/);
});

test('numbers on a fresh database: the platform account takes no staff number, so the first staff ID ends 0001', () => {
  const seed = read('packages/database/prisma/seed.ts');
  const masterCreate = seed.slice(seed.indexOf('const masterAdminUser = await prisma.user.upsert('), seed.indexOf('await prisma.userRole.upsert('));
  assert.doesNotMatch(masterCreate, /employeeId|branchId/, 'the platform account has no employee ID and no branch');
  // assignMissingEmployeeIds gives numbers only to people with a branch.
  assert.match(read('apps/portal/lib/actions/users-admin.ts'), /where: \{ employeeId: null, branchId: branchOnly \?\? \{ not: null \}/);
  // The seeded workshop's prefix, and the first number on an empty database (MAX of nothing + 1).
  assert.match(seed, /name: 'Victoria Island Workshop',\s*code: 'DPA',/);
  // The branch is coded like its organisation, so the ID carries the code once (Stage 7): DPA-0001.
  assert.equal(formatEmployeeId(uniqueBranchPrefixes("D'Phoenix Autocare", [{ id: 'vi', name: 'Victoria Island Workshop', code: 'DPA' }]).get('vi')!, 0 + 1), 'DPA-0001');
  assert.match(read('apps/portal/lib/staff-onboarding.ts'), /formatEmployeeId\(prefix, Number\(rows\[0\]\?\.max \?\? 0\) \+ 1\)/);
});
