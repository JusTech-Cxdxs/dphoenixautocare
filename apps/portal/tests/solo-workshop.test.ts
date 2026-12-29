/**
 * The two-person workshop: the Owner / MD and one Front Desk person who is
 * also the administrator.
 *
 *   • Two roles are on; every other role is switched off until the
 *     organisation switches it on, and nothing is deleted.
 *   • The Front Desk runs a whole job alone. A step that normally waits for
 *     someone else is done or skipped with a short reason, kept in the job's
 *     history.
 *   • "The MD approves every estimate" (off by default) and "Front Desk sees
 *     money totals" (on by default) are the organisation's own switches.
 *   • Deleting a staff member is the platform administrator's, and goes to
 *     the Recycle bin; the MD and the Front Desk switch a person off.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ADMIN_HELD_BACK, MD_ONLY_KEYS, CORE_ROLES, decide, givesFinalEstimateWord, MONEY_TOTAL_KEYS, PERMISSIONS, ROLE_GRANTS, ROLE_LABELS, roleInUse, scopeFor, withheldFor, type PermissionKey, type Principal } from '../lib/authz/catalogue';
import { skipReasonProblem, skipsAStep } from '../lib/job-card-status-rules';

const ROOT = join(__dirname, '..', '..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const who = (roles: string[], extra: Partial<Principal> = {}): Principal => ({ userId: 'u1', isSuperAdmin: false, roleSlugs: roles, branchId: 'b1', departmentId: null, organisationId: 'o1', orgBranchIds: ['b1'], ...extra });
const fn = (file: string, name: string) => {
  const s = src(file);
  const from = s.indexOf(`export async function ${name}(`);
  assert.ok(from >= 0, `${name} is in ${file}`);
  const to = s.indexOf('\nexport ', from + 10);
  return s.slice(from, to === -1 ? undefined : to);
};

test('two roles are on: Owner / MD and Front Desk (Admin); every other role is off until switched on', () => {
  assert.deepEqual([...CORE_ROLES], ['owner', 'front-desk-admin']);
  assert.equal(ROLE_LABELS.owner, 'Owner / MD');
  assert.equal(ROLE_LABELS['front-desk-admin'], 'Front Desk (Admin)');
  for (const slug of CORE_ROLES) assert.equal(roleInUse(slug, []), true);
  assert.equal(roleInUse('technician', []), false);
  assert.equal(roleInUse('technician', null), false);
  assert.equal(roleInUse('technician', ['technician']), true);
  // Switched off is hidden, never removed: the role and what it allows stay in the catalogue.
  for (const slug of ['technician', 'workshop-supervisor', 'workshop-manager', 'finance-officer', 'receptionist']) assert.ok(ROLE_GRANTS[slug], `${slug} is still defined`);
});

test('both roles run a whole job alone, inside their own organisation only; no other role does', () => {
  for (const slug of CORE_ROLES) {
    assert.equal(decide(who([slug]), 'workshop.job.run_alone', { branchId: 'b1' }).allowed, true, slug);
    assert.equal(decide(who([slug]), 'workshop.job.run_alone', { branchId: 'another-organisation' }).allowed, false, `${slug}: another organisation's job`);
    // Everything a job needs, from the customer to the close.
    for (const key of ['crm.customers.manage', 'workshop.job_card.create', 'workshop.estimate.edit', 'workshop.estimate.final_approve', 'workshop.close.approve', 'workshop.payment.record', 'admin.users.manage', 'admin.roles.manage'] as PermissionKey[]) {
      if (key in PERMISSIONS) assert.equal(decide(who([slug]), key, { branchId: 'b1' }).allowed, true, `${slug}: ${key}`);
    }
  }
  for (const slug of Object.keys(ROLE_GRANTS).filter((s) => !CORE_ROLES.includes(s))) {
    assert.equal(scopeFor(who([slug]), 'workshop.job.run_alone'), null, `${slug} does not run jobs alone`);
  }
  // The Owner / MD holds everything the Front Desk holds, and reviews integrity alerts as well.
  for (const key of Object.keys(ROLE_GRANTS['front-desk-admin']!) as PermissionKey[]) assert.ok(ROLE_GRANTS.owner![key], `owner: ${key}`);
});

test('a skipped step needs a short reason; the usual next step and rework do not', () => {
  // The usual next steps.
  assert.equal(skipsAStep('IN_PROGRESS', 'QUALITY_CHECK'), false);
  assert.equal(skipsAStep('QUALITY_CHECK', 'COMPLETED'), false);
  assert.equal(skipsAStep('COMPLETED', 'READY_FOR_COLLECTION'), false);
  assert.equal(skipsAStep('IN_PROGRESS', 'IN_PROGRESS'), false);
  // Rework asks for its own reason.
  assert.equal(skipsAStep('COMPLETED', 'IN_PROGRESS'), false);
  // Past the customer's answer, past the quality check, straight to the end.
  assert.equal(skipsAStep('CHECKED_IN', 'IN_PROGRESS'), true);
  assert.equal(skipsAStep('AWAITING_CUSTOMER_APPROVAL', 'IN_PROGRESS'), true);
  // The short flow: work in progress straight to finished is the usual step.
  assert.equal(skipsAStep('IN_PROGRESS', 'COMPLETED'), false);
  assert.equal(skipsAStep('IN_PROGRESS', 'READY_FOR_COLLECTION'), true);

  assert.equal(skipReasonProblem('IN_PROGRESS', 'READY_FOR_COLLECTION', ''), null, 'the reason is optional');
  assert.equal(skipReasonProblem('IN_PROGRESS', 'READY_FOR_COLLECTION', '  x '), null, 'the reason is optional');
  assert.equal(skipReasonProblem('IN_PROGRESS', 'READY_FOR_COLLECTION', undefined), null, 'the reason is optional');
  assert.equal(skipReasonProblem('IN_PROGRESS', 'READY_FOR_COLLECTION', 'No road test: owner in a hurry'), null);
  assert.equal(skipReasonProblem('IN_PROGRESS', 'QUALITY_CHECK', ''), null);
});

test('the skip is checked on the server, fenced to the job\'s branch, and kept in the job\'s history', () => {
  const w = src('lib/actions/workshop.ts');
  // Who runs a job alone: the platform team, or the permission held AT THE JOB'S BRANCH (never with no branch).
  assert.match(w, /if \(!branchId \|\| !\(await allows\('workshop\.job\.run_alone', \{ branchId \}\)\)\) return false;/);
  // Front Desk acts as the supervisor only while the MD leaves that setting on.
  assert.match(w, /frontDeskActsAsSupervisor !== false/);
  const status = fn('lib/actions/workshop.ts', 'updateJobCardStatus');
  assert.match(status, /skippedStep = skipsAStep\(priorStatus, status\);/);
  assert.match(status, /const problem = skipReasonProblem\(priorStatus, status, skipReason\);\s*if \(problem\) throw new WorkshopActionError\(problem\);/);
  assert.match(status, /skippedStep \? 'job_card\.step_skipped'/);
  // Opening a job alone: approved and accepted at once, and said so in the history.
  const create = fn('lib/actions/workshop.ts', 'createJobCard');
  assert.match(create, /await actsForAnyRole\(/);
  assert.match(create, /action: 'job_card\.run_alone'/);
  // The history shows each in plain words.
  // The job's history takes its words from lib/activity-labels.ts (shared with the news bar).
  const labels = src('lib/activity-labels.ts');
  assert.match(src('app/(app)/workshop/job-cards/[id]/page.tsx'), /workshopActionLabel\(historyActionOf\(entry\)\)/);
  for (const label of ["'job_card.step_skipped'", "'job_card.run_alone'", "'estimate.approved_alone'"]) assert.ok(labels.includes(label), `${label} has a label in the job's history`);
  assert.match(src('components/JobCardStatusForm.tsx'), /name="skipReason"/);
});

test('"The MD approves every estimate": off, the Front Desk approves its own estimate; on, only the Owner / MD gives the final word', () => {
  const desk = who(['front-desk-admin']);
  const md = who(['owner']);
  assert.equal(givesFinalEstimateWord(desk, false), true);
  assert.equal(givesFinalEstimateWord(desk, null), true);
  assert.equal(givesFinalEstimateWord(desk, true), false);
  assert.equal(givesFinalEstimateWord(md, true), true);
  assert.equal(givesFinalEstimateWord(who([], { isSuperAdmin: true }), true), true);
  // A Manager, where that role has been switched on, still gives it.
  assert.equal(givesFinalEstimateWord(who(['workshop-manager']), true), true);
  // Off by default in the database.
  assert.match(src('../../packages/database/prisma/schema.prisma'), /estimateNeedsMdApproval\s+Boolean\s+@default\(false\)/);
  // Both routes to the final approval ask the same question.
  const alone = fn('lib/actions/workshop.ts', 'approveEstimateAlone');
  assert.match(alone, /authorize\('workshop\.job\.run_alone', \{ branchId: estimate\.jobCard\.branchId \}/);
  assert.match(alone, /if \(!givesFinalEstimateWord\(p, settings\.estimateNeedsMdApproval\)\) \{[\s\S]*?return \{ waitingForMd: true \};/);
  assert.match(alone, /action: 'estimate\.approved_alone'/);
  const manager = fn('lib/actions/workshop.ts', 'approveEstimateAsManager');
  assert.match(manager, /if \(!givesFinalEstimateWord\(await getPrincipal\(\), settings\.estimateNeedsMdApproval\)\) \{\s*throw new WorkshopActionError\(/);
  // Only the Owner / MD (or the platform team) changes the two switches, and the change is in the audit trail.
  const rules = fn('lib/actions/organisation.ts', 'updateWorkshopRules');
  assert.match(rules, /!principal\.isSuperAdmin && !principal\.roleSlugs\.includes\('owner'\)/);
  assert.match(rules, /inMyOrganisation\(organisationId\)/);
  assert.match(rules, /action: 'organisation\.workshop_rules_updated'/);
});

test('"Front Desk sees money totals": on by default; off, the business totals are held back from the Front Desk only', () => {
  assert.match(src('../../packages/database/prisma/schema.prisma'), /frontDeskSeesMoney\s+Boolean\s+@default\(true\)/);
  assert.deepEqual([...MONEY_TOTAL_KEYS], ['money.totals.view']);
  // The Administrator never has Business Analytics, settings or the IT control room unless the MD grants them.
  // Users, Roles, the Recycle bin and Data Exchange are the MD's: always held back, whatever is granted.
  const HELD = [...ADMIN_HELD_BACK.filter((k) => !MD_ONLY_KEYS.includes(k)), ...MD_ONLY_KEYS];
  assert.deepEqual(withheldFor(['front-desk-admin'], { frontDeskSeesMoney: true }), HELD);
  assert.deepEqual(withheldFor(['front-desk-admin'], null), HELD);
  assert.deepEqual(withheldFor(['front-desk-admin'], { frontDeskSeesMoney: false }), [...HELD, ...MONEY_TOTAL_KEYS]);
  assert.ok(!withheldFor(['front-desk-admin'], null, ['analytics'])!.includes('analytics.business.view'), 'the MD grants Business Analytics');
  const everything = withheldFor(['front-desk-admin'], null, ['analytics', 'settings', 'it'])!;
  for (const k of MD_ONLY_KEYS) assert.ok(everything.includes(k), `${k} stays with the MD, granted or not`);
  for (const k of ['admin.users.manage', 'admin.roles.manage', 'admin.recycle_bin.manage', 'dataexchange.import.run', 'dataexchange.import.approve', 'dataexchange.export.run'] as PermissionKey[]) assert.ok(MD_ONLY_KEYS.includes(k), k);
  // Never the Owner / MD, even one who also holds the Front Desk role.
  assert.equal(withheldFor(['owner'], { frontDeskSeesMoney: false }), undefined);
  assert.equal(withheldFor(['owner', 'front-desk-admin'], { frontDeskSeesMoney: false }), undefined);
  const held = who(['front-desk-admin'], { withheld: [...ADMIN_HELD_BACK, ...MONEY_TOTAL_KEYS] });
  assert.equal(decide(held, 'money.totals.view').allowed, false);
  assert.equal(decide(held, 'analytics.business.view').allowed, false);
  assert.equal(decide(who(['front-desk-admin'], { withheld: ADMIN_HELD_BACK }), 'money.totals.view').allowed, true);
  // The daily work with money stays: estimates, invoices and payments.
  for (const key of ['workshop.estimate.edit', 'workshop.payment.record'] as PermissionKey[]) assert.equal(decide(held, key, { branchId: 'b1' }).allowed, true, key);
  // The platform support account sees no money at all (IT and settings only).
  assert.equal(decide(who([], { isSuperAdmin: true }), 'money.totals.view').allowed, false);
  assert.match(src('lib/authz/server.ts'), /withheld: isSuperAdmin \? undefined : withheldFor\(/);
});

test('a role is switched on and off by an administrator of its own organisation; one that people hold stays on; nothing is deleted', () => {
  const sw = fn('lib/actions/roles.ts', 'setRoleInUse');
  assert.match(sw, /authorize\('admin\.roles\.manage'/);
  assert.match(sw, /inMyOrganisation\(role\.organisationId\)/);
  assert.match(sw, /CORE_ROLES\.includes\(role\.slug\)\) throw/);
  assert.match(sw, /still (has|have)/);
  assert.match(sw, /action: on \? 'role\.switched_on' : 'role\.switched_off'/);
  assert.ok(!/\.delete(Many)?\(/.test(sw), 'switching a role off deletes nothing');
  // A switched-off role is not offered, and cannot be given by a direct call either.
  const users = src('lib/actions/users-admin.ts');
  assert.match(fn('lib/actions/users-admin.ts', 'assignRole'), /is switched off\. Switch it on first/);
  // Adding a person (Users and Staff records): one check, roleRefusal, refuses a switched-off role.
  assert.match(fn('lib/actions/users-admin.ts', 'createStaffMember'), /const refusal = roleRefusal\(/);
  assert.match(src('lib/staff-roles.ts'), /if \(!roleInUse\(role\.slug, ctx\.extraRoles\)\) return `\$\{role\.name\} is switched off\. The MD switches it on first/);
  assert.match(users, /role\.slug === 'owner' && !p\.isSuperAdmin && !p\.roleSlugs\.includes\('owner'\)/);
  // Every organisation gets the two roles, and a role people already hold is switched on, by the deploy's own SQL.
  const sql = src('../../scripts/postdeploy/0007-two-person-workshop.sql');
  assert.match(sql, /'Owner \/ MD', 'owner'/);
  assert.match(sql, /'Front Desk \(Admin\)', 'front-desk-admin'/);
  assert.match(sql, /ON CONFLICT \("organisationId", "slug"\) DO NOTHING/);
  assert.ok(!/\b(DELETE|DROP|TRUNCATE)\b/i.test(sql.replace(/^--.*$/gm, '')), 'the SQL removes nothing');
});

test('every staff member has an employee ID issued by the server, and can be given a company email', () => {
  const create = fn('lib/actions/users-admin.ts', 'createStaffMember');
  assert.match(create, /const employeeId = await nextEmployeeId\(branch\.id\);/);
  assert.match(create, /const companyEmail = cleanCompanyEmail\(input\.companyEmail\);/);
  const set = fn('lib/actions/users-admin.ts', 'setCompanyEmail');
  assert.match(set, /authorize\('admin\.users\.manage'/);
  assert.match(set, /manageableStaff\(userId\)/);
  assert.match(set, /action: 'user\.company_email_set'/);
  assert.match(src('../../packages/database/prisma/schema.prisma'), /companyEmail\s+String\?/);
  assert.match(src('components/AddStaffForm.tsx'), /name="companyEmail"/);
});

test('deleting a staff member: the MD only, to the Recycle bin; the Administrator switches a person off', () => {
  const del = fn('lib/actions/users-admin.ts', 'deleteStaffToBin');
  assert.match(del, /if \(!p\.roleSlugs\.includes\('owner'\)\) throw new Error\('Only the MD can delete a staff member/);
  assert.match(del, /moveStaffToBin\(userId, why, p\.userId\)/);
  assert.match(del, /action: 'user\.moved_to_recycle_bin'/);
  assert.match(del, /You cannot delete your own account/);
  assert.match(del, /A master administrator cannot be deleted/);
  // In the bin: switched off, signed out, kept as a row (the name stays on their work), and restorable.
  const bin = src('lib/recycle-bin/server.ts');
  const move = bin.slice(bin.indexOf('export async function moveStaffToBin('), bin.indexOf('// ── Many at once'));
  assert.match(move, /tx\.recycleBinItem\.create\(/);
  assert.match(move, /data: \{ isActive: false, binnedAt: now \}/);
  assert.match(move, /tx\.session\.deleteMany\(\{ where: \{ userId: id \} \}\)/);
  assert.ok(!/tx\.user\.delete\(/.test(move), 'the account row is kept');
  assert.match(bin, /data: \{ binnedAt: null \}/, 'restoring brings the account back into view');
  // Out of the Users page while it is in the bin, and not switched on from there.
  assert.match(fn('lib/actions/users-admin.ts', 'listUsersForAdmin'), /const scope = \{ binnedAt: null,/);
  assert.match(fn('lib/actions/users-admin.ts', 'setStaffActive'), /This account is in the Recycle bin\. Restore it there first\./);
  // The MD and the Administrator switch a person off (deactivate); the Delete form is shown to the MD only.
  for (const slug of CORE_ROLES) assert.equal(decide(who([slug]), 'admin.users.manage').allowed, true, slug);
  assert.match(src('app/(app)/users/page.tsx'), /\{isMd && u\.id !== me && !u\.roles\.some\(\(r\) => r\.isPlatform\) \? \(\s*<form action=\{deleteStaffFormAction\}/);
});

test('bringing records in from Zoho: one person can check, approve and load their own file, and it is recorded', () => {
  const actions = src('lib/actions/data-exchange.ts');
  const waive = actions.slice(actions.indexOf('async function secondSignatureAsMaster('), actions.indexOf('// ── Lists and one import'));
  assert.match(waive, /await allows\('workshop\.job\.run_alone'\)/);
  assert.match(waive, /action: 'separation_of_duties\.waived'/, 'approving your own import is written to the audit trail');
  const approve = fn('lib/actions/data-exchange.ts', 'approveImport');
  assert.match(approve, /job\.createdById === userId && !\(await secondSignatureAsMaster\(userId, job\.id\)\)/);
  assert.match(approve, /job\.status !== 'AWAITING_APPROVAL'/, 'still only after the file has been checked and sent for approval');
  // Both roles of the two-person workshop hold it; a receptionist of a larger workshop does not.
  for (const slug of CORE_ROLES) {
    for (const key of ['workshop.job.run_alone', 'dataexchange.import.run', 'dataexchange.import.approve', 'dataexchange.export.run'] as PermissionKey[]) assert.equal(decide(who([slug]), key).allowed, true, `${slug}: ${key}`);
  }
  assert.equal(decide(who(['receptionist']), 'workshop.job.run_alone').allowed, false);
  // The page says so, and lists the Zoho files in the order they load.
  assert.match(src('components/data-exchange/ImportJobView.tsx'), /You run the workshop, so you may approve it yourself after looking through the preview below; this is recorded\./);
  const page = src('app/(app)/data-exchange/page.tsx');
  assert.match(page, /title="Moving from Zoho"/);
  const order = ['customers', 'vehicles', 'invoices', 'jobs'].map((e) => page.indexOf(`{ entity: '${e}',`));
  assert.ok(order.every((i) => i > 0) && order.every((v, i) => i === 0 || v > order[i - 1]!), 'customers, then vehicles, then past invoices, then past jobs');
});

test('estimates export to Excel: one row per line, with each estimate’s totals on its first line only', () => {
  const kinds = src('lib/exports/kinds.ts');
  const est = kinds.slice(kinds.indexOf("const estimates: ExportKind = {"), kinds.indexOf("const services: ExportKind = {"));
  assert.match(est, /key: 'estimates', label: 'Estimates', view: \['workshop\.job_card\.view'\]/);
  for (const header of ['Job Card', 'Customer', 'Plate', 'Type', 'Description', 'Quantity', 'Unit price', 'Line total', 'Subtotal', 'Discount', 'VAT', 'Total']) assert.ok(est.includes(`header: '${header}'`), header);
  assert.match(est, /jobReach\(\)/, 'only the Job Cards within reach (a technician: their own)');
  assert.match(est, /jobCardTotals\(e, billingOf\(jc\)\)/, 'the same totals as the estimate, the PDF and the invoice');
  assert.match(est, /i === 0 \? \{ subtotal: t\.subtotal, discount: t\.discountAmount, vatRate: t\.vatRate, vat: t\.vatAmount, total: t\.total \} : \{ subtotal: null/);
  assert.match(kinds, /\[customers, vehicles, parts, stock, suppliers, goodsReceipts, jobCards, estimates, services,/);
  const page = src('app/(app)/data-exchange/page.tsx');
  for (const kind of ['customers', 'vehicles', 'job-cards', 'estimates']) assert.ok(page.includes(`{ kind: '${kind}',`), `${kind} is offered under Export`);
});
