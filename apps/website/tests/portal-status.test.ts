/**
 * The customer's status words once they have answered: an approved estimate
 * never reads "Waiting for your approval" while the deposit is awaited.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { jobCardStatus, jobCardStatusFor, APPROVED_AWAITING_DEPOSIT } from '../lib/customer-portal/status';

test('approved and waiting for the deposit: the heading says so', () => {
  assert.equal(jobCardStatusFor('AWAITING_CUSTOMER_APPROVAL', false).label, 'Waiting for your approval');
  assert.deepEqual(jobCardStatusFor('AWAITING_CUSTOMER_APPROVAL', true), APPROVED_AWAITING_DEPOSIT);
  assert.equal(APPROVED_AWAITING_DEPOSIT.label, 'Approved: waiting for the deposit');
  assert.deepEqual(jobCardStatusFor('IN_PROGRESS', true), jobCardStatus('IN_PROGRESS'));
});

test('a fleet company is greeted by its name, an individual by their title and surname (or their first name without a title)', () => {
  const src = readFileSync(join(__dirname, '..', '..', 'app', 'customer-portal', 'dashboard', 'page.tsx'), 'utf8');
  assert.match(src, /me\.customerType === 'ORGANIZATION' \? \(me\.companyName \|\| me\.fullName\) : addressedAs\(me\.fullName, me\.title\)/);
});
