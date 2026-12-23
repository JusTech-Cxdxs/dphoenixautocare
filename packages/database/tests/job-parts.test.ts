/**
 * EJO 100's rule for a job waiting on parts (src/job-parts.ts), shared by the
 * staff portal and the customer website: while any request on the job is
 * open it reads Awaiting parts; when none is, In progress. A job anywhere
 * else is never moved.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { partsStatusReason, partsStatusTarget } from '../src/job-parts';

test('an open request moves a job in progress to Awaiting parts; none open moves it back', () => {
  assert.equal(partsStatusTarget('IN_PROGRESS', true), 'AWAITING_PARTS');
  assert.equal(partsStatusTarget('AWAITING_PARTS', false), 'IN_PROGRESS');
  assert.equal(partsStatusTarget('IN_PROGRESS', false), null, 'already right');
  assert.equal(partsStatusTarget('AWAITING_PARTS', true), null, 'already right');
});

test('a job waiting for the customer, at the quality check, ready, collected or closed is never moved', () => {
  for (const s of ['CHECKED_IN', 'AWAITING_CUSTOMER_APPROVAL', 'QUALITY_CHECK', 'COMPLETED', 'READY_FOR_COLLECTION', 'CLOSED', 'CHECKED_OUT', 'CANCELLED']) {
    assert.equal(partsStatusTarget(s, true), null, s);
    assert.equal(partsStatusTarget(s, false), null, s);
  }
});

test('the history says why in plain words', () => {
  assert.equal(partsStatusReason('AWAITING_PARTS'), 'Parts requested and not yet received');
  assert.equal(partsStatusReason('IN_PROGRESS'), 'All requested parts received');
});
