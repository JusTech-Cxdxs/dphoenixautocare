/**
 * A fresh approval link sent after a decline takes the customer's new decline
 * (its note kept, staff told, other links stopped); only a repeat in the client
 * portal, or the same link pressed twice, is a repeat.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
test('a decline is a repeat only for the link that took it, or in the portal', () => {
  const core = read('lib/estimate-approval-core.ts');
  const same = core.slice(core.indexOf('export function sameAnswer('), core.indexOf('/** The work has started'));
  assert.match(same, /return declineCounts && Boolean\(e\.customerDeclinedAt\) && !e\.customerApprovedAt;/, 'a decline counts only when the caller says it is the same link or the portal');
});

test('the early "repeat" shortcut for a decline is for the client portal only', () => {
  const core = read('lib/estimate-approval-core.ts');
  const fn = core.slice(core.indexOf('export async function recordEstimateAnswer('), core.indexOf('export function bankOnFile('));
  assert.match(fn, /if \(o\.via === 'PORTAL' && o\.answer === 'decline' && jc\.estimate\?\.customerDeclinedAt && sameAnswer\(jc, o\.answer, true\)\) return \{[^}]*repeat: true/);
  // The link's own double press is caught where the link is claimed.
  assert.match(fn, /sameAnswer\(jc, o\.answer, Boolean\(l\.usedAt\)\)/);
});
