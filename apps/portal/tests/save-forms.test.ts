/**
 * Staff forms that are never stuck, and steps that happen once whatever is
 * pressed:
 *  - the money, approval, release and customer-facing forms save with
 *    useSave / SaveForm (the server's answer and a time limit), never with
 *    React's form-action state alone, whose "pending" can outlast the save;
 *  - the save against its time limit (lib/save-race) and a redirect's
 *    address (lib/save-redirect);
 *  - "Customer approved by phone or WhatsApp" pressed twice: the same
 *    result, recorded once (lib/approval-repeat);
 *  - "Work on your vehicle has started" from one sender, once per job,
 *    whichever step starts the work.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveRace } from '../lib/save-race';
import { redirectTarget, sameAddress } from '../lib/save-redirect';
import { SAME_APPROVAL_MS, sameStaffApproval } from '../lib/approval-repeat';

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const body = (src: string, name: string) => {
  const i = src.indexOf(`function ${name}(`);
  assert.ok(i >= 0, name);
  const next = src.indexOf('\nexport ', i + 10);
  return src.slice(i, next < 0 ? undefined : next);
};
const never = <T>() => new Promise<T>(() => undefined);
const TAKING_LONG = 'This is taking longer than usual. Please refresh the page to check whether it went through.';

test('the hook: the server’s answer, a 20-second limit with the owner’s words, and the redirect followed', () => {
  const hook = read('components/useSave.ts');
  assert.match(hook, /export const SAVE_TIME_LIMIT_MS = 20_000;/);
  assert.ok(hook.includes(`export const TAKING_LONG = '${TAKING_LONG}';`));
  assert.match(hook, /saveRace<S>\(\{/);
  assert.match(hook, /late: \(\) => \{ release\(\); if \(round\.current === mine\) show\(failed\('late', fd\)\); \}/, 'usable again after the limit');
  assert.match(hook, /window\.location\.assign\(to\)/, 'a redirect the router does not show is opened the plain way');
  const form = read('components/SaveForm.tsx');
  assert.match(form, /data-testid="save-taking-long">\{TAKING_LONG\}/);
  assert.match(form, /if \(crash\) throw crash\.err;/, 'a real error still reaches the error screen');
  for (const rel of ['components/SubmitButton.tsx', 'components/ConfirmDeleteButton.tsx', 'components/FormPendingOverlay.tsx']) {
    assert.match(read(rel), /const saving = useContext\(SavingContext\);[\s\S]*saving \?\? /, `${rel}: follows the save, not React’s form status, inside a SaveForm`);
  }
});

test('the staff forms that changed: the money, approval, release and customer-facing steps', () => {
  const withSave: Record<string, string[]> = {
    'app/(app)/workshop/job-cards/[id]/page.tsx': ['recordCustomerApprovalByPhoneFormAction', 'emailInvoiceFormAction', 'issueInvoiceFormAction', 'recordPaymentFormAction', 'updateJobCardStatusFormAction'],
    'app/(app)/workshop/vehicle-service/[id]/page.tsx': ['recordServicePayment'],
    'app/(app)/workshop/job-cards/[id]/revisions/page.tsx': ['recordEstimateRevisionAnswer', 'approveEstimateRevision', 'submitEstimateRevision'],
    'app/(app)/workshop/job-cards/[id]/release/page.tsx': ['releaseVehicle', 'signRelease'],
    'app/(app)/workshop/custody/page.tsx': ['sendApprovalReminder'],
    'components/CreditNotesPanel.tsx': [''],
    'components/RefundsPanel.tsx': ['recordRefund'],
    'components/JobCardStatusForm.tsx': ['updateJobCardStatusFormAction'],
    'components/JobFlowPanel.tsx': ['startWorkFormAction', 'markReadyFormAction'],
  };
  for (const [rel, actions] of Object.entries(withSave)) {
    const src = read(rel);
    for (const a of actions) assert.match(src, new RegExp(`<SaveForm[^>]*action=\\{${a}`), `${rel}: ${a || 'its forms'} in a SaveForm`);
  }
  for (const rel of ['components/SendEstimatePanel.tsx', 'components/ApprovalLinkPanel.tsx', 'components/RevisionSendPanel.tsx', 'components/QcChecklistForm.tsx', 'components/CheckInForm.tsx', 'components/MyWhatsAppForm.tsx', 'components/support/SupportReplyForm.tsx']) {
    const src = read(rel);
    assert.doesNotMatch(src, /\buseActionState\b/, rel);
    assert.match(src, /useSave(<[^>]+>)?\(/, rel);
    assert.match(src, /noAnswerWords\(why\)/, `${rel}: says so when there is no answer in time`);
    assert.match(src, /<SavingContext\.Provider value=\{pending\}>/, rel);
  }
});

test('a save against its time limit: answered, failed, or usable again with no answer', async () => {
  const seen: string[] = [];
  assert.equal(await saveRace<string>({ save: async () => 'ok', limitMs: 500, answered: (s) => seen.push(s), failed: () => seen.push('failed'), late: () => seen.push('late') }), 'answered');
  assert.equal(await saveRace<string>({ save: async () => { throw new Error('x'); }, limitMs: 500, answered: () => seen.push('answered'), failed: () => seen.push('failed'), late: () => seen.push('late') }), 'failed');
  const t0 = Date.now();
  assert.equal(await saveRace<string>({ save: never, limitMs: 40, answered: () => seen.push('answered'), failed: () => seen.push('failed'), late: (k) => seen.push(`late:${k}`) }), 'late');
  assert.ok(Date.now() - t0 < 1000);
  assert.deepEqual(seen, ['ok', 'failed', 'late:null']);
});

test('a redirect’s address, and whether the page is there yet', () => {
  assert.equal(redirectTarget({ digest: 'NEXT_REDIRECT;replace;/workshop/job-cards/abc?status=customer_approved;303;' }), '/workshop/job-cards/abc?status=customer_approved');
  assert.equal(redirectTarget({ digest: 'NEXT_REDIRECT;push;/a?x=1;2;307;' }), '/a?x=1;2');
  assert.equal(redirectTarget(new Error('boom')), null);
  assert.equal(redirectTarget({ digest: 'NEXT_NOT_FOUND' }), null);
  assert.equal(sameAddress('/a?x=1&y=2', 'http://h/a?x=1&y=2#top'), true);
  assert.equal(sameAddress('/a?x=1', 'http://h/a?x=2'), false);
  assert.equal(sameAddress('/b', 'http://h/a'), false);
});

test('"Customer approved by phone or WhatsApp" pressed twice: the same approval, recorded once', () => {
  const now = Date.now();
  const mine = { customerApprovedAt: new Date(now - 3000), customerApprovedVia: 'PHONE', customerApprovedByStaffId: 'u1' };
  assert.equal(sameStaffApproval(mine, 'PHONE', 'u1', now), true);
  assert.equal(sameStaffApproval(mine, 'WHATSAPP', 'u1', now), false, 'another way is another answer');
  assert.equal(sameStaffApproval(mine, 'PHONE', 'u2', now), false, 'another colleague is refused as before');
  assert.equal(sameStaffApproval({ ...mine, customerApprovedAt: new Date(now - SAME_APPROVAL_MS - 1000) }, 'PHONE', 'u1', now), false, 'not an approval from earlier');
  assert.equal(sameStaffApproval({ ...mine, customerApprovedAt: null }, 'PHONE', 'u1', now), false);
  assert.equal(sameStaffApproval(null, 'PHONE', 'u1', now), false);
  const phone = body(read('lib/actions/customer-approval.ts'), 'recordCustomerApprovalByPhone');
  assert.ok(phone.indexOf('sameStaffApproval(jc.estimate, via, user.id)') < phone.indexOf('assertAwaitingAnswer(jc)'), 'a repeat answers before "not waiting" is said');
  assert.match(phone, /if \(won\.count === 0\) \{[\s\S]*sameStaffApproval\(est, via, user\.id\)[\s\S]*repeat: true/, 'two at once: the second waits for the lock, then finds the first');
  assert.match(phone, /claimed\(won, /);
  assert.match(phone, /if \(repeat\) return \{ workStarted \};/, 'nothing audited, emailed or sent again');
});

test('a payment sent twice is recorded once', () => {
  const pay = body(read('lib/actions/workshop.ts'), 'recordPayment');
  assert.match(pay, /if \(idempotencyKey && \(await tx\.payment\.findUnique\(\{ where: \{ idempotencyKey \}/);
  assert.ok(pay.indexOf("lockExisting(tx, 'jobCard'") < pay.indexOf('tx.payment.findUnique({ where: { idempotencyKey }'), 'under the Job Card lock');
  assert.match(pay, /recordedAt: \{ gte: new Date\(Date\.now\(\) - 20000\) \}/, 'and the 20-second duplicate guard');
});

test('"Work on your vehicle has started": one sender, once per job, whichever step starts the work', () => {
  const ws = read('lib/workshop/work-started.ts');
  assert.match(ws, /key: 'job_work_started'/);
  assert.match(ws, /`Work on your vehicle has started: job card \$\{jc\.jobNumber\}`/);
  const w = read('lib/actions/workshop.ts');
  const status = w.slice(w.indexOf('export async function updateJobCardStatus('), w.indexOf('export async function approveJobCard('));
  assert.match(status, /const firstStart = status === JobCardStatus\.IN_PROGRESS && !isReworkTransition && priorStatus !== JobCardStatus\.AWAITING_PARTS && !jobCard\.workStartedAt/);
  assert.match(status, /if \(message === 'work_started'\) \{[\s\S]*?await tellCustomerWorkStarted\(id\);/);
  // The deposit recorded at the counter.
  const pay = body(w, 'recordPayment');
  assert.match(pay, /firstStart: autoApprove && !now\.workStartedAt,/);
  assert.match(pay, /if \(settled\.firstStart\) tellCustomerWorkStartedLater\(jobCardId\);/);
  // The approval taken by phone or WhatsApp.
  const phone = body(read('lib/actions/customer-approval.ts'), 'recordCustomerApprovalByPhone');
  assert.match(phone, /return \{ workStarted: started, firstStart: started && !before\?\.workStartedAt, repeat: false \};/);
  assert.match(phone, /if \(firstStart\) tellCustomerWorkStartedLater\(jobCardId\);/);
  assert.ok(phone.indexOf('if (repeat) return') < phone.indexOf('tellCustomerWorkStartedLater'), 'never for a repeat');
});

test('the error screens: plain words, "Go back" and a home link; the built-in "Application error" page covered', () => {
  const screen = read('components/ErrorScreen.tsx');
  assert.match(screen, />Go back<\/button>/);
  assert.match(screen, /<Link href=\{homeHref\}/);
  assert.match(read('app/global-error.tsx'), /onClick=\{goBack\}>Go back<\/button>/);
  const net = read('components/CrashNet.tsx');
  assert.match(net, /document\.documentElement\.id === '__next_error__'/);
  assert.match(net, /'Go back'/);
  assert.match(net, /fetch\('\/api\/error-report'/, 'the details go to the log');
  assert.match(read('app/layout.tsx'), /<CrashNet \/>/);
});
