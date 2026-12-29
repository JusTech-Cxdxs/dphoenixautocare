/**
 * Flexible steps, rows 16 and 27 (the owner's answer of 28 December):
 *  16. With the quality check not finished or an item Not OK, the MD or the Front Desk go on in one tap (recorded,
 *      not asked again for the same exceptions); only the MD then releases the car, with a short reason. Every paper
 *      says exactly what was not checked or Not OK, never that it passed.
 *  27. The MD gives the right to release (an ordinary release only) to a named person and takes it back; "Owner
 *      collected" is one tap, with no name to type.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { QC_FINAL, QC_ITEMS, qcFact, qcStanding, qcStandingLine, qcWarning } from '../lib/workshop/qc-checklist';
import { SKIP_KINDS } from '../lib/skips-core';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

const allOk = () => Object.fromEntries(QC_ITEMS.map((i) => [i.code, { answer: 'OK' }]));
const finalYes = { 'f-work-matches': 'YES', 'f-complaint-resolved': 'YES', 'f-old-parts-returned': 'YES', roadTestPerformed: true };

test('row 16: a check never started is every line not checked, and it never reads as passed', () => {
  const s = qcStanding(null);
  assert.equal(s.passed, false);
  assert.equal(s.notOk.length, 0);
  assert.ok(s.notChecked.length >= QC_ITEMS.length + QC_FINAL.length, 'every item and final question is listed');
  assert.ok(s.notChecked.includes('Mileage out'));
  const line = qcStandingLine(s);
  assert.match(line, /^Not passed\. Not checked: /);
  assert.doesNotMatch(line, /Passed/);
});

test('row 16: exactly what is Not OK, with its note, and a final question answered No', () => {
  const answers = { ...allOk(), [QC_ITEMS[0]!.code]: { answer: 'NOT_OK', note: 'worn' } };
  const s = qcStanding({ passedAt: null, answers, finalAnswers: { ...finalYes, 'f-work-matches': 'NO' }, mileageOut: 1000, roadTestKm: 3 });
  assert.equal(s.passed, false);
  assert.deepEqual(s.notChecked, []);
  assert.deepEqual(s.notOk, [`${QC_ITEMS[0]!.label} (worn)`, 'Work done matches the job card: No']);
  assert.equal(qcStandingLine(s), `Not passed. Not OK: ${QC_ITEMS[0]!.label} (worn), Work done matches the job card: No`);
});

test('row 16: a passed check is "Passed" and lists nothing; a Not OK after it (a recheck) is not passed', () => {
  const ok = qcStanding({ passedAt: new Date(), answers: allOk(), finalAnswers: finalYes, mileageOut: 1000, roadTestKm: 3 });
  assert.deepEqual(ok, { passed: true, notChecked: [], notOk: [] });
  assert.equal(qcStandingLine(ok), 'Passed');
  const later = qcStanding({ passedAt: new Date(), answers: { ...allOk(), [QC_ITEMS[1]!.code]: { answer: 'NOT_OK', note: null } }, finalAnswers: finalYes, mileageOut: 1000, roadTestKm: 3 });
  assert.equal(later.passed, false);
  assert.deepEqual(later.notOk, [QC_ITEMS[1]!.label]);
});

test('row 16: the warning names the MD, and another item Not OK is a new warning while the same set is not', () => {
  const one = qcStanding({ passedAt: null, answers: { ...allOk(), [QC_ITEMS[0]!.code]: { answer: 'NOT_OK', note: 'worn' } }, finalAnswers: finalYes, mileageOut: 1, roadTestKm: 1 });
  const two = qcStanding({ passedAt: null, answers: { ...allOk(), [QC_ITEMS[0]!.code]: { answer: 'NOT_OK', note: 'worn' }, [QC_ITEMS[2]!.code]: { answer: 'NOT_OK', note: 'loose' } }, finalAnswers: finalYes, mileageOut: 1, roadTestKm: 1 });
  assert.match(qcWarning(one), /only the MD can release the car, with a short reason/);
  assert.match(qcWarning(qcStanding(null)), /^QC is not finished: \d+ not checked \(.+ and \d+ more\)\./);
  assert.equal(qcFact(one), qcFact({ ...one, notOk: [...one.notOk] }));
  assert.notEqual(qcFact(one), qcFact(two));
  assert.ok(qcFact(one).length <= 80, 'fits the warning draft');
  assert.ok(SKIP_KINDS['qc-release'], 'the MD’s release with the check not passed is on the MD’s page');
});

test('row 16: the step is a one-tap warning for the MD and the Front Desk, saved with the move in one transaction', () => {
  const w = read('lib/actions/workshop.ts');
  const status = w.slice(w.indexOf('async function updateJobCardStatusNow'), w.indexOf('// Security expects the vehicle at the gate'));
  assert.match(status, /if \(!\(await actsForAnyRole\(jobCard\.branchId\)\)\) \{\s*throw new WorkshopActionError\('QC has not passed yet/);
  assert.match(status, /if \(!\(await continuedBefore\(prisma, id, kind, fact\)\)\) \{\s*if \(!confirmed\.includes\(kind\)\) throw new NeedsConfirmation\(\{ kind, fact, message: qcWarning\(standing\) \}\);/);
  assert.match(status, /await prisma\.\$transaction\(async \(tx\) => \{\s*claimed\(await tx\.jobCard\.updateMany/);
  assert.match(status, /if \(qcSkip\) \{\s*await recordSkip\(tx, \{/);
  // The check-out still needs the check passed, or the MD's release with a reason.
  assert.match(status, /if \(!released\.qcOverrideReason && !\(await qcPassedNow\(id\)\)\) throw/);
  // The passed time is never set by going on: only the checklist sets it.
  assert.doesNotMatch(status, /passedAt: new Date\(\)|passedAt: now/);
  const flow = read('lib/actions/job-flow-form-handlers.ts');
  assert.match(flow, /markReady\(id, str\(f, 'reason'\), confirmedKinds\(f\)\)/);
  assert.match(read('app/(app)/workshop/job-cards/[id]/page.tsx'), /<OneTapResend action=\{oneTapFor === 'ready' \? markReadyFormAction : oneTapFor === 'payment' \? recordPaymentFormAction : updateJobCardStatusFormAction\} draft=\{oneTap\} \/>/);
});

test('row 16: the release with the check not passed is the MD’s alone, with a reason, and the exceptions are kept on it', () => {
  const rel = read('lib/actions/release.ts');
  assert.match(rel, /if \(qcOverride && !md\) throw new ReleaseError\('Only the MD can release a car with the quality check not passed\.'\);/);
  assert.match(rel, /if \(qcOverride && qcReason\.length < 5\) throw new ReleaseError/);
  assert.match(rel, /qcOverrideReason: qcOverride \? qcReason : null, \.\.\.\(exceptions \? \{ qcExceptions: exceptions \} : \{\}\)/);
  assert.match(rel, /if \(exceptions\) await recordSkip\(tx, \{ kind: 'qc-release'/);
  // Every paper and screen: the exact words, never "Passed" unless it passed.
  const print = read('app/print/job-cards/[id]/release/page.tsx');
  assert.match(print, /function qcWords\([\s\S]*if \(v\.qc\.passed\) return 'Passed';/);
  assert.doesNotMatch(print, /v\.qc\.notOk \? `\$\{v\.qc\.notOk\} Not OK` : 'Not passed'/);
  assert.match(read('app/print/job-cards/[id]/page.tsx'), /const qcNotPassed = await qcNotPassedLine\(id\);/);
  assert.match(read('lib/enyo/tools/records.ts'), /qualityCheck: line/);
  assert.match(read('../website/lib/customer-portal/data.ts'), /qcNote: qc\.get\(jc\.id\) \?\? null/);
  assert.match(read('lib/job-flow.ts'), /if \(j\.qcNotPassed && !j\.qcPassedAt\) push\('qc', true, j\.completedAt \?\? null, j\.qcNotPassed, true\);/);
});

test('row 27: the right to release is the MD’s to give and take back, read on every call, for an ordinary release only', () => {
  const d = read('lib/release-delegation.ts');
  assert.match(d, /where: \{ userId, organisationId, takenBackAt: null \}/);
  assert.match(d, /return Boolean\(u\?\.isActive\);/, 'it ends when the person is deactivated');
  const a = read('lib/actions/release-delegation.ts');
  assert.match(a, /if \(!\(await allows\('workshop\.vehicle\.release'\)\)\) await refuse\('workshop\.vehicle\.release'/);
  assert.match(a, /prisma\.user\.findFirst\(\{ where: \{ id: userId, organisationId: md\.organisationId, isActive: true \}/);
  assert.match(a, /action: 'release\.right_given'/);
  assert.match(a, /action: 'release\.right_taken_back'/);
  assert.doesNotMatch(a, /releaseDelegation\.delete/, 'never deleted');
  const rel = read('lib/actions/release.ts');
  assert.match(rel, /if \(\(overriding \|\| overLimitTick\) && !md\) throw new ReleaseError\('Only the MD can release a car with less paid than the rule asks\.'\);/);
  assert.match(rel, /collectedByOwner: ownerCollected, byDelegate: !md,/);
  assert.match(rel, /const who = ownerCollected \? view\.ownerName\.slice\(0, 120\) : typed;/);
  const page = read('app/(app)/workshop/job-cards/[id]/release/page.tsx');
  assert.match(page, /<SubmitButton name="ownerCollected" value="1" testId="release-owner-collected" label="Owner collected"/);
  // The release context is set by the server alone, around the release's own close and check-out.
  assert.match(rel, /await asTheRelease\(job\.id, async \(\) => \{/);
});

test('row 28: the MD closes and cancels alone (recorded); everyone else, the Front Desk included, needs a second person', () => {
  const w = read('lib/actions/workshop.ts');
  assert.match(w, /async function isTheMd\(branchId: string \| null \| undefined\): Promise<boolean> \{[\s\S]{0,300}return \(await getPrincipal\(\)\)\.roleSlugs\.includes\('owner'\);/);
  assert.doesNotMatch(w, /export async function isTheMd/, 'not an action a browser can call');
  const cancelApprove = w.slice(w.indexOf('export async function approveCancellationRequest'), w.indexOf('export async function approveCancellationRequest') + 3000);
  assert.match(cancelApprove, /if \(request\.requestedById === user\.id && !\(await isTheMd\(request\.jobCard\.branchId\)\)\) \{/);
  assert.match(w, /if \(request\.requestedById === user\.id && !releasing && !\(await isTheMd\(request\.jobCard\.branchId\)\)\) \{/);
  const cancelAsk = w.slice(w.indexOf('export async function requestJobCardCancellation'), w.indexOf('export async function approveCancellationRequest'));
  assert.match(cancelAsk, /if \(await isTheMd\(jobCard\.branchId\)\) \{[\s\S]*await approveCancellationRequest\(mine\.id, 'Cancelled by the MD alone\.'\);[\s\S]*action: 'job_card\.md_alone'/);
  assert.match(w, /if \(!opts\?\.byRelease && !\(await isTheMd\(jobCard\.branchId\)\)\) throw new WorkshopActionError\('Closing a job alone is the MD’s/);
  const page = read('app/(app)/workshop/job-cards/[id]/page.tsx');
  assert.match(page, /label=\{viewerIsOwner \? 'Cancel the job' : 'Request cancellation'\}/);
  // The history's words live in lib/activity-labels.ts (Stage 6), read through historyActionOf.
  assert.match(read('lib/activity-labels.ts'), /'job_card\.md_alone': 'Done by the MD alone'/);
});
