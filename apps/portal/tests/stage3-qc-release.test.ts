/**
 * Stage 3: the examination (graded findings, one tap to the estimate,
 * declined findings shown again), work photos and old parts, the QC
 * checklist exactly as the paper form, QC by the MD (a setting), the MD's
 * release with the Authority to Release, and the next-service reminder and
 * feedback request at release.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  QC_FINAL, QC_ITEMS, QC_SECTIONS, markSectionOk, mergeQcAnswers, notOkWithoutNote, qcResult, readQcAnswers, readQcFinal, releaseBlockers,
  type QcItemAnswer,
} from '../lib/workshop/qc-checklist';
import {
  FEEDBACK_DELAY_HOURS, OLD_PART_DISPOSITIONS, QC_PHOTO_SLOTS, RELEASE_STATEMENT, REPAIR_PHOTO_KINDS,
  dispositionLabel, feedbackDueAt, findingLineText, inventoryDifferences, isDisposition, isFindingGrade, isRating, isStage3Slot,
  mayGoToEstimate, nextServiceText, repairSlot,
} from '../lib/workshop/examination';
import { APPROVAL_PERMISSIONS, MD_ONLY_KEYS, ROLE_GRANTS, decide, withheldFor } from '../lib/authz/catalogue';

const root = join(__dirname, '..', '..');
const repo = join(root, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const readRepo = (p: string) => readFileSync(join(repo, p), 'utf8');

const allOk = (): QcItemAnswer[] => QC_ITEMS.map((i) => ({ code: i.code, answer: 'OK' as const }));
const finalYes = { 'f-work-matches': 'YES', 'f-complaint-resolved': 'YES', 'f-old-parts-returned': 'NA' };

// ── The QC checklist, as the paper form ──────────────────────────────

test('the QC checklist has the five sections and items of the paper form, word for word', () => {
  assert.deepEqual(QC_SECTIONS.map((s) => s.title), [
    '1. Engine and under bonnet', '2. Brakes, tyres and suspension', '3. Electrical, lights and A/C', '4. Exterior and interior', '5. Under vehicle and road test',
  ]);
  assert.deepEqual(QC_SECTIONS.map((s) => s.items.length), [6, 5, 4, 4, 4]);
  const labels = QC_ITEMS.map((i) => i.label);
  for (const l of ['Engine oil level', 'Brake pads and hand brake condition', 'Tyre pressure (all 4 plus spare) and condition', 'A/C cold, blower works', 'Body, no new scratches or dents from the workshop', 'No abnormal noise on road, A/C cool when driving']) {
    assert.ok(labels.includes(l), l);
  }
  assert.equal(new Set(QC_ITEMS.map((i) => i.code)).size, QC_ITEMS.length, 'codes are unique');
  assert.deepEqual(QC_FINAL.map((f) => [f.label, [...f.answers]]), [
    ['Work done matches the job card', ['YES', 'NO']],
    ['Customer complaint resolved', ['YES', 'NO']],
    ['Old parts returned', ['YES', 'NO', 'NA']],
  ]);
});

test('QC passes only with every item answered, nothing Not OK, both final questions Yes, mileage out and road test disposition', () => {
  assert.equal(qcResult(allOk(), finalYes, 84500, 6).passed, true);
  const missing = qcResult(allOk().slice(1), finalYes, 84500, 6);
  assert.equal(missing.passed, false);
  assert.ok(missing.missing.includes('Engine oil level'));
  assert.ok(qcResult(allOk(), finalYes, null, 6).missing.includes('Mileage out'));
  assert.ok(qcResult(allOk(), finalYes, 84500, null).missing.includes('Road-test distance'));
  assert.equal(qcResult(allOk(), finalYes, 84500, null, false, 'Road test not authorised').passed, true);
  assert.ok(qcResult(allOk(), finalYes, 84500, null, false, null).missing.includes('Reason road test was not performed'));
  assert.ok(qcResult(allOk(), finalYes, 84500, null, null, null).missing.includes('Road test (performed or not performed)'));
  assert.ok(qcResult(allOk(), finalYes, 84500, null, true, null).missing.includes('Road-test distance'));
  const notOk = qcResult(allOk().map((a) => (a.code === 'q2-tyres' ? { ...a, answer: 'NOT_OK' as const } : a)), finalYes, 84500, 6);
  assert.equal(notOk.passed, false);
  assert.deepEqual(notOk.notOk, ['Tyre pressure (all 4 plus spare) and condition']);
  assert.equal(qcResult(allOk(), { ...finalYes, 'f-complaint-resolved': 'NO' }, 84500, 6).passed, false, 'complaint not resolved: no pass');
  assert.equal(qcResult(allOk(), { ...finalYes, 'f-old-parts-returned': 'NO' }, 84500, 6).passed, true, 'old parts kept is an answer, not a failure');
  assert.equal(qcResult(allOk().map((a, i) => (i === 0 ? { ...a, answer: 'NA' as const } : a)), finalYes, 84500, 6).passed, true, 'N/A is allowed');
});

test('a Not OK needs a note saying what is wrong', () => {
  assert.deepEqual(notOkWithoutNote([{ code: 'q1-battery', answer: 'NOT_OK' }]), ['Battery terminals tight and clean']);
  assert.deepEqual(notOkWithoutNote([{ code: 'q1-battery', answer: 'NOT_OK', note: 'Loose terminal' }]), []);
  assert.deepEqual(notOkWithoutNote([{ code: 'q1-battery', answer: 'OK' }]), []);
});

test('"Mark all OK" sets one section only, and a Not OK there becomes a recheck', () => {
  const start = readQcAnswers({ 'q3-ac': { answer: 'NOT_OK', note: 'Warm air' }, 'q1-engine-oil': { answer: 'NOT_OK', note: 'Low' } });
  const after = markSectionOk(start, '3');
  for (const i of QC_SECTIONS[2]!.items) assert.equal(after[i.code]?.answer, 'OK');
  assert.equal(after['q3-ac']?.was, 'NOT_OK');
  assert.equal(after['q1-engine-oil']?.answer, 'NOT_OK', 'other sections untouched');
});

test('a Not OK changed to OK counts as a recheck and keeps what it was', () => {
  const saved = readQcAnswers({ 'q2-tyres': { answer: 'NOT_OK', note: 'Front left low' } });
  const { answers, rechecked } = mergeQcAnswers(saved, [{ code: 'q2-tyres', answer: 'OK' }, { code: 'q1-battery', answer: 'OK' }], 'md-1', new Date('2026-12-01T10:00:00Z'));
  assert.equal(rechecked, 1);
  assert.equal(answers['q2-tyres']?.answer, 'OK');
  assert.equal(answers['q2-tyres']?.was, 'NOT_OK');
  assert.equal(answers['q2-tyres']?.byId, 'md-1');
  assert.equal(answers['q1-battery']?.was, null);
  assert.equal(mergeQcAnswers(saved, [{ code: 'nonsense', answer: 'OK' }], 'x', new Date()).rechecked, 0, 'unknown items ignored');
});

test('stored answers are read safely: unknown items and bad answers are dropped', () => {
  const a = readQcAnswers({ 'q1-coolant': { answer: 'OK' }, 'q1-battery': { answer: 'MAYBE' }, 'zzz': { answer: 'OK' } });
  assert.deepEqual(Object.keys(a), ['q1-coolant']);
  assert.deepEqual(readQcFinal({ 'f-work-matches': 'YES', 'f-complaint-resolved': 'NA', bogus: 'YES' }), { 'f-work-matches': 'YES' }, 'N/A is not an answer to "complaint resolved"');
  assert.deepEqual(readQcAnswers(null), {});
});

// ── Release: blocked until QC passed, every Not OK cleared, payment met ──

test('release is blocked until QC passes, every Not OK is cleared, the job is ready and the payment rule is met', () => {
  const ok = { status: 'READY_FOR_COLLECTION', qcPassed: true, qcNotOk: 0, paymentRuleMet: true, alreadyReleased: false };
  assert.deepEqual(releaseBlockers(ok), []);
  assert.deepEqual(releaseBlockers({ ...ok, status: 'CLOSED' }), []);
  assert.match(releaseBlockers({ ...ok, qcPassed: false, qcNotOk: 2 })[0]!, /2 items Not OK/);
  assert.deepEqual(releaseBlockers({ ...ok, qcPassed: false }), ['QC has not passed yet.']);
  assert.ok(releaseBlockers({ ...ok, status: 'QUALITY_CHECK' }).includes('Mark the vehicle ready for collection first.'));
  assert.deepEqual(releaseBlockers({ ...ok, paymentRuleMet: false, paymentDetail: '₦50,000 still to pay.' }), ['₦50,000 still to pay.']);
  assert.deepEqual(releaseBlockers({ ...ok, alreadyReleased: true }), ['The vehicle has already been released.']);
  assert.match(releaseBlockers({ ...ok, status: 'CANCELLED' })[0]!, /cancelled/);
});

test('releasing is the MD’s alone: Front Desk never has it, and it is an approval', () => {
  assert.ok(MD_ONLY_KEYS.includes('workshop.vehicle.release'));
  assert.ok(APPROVAL_PERMISSIONS.includes('workshop.vehicle.release'));
  assert.ok(withheldFor(['front-desk-admin'], null)?.includes('workshop.vehicle.release'));
  assert.ok(withheldFor(['front-desk-admin'], null, ['workshop.vehicle.release'])?.includes('workshop.vehicle.release'), 'even a grant does not give it to Front Desk');
  assert.equal(withheldFor(['owner'], null), undefined);
});

test('the release page is the MD’s alone and the plain checkout is refused', () => {
  const page = read('app/(app)/workshop/job-cards/[id]/release/page.tsx');
  assert.match(page, /allows\('workshop\.vehicle\.release'/);
  assert.match(page, /notFound\(\)/);
  const w = read('lib/actions/workshop.ts');
  assert.match(w, /Releasing the vehicle is the MD’s\./);
  assert.match(w, /status === JobCardStatus\.CHECKED_OUT[\s\S]{0,400}releasing/);
  const rel = read('lib/actions/release.ts');
  assert.match(rel, /releaseBlockers\(/, 'the release re-checks the blockers on the server');
  assert.match(rel, /job_card\.released/);
  assert.match(rel, /releasedById/, 'who released');
  assert.match(rel, /releasedAt/, 'and when');
});

test('the Authority to Release has the statement word for word and four signature lines', () => {
  assert.equal(RELEASE_STATEMENT, 'I confirm that this vehicle is in good condition and I further certify this vehicle fit to be released to the customer (Owner).');
  const print = read('app/print/job-cards/[id]/release/page.tsx');
  assert.match(print, /Authority to Release Vehicle/);
  assert.match(print, /RELEASE_STATEMENT/);
  for (const who of ['Technician', 'QC', 'Workshop manager', 'Customer']) assert.match(print, new RegExp(`label: '${who}'`));
  for (const part of ['JOB SUMMARY', 'QC RESULT', 'Payment', 'Inventory returned']) assert.match(print, new RegExp(part));
});

// ── QC by the MD (a setting), the queue and notifications ──────────────

test('"who does QC" is a setting, the MD by default; jobs sent to QC tell the QC people', () => {
  const schema = readRepo('packages/database/prisma/schema.prisma');
  assert.match(schema, /qcBy\s+String\s+@default\("MD"\)/);
  const org = read('lib/actions/organisation.ts');
  assert.match(org, /qcBy: input\.qcBy === 'FRONT_DESK' \|\| input\.qcBy === 'MD'/);
  assert.match(read('app/(app)/organisation/page.tsx'), /name="qcBy"/);
  const qc = read('lib/actions/quality-check.ts');
  assert.match(qc, /emailColleaguesLater/);
  assert.match(qc, /qcPeople\(/);
  assert.match(qc, /status: 'QUALITY_CHECK'/, 'the QC queue');
  assert.match(qc, /id: `qc-\$\{j\.id\}`/, 'dashboard item for QC');
  assert.match(qc, /id: `release-\$\{j\.id\}`/, 'dashboard item for the MD to release');
  assert.match(read('lib/approvals.ts'), /\['release-', 'Workshop'\]/);
});

test('Ready for collection needs QC passed; a rework clears the pass', () => {
  const w = read('lib/actions/workshop.ts');
  assert.match(w, /qcPassedNow\(/);
  assert.match(w, /passedAt: null/);
  assert.match(read('lib/actions/job-flow.ts'), /Send the job to QC first/);
});

// ── Examination, work photos, old parts ───────────────────────────────

test('findings are graded Green, Amber or Red; only Amber and Red go to the estimate, once', () => {
  assert.equal(isFindingGrade('RED'), true);
  assert.equal(isFindingGrade('red'), false);
  assert.equal(mayGoToEstimate({ grade: 'RED', sentToEstimateAt: null, decision: null }), true);
  assert.equal(mayGoToEstimate({ grade: 'GREEN', sentToEstimateAt: null, decision: null }), false, 'Green is OK: nothing to price');
  assert.equal(mayGoToEstimate({ grade: 'AMBER', sentToEstimateAt: new Date(), decision: null }), false, 'not twice');
  assert.equal(mayGoToEstimate({ grade: 'AMBER', sentToEstimateAt: null, decision: 'DECLINED' }), false);
  assert.equal(findingLineText({ title: ' Brake pads ', remark: 'Worn to 2 mm' }), 'Brake pads: Worn to 2 mm');
  assert.equal(findingLineText({ title: 'Wiper blades', remark: null }), 'Wiper blades');
});

test('declined findings are kept and shown again at the vehicle’s next visit', () => {
  const ex = read('lib/actions/examination.ts');
  assert.match(ex, /declinedEarlier/);
  assert.match(ex, /decision: 'DECLINED'/);
  assert.match(ex, /vehicleId/);
  assert.match(ex, /bringFindingForward/);
  assert.match(read('app/(app)/workshop/job-cards/[id]/examination/page.tsx'), /declined/i);
});

test('"Examined by" and "QC by" are picked from the staff records, never typed', () => {
  assert.match(read('lib/actions/examination.ts'), /byStaffId/);
  assert.match(read('components/QcChecklistForm.tsx'), /id="qc-by"/);
  assert.doesNotMatch(read('components/QcChecklistForm.tsx'), /name="checkedByName"/);
});

test('each repair has before, after, old part and new part photos; old parts are returned, kept or disposed of', () => {
  assert.deepEqual(REPAIR_PHOTO_KINDS.map((k) => k.label), ['Before', 'After', 'Old part removed', 'New part fitted']);
  assert.deepEqual(OLD_PART_DISPOSITIONS.map((d) => d.code), ['RETURNED', 'KEPT', 'DISPOSED']);
  assert.equal(dispositionLabel('RETURNED'), 'Returned to the customer');
  assert.equal(dispositionLabel(null), 'Not decided yet');
  assert.equal(isDisposition('SOLD'), false);
  const slot = repairSlot('ckabcdefgh12', 'old');
  assert.equal(slot, 'repair-ckabcdefgh12-old');
  assert.equal(isStage3Slot(slot), true);
  assert.equal(isStage3Slot('finding-ckabcdefgh12'), true);
  for (const s of QC_PHOTO_SLOTS) assert.equal(isStage3Slot(s.slot), true);
  assert.equal(isStage3Slot('repair-ckabcdefgh12-sideways'), false);
  assert.equal(isStage3Slot('../../etc'), false);
  assert.match(read('lib/actions/job-card-photos.ts'), /isStage3Slot\(/);
});

test('QC compares with check-in: an item present then and missing or damaged now is flagged', () => {
  assert.deepEqual(inventoryDifferences({ 'a-jack': 'PRESENT', 'b-mats': 'PRESENT', 'c-aerial': 'MISSING' }, { 'a-jack': 'MISSING', 'b-mats': 'PRESENT', 'c-aerial': 'MISSING' }), ['a-jack']);
  assert.deepEqual(inventoryDifferences({ 'a-jack': 'PRESENT' }, {}), [], 'not checked yet is not a difference');
  const qc = read('lib/actions/quality-check.ts');
  assert.match(qc, /phase: 'RETURN'/);
  assert.match(qc, /newDamage/);
});

// ── At release: next service and feedback ────────────────────────────

test('the next-service reminder is a date, a mileage or both', () => {
  assert.equal(nextServiceText({ date: null, km: null }), null);
  assert.equal(nextServiceText({ date: null, km: 95000 }), 'Next service due at 95,000 km.');
  assert.match(nextServiceText({ date: new Date('2027-05-20T12:00:00Z'), km: 95000 })!, /^Next service due on 20 May 2027 or at 95,000 km, whichever comes first\.$/);
  assert.match(read('lib/vehicle-service-cycle.ts'), /TRACKED_JOB_CARD_WHERE/, 'the service tracker follows it');
});

test('a day after release the customer is asked for 1 to 5 stars and a comment, once', () => {
  assert.equal(FEEDBACK_DELAY_HOURS, 24);
  assert.equal(feedbackDueAt(new Date('2026-12-01T10:00:00Z')).toISOString(), '2026-12-02T10:00:00.000Z');
  assert.equal(isRating(5), true);
  assert.equal(isRating(0), false);
  assert.equal(isRating(4.5), false);
  const f = read('lib/workshop/feedback.ts');
  assert.match(f, /updateMany\(\{ where: \{ id: r\.id, feedbackSentAt: null \}/, 'claimed before sending: never twice');
  assert.match(read('app/api/cron/pricing-alerts/route.ts'), /sendDueFeedbackRequests\(/);
  const site = readRepo('apps/website/lib/release-feedback.ts');
  assert.match(site, /rating < 1 \|\| rating > 5/);
  assert.ok(existsSync(join(repo, 'apps/website/app/feedback/[token]/page.tsx')));
  const tpl = readRepo('packages/utils/src/whatsapp-templates.ts');
  assert.match(tpl, /'portal:customer-feedback-request': \{ whatsapp: \['feedback_request'\] \}/);
});

test('the daily feedback run sends with nobody signed in, and a failed send is tried again next day', () => {
  const f = read('lib/workshop/feedback.ts');
  // The names come from the job's own branch: never the signed-in person's workshop (there is none in the cron).
  assert.doesNotMatch(f, /getWorkshopOrgContext|whereIWork|getWorkshopBranchId/);
  assert.match(f, /jobCard: \{ select: \{[^\n]*branch: \{ select: \{ name: true, businessUnit: \{ select: \{ organisation: \{ select: \{ name: true \} \} \} \} \} \}/);
  assert.match(f, /companyName: j\.branch\.businessUnit\.organisation\.name,\s*branchName: j\.branch\.name,/);
  // A failed send releases its claim (only its own claim), so it is not marked sent.
  assert.match(f, /catch \(err\) \{[\s\S]{0,300}updateMany\(\{ where: \{ id: r\.id, feedbackSentAt: now \}, data: \{ feedbackSentAt: null \} \}\)/);
  // The email goes first; the WhatsApp (which never throws) after it, so a retry never sends the WhatsApp twice.
  assert.ok(f.indexOf('await sendEmail(') < f.indexOf('await whatsAppToCustomer('));
});

// ── Additive schema and the data inventory ────────────────────────────

test('the Stage 3 tables are new and declared in the data inventory', () => {
  const schema = readRepo('packages/database/prisma/schema.prisma');
  for (const t of ['job_card_findings', 'job_card_repairs', 'job_card_quality_checks', 'job_card_releases']) assert.match(schema, new RegExp(`@@map\\("${t}"\\)`));
  const inv = read('lib/governance/data-inventory.ts');
  for (const m of ['JobCardFinding', 'JobCardRepair', 'JobCardQualityCheck', 'JobCardRelease']) assert.match(inv, new RegExp(`${m}: \\{`));
  assert.match(inv, /JobCardRelease: \{[^}]*ai: 'NEVER'/, 'the signature and token are never given to AI');
});

test('the feedback request goes on the free one-tap WhatsApp too: the MD sends it, until the customer answers', async () => {
  const { feedbackRequestMessage } = await import('../lib/whatsapp-messages');
  const text = feedbackRequestMessage({ customerName: 'Ada Okafor', vehicle: { make: 'Toyota', model: 'Camry', plateNumber: 'EKY 482 KJ' }, jobNumber: 'JC-2026-000123', feedbackUrl: 'https://my.example.com/feedback/abc', workshop: { name: 'D\'Phoenix Autocare', phone: null } });
  assert.match(text, /^Hello Ada,/);
  assert.match(text, /How did we do on job card JC-2026-000123\?/);
  assert.match(text, /from 1 to 5 stars; it takes less than a minute: https:\/\/my\.example\.com\/feedback\/abc/);
  const src = read('lib/actions/release.ts');
  const fn = src.slice(src.indexOf('export async function feedbackWhatsApp'));
  assert.match(fn, /await seeJobCard\(jobCardId, 'feedbackWhatsApp'\)/);
  assert.match(fn, /if \(!j\?\.release\?\.feedbackToken \|\| j\.release\.feedbackAt\) return null;/, 'only while no feedback is in');
  assert.match(fn, /allows\('workshop\.vehicle\.release', \{ branchId: j\.branchId \}\)/, 'the release holder alone gets the link');
  assert.doesNotMatch(src.slice(src.indexOf('export async function getReleaseView'), src.indexOf('export async function feedbackWhatsApp')), /feedbackToken: rel/, 'the token is not in the view the print page reads');
  assert.match(read('app/(app)/workshop/job-cards/[id]/release/page.tsx'), /testId="release-feedback-whatsapp"/);
});

test('examination, QC and release times are shown in Lagos time (the server runs on UTC)', () => {
  for (const f of [
    'app/(app)/workshop/job-cards/[id]/examination/page.tsx',
    'app/(app)/workshop/job-cards/[id]/qc/page.tsx',
    'app/(app)/workshop/job-cards/[id]/release/page.tsx',
    'app/(app)/workshop/qc/page.tsx',
    'lib/workshop/examination.ts',
  ]) {
    for (const line of read(f).split('\n').filter((l) => /toLocale(Date)?String\('en-GB'/.test(l))) {
      assert.match(line, /timeZone: 'Africa\/Lagos'/, `${f}: ${line.trim()}`);
    }
  }
});

test('whoever may release finishes the release: the close is part of it, checked against the release itself', () => {
  const release = read('lib/actions/release.ts');
  assert.match(release, /closeJobAlone\(job\.id, overLimitTick, \{ byRelease: true \}\)/);
  const w = read('lib/actions/workshop.ts');
  // Stage 5: closeJobAlone holds the company's credit lock and runs closeJobAloneNow inside it.
  const alone = w.slice(w.indexOf('async function closeJobAloneNow'), w.indexOf('async function closeJobAloneNow') + 1800);
  // Row 27: inside the release being saved (lib/release-context, set by the server only), the close is the release's;
  // any other call is checked on the release permission as before.
  assert.match(alone, /if \(!\(opts\?\.byRelease && inTheRelease\(jobCardId\)\)\) await authorize\(opts\?\.byRelease \? 'workshop\.vehicle\.release' : 'workshop\.job\.run_alone'/);
  const req = w.slice(w.indexOf('export async function requestJobCardClose'));
  assert.match(req, /opts\?\.byRelease && \(inTheRelease\(jobCardId\) \|\| \(await allows\('workshop\.vehicle\.release', \{ branchId: jobCard\.branchId \}\)\)\) \? await requireUser\(\) : await requireJobCardCreatorOrSupervisor\(jobCard\)/);
  const approve = w.slice(w.indexOf('export async function approveCloseRequest'));
  assert.match(approve, /const releasing = Boolean\(opts\?\.byRelease\) && \(releaseOwn \|\| \(await allows\('workshop\.vehicle\.release', \{ branchId: request\.jobCard\.branchId \}\)\)\);/, 'the release itself is checked, not just the flag');
  assert.match(approve, /const releaseOwn = inRelease && inTheRelease\(request\.jobCardId\);/);
  const ctx = read('lib/release-context.ts');
  assert.match(ctx, /new AsyncLocalStorage/);
  assert.doesNotMatch(ctx, /'use server'/, 'set by the server only, never an action a browser can call');
  assert.match(alone, /overCreditLimit, \{ byRelease: opts\?\.byRelease \}\)/);
});

test('"Examined by" starts on whoever examined it, or on a new examination the person at the desk', () => {
  const page = read('app/(app)/workshop/job-cards/[id]/examination/page.tsx');
  assert.match(page, /staff\.find\(\(s\) => s\.id === ex\.inspectedById\)\?\.id \?\? staff\.find\(\(s\) => s\.id === principal\.userId\)\?\.id \?\? ''/);
});

test('release is the MD’s alone in D’Phoenix: no other role holds it unless the MD switches it on (Roles)', () => {
  const base = { userId: 'u1', isSuperAdmin: false, branchId: 'b1', departmentId: null, orgBranchIds: ['b1'] };
  const holders = Object.keys(ROLE_GRANTS).filter((slug) =>
    decide({ ...base, roleSlugs: [slug], withheld: withheldFor([slug], { frontDeskSeesMoney: true }) }, 'workshop.vehicle.release', { branchId: 'b1' }).allowed);
  assert.deepEqual(holders, ['owner']);
  // The Workshop Manager keeps the QC, and gets the release only when the organisation adds it to the role.
  assert.equal(ROLE_GRANTS['workshop-manager']?.['workshop.vehicle.release'], undefined);
  assert.ok(decide({ ...base, roleSlugs: ['workshop-manager'] }, 'workshop.qc.perform', { branchId: 'b1' }).allowed);
  assert.ok(decide({ ...base, roleSlugs: ['workshop-manager'], extraGrants: { 'workshop.vehicle.release': 'BRANCH' } }, 'workshop.vehicle.release', { branchId: 'b1' }).allowed, 'switched on for the role on the Roles page');
  // The platform's support account never releases a vehicle.
  assert.equal(decide({ ...base, isSuperAdmin: true, roleSlugs: [] }, 'workshop.vehicle.release', { branchId: 'b1' }).allowed, false);
});

test('every way to release checks the release permission on the server, not only on the page', () => {
  const rel = read('lib/actions/release.ts');
  // releaseVehicle → releasing(): refuses before anything is written.
  // Row 27: the MD, or the staff member the MD gave the right to (read on every call).
  assert.match(rel, /const md = await allows\('workshop\.vehicle\.release', rec\);\s*if \(!md\) \{\s*if \(!\(await holdsReleaseRight\(user\.id, j\.branchId\)\)\) await refuse\('workshop\.vehicle\.release'/);
  const w = read('lib/actions/workshop.ts');
  // The plain status change to Checked Out.
  // Checked first (Stage 5), before any money rule, so the refusal says nothing about money.
  assert.match(w, /status === JobCardStatus\.CHECKED_OUT && jobCard\.status !== JobCardStatus\.CANCELLED\) \{\s*\/\/[^\n]*\n\s*if \(!\(releasing && inTheRelease\(id\)\) && !\(await allows\('workshop\.vehicle\.release'/);
  // Closing at release: authorised on the release permission itself, and the self-approval bypass only with it.
  assert.match(w, /await authorize\(opts\?\.byRelease \? 'workshop\.vehicle\.release' : 'workshop\.job\.run_alone'/);
  assert.match(w, /opts\?\.byRelease && \(inTheRelease\(jobCardId\) \|\| \(await allows\('workshop\.vehicle\.release', \{ branchId: jobCard\.branchId \}\)\)\) \? await requireUser\(\) : await requireJobCardCreatorOrSupervisor/);
  assert.match(w, /const releasing = Boolean\(opts\?\.byRelease\) && \(releaseOwn \|\| \(await allows\('workshop\.vehicle\.release'/);
  // The Authority to Release printout and the release page.
  assert.match(rel, /const md = await allows\('workshop\.vehicle\.release', rec\);\s*if \(!md && !\(await holdsReleaseRight\(me\.id, j\.branchId\)\)\) return null;/);
  assert.match(read('app/(app)/workshop/job-cards/[id]/release/page.tsx'), /if \(!delegate && !\(await allows\('workshop\.vehicle\.release', \{ branchId: jobCard\.branchId \}\)\)\) notFound\(\);/);
  // The right given by the MD covers an ordinary release only.
  assert.match(rel, /if \(qcOverride && !md\) throw new ReleaseError\('Only the MD can release a car with the quality check not passed\.'\);/);
  assert.match(rel, /if \(\(overriding \|\| overLimitTick\) && !md\) throw new ReleaseError/);
});

test('QC and release are separate: the Workshop Manager still does QC without the release; Front Desk only when the setting says so', () => {
  const q = read('lib/actions/quality-check.ts');
  const rule = q.slice(q.indexOf('async function mayDoQc'), q.indexOf('/** The job, for the person who does its QC. */'));
  assert.match(rule, /if \(!\(await allows\('workshop\.qc\.perform', rec\)\)\) return false;/);
  assert.match(rule, /const frontDeskOnly = p\.roleSlugs\.length > 0 && p\.roleSlugs\.every\(\(r\) => r === 'front-desk-admin' \|\| r === 'receptionist'\);/);
  assert.match(rule, /if \(!frontDeskOnly\) return true;/);
  assert.match(rule, /return qcBy === 'FRONT_DESK' && \(await allows\('workshop\.job\.run_alone', rec\)\);/);
  assert.equal(ROLE_GRANTS['workshop-manager']?.['workshop.qc.perform'], 'BRANCH');
});
