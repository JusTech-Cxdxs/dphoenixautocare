import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AREAS } from '../lib/authz/page-areas';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

test('the MD’s one page of everything skipped: the MD only, his organisation only, read only, a page at a time', () => {
  assert.deepEqual(AREAS.find((a) => a.url === '/workshop/skipped')?.needs, ['workshop.vehicle.release']);
  const a = read('lib/actions/skipped-steps.ts');
  assert.match(a, /^'use server';/);
  // Checked again on the server: a pasted link or a direct call from anyone else is refused.
  assert.match(a, /if \(!\(await allows\('workshop\.vehicle\.release'\)\)\) await refuse\('workshop\.vehicle\.release', 'skippedSteps', 'This page is the MD’s\.'\);/);
  assert.match(a, /const where = \{ organisationId, action: \{ in: \[\.\.\.ACTIONS\] \} \};/);
  assert.match(a, /const ACTIONS = \[SKIPPED_ACTION, 'job_card\.continued_without_customer', STARTED_ON_PAYMENT_ACTION, 'job_card\.md_alone'\] as const;/);
  assert.match(a, /where: \{ id: \{ in: jobIds \}, branch: \{ businessUnit: \{ organisationId \} \} \}/);
  // A private customer is named by number for someone who may not see them.
  assert.match(a, /customer: job \? customerName\(job\.customer, reveal\) : null/);
  // Nothing on it changes the history.
  assert.doesNotMatch(a, /auditLog\.(update|delete|create)/);
  // A payment is never worded as the customer's approval.
  assert.match(a, /'Started on a payment \(not the customer’s approval\)'/);
  assert.match(a, /'Went ahead without the customer’s approval'/);
  assert.match(a, /const p = clampPaging\(paging, total\);/);
  const page = read('app/(app)/workshop/skipped/page.tsx');
  assert.match(page, /const refused = await layoutGuardRoute\('\/workshop\/skipped'\);/);
  assert.match(page, /<ListPager basePath="\/workshop\/skipped"/);
  assert.match(page, /nothing here stops the work/);
  assert.match(read('app/(app)/workshop/page.tsx'), /\{ name: 'Skipped steps', href: '\/workshop\/skipped',/);
});
