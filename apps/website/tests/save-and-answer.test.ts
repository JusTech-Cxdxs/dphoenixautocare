/**
 * Customer forms that are never stuck, and an estimate answer that is given
 * once whatever is pressed:
 *  - every customer form saves with useSave (the server's answer, a time
 *    limit, and a look-up of the estimate answer), never with React's
 *    form-action state, whose "pending" can outlast the save;
 *  - the save against its time limit (lib/save-race), with a save that never
 *    answers;
 *  - the customer's words after an answer (one message, the truth about how
 *    to pay);
 *  - the server side: the Job Card lock before the link is claimed, a repeat
 *    answered with the same thanks and nothing sent twice, and "work has
 *    started" only on the first start.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { saveRace } from '../lib/save-race';
import { answerThanks, revisionThanks } from '../lib/estimate-answer-words';

const APP = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(APP, rel), 'utf8');
const TAKING_LONG = 'This is taking longer than usual. Please refresh the page to check whether it went through.';

function sources(): { rel: string; src: string }[] {
  const out: { rel: string; src: string }[] = [];
  for (const dir of ['components', 'app']) {
    for (const f of readdirSync(join(APP, dir), { recursive: true }) as string[]) {
      if (/\.(ts|tsx)$/.test(f)) out.push({ rel: `${dir}/${f.split('\\').join('/')}`, src: read(`${dir}/${f}`) });
    }
  }
  return out;
}

const never = <T>() => new Promise<T>(() => undefined);

test('no customer form uses React’s form-action state; each one saves with useSave', () => {
  for (const f of sources()) {
    if (f.rel === 'components/useSave.ts') continue;
    assert.doesNotMatch(f.src, /\buseActionState\b|\buseFormStatus\b/, `${f.rel}: use components/useSave instead`);
  }
  for (const rel of ['components/EstimateAnswerForm.tsx', 'components/ReleaseFeedbackForm.tsx', 'components/SupportResponse.tsx', 'components/customer/NewSupportRequestForm.tsx', 'components/customer/ProfileForms.tsx', 'components/customer/SupportReplyForm.tsx']) {
    const src = read(rel);
    assert.match(src, /useSave(<[^>]+>)?\(/, rel);
    assert.match(src, /action=\{fallback\} onSubmit=\{onSubmit\}|action=\{rmFallback\} onSubmit=\{rmSubmit\}/, `${rel}: works before the page is ready too`);
    assert.match(src, /TAKING_LONG/, `${rel}: says so when there is no answer in time`);
  }
  // The hook: its own time limit and the owner's words.
  const hook = read('components/useSave.ts');
  assert.match(hook, /export const SAVE_TIME_LIMIT_MS = 20_000;/);
  assert.ok(hook.includes(`export const TAKING_LONG = '${TAKING_LONG}';`));
  assert.match(hook, /saveRace<S>\(\{/);
});

test('the estimate answer looks up what was recorded when the server does not answer in time', () => {
  const form = read('components/EstimateAnswerForm.tsx');
  assert.match(form, /fetch\('\/api\/estimate-answer'/);
  assert.match(form, /useSave<AnswerState>\([^)]*, null, notSent, CHECK\)/);
  const route = read('app/api/estimate-answer/route.ts');
  assert.match(route, /answerOnRecord\(/);
  assert.match(route, /revisionAnswerOnRecord\(/);
  assert.match(route, /const me = token \? null : await currentCustomer\(\);/, 'signed-in customers only, unless by the link');
  assert.doesNotMatch(route, /\b(update|create|delete|upsert)(Many)?\(/, 'reads only');
});

test('a save that answers in time is shown at once', async () => {
  const seen: string[] = [];
  const how = await saveRace<string>({ save: async () => 'saved', limitMs: 1000, answered: (s) => seen.push(`answered:${s}`), failed: () => seen.push('failed'), late: () => seen.push('late') });
  assert.equal(how, 'answered');
  assert.deepEqual(seen, ['answered:saved']);
});

test('a save that fails in time says so', async () => {
  const seen: string[] = [];
  const how = await saveRace<string>({ save: async () => { throw new Error('offline'); }, limitMs: 1000, answered: () => seen.push('answered'), failed: (e) => seen.push(`failed:${(e as Error).message}`), late: () => seen.push('late') });
  assert.equal(how, 'failed');
  assert.deepEqual(seen, ['failed:offline']);
});

test('a save that never answers: the form is usable again after the time limit, never stuck', async () => {
  const seen: string[] = [];
  const t0 = Date.now();
  const how = await saveRace<string>({ save: never, limitMs: 60, answered: () => seen.push('answered'), failed: () => seen.push('failed'), late: (k) => seen.push(`late:${k}`) });
  assert.equal(how, 'late');
  assert.deepEqual(seen, ['late:null']);
  assert.ok(Date.now() - t0 < 1000);
});

test('with no answer in time, the look-up shows what was really saved; a look-up that never answers is given up', async () => {
  const seen: string[] = [];
  await saveRace<string>({ save: never, limitMs: 30, check: async () => 'approved', answered: () => seen.push('answered'), failed: () => seen.push('failed'), late: (k) => seen.push(`late:${k}`) });
  assert.deepEqual(seen, ['late:approved']);
  const t0 = Date.now();
  await saveRace<string>({ save: never, limitMs: 30, check: never, answered: () => seen.push('answered'), failed: () => seen.push('failed'), late: (k) => seen.push(`late:${k}`) });
  assert.deepEqual(seen, ['late:approved', 'late:null']);
  assert.ok(Date.now() - t0 < 3000, 'the look-up has its own limit');
});

test('an answer that arrives after the time limit is still shown', async () => {
  const seen: string[] = [];
  let answer!: (s: string) => void;
  await saveRace<string>({ save: () => new Promise<string>((r) => { answer = r; }), limitMs: 20, answered: () => seen.push('answered'), failed: () => seen.push('failed'), late: () => seen.push('late'), after: (s) => seen.push(`after:${s}`) });
  answer('saved');
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(seen, ['late', 'after:saved']);
});

test('the words after an answer: one message, and the truth about how to pay', () => {
  const pay = { amount: 70000, isDeposit: true, bankName: 'Bank', accountName: 'Workshop', accountNumber: '0123456789', reference: 'JC-1' };
  const base = { answer: 'approve' as const, workStarted: false, wantsToPay: false, pay: null, bankOnFile: true, depositDue: 0 };
  assert.match(answerThanks({ ...base, workStarted: true })!.message, /your estimate is approved and our team can start work/);
  // A deposit with no bank details on file: call the branch, never "in our email".
  const noBank = answerThanks({ ...base, depositDue: 70000, bankOnFile: false })!.message;
  assert.match(noBank, /please call the branch for how to pay it/);
  assert.doesNotMatch(noBank, /email/);
  assert.match(answerThanks({ ...base, depositDue: 70000 })!.message, /details on how to pay are in our email and your client portal/);
  // "Approve and pay": the amount and the bank, and words that do not repeat the page.
  const paid = answerThanks({ ...base, wantsToPay: true, pay, depositDue: 70000 })!;
  assert.equal(paid.pay, pay);
  assert.equal(paid.message, 'Thank you. Your estimate is approved. Please pay the deposit below; work starts as soon as we receive it.');
  assert.match(answerThanks({ ...base, answer: 'decline' })!.message, /Thank you for letting us know/);
  assert.match(revisionThanks('approve')!.message, /extra work is approved/);
  for (const s of [answerThanks(base), answerThanks({ ...base, answer: 'decline' }), revisionThanks('decline')]) assert.equal(s!.ok, true);
});

test('the visit page: one message (the form’s own once it has answered), and "we have started" only while the work is under way', () => {
  const page = read('components/customer/ServiceDetail.tsx');
  assert.match(page, /const WORK_UNDER_WAY: readonly string\[\] = \['IN_PROGRESS', 'AWAITING_PARTS', 'QUALITY_CHECK'\];/);
  assert.match(page, /WORK_UNDER_WAY\.includes\(item\.status\) && Date\.now\(\)/);
  assert.equal((page.match(/<EstimateAnswerForm\b/g) ?? []).length, 2, 'the same form in both places, so its answer stays when the page refreshes');
  assert.doesNotMatch(page, /branch\?\.bank \?/, 'usable bank details only (PayHow bankUsable)');
  const form = read('components/EstimateAnswerForm.tsx');
  assert.match(form, /if \(answered && !state\) return note \? <>\{note\}<\/> : null;/);
});

test('the server: the Job Card lock before the link is claimed; a repeat gives the same thanks and sends nothing; "work has started" once', () => {
  const core = read('lib/estimate-approval-core.ts');
  const fn = core.slice(core.indexOf('export async function recordEstimateAnswer('), core.indexOf('export function bankOnFile('));
  assert.ok(fn.indexOf('FOR UPDATE') > 0 && fn.indexOf('FOR UPDATE') < fn.indexOf('estimateApprovalLink.updateMany({ where: { tokenHash'), 'lock order: the Job Card, then the link (never a deadlock with a payment)');
  assert.match(fn, /if \(l && sameAnswer\(jc, o\.answer, Boolean\(l\.usedAt\)\)\) return \{[^}]*repeat: true/);
  assert.match(fn, /if \(o\.answer === 'approve' && wentAhead\(jc\.estimate\)\) return \{[^}]*repeat: true/);
  assert.match(fn, /where: \{ id: estimateId, status: 'MANAGER_APPROVED', customerApprovedAt: null \}/, 'compare-and-set: one approval');
  assert.match(fn, /const firstStart = workStarted && !jc\.workStartedAt;/);
  assert.match(fn, /if \(!done\.repeat\) tellStaff\(/);
  assert.match(fn, /if \(done\.firstStart\) \{[\s\S]*tellCustomerWorkStarted\(id\)/);
  const words = read('lib/estimate-approval.ts');
  assert.match(words, /if \(!r\.repeat\) revalidatePath/);
  const rev = read('lib/estimate-revision-core.ts');
  assert.match(rev, /export function revisionAnswered\(/);
  // The customer's "work has started": the same email and WhatsApp as the staff portal's.
  const ws = read('lib/work-started.ts');
  assert.match(ws, /key: 'job_work_started'/);
  assert.match(ws, /Work on your vehicle has started: job card \$\{jc\.jobNumber\}/);
});

test('"Approve and pay" with no deposit and no bank account on file: the amount to two decimals, and call the branch (its number when known)', () => {
  const base = { answer: 'approve' as const, workStarted: true, wantsToPay: true, pay: null, bankOnFile: false, depositDue: 0, amountLeft: 31500, branchPhone: '0800 000 0000' };
  const m = answerThanks(base)!.message;
  assert.equal(m, 'Thank you — your estimate is approved and our team can start work on your vehicle. To pay the ₦31,500.00, please call the branch on 0800 000 0000 for how to pay it.');
  assert.doesNotMatch(m, /keep you posted/);
  // No number on file: still "call the branch".
  assert.match(answerThanks({ ...base, branchPhone: null })!.message, /To pay the ₦31,500\.00, please call the branch for how to pay it\.$/);
  // Plain "Approve" (not paying now): no payment words pushed at them.
  assert.match(answerThanks({ ...base, wantsToPay: false })!.message, /We will keep you posted\.$/);
  // Nothing left to pay: nothing to call about.
  assert.match(answerThanks({ ...base, amountLeft: 0 })!.message, /We will keep you posted\.$/);
  // The deposit case names the amount and the number too.
  assert.equal(answerThanks({ ...base, workStarted: false, depositDue: 22050 })!.message, 'Thank you — your estimate is approved. Work starts as soon as the deposit of ₦22,050.00 is received; please call the branch on 0800 000 0000 for how to pay it.');
});

test('Approve pressed on a page left open while a payment started the work: told so, never "your estimate is approved"', () => {
  const base = { answer: 'approve' as const, workStarted: true, wantsToPay: false, pay: null, bankOnFile: true, depositDue: 0 };
  const paid = answerThanks({ ...base, alreadyUnderWay: 'payment' })!;
  assert.equal(paid.ok, true);
  assert.match(paid.message, /already started on your payment, so there is nothing more to approve/);
  const free = answerThanks({ ...base, alreadyUnderWay: 'free' })!;
  assert.match(free.message, /already going ahead, so there is nothing to approve/);
  for (const s of [paid, free, answerThanks({ ...base, wantsToPay: true, alreadyUnderWay: 'payment' })!]) assert.doesNotMatch(s.message, /is approved/);
  assert.match(answerThanks(base)!.message, /your estimate is approved/, 'a real approval reads as before');
  // Both ways back to a repeat (the answer itself, and "is it on record?") carry it.
  assert.equal(read('lib/estimate-approval-core.ts').match(/\.\.\.underWayWithoutApproval\(/g)?.length, 2);
  for (const a of ['approve', 'decline'] as const) assert.doesNotMatch(revisionThanks(a)!.message, /approved before/);
});
