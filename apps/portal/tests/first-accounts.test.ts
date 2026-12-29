/**
 * Part A: creating the first accounts.
 *
 *  • The platform account gains ONE step, appointing an organisation's
 *    first Owner / MD; it still has no people management, customers, job
 *    cards or money, and nobody in an organisation can hold that step.
 *  • One-time set-password links shown on screen: issued through the auth
 *    library's own verification store, single use, older links withdrawn,
 *    never written to the audit trail, a log or a page address.
 *  • A role is chosen from the organisation's real, switched-on roles, never
 *    typed; the role decides who is offered in the technician pickers.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decide, isPlatformOnlyKey, PERMISSIONS, PLATFORM_KEYS, PLATFORM_ONLY_KEYS, ROLE_GRANTS, scopeFor, withheldFor, type PermissionKey, type Principal } from '../lib/authz/catalogue';
import { customerLooksLikeTest, hasExampleAddress, frontDeskMayGiveRole, inTechnicianPicker, loginRoleAllowed, loginRoleRefusal, LOGIN_ROLES_WITHOUT_PEOPLE_MANAGEMENT, looksLikeTestLeftover, roleRefusal, ROLE_NOT_SET, technicianPickerWhere, TECHNICIAN_PICKER_ROLES } from '../lib/staff-roles';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
function fn(path: string, name: string): string {
  const src = read(path);
  const start = src.search(new RegExp(`(export )?async function ${name}\\b`));
  assert.ok(start >= 0, `${name} in ${path}`);
  const rest = src.slice(start + 10);
  const end = rest.search(/\n(export |async function |function |\/\*\*)/);
  return src.slice(start, start + 10 + (end < 0 ? rest.length : end));
}

const platform: Principal = { userId: 'p', isSuperAdmin: true, roleSlugs: [], branchId: null, departmentId: null };
const md: Principal = { userId: 'md', isSuperAdmin: false, roleSlugs: ['owner'], branchId: 'b', departmentId: null };
const desk: Principal = { userId: 'fd', isSuperAdmin: false, roleSlugs: ['front-desk-admin'], branchId: 'b', departmentId: null, withheld: withheldFor(['front-desk-admin'], null) };

// ── The platform account's permissions ──────────────────────────────────

test('PLATFORM_KEYS is exactly the old set plus the one new step', () => {
  const before = ['audit.view', 'admin.settings.manage', 'admin.roles.manage', 'admin.organisation.manage', 'admin.structure.manage', 'enyo.manage'];
  assert.deepEqual([...PLATFORM_KEYS].sort(), [...before, 'platform.owner.appoint'].sort());
  assert.deepEqual([...PLATFORM_ONLY_KEYS], ['platform.owner.appoint']);
  assert.ok('platform.owner.appoint' in PERMISSIONS);
});

test('the platform account still has no people management and no business keys', () => {
  for (const k of ['admin.users.manage', 'staff.records.manage', 'crm.view', 'crm.manage', 'workshop.view', 'workshop.job_card.view', 'workshop.job_card.create', 'workshop.payment.record', 'money.totals.view', 'analytics.business.view', 'admin.recycle_bin.manage', 'dataexchange.export.run'] as PermissionKey[]) {
    assert.equal(decide(platform, k).allowed, false, `platform must not hold ${k}`);
  }
  assert.equal(decide(platform, 'platform.owner.appoint').allowed, true);
});

test('nobody in an organisation holds the appoint step: not the MD, not the Front Desk, not by a grant', () => {
  for (const [slug, grants] of Object.entries(ROLE_GRANTS)) assert.equal(grants['platform.owner.appoint'], undefined, `${slug} defaults must not include it`);
  assert.equal(scopeFor(md, 'platform.owner.appoint'), null);
  assert.equal(scopeFor(desk, 'platform.owner.appoint'), null);
  // A database grant on the Roles page (extraGrants) cannot give it either.
  assert.equal(scopeFor({ ...md, extraGrants: { 'platform.owner.appoint': 'ALL' } }, 'platform.owner.appoint'), null);
  assert.ok(isPlatformOnlyKey('platform.owner.appoint'));
  assert.ok(!isPlatformOnlyKey('admin.users.manage'));
  // The MD still has every business key, so nothing else changed for them.
  assert.equal(scopeFor(md, 'admin.users.manage'), 'ALL');
  // The Roles page refuses to grant it, and does not offer it.
  assert.match(fn('lib/actions/roles.ts', 'grantRolePermission'), /isPlatformOnlyKey\(key\)\) throw/);
  assert.match(read('app/(app)/roles/[id]/page.tsx'), /!isPlatformOnlyKey\(k\)/);
});

test('appointing, the card and the Organisation check are checked on the server, for the platform account only', () => {
  const src = 'lib/actions/first-owner.ts';
  assert.match(fn(src, 'platformOrganisation'), /authorize\('platform\.owner\.appoint'/);
  assert.match(fn(src, 'platformOrganisation'), /if \(!p\.isSuperAdmin\) throw/);
  for (const name of ['getOwnerCard', 'appointOwner', 'newOwnerSetPasswordLink', 'getOrganisationCheck']) assert.match(fn(src, name), /await platformOrganisation\(/, `${name} checks first`);
  const appoint = fn(src, 'appointOwner');
  assert.match(appoint, /org\.isDemo\) throw/, 'the demo organisation is refused');
  assert.match(appoint, /lockRows\(tx, 'role', \[ownerRole\.id\]\)/, 'two appointments at once: the role row is locked');
  assert.match(appoint, /already has an Owner \/ MD/, 'refused while an active Owner / MD exists');
  assert.match(appoint, /cleanPhone\(input\.phone, \{ required: true/);
  assert.match(appoint, /cleanEmail\(input\.email\)/);
  assert.match(appoint, /switched off \(a leftover\)\. It is not reused/, 'an old account is named, never reused');
  assert.match(appoint, /hashPassword\(randomBytes\(32\)/, 'unusable random password');
  // The read-only check never writes anything but its own audit line.
  const check = fn(src, 'getOrganisationCheck');
  assert.doesNotMatch(check, /\.(update|delete|create|upsert)(Many)?\(/);
  assert.match(check, /action: 'organisation\.check_viewed'/);
  assert.doesNotMatch(check, /amount|total/i, 'no money amounts, counts only');
});

// ── The one-time link ─────────────────────────────────────────────────

test('the set-password link goes through the auth library\'s own store: newest only, single use, 72 hours', () => {
  const issue = fn('lib/staff-onboarding.ts', 'issueSetPasswordLink');
  assert.match(issue, /prisma\.verification\.deleteMany\(\{ where: \{ value: userId, identifier: \{ startsWith: 'reset-password:' \} \} \}\)/, 'earlier links are withdrawn');
  assert.match(issue, /randomBytes\(32\)/);
  assert.match(issue, /ctx\.internalAdapter\.createVerificationValue\(\{ value: userId, identifier: `reset-password:\$\{token\}`/);
  assert.match(issue, /\/reset-password\/\$\{token\}/, "the auth library's own reset-password route (it deletes the token when used)");
  assert.match(read('lib/staff-onboarding.ts'), /export const SET_PASSWORD_HOURS = 72;/);
});

test('every on-screen link is issued by that one function and never written to the audit trail, a log or an address', () => {
  const owner = read('lib/actions/first-owner.ts');
  const users = read('lib/actions/users-admin.ts');
  const handlers = read('lib/actions/users-admin-form-handlers.ts');
  assert.match(fn('lib/actions/first-owner.ts', 'appointOwner'), /issueSetPasswordLink\(created\.id/);
  assert.match(fn('lib/actions/first-owner.ts', 'newOwnerSetPasswordLink'), /issueSetPasswordLink\(user\.id/);
  assert.match(fn('lib/actions/users-admin.ts', 'issueStaffSetPasswordLink'), /issueSetPasswordLink\(user\.id\)/);
  for (const [name, src] of [['first-owner', owner], ['users-admin', users]] as const) {
    for (const call of src.match(/writeAuditLog\(\{[^\n]*\}\);/g) ?? []) {
      assert.doesNotMatch(call, /\blink\b|setPasswordLink[,}]|setPasswordLink: setPasswordLink|token/i, `${name}: no link in ${call.slice(0, 80)}`);
    }
    assert.doesNotMatch(src, /\b(logFailure|logError|console\.\w+)\([^)\n]*\blink\b/i, `${name}: the link is never logged`);
  }
  // Back to the screen through the form state, never through a redirect address.
  assert.doesNotMatch(handlers, /redirect\([^)]*setPasswordLink/);
  assert.match(handlers, /if \(r\.setPasswordLink\) return \{ error: null, values: \{\}, link: r\.setPasswordLink/);
  assert.doesNotMatch(owner, /redirect\(/);
  // A new link for someone who has signed in is refused; a person managed by the MD's permission only.
  const staff = fn('lib/actions/users-admin.ts', 'issueStaffSetPasswordLink');
  assert.match(staff, /await authorize\('admin\.users\.manage'/);
  assert.match(staff, /if \(full\.lastLoginAt\) throw/);
  assert.match(fn('lib/actions/first-owner.ts', 'newOwnerSetPasswordLink'), /if \(user\.lastLoginAt\) throw/);
  assert.match(fn('lib/actions/first-owner.ts', 'newOwnerSetPasswordLink'), /action: 'organisation\.owner_appointed'/, 'only for an Owner / MD appointed by the platform account');
});

test('the screen says it once, plainly', () => {
  const c = read('components/OneTimeLink.tsx');
  assert.match(c, /It works once and expires in \{hours\} hours\. It will not be shown again\./);
  assert.match(c, /Copy the link/);
  assert.match(read('components/OwnerMdCard.tsx'), /who="the MD's"/);
  assert.match(read('components/OneTimeLink.tsx'), /so they set their own password\. It works once and expires in \{hours\} hours\. It will not be shown again\./);
  assert.doesNotMatch(read('components/OneTimeLink.tsx'), /his own password/);
});

// ── Roles: chosen, never typed ─────────────────────────────────────────

const ctx = { organisationId: 'org', extraRoles: ['technician'], actorIsOwner: false } as const;
const role = (slug: string, extra: Partial<{ name: string; isSuperAdmin: boolean; organisationId: string | null; grantedKeys: string[] }> = {}) => ({ slug, name: extra.name ?? slug, isSuperAdmin: false, organisationId: 'org', ...extra });

test('a real, switched-on role of the organisation is accepted', () => {
  assert.equal(roleRefusal(role('technician'), { ...ctx, by: 'front-desk' }), null);
  assert.equal(roleRefusal(role('front-desk-admin'), { ...ctx, by: 'md', actorIsOwner: true }), null);
  assert.equal(roleRefusal(role('owner'), { ...ctx, by: 'md', actorIsOwner: true }), null);
});

test('a forged, foreign, platform or switched-off role is refused', () => {
  assert.equal(roleRefusal(null, { ...ctx, by: 'front-desk' }), 'Choose a role from the list.');
  assert.equal(roleRefusal(role('technician', { organisationId: 'other-org' }), { ...ctx, by: 'md', actorIsOwner: true }), 'Choose a role from the list.');
  assert.equal(roleRefusal(role('master-administrator', { isSuperAdmin: true }), { ...ctx, by: 'md', actorIsOwner: true }), 'Choose a role from the list.');
  assert.match(roleRefusal(role('finance-officer', { name: 'Finance Officer' }), { ...ctx, by: 'md', actorIsOwner: true }) ?? '', /Finance Officer is switched off/);
  assert.equal(roleRefusal(role('technician'), { ...ctx, by: 'md', actorIsOwner: true, shown: () => false }), 'Choose a role from the list.');
});

test('the Front Desk never gives a role that runs people or roles; only the MD gives the Owner / MD role', () => {
  for (const s of ['owner', 'front-desk-admin', 'administrator', 'branch-administrator', 'it-administrator']) {
    assert.equal(frontDeskMayGiveRole(s), false, s);
    assert.ok(roleRefusal(role(s), { organisationId: 'org', extraRoles: [s], by: 'front-desk', actorIsOwner: true }), `${s} refused from Staff records`);
  }
  assert.equal(frontDeskMayGiveRole('technician'), true);
  assert.equal(frontDeskMayGiveRole('technician', ['admin.users.manage']), false, 'a grant added on the Roles page counts too');
  assert.equal(frontDeskMayGiveRole('custom-role', ['admin.roles.manage']), false);
  assert.equal(roleRefusal(role('owner'), { ...ctx, by: 'md', actorIsOwner: false }), 'Only the Owner / MD can give the Owner / MD role.');
  assert.equal(roleRefusal(role('owner'), { ...ctx, by: 'md', actorIsOwner: false, actorIsPlatform: true }), null);
});

test('the server checks the role whatever the page sent, on Users and on Staff records', () => {
  const create = fn('lib/actions/users-admin.ts', 'createStaff');
  assert.match(create, /const refusal = roleRefusal\(/);
  assert.match(create, /by: mode === 'records' \? 'front-desk' : 'md'/);
  assert.match(create, /Choose their role from the list\./, 'Staff records: a role is required when there is one to choose');
  assert.match(fn('lib/actions/users-admin.ts', 'setRecordRoles'), /roleRefusal\(/);
  assert.match(fn('lib/actions/users-admin.ts', 'assignRole'), /is switched off/);
  // The same role when they get a login later: only a record with no role gets the Technician role.
  assert.match(fn('lib/actions/users-admin.ts', 'giveLogin'), /if \(role && !\(await tx\.userRole\.count\(\{ where: \{ userId: user\.id \} \}\)\)\)/);
  // The forms: a picker, and the job title is free text.
  assert.match(read('components/StaffRecordForm.tsx'), /<select id="sr-role" name="roleId"/);
  assert.match(read('components/StaffRecordForm.tsx'), />Job title</);
  assert.doesNotMatch(read('components/StaffRecordForm.tsx'), /Role \/ job title/);
  assert.doesNotMatch(read('components/AddStaffForm.tsx'), /Role \/ job title/);
});

test('the role decides the technician pickers; a record whose role is not set is never offered', () => {
  assert.deepEqual([...TECHNICIAN_PICKER_ROLES], ['technician', 'workshop-supervisor']);
  assert.equal(inTechnicianPicker(['technician']), true);
  assert.equal(inTechnicianPicker(['workshop-supervisor', 'workshop-manager']), true);
  assert.equal(inTechnicianPicker([]), false, 'Role not set: not offered until a role is chosen');
  assert.equal(inTechnicianPicker(['front-desk-admin']), false);
  assert.equal(inTechnicianPicker(['owner']), false);
  assert.deepEqual(technicianPickerWhere(), { roles: { some: { role: { slug: { in: ['technician', 'workshop-supervisor'] } } } } });
  for (const name of ['assignableStaff', 'listAssignableStaff', 'listStaffForNewJobCard']) assert.match(fn('lib/actions/workshop.ts', name), /\.\.\.technicianPickerWhere\(\)/, name);
  assert.equal(ROLE_NOT_SET, 'Role not set — choose one');
});

test('older records with a typed role: matched only where the name is clear, never to a role that runs people', () => {
  const sql = read('../../scripts/postdeploy/0010-staff-record-roles.sql');
  assert.match(sql, /u\."hasLogin" = false/);
  assert.match(sql, /NOT EXISTS \(SELECT 1 FROM "user_roles" x WHERE x\."userId" = u\."id"\)/);
  assert.match(sql, /'owner', 'front-desk-admin', 'administrator', 'branch-administrator', 'it-administrator'/);
  assert.match(sql, /\) = 1/, 'one clear match only');
  assert.doesNotMatch(sql, /\b(DELETE|DROP|TRUNCATE)\b|UPDATE "users"|UPDATE "employee_profiles"/i, 'nothing deleted, the job title is never changed');
});

test('the test-leftover hint', () => {
  assert.equal(looksLikeTestLeftover('a@e2e.test', 'Ade'), true);
  assert.equal(looksLikeTestLeftover('a@example.com', 'Ade'), true);
  assert.equal(looksLikeTestLeftover('a@example.org', 'Ade'), true);
  assert.equal(looksLikeTestLeftover('x@something.invalid', 'Ade'), true);
  assert.equal(looksLikeTestLeftover('ade@dphoenix.ng', 'Demo Customer'), true);
  for (const real of ['Ade Testimony', 'Ademola Okafor', 'Demola Bello', 'Contest Winner', 'Latest Akin']) assert.equal(looksLikeTestLeftover('ade@dphoenix.ng', real), false, `${real}: whole words only`);
  for (const t of ['Test Customer', 'Ada E2E', 'demo user', 'Ade (test)']) assert.equal(looksLikeTestLeftover('ade@dphoenix.ng', t), true, t);
  assert.equal(looksLikeTestLeftover('ade@dphoenix.ng', 'Ade Okafor'), false);
  assert.equal(looksLikeTestLeftover('', 'Musa Bello'), false);
});

test('without people management, a login is given with the Technician role only; the MD gives any role', () => {
  assert.deepEqual([...LOGIN_ROLES_WITHOUT_PEOPLE_MANAGEMENT], ['technician']);
  assert.equal(loginRoleAllowed(['technician'], false), true);
  for (const slug of ['manager', 'executive', 'finance-officer', 'workshop-supervisor', 'owner', 'front-desk-admin']) assert.equal(loginRoleAllowed([slug], false), false, slug);
  assert.equal(loginRoleAllowed(['manager'], true), true);
  assert.equal(loginRoleRefusal([{ slug: 'manager', name: 'Manager' }], false), 'Only the MD can give a login with the Manager role — ask the MD to do it under Users.');
  assert.equal(loginRoleRefusal([{ slug: 'technician', name: 'Technician' }], false), null);
  assert.equal(loginRoleRefusal([{ slug: 'manager', name: 'Manager' }], true), null);
  // Enforced on the server: adding a record with an email, and "Send the invitation" later.
  const users = read('lib/actions/users-admin.ts');
  assert.match(fn('lib/actions/users-admin.ts', 'createStaff'), /const loginRefusal = loginRoleRefusal\(/);
  assert.match(users, /async function giveLogin[\s\S]*?loginRoleRefusal\(/);
});

test('every new person on Users needs a role chosen from the list', () => {
  assert.match(fn('lib/actions/users-admin.ts', 'createStaff'), /if \(mode === 'admin' && !role\) throw new Error\('Choose a role from the list\.'\)/);
});

test('the Organisation check never lists a real-looking customer, vehicle or job card', () => {
  const check = fn('lib/actions/first-owner.ts', 'getOrganisationCheck');
  for (const k of ['customers: recentCustomers', 'vehicles: recentVehicles', 'jobCards: recentJobs']) {
    const line = check.split('\n').find((l) => l.includes(k)) ?? '';
    assert.match(line, /\.filter\(\(r\) => r\.testHint\)\.slice\(0, 20\)/, k);
  }
});

test('the platform account is pointed to Organisation → Owner / MD while there is none', () => {
  assert.match(read('app/(app)/organisation/no-owner-pointer.tsx'), /has no Owner \/ MD yet\./);
  assert.match(read('app/(app)/organisation/no-owner-pointer.tsx'), /href="\/organisation#owner-md"/);
  assert.match(read('app/(app)/access-denied/page.tsx'), /<NoOwnerPointer/);
  assert.match(read('app/(app)/dashboard/page.tsx'), /<NoOwnerPointer/);
  assert.match(fn('lib/actions/first-owner.ts', 'platformOwnerMissing'), /if \(!p\.isSuperAdmin\) return null;/);
});

test('a login and a role change on the same person queue on the person row and check again inside', () => {
  const give = fn('lib/actions/users-admin.ts', 'giveLogin');
  assert.match(give, /await lockRows\(tx, 'user', \[user\.id\]\);[\s\S]*?if \(!now \|\| now\.hasLogin\)[\s\S]*?await loginRoleCheck\(tx\);[\s\S]*?hasLogin: true/);
  // The audit trail names the role(s) the person really has, not the Technician default.
  assert.match(give, /role: given\.join\(', '\)/);
  const setRole = fn('lib/actions/users-admin.ts', 'setRecordRoles');
  assert.match(setRole, /await lockRows\(tx, 'user', \[user\.id\]\);[\s\S]*?if \(!now \|\| now\.hasLogin\) throw[\s\S]*?tx\.userRole\.create/);
});

test('the last role cannot be removed on Users', () => {
  assert.match(fn('lib/actions/users-admin.ts', 'removeRole'), /held\.length <= 1\) throw new Error\('Everyone needs at least one role\. Add the new role first, then remove this one\.'\)/);
});

test('the Organisation check lists a customer only when clearly test data; an example.com address alone is counted', () => {
  assert.equal(customerLooksLikeTest('chinedu.okafor@example.com', 'Chinedu Okafor'), false);
  assert.equal(customerLooksLikeTest('chinedu@example.org', 'Chinedu Okafor'), false);
  assert.equal(customerLooksLikeTest('ada@e2e.test', 'Ada Customer'), true);
  assert.equal(customerLooksLikeTest('x@no-login.invalid', 'Musa Bello'), true);
  assert.equal(customerLooksLikeTest('ade@mail.ng', 'Test Customer'), true);
  assert.equal(customerLooksLikeTest('', 'Ademola Okonkwo'), false);
  assert.equal(hasExampleAddress('Chinedu@Example.com'), true);
  assert.match(fn('lib/actions/first-owner.ts', 'getOrganisationCheck'), /exampleAddressCustomers: /);
});
