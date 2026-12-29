/**
 * Stage 1, after testing it as each role: the fixes those runs asked for.
 * The work step reads "Under way" (not Done) while the work is going on;
 * the "Not verified" figure opens exactly the people it counts; with the
 * Front Desk setting off, the MD (not the platform team) is offered as the
 * supervisor; the staff pickers never list the platform team; plain words
 * at release and in the invitation email.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { jobFlowSteps, type FlowJob } from '../lib/job-flow';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const t = new Date('2026-12-01T09:00:00Z');
const base: FlowJob = {
  status: 'CHECKED_IN', createdAt: t, inspectedAt: null, inspectedByName: null, inspectionSkippedReason: null,
  needsSignOff: false, supervisorName: null, technicianName: null, supervisorSignedAt: null, technicianSignedAt: null,
  workStartedAt: null, readyForCollectionAt: null, completedAt: null, checkedOutAt: null, closedAt: null, collectedByName: null, estimate: null,
};
const work = (j: FlowJob) => jobFlowSteps(j).find((s) => s.key === 'work')!;

test('the work step is "Under way" while the work is going on, and Done once it is finished', () => {
  assert.equal(work(base).underWay, undefined, 'not started: nothing under way');
  for (const status of ['IN_PROGRESS', 'AWAITING_PARTS'] as const) {
    const w = work({ ...base, status, workStartedAt: t });
    assert.equal(w.state, 'done');
    assert.equal(w.underWay, true, `${status}: under way`);
  }
  for (const status of ['QUALITY_CHECK', 'READY_FOR_COLLECTION', 'CHECKED_OUT'] as const) {
    assert.equal(work({ ...base, status, workStartedAt: t, readyForCollectionAt: status === 'QUALITY_CHECK' ? null : t }).underWay, undefined, `${status}: finished`);
  }
  const panel = read('components/JobFlowPanel.tsx');
  assert.match(panel, /s\.underWay \? 'Under way' : STATE_WORD\[s\.state\]/);
});

test('the "Not verified" figure and its filter count the same people (switched-on staff only)', () => {
  const src = read('lib/actions/users-admin.ts');
  assert.match(src, /filters\.status === 'not-verified' \? \{ isActive: true, NOT: \{ \.\.\.VERIFIED_STAFF_WHERE \} \}/);
  assert.match(src, /prisma\.user\.count\(\{ where: \{ \.\.\.scope, isActive: true, NOT: \{ \.\.\.VERIFIED_STAFF_WHERE \} \} \}\)/);
});

test('with no Workshop Supervisor, the MD of the organisation is offered before the platform team', () => {
  const core = read('lib/workshop-core.ts');
  assert.match(core, /export async function mdSupervisorWhere/);
  assert.match(core, /roles: \{ some: \{ role: \{ slug: 'owner' \} \} \}/);
  assert.match(core, /\.\.\.\(md \? \[md\] : \[\]\)/, 'the MD may be chosen as supervisor');
  const src = read('lib/actions/workshop.ts');
  const body = src.slice(src.indexOf('async function listEligibleSupervisorsForDepartmentId'), src.indexOf('export async function listEligibleSupervisorsForVehicleType'));
  assert.ok(body.indexOf('mdSupervisorWhere') > 0 && body.indexOf('mdSupervisorWhere') < body.indexOf('masterAdmins'), 'the MD comes before the stand-in');
  assert.match(body, /if \(mds\.length > 0\) return \{ supervisors: mds\.map\(pickRow\), usingFallback: false \}/);
});

test('the technician and "Examined by" pickers never list the platform team, and show job titles', () => {
  const NOT = 'NOT: { roles: { some: { role: { isSuperAdmin: true } } } }';
  const ws = read('lib/actions/workshop.ts');
  for (const name of ['listAssignableStaff', 'listStaffForNewJobCard']) {
    const at = ws.indexOf(`export async function ${name}`);
    assert.ok(ws.slice(at, at + 1600).includes(NOT), `${name} hides the platform team`);
  }
  const flow = read('lib/actions/job-flow.ts');
  assert.ok(flow.slice(flow.indexOf('export async function listJobStaff')).includes(NOT));
  const exam = read('lib/actions/examination.ts');
  assert.ok(exam.slice(exam.indexOf('export async function listJobStaffFor')).includes(NOT), 'the examination and QC list too (Stage 3)');
  assert.match(read('components/JobFlowPanel.tsx'), /staffOptionLabel\(p\)/);
  assert.match(read('lib/staff-label.ts'), /\[s\.jobTitle, s\.department\]/);
});

test('release refusals in workshop words, and the invitation names the company', () => {
  const ws = read('lib/actions/workshop.ts');
  assert.ok(!ws.includes('before a close can be requested'));
  assert.ok(!ws.includes('before this Job Card can be checked out'));
  // Stage 5: the words match the rule: in full, or the MD's release from the set share.
  assert.ok(ws.includes("const PAY_BEFORE_LEAVING = 'The balance must be paid before the vehicle leaves: record the payment under Payments first. The MD can release it with part paid once the share set for release is paid (Release)"));
  assert.ok(!ws.includes('must be paid in full before the vehicle is released'));
  const mail = read('lib/email-templates/staff-access.ts');
  assert.ok(mail.includes('`Welcome to ${o.companyName}: your staff account`'));
  assert.ok(!/Welcome to EJO 100/.test(mail));
});

test('the setting says what it does: off applies to new jobs; releasing stays with the MD (Stage 3)', () => {
  const org = read('app/(app)/organisation/page.tsx');
  assert.ok(org.includes('Off: on new jobs, only the MD assigns technicians'));
  assert.ok(org.includes('Releasing a vehicle stays with the MD.'));
});

test('a staff record without a login is not told it can request exit passes', () => {
  const users = read('app/(app)/users/page.tsx');
  assert.ok(!users.includes('they can only request exit passes'));
  // Part A: every person has a role chosen from the list, with or without a login (it drives the pickers).
  assert.ok(users.includes('{ROLE_NOT_SET} below.'));
});
