/**
 * Stage 1: staff records without a login (Verified / Not verified), the
 * technician assigned once, and Front Desk or the MD answering for a
 * technician in one tap ("Accepted by Mary for Musa").
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isNoLoginEmail, isVerifiedStaff, NO_LOGIN_DOMAIN, staffStatusLabel, staffVerification, VERIFIED_STAFF_WHERE } from '../lib/staff-status';
import { answerLine, firstName, technicianStatusWords } from '../lib/workshop/on-behalf';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
/** The body of one exported function (up to the next top-level export or function). */
function fn(path: string, name: string): string {
  const src = read(path);
  const start = src.search(new RegExp(`(export )?async function ${name}\\b`));
  assert.ok(start >= 0, `${name} in ${path}`);
  const rest = src.slice(start + 10);
  const end = rest.search(/\n(export |async function |function |\/\*\*)/);
  return src.slice(start, start + 10 + (end < 0 ? rest.length : end));
}

// ── Verified / Not verified ──────────────────────────────────────────

test('a staff record without a login uses a placeholder address that can never receive mail', () => {
  assert.equal(NO_LOGIN_DOMAIN, 'no-login.invalid', '.invalid is reserved: nothing is ever delivered there');
  assert.equal(isNoLoginEmail('staff-0a1b2c@no-login.invalid'), true);
  assert.equal(isNoLoginEmail('STAFF-0A@NO-LOGIN.INVALID'), true);
  assert.equal(isNoLoginEmail('musa@example.com'), false);
  assert.equal(isNoLoginEmail(null), false);
});

test('Verified only with a login AND a proved email; everyone else is Not verified', () => {
  assert.equal(staffVerification({ hasLogin: true, emailVerified: true, email: 'a@example.com' }), 'VERIFIED');
  assert.equal(staffVerification({ hasLogin: true, emailVerified: false, email: 'a@example.com' }), 'INVITED');
  assert.equal(staffVerification({ hasLogin: false, emailVerified: false, email: 'staff-1@no-login.invalid' }), 'RECORD_ONLY');
  // Even a stray "verified" flag never makes a record-only person Verified.
  assert.equal(staffVerification({ hasLogin: false, emailVerified: true, email: 'a@example.com' }), 'RECORD_ONLY');
  assert.equal(staffVerification({ hasLogin: true, emailVerified: true, email: 'staff-1@no-login.invalid' }), 'RECORD_ONLY');
  assert.equal(isVerifiedStaff({ hasLogin: true, emailVerified: true, email: 'a@example.com' }), true);
  assert.equal(isVerifiedStaff({ hasLogin: true, emailVerified: false, email: 'a@example.com' }), false);
  assert.equal(staffStatusLabel({ hasLogin: true, emailVerified: true, email: 'a@example.com' }).label, 'Verified');
  assert.equal(staffStatusLabel({ hasLogin: true, emailVerified: false, email: 'a@example.com' }).label, 'Not verified');
  assert.match(staffStatusLabel({ hasLogin: false, emailVerified: false, email: 'staff-1@no-login.invalid' }).hint, /no login, no emails/i);
  assert.deepEqual(VERIFIED_STAFF_WHERE, { hasLogin: true, emailVerified: true });
});

