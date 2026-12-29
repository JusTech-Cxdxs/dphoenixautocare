/**
 * The job timeline: Checked in → Examined (optional) → Estimate → Approved →
 * Work in progress → QC → Ready → Released, with the supervisor's and
 * technician's steps only when a job needs them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { jobFlowSteps, currentFlowStep, flowReason, TIMELINE, type FlowJob } from '../lib/job-flow';
import { skipsAStep } from '../lib/job-card-status-rules';

const t = new Date('2026-12-01T09:00:00Z');
const base: FlowJob = {
  status: 'CHECKED_IN', createdAt: t, inspectedAt: null, inspectedByName: null, inspectionSkippedReason: null,
  needsSignOff: false, supervisorName: null, technicianName: null, supervisorSignedAt: null, technicianSignedAt: null,
  workStartedAt: null, readyForCollectionAt: null, completedAt: null, checkedOutAt: null, closedAt: null, collectedByName: null, estimate: null,
};
const states = (j: FlowJob) => jobFlowSteps(j).map((s) => `${s.key}:${s.state}`);

test('eight steps by default, in the workshop words; the examination is next after check-in', () => {
  assert.deepEqual(states(base), ['check-in:done', 'inspection:current', 'estimate:waiting', 'approved:waiting', 'work:waiting', 'qc:waiting', 'ready:waiting', 'collected:waiting']);
  assert.deepEqual(jobFlowSteps(base).map((s) => s.label), [...TIMELINE]);
  assert.deepEqual([...TIMELINE], ['Checked in', 'Examined', 'Estimate', 'Approved', 'Work in progress', 'QC', 'Ready', 'Released']);
});

test('the estimate is done once sent; Approved once the customer says yes; QC once the work is checked', () => {
  const draft = { status: 'DRAFT', managerApprovedAt: null, customerNotifiedAt: null, customerApprovedAt: null, customerApprovedVia: null as string | null };
  const inspected = { ...base, inspectedAt: t, inspectedByName: 'Musa Bello' };
  assert.equal(jobFlowSteps(inspected)[1]!.detail, 'By Musa Bello');
  assert.equal(jobFlowSteps({ ...inspected, estimate: draft }).find((s) => s.key === 'estimate')?.detail, 'Being written');
  const ready = { ...draft, status: 'MANAGER_APPROVED', managerApprovedAt: t };
  assert.equal(jobFlowSteps({ ...inspected, estimate: ready }).find((s) => s.key === 'estimate')?.detail, 'Ready to send to the customer');
  const sent = { ...ready, customerNotifiedAt: t };
  assert.equal(currentFlowStep({ ...inspected, status: 'AWAITING_CUSTOMER_APPROVAL', estimate: sent }), 'approved');
  const yes = { ...sent, customerApprovedAt: t, customerApprovedVia: null };
  assert.equal(currentFlowStep({ ...inspected, status: 'IN_PROGRESS', workStartedAt: t, estimate: yes }), 'qc');
  assert.equal(currentFlowStep({ ...inspected, status: 'IN_PROGRESS', workStartedAt: t, qcPassedAt: t, estimate: yes }), 'ready');
  assert.equal(currentFlowStep({ ...inspected, status: 'COMPLETED', workStartedAt: t, completedAt: t, estimate: yes }), 'ready');
  assert.equal(currentFlowStep({ ...inspected, status: 'READY_FOR_COLLECTION', workStartedAt: t, readyForCollectionAt: t, estimate: yes }), 'collected');
});

test('the approval steps appear only when a job needs them', () => {
  const keys = jobFlowSteps({ ...base, needsSignOff: true, supervisorName: 'Supervisor One' }).map((s) => s.key);
  assert.deepEqual(keys, ['check-in', 'inspection', 'estimate', 'supervisor', 'approved', 'work', 'technician', 'qc', 'ready', 'collected']);
  assert.equal(jobFlowSteps({ ...base, needsSignOff: true, supervisorName: 'Supervisor One' }).find((s) => s.key === 'supervisor')?.detail, 'Supervisor: Supervisor One');
});

test('a skipped inspection shows its reason and the estimate is next', () => {
  const j = { ...base, inspectionSkippedReason: 'Customer in a hurry' };
  const s = jobFlowSteps(j);
  assert.equal(s[1]!.state, 'skipped');
  assert.equal(s[1]!.detail, 'Skipped: Customer in a hurry');
  assert.equal(currentFlowStep(j), 'estimate');
});

test('moving on without recording a step shows it as skipped, never current again', () => {
  const j = { ...base, status: 'IN_PROGRESS', workStartedAt: t };
  const s = jobFlowSteps(j);
  assert.deepEqual(s.map((x) => x.state), ['done', 'skipped', 'skipped', 'skipped', 'done', 'current', 'waiting', 'waiting']);
  assert.equal(s[1]!.detail, 'Not recorded');
});

test('the whole flow done: nothing is next; a cancelled job has nothing next', () => {
  const e = { status: 'MANAGER_APPROVED', managerApprovedAt: t, customerNotifiedAt: t, customerApprovedAt: t, customerApprovedVia: null };
  const j = { ...base, status: 'CHECKED_OUT', inspectedAt: t, workStartedAt: t, readyForCollectionAt: t, checkedOutAt: t, collectedByName: 'Driver', estimate: e };
  assert.ok(jobFlowSteps(j).every((s) => s.state === 'done'));
  assert.equal(currentFlowStep(j), null);
  assert.equal(currentFlowStep({ ...base, status: 'CANCELLED' }), null);
});

test('a reason is at least three letters, trimmed and kept short', () => {
  assert.equal(flowReason('  ok '), null);
  assert.equal(flowReason('By  phone'), 'By phone');
  assert.equal(flowReason('x'.repeat(400))?.length, 300);
});

test('in progress straight to completed is the short flow, not a skipped step', () => {
  assert.equal(skipsAStep('IN_PROGRESS', 'COMPLETED'), false);
});

test('every job flow action is for the person running the job, and keeps a history entry', () => {
  const src = readFileSync(join(__dirname, '..', '..', 'lib', 'actions', 'job-flow.ts'), 'utf8');
  assert.match(src, /authorize\('workshop\.job\.run_alone'/);
  for (const a of ['inspection_recorded', 'inspection_skipped', 'people_set', 'supervisor_signed_on_behalf', 'technician_signed_on_behalf']) assert.match(src, new RegExp(`job_card\\.${a}`));
  // Staff are picked from the staff records: no login needed.
  assert.doesNotMatch(src.slice(src.indexOf('export async function setJobPeople'), src.indexOf('export async function signOffOnBehalf')), /hasLogin/);
});
