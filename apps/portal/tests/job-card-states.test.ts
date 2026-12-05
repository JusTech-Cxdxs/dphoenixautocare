/**
 * The workshop figures on the dashboard open the list of exactly the Job
 * Cards they count: each state's statuses match the count's own rule.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_STATES } from '../lib/job-card-states';

const ROOT = join(__dirname, '..', '..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const ALL = ['CHECKED_IN', 'IN_PROGRESS', 'AWAITING_PARTS', 'QUALITY_CHECK', 'AWAITING_CUSTOMER_APPROVAL', 'COMPLETED', 'READY_FOR_COLLECTION', 'CLOSED', 'CHECKED_OUT', 'CANCELLED'];
const without = (...out: string[]) => ALL.filter((s) => !out.includes(s));

test('each list holds exactly the statuses its figure counts', () => {
  assert.deepEqual([...JOB_STATES.active.statuses], without('CHECKED_OUT', 'CANCELLED'));
  assert.match(src('lib/custody.ts'), /status: \{ notIn: \['CHECKED_OUT', 'CANCELLED'\] \}/);
  assert.deepEqual([...JOB_STATES.in.statuses], without('CLOSED', 'CHECKED_OUT', 'CANCELLED'));
  assert.match(src('lib/actions/leadership.ts'), /const OPEN_JC = \['CLOSED', 'CHECKED_OUT', 'CANCELLED'\] as const;/);
  assert.deepEqual([...JOB_STATES.ready.statuses], ['READY_FOR_COLLECTION']);
  assert.deepEqual([...JOB_STATES.parts.statuses], ['AWAITING_PARTS']);
  assert.deepEqual([...JOB_STATES.customer.statuses], ['AWAITING_CUSTOMER_APPROVAL']);
});

test('the boxes link to their lists, and the list shows every job it counts', () => {
  const lead = src('components/dashboard/LeadershipOverview.tsx');
  for (const s of ['in', 'ready', 'parts', 'customer']) assert.match(lead, new RegExp(`/workshop/job-cards\\?state=${s}'`), s);
  assert.match(src('app/(app)/dashboard/page.tsx'), /'Active Job Cards', value: counts\.activeJobCards, href: '\/workshop\/job-cards\?state=active'/);
  assert.match(src('lib/actions/workshop.ts'), /take: statuses \? 2000 : 100,/);
  assert.match(src('app/(app)/users/page.tsx'), /href="\/users\?show=no-id"/);
});