test('setting the password (or signing in) makes the person Verified, same record', () => {
  const auth = read('lib/auth.ts');
  assert.match(auth, /"emailVerified" = true/, 'a staff sign-in marks the email proved');
  assert.match(auth, /onPasswordReset: async \(\{ user \}\) => \{[\s\S]{0,200}data: \{ emailVerified: true \}/, 'setting the password from the emailed link proves the address');
  // Adding an email later sends the invite but is not proof yet.
  assert.match(fn('lib/actions/users-admin.ts', 'giveLogin'), /emailVerified: false/);
  // Past sign-ins count as proof once (additive backfill, never touches a placeholder address).
  const sql = read('../../scripts/postdeploy/0009-verified-staff.sql');
  assert.match(sql, /UPDATE "users"/);
  assert.match(sql, /no-login\.invalid/);
  assert.doesNotMatch(sql, /DROP|DELETE|ALTER TABLE/i);
});

test('emails, WhatsApp and notifications go to Verified staff only', () => {
  for (const f of ['lib/workflow-notify.ts', 'lib/whatsapp/send.ts', 'lib/broadcast-delivery.ts', 'lib/security-notify.ts', 'lib/warranty-department-notify.ts']) {
    const src = read(f);
    assert.match(src, /VERIFIED_STAFF_WHERE/, `${f} filters on Verified`);
    assert.doesNotMatch(src, /hasLogin: true(?!, emailVerified)/, `${f} no longer sends to logins that never proved their email`);
  }
  const tell = fn('lib/actions/workshop.ts', 'tellTechnicianOfAssignment');
  assert.match(tell, /if \(!isVerifiedStaff\(tech\)\) return;/, 'a technician without a login is told at the desk');
});

test('a staff record needs only a name; phones, address, job title and email are optional', () => {
  const form = read('components/AddStaffForm.tsx');
  for (const n of ['fullName', 'jobTitle', 'phone', 'secondPhone', 'address', 'email']) assert.match(form, new RegExp(`name="${n}"`), n);
  assert.doesNotMatch(form, /name="email"[^>]*required/, 'email is optional');
  const handler = fn('lib/actions/users-admin-form-handlers.ts', 'addStaffMemberAction');
  assert.match(handler, /const giveLogin = Boolean\(v\('email'\)\);/, 'an email means an invitation; none means a record only');
  assert.match(read('app/(app)/users/page.tsx'), /data-testid="staff-verification"/);
});

// ── The technician: assigned once, answered once ─────────────────────

test('the answer line says who did it and for whom', () => {
  assert.equal(answerLine({ answer: 'ACCEPTED', byName: 'Mary Okoro', forName: 'Musa Bello' }), 'Accepted by Mary for Musa');
  assert.equal(answerLine({ answer: 'ACCEPTED', byName: 'Musa Bello', forName: null }), 'Accepted by Musa');
  assert.equal(answerLine({ answer: 'ACCEPTED', byName: 'Musa Bello', forName: 'Musa Bello' }), 'Accepted by Musa');
  assert.equal(answerLine({ answer: 'REJECTED', byName: 'Mary Okoro', forName: 'Musa Bello', reason: 'On leave' }), 'Declined by Mary for Musa: On leave');
  assert.equal(answerLine({ answer: 'ACCEPTED', byName: 'Mary', forName: 'Musa', reason: 'ignored' }), 'Accepted by Mary for Musa');
  assert.equal(firstName('  '), 'someone');
});

test('"Technician: <name>, <status>" in plain words', () => {
  assert.equal(technicianStatusWords(null, false), 'not assigned yet');
  assert.equal(technicianStatusWords('PENDING', true), 'waiting to accept');
  assert.equal(technicianStatusWords(null, true), 'waiting to accept');
  assert.equal(technicianStatusWords('ACCEPTED', true), 'accepted');
  assert.equal(technicianStatusWords('REJECTED', true), 'declined');
});

test('answering for a technician checks the job, then compares against the technician (never the person covering)', () => {
  const a = fn('lib/actions/workshop.ts', 'answerTechnicianAssignment');
  assert.match(a, /authorizeOnJobCard\('workshop\.job_card\.view', jobCardId/);
  assert.match(a, /const own = tech\.id === user\.id;/);
  assert.match(a, /mayRunAssignment\(job, user\.id\)/);
  // The bug that showed "This assignment changed just now": the update looked for the cover's id.
  assert.match(a, /where: \{ id: job\.id, assignedTechnicianId: tech\.id, technicianAcceptanceStatus: job\.technicianAcceptanceStatus \}/);
  assert.match(a, /answerLine\(\{ answer, byName: actorName, forName: own \? null : tech\.fullName, reason \}\)/);
  assert.match(a, /'assignment\.accepted' : 'assignment\.rejected'|assignment\.accepted/);
});

test('the technician is chosen from the staff list when the job is opened, never typed', () => {
  const picker = read('components/CustomerVehiclePicker.tsx');
  assert.doesNotMatch(picker, /name="technicianName"/);
  assert.match(picker, /name="technicianId"/);
  const create = fn('lib/actions/workshop.ts', 'createJobCard');
  assert.match(create, /tech = await assignableStaff\(branchId, input\.technicianId\);/);
  assert.match(create, /technicianAcceptanceStatus: 'PENDING' as const/);
  assert.doesNotMatch(create, /assignedTechnicianId: user\.id/, 'Front Desk opening a job is not made its technician');
  assert.doesNotMatch(read('lib/actions/workshop-form-handlers.ts'), /'technicianName'/);
});

test('one technician box on the job card: no repeated Assign / Accept / Approve', () => {
  const page = read('app/(app)/workshop/job-cards/[id]/page.tsx');
  assert.doesNotMatch(page, />Assign technician</);
  assert.doesNotMatch(page, />Respond to this assignment</);
  assert.equal((page.match(/<TechnicianBox/g) ?? []).length, 1);
  assert.match(page, /data-testid="technician-main"/, 'the main area shows the same line');
  // Front Desk and the MD take forward steps from the timeline only.
  assert.match(page, /filter\(\(to\) => !runsAlone && to !== 'CHECKED_OUT'/);
  const box = read('components/TechnicianBox.tsx');
  assert.match(box, /Accept\$\{forWho\}/);
  assert.match(box, /Decline\$\{forWho\}/);
});

test('Front Desk acts as supervisor only while the MD leaves the setting on', () => {
  const schema = read('../../packages/database/prisma/schema.prisma');
  assert.match(schema, /frontDeskActsAsSupervisor\s+Boolean\s+@default\(true\)/);
  const w = fn('lib/actions/workshop.ts', 'actsForAnyRoleUncached');
  assert.match(w, /roleSlugs\.includes\('owner'\)/, 'the MD always does');
  assert.match(w, /frontDeskActsAsSupervisor !== false/);
  assert.match(read('app/(app)/organisation/page.tsx'), /Front Desk acts as the workshop supervisor/);
});

test('a supervisor may assign on the jobs they supervise: the check is given the job itself', () => {
  // The supervisor role reaches only its own jobs, so a check made with the branch alone always said no.
  const list = fn('lib/actions/workshop.ts', 'listAssignableStaff');
  assert.match(list, /allows\('workshop\.technician\.assign', \{ branchId: job\.branchId, assigneeIds: \[job\.supervisorId, job\.assignedTechnicianId\], ownerIds: \[job\.createdById\] \}\)/);
  const create = fn('lib/actions/workshop.ts', 'createJobCard');
  assert.match(create, /allows\('workshop\.technician\.assign', \{ branchId, assigneeIds: \[supervisorId\], ownerIds: \[user\.id\] \}\)/);
  const page = read('app/(app)/workshop/job-cards/[id]/page.tsx');
  assert.match(page, /const mayRunTechnician = assignableStaff\.length > 0;/);
});

// ── Staff records for the Front Desk (Workshop → Staff records) ───────

test('the Front Desk adds staff records, but Users, roles and the Recycle bin stay the MD\'s', async () => {
  const { ROLE_GRANTS, MD_ONLY_KEYS, PLATFORM_KEYS, withheldFor } = await import('../lib/authz/catalogue');
  const withheld = withheldFor(['front-desk-admin'], null) ?? [];
  assert.ok(ROLE_GRANTS['front-desk-admin']?.['staff.records.manage'], 'Front Desk holds staff.records.manage');
  assert.ok(!withheld.includes('staff.records.manage'), 'and it is not held back');
  for (const k of ['admin.users.manage', 'admin.roles.manage', 'admin.recycle_bin.manage'] as const) assert.ok(withheld.includes(k), `${k} is held back from the Front Desk`);
  assert.ok(!MD_ONLY_KEYS.includes('staff.records.manage'));
  assert.ok(!PLATFORM_KEYS.includes('staff.records.manage'), 'the platform account does not keep staff records');
  assert.equal(ROLE_GRANTS.technician?.['staff.records.manage'], undefined, 'a technician does not');
});

test('every staff-record action checks staff.records.manage, and touches records without a login only', () => {
  const src = 'lib/actions/users-admin.ts';
  for (const name of ['listStaffRecords', 'addStaffRecord', 'setStaffRecordDetails', 'inviteStaffRecord']) {
    assert.match(fn(src, name), /await authorize\('staff\.records\.manage'/, `${name} checks the permission first`);
  }
  assert.match(fn(src, 'setStaffRecordDetails'), /recordOnly\(userId\)/);
  assert.match(fn(src, 'inviteStaffRecord'), /giveLogin\(userId, emailRaw, 'records'\)/);
  const only = fn(src, 'recordOnly');
  assert.match(only, /if \(user\.hasLogin\) throw new Error/, 'a person with a login is refused');
  assert.match(only, /organisationId: organisationId \?\? '__none__'/, 'only in the Front Desk\'s own organisation');
  assert.match(only, /isSuperAdmin: true/, 'never the platform account');
  // From the Front Desk: the role chosen from the list (checked as the Front Desk's), no company email, the Front Desk's own branch, never the on-screen link; an email means an invitation.
  const create = fn(src, 'createStaff');
  assert.match(create, /mode === 'records'\) input = \{ \.\.\.input, companyEmail: undefined, branchId: p\.branchId \?\? undefined, giveLogin: Boolean\(\(input\.email \?\? ''\)\.trim\(\)\), showLink: false \}/);
  assert.match(create, /by: mode === 'records' \? 'front-desk' : 'md'/);
  assert.match(create, /if \(mode === 'records' && giveLogin && !roles\.length\) \{\s*const tech = await workshopStaffRole/);
  // The MD's own ways in still need admin.users.manage.
  assert.match(fn(src, 'createStaffMember'), /authorize\('admin\.users\.manage'/);
  assert.match(fn(src, 'giveStaffLogin'), /authorize\('admin\.users\.manage'/);
  assert.match(fn(src, 'setStaffDetails'), /authorize\('admin\.users\.manage'/);
});

test('the invitation from the Front Desk gives the Technician role only when it is switched on, and only to someone with no role', () => {
  const src = 'lib/actions/users-admin.ts';
  assert.match(fn(src, 'workshopStaffRole'), /roleShown\('technician'\) \|\| !offered\('technician'/);
  assert.match(read(src), /if \(role && !\(await tx\.userRole\.count\(\{ where: \{ userId: user\.id \} \}\)\)\)/);
});

test('Staff records: its own page, guarded, offered on Workshop and in search only to those who may', () => {
  assert.match(read('app/(app)/workshop/staff/page.tsx'), /layoutGuardRoute\('\/workshop\/staff'\)/);
  assert.match(read('app/(app)/workshop/page.tsx'), /name: 'Staff records', href: '\/workshop\/staff'/);
  assert.match(read('app/(app)/workshop/page.tsx'), /pageOpens\(s\.href, allowed, principal\)/);
  assert.match(read('lib/authz/page-areas.ts'), /url: '\/workshop\/staff', needs: \['staff\.records\.manage'\]/);
  assert.match(read('lib/actions/search.ts'), /href: '\/workshop\/staff', needs: \['staff\.records\.manage'\]/);
});

test('Phase 4, round 2: the Front Desk gives no role wider than Technician, as the main role or under "Also does"', async () => {
  const { noWiderThanTechnician } = await import('../lib/staff-roles');
  const { ROLE_GRANTS } = await import('../lib/authz/catalogue');
  assert.equal(noWiderThanTechnician('technician'), true);
  for (const slug of ['owner', 'front-desk-admin', 'administrator', 'workshop-manager', 'workshop-supervisor', 'finance-officer', 'executive', 'receptionist', 'branch-administrator']) {
    assert.equal(noWiderThanTechnician(slug), false, `${slug} is wider than Technician`);
  }
  // A role given a permission on the Roles page that Technician lacks becomes wider; Technician given the same is not narrower.
  const narrow = Object.keys(ROLE_GRANTS).filter((s) => s !== 'technician' && noWiderThanTechnician(s));
  for (const slug of narrow) assert.equal(noWiderThanTechnician(slug, ['crm.view']), false, `${slug} + crm.view`);
  assert.equal(noWiderThanTechnician('technician', ['crm.view']), true);
  for (const slug of narrow) assert.equal(noWiderThanTechnician(slug, ['crm.view'], ['crm.view']), true, `${slug} + crm.view, with Technician given it too`);
});
