/**
 * Stage 5 (the owner's decision of 27 December): continuing a job without the customer's approval, and preparing
 * its invoice from the work done.
 *  - One tap, two choices ("Customer agreed by phone or in person", "MD's instruction"), an optional note.
 *  - The MD always; the Front Desk by default; the MD switches it for each role; never a technician.
 *  - The MD's instruction stores no approval and no price limit; the invoice is prepared, never issued by itself.
 *  - The MD's "No customer approval" tag: information only.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

test('the permission: the MD always, the Front Desk by default, a role the MD switches on; never a technician', async () => {
  const { ROLE_GRANTS, CONTINUE_WITHOUT_APPROVAL, continuesWithoutApproval, mayContinueWithoutApprovalBeSwitched, NEVER_CONTINUES_WITHOUT_APPROVAL } = await import('../lib/authz/catalogue');
  assert.ok(ROLE_GRANTS.owner?.[CONTINUE_WITHOUT_APPROVAL], 'the MD holds it by role');
  // Every other role holds it only through the organisation's list (so the MD can switch the Front Desk off).
  for (const [slug, grants] of Object.entries(ROLE_GRANTS)) if (slug !== 'owner') assert.equal(grants?.[CONTINUE_WITHOUT_APPROVAL], undefined, `${slug} holds it only by the organisation's list`);
  assert.equal(continuesWithoutApproval(['front-desk-admin'], undefined), true, 'the Front Desk by default');
  assert.equal(continuesWithoutApproval(['front-desk-admin'], ['front-desk-admin']), true);
  assert.equal(continuesWithoutApproval(['front-desk-admin'], []), false, 'switched off by the MD');
  assert.equal(continuesWithoutApproval(['receptionist'], ['front-desk-admin']), false);
  assert.equal(continuesWithoutApproval(['receptionist'], ['front-desk-admin', 'receptionist']), true, 'switched on for the receptionist');
  for (const t of ['technician', 'qc-inspector', 'line-operator', 'pdi-inspector', 'store-manager']) {
    assert.ok(NEVER_CONTINUES_WITHOUT_APPROVAL.includes(t));
    assert.equal(mayContinueWithoutApprovalBeSwitched(t), false, `${t} can never be switched on`);
    assert.equal(continuesWithoutApproval([t], [t, 'front-desk-admin']), false, `${t} never holds it, even if listed`);
  }
  assert.equal(mayContinueWithoutApprovalBeSwitched('owner'), false, 'the MD is always on');
  // The principal adds it from the organisation's list; the Roles page switches it, audited; the role editor refuses it.
  const server = read('portal/lib/authz/server.ts');
  assert.match(server, /continueWithoutApprovalRoles: true/);
  assert.match(server, /continuesWithoutApproval\(roles\.map[\s\S]{0,120}u\.organisation\.continueWithoutApprovalRoles\)\) \{\s*granted\[CONTINUE_WITHOUT_APPROVAL\] = 'ALL';/);
  const roles = read('portal/lib/actions/roles.ts');
  // The per-role switches (continuing without the customer, preparing and issuing invoices, the direct invoice) are
  // the MD's alone: the Front Desk holds admin.roles.manage, so it cannot be that permission.
  assert.match(roles, /export async function setContinueWithoutApproval\(roleId: string, on: boolean\): Promise<void> \{ return setSwitch\('continue', roleId, on\); \}/);
  assert.match(roles, /async function setSwitch[\s\S]{0,300}authorize\('admin\.approval_switches\.set'/);
  assert.match(roles, /async function setSwitch[\s\S]*?mayContinueWithoutApprovalBeSwitched\(role\.slug\)[\s\S]*?writeAuditLog\(\{ userId: p\.userId, action: on \? 'role\.permission_granted' : 'role\.permission_revoked'/);
  assert.match(roles, /if \(key === CONTINUE_WITHOUT_APPROVAL\) throw new Error/);
  const page = read('portal/app/(app)/roles/page.tsx');
  // Phase 5: one component (RoleSwitches) for both switches.
  assert.match(page, /testId="continue-without-approval-roles"/);
  assert.match(page, /data-testid=\{testId\}/);
  assert.match(page, /min-h-11/);
  // Additive only: a new column with the Front Desk as its default.
  const schema = read('../packages/database/prisma/schema.prisma');
  assert.match(schema, /continueWithoutApprovalRoles String\[\] @default\(\["front-desk-admin"\]\)/);
});

test('the switch is the MD\u2019s alone: not the Front Desk, not the Organisation Administrator, not with the key added to a role', async () => {
  const { decide, isOwnerOnlyKey, ROLE_GRANTS, OWNER_ONLY_KEYS } = await import('../lib/authz/catalogue');
  const KEY = 'admin.approval_switches.set' as const;
  assert.ok(OWNER_ONLY_KEYS.includes(KEY) && isOwnerOnlyKey(KEY));
  type P = Parameters<typeof decide>[0];
  const person = (roleSlugs: string[], extra?: Record<string, string>) => ({ userId: 'u', roleSlugs, isSuperAdmin: false, extraGrants: extra }) as unknown as P;
  assert.equal(decide(person(['owner']), KEY).allowed, true, 'the MD');
  for (const roles of [['front-desk-admin'], ['administrator'], ['front-desk-admin', 'administrator'], ['branch-administrator'], ['workshop-manager'], ['finance-officer'], ['executive'], ['it-administrator'], ['receptionist'], ['technician']]) {
    assert.equal(ROLE_GRANTS[roles[0]!]?.[KEY], undefined, `${roles.join('+')} holds no such key by role`);
    assert.equal(decide(person(roles), KEY).allowed, false, `${roles.join('+')}`);
    // An extra grant of the key (a row added to the role in the database) gives nothing either.
    assert.equal(decide(person(roles, { [KEY]: 'ALL' }), KEY).allowed, false, `${roles.join('+')}, even with the key added`);
  }
  // The Organisation Administrator manages roles, yet the list and the switch both ask for the MD's key.
  assert.equal(decide(person(['administrator']), 'admin.roles.manage').allowed, true, 'the gap this closes: they hold the Roles screen');
  const roles = read('portal/lib/actions/roles.ts');
  assert.match(roles, /export async function listContinueWithoutApprovalRoles\(\): Promise<ContinueRole\[\]> \{ return listSwitch\('continue'\); \}/);
  assert.match(roles, /async function listSwitch[\s\S]{0,120}authorize\('admin\.approval_switches\.set', undefined, `roles\.\$\{which\}_list`\)/);
  assert.match(roles, /authorize\('admin\.approval_switches\.set', undefined, `roles\.\$\{which\}_switch`, 'Only the MD switches this for a role\.'\)/);
  // Compare-and-set: two changes at once never lose one.
  assert.match(roles, /updateMany\(\{ where: \{ id: role\.organisationId, \[column\]: \{ equals: list \} \}, data: \{ \[column\]: next \} \}\);\s*if \(moved\.count !== 1\) throw new Error/);
  // The role editor never hands it out.
  assert.match(roles, /if \(isOwnerOnlyKey\(key\)\) throw new Error/);
  // The Roles page loads the list only for the MD.
  const page = read('portal/app/(app)/roles/page.tsx');
  assert.match(page, /const mdSwitches = await allows\('admin\.approval_switches\.set'\);[\s\S]{0,200}mdSwitches \? listContinueWithoutApprovalRoles\(\) : \[\], mdSwitches \? listInvoiceRoles\(\) : \[\], mdSwitches \? listDirectInvoiceRoles\(\) : \[\]/);
});

test('the server refuses anyone without the permission, a technician included, whatever the request', () => {
  const action = read('portal/lib/actions/continue-without-approval.ts');
  assert.match(action, /await refuseDuringAssist\('continueWithoutCustomer'\);/);
  assert.match(action, /await authorize\(CONTINUE_WITHOUT_APPROVAL, \{ branchId: job\.branchId \}, 'continueWithoutCustomer'/);
  // Under the Job Card's lock, decided once: a double tap is the same answer; a second person is told it moved on.
  assert.match(action, /lockExisting\(tx, 'jobCard', \[jobCardId\]/);
  assert.match(action, /continuedWithoutCustomerHow === choice && jc\.continuedWithoutCustomerById === user\.id/);
  assert.match(action, /continuedWithoutCustomerHow: null \}/);
  // The status form no longer goes past the customer's answer; the server sends people to the one control.
  const ws = read('portal/lib/actions/workshop.ts');
  assert.match(ws, /skipsTheCustomersAnswer\(String\(jobCard\.status\), String\(status\), Boolean\(answer\?\.customerApprovedAt\)\)[\s\S]{0,200}USE_CONTINUE_CONTROL : ASK_FOR_CONTINUE/);
});

test('the choices: what each stores, and what may continue', async () => {
  const { continueRefusal, mayContinue, skipsTheCustomersAnswer } = await import('../lib/continue-without-approval-core');
  const base = { status: 'AWAITING_CUSTOMER_APPROVAL', reworkOfId: null, reworkCharge: null, estimate: { status: 'MANAGER_APPROVED', approved: false, lines: 2 } };
  assert.equal(continueRefusal({ ...base, choice: 'CUSTOMER_AGREED' }), null);
  assert.equal(continueRefusal({ ...base, choice: 'MD_INSTRUCTION' }), null);
  // Before the estimate is sent (checked in), and with no estimate at all: the MD's instruction.
  assert.equal(continueRefusal({ ...base, status: 'CHECKED_IN', estimate: null, choice: 'MD_INSTRUCTION' }), null);
  assert.match(continueRefusal({ ...base, status: 'CHECKED_IN', estimate: null, choice: 'CUSTOMER_AGREED' }) ?? '', /no approved estimate/);
  assert.match(continueRefusal({ ...base, estimate: { status: 'DRAFT', approved: false, lines: 1 }, choice: 'CUSTOMER_AGREED' }) ?? '', /Approve the estimate first/);
  assert.match(continueRefusal({ ...base, status: 'IN_PROGRESS', choice: 'MD_INSTRUCTION' }) ?? '', /already started/);
  assert.match(continueRefusal({ ...base, estimate: { ...base.estimate, approved: true }, choice: 'MD_INSTRUCTION' }) ?? '', /already approved/);
  // Rework: charged may continue before its work starts; free and undecided may not.
  assert.equal(continueRefusal({ ...base, reworkOfId: 'r', reworkCharge: 'CHARGED', choice: 'MD_INSTRUCTION' }), null);
  assert.match(continueRefusal({ ...base, reworkOfId: 'r', reworkCharge: 'FREE', choice: 'MD_INSTRUCTION' }) ?? '', /free rework/);
  assert.match(continueRefusal({ ...base, reworkOfId: 'r', reworkCharge: null, choice: 'MD_INSTRUCTION' }) ?? '', /The MD decides/);
  assert.equal(mayContinue(base), true);
  // The old skip past the customer's answer.
  assert.equal(skipsTheCustomersAnswer('AWAITING_CUSTOMER_APPROVAL', 'IN_PROGRESS', false), true);
  assert.equal(skipsTheCustomersAnswer('CHECKED_IN', 'QUALITY_CHECK', false), true);
  assert.equal(skipsTheCustomersAnswer('CHECKED_IN', 'AWAITING_CUSTOMER_APPROVAL', false), false);
  assert.equal(skipsTheCustomersAnswer('AWAITING_CUSTOMER_APPROVAL', 'IN_PROGRESS', true), false, 'approved: past the deposit only');
  assert.equal(skipsTheCustomersAnswer('IN_PROGRESS', 'QUALITY_CHECK', false), false);

  const action = read('portal/lib/actions/continue-without-approval.ts');
  // Customer agreed: a staff-recorded approval, with the shown-total check, the approval links withdrawn.
  assert.match(action, /customerApprovedVia: IN_PERSON_VIA, customerApprovedByStaffId: user\.id/);
  assert.match(action, /keepApprovedPrice\(tx, estimateId, estimatePrice\);\s*if \(!shown \|\| !shownMatches\(shown\.totalKobo, kept\)/);
  // The MD's instruction: no approval, no price; the open links stop working; the work starts.
  const md = action.slice(action.indexOf("// The MD's instruction: no approval"));
  assert.doesNotMatch(md.slice(0, md.indexOf('if (out.repeat)')), /customerApprovedAt|keepApprovedPrice|customerApprovedTotal/);
  assert.match(md, /revokeApprovalLinks\(tx, jc\.estimate\.id\)/);
  assert.match(md, /status: JobCardStatus\.IN_PROGRESS, workStartedAt/);
});

test('the price rule: the MD\u2019s instruction has no limit; the customer\u2019s agreement keeps its total', async () => {
  const { agreedKobo, priceVerdict } = await import('../lib/approved-price-core');
  const s = { rework: true, status: 'IN_PROGRESS', workStartedAt: new Date(), approvedAt: null, approvedVia: null, approvedTotal: null };
  assert.equal(agreedKobo(s, 1000), 0, 'a rework with no approval counts as nothing agreed');
  assert.equal(agreedKobo({ ...s, mdInstruction: true }, 1000), null, 'the MD\u2019s instruction: no limit');
  assert.equal(priceVerdict({ ...s, mdInstruction: true }, { beforeKobo: 0, afterKobo: 5_000_00, change: 'invoice' }).ok, true, 'a charged rework continued on the MD\u2019s instruction is invoiced as prepared');
  assert.equal(priceVerdict(s, { beforeKobo: 0, afterKobo: 5_000_00, change: 'invoice' }).ok, false);
  const agreed = { ...s, rework: false, approvedAt: new Date(), approvedVia: 'IN_PERSON', approvedTotal: 120 };
  assert.equal(priceVerdict(agreed, { beforeKobo: 12_000, afterKobo: 12_001, change: 'line' }).ok, false, 'never above what the customer agreed to');
  for (const f of ['portal/lib/approved-price.ts', 'portal/lib/invoices.ts']) assert.match(read(f), /mdInstruction: j(c)?\.continuedWithoutCustomerHow === 'MD_INSTRUCTION'/, f);
});

test('the tag: the MD only, information only; in lists on open jobs only; gone once the customer approves', async () => {
  const { noCustomerApproval, OPEN_FOR_TAG } = await import('../lib/continue-without-approval-core');
  const j = { status: 'IN_PROGRESS', workStartedAt: new Date(), reworkCharge: null, estimate: { customerApprovedAt: null, customerApprovedVia: null } };
  assert.equal(noCustomerApproval(j), true, 'the MD\u2019s instruction, or an old skipped step');
  assert.equal(noCustomerApproval({ ...j, estimate: { customerApprovedAt: new Date(), customerApprovedVia: 'IN_PERSON' } }), false);
  assert.equal(noCustomerApproval({ ...j, reworkCharge: 'FREE' }), false, 'a free rework needs no approval');
  assert.equal(noCustomerApproval({ ...j, status: 'CANCELLED' }), false);
  assert.equal(noCustomerApproval({ ...j, status: 'AWAITING_CUSTOMER_APPROVAL', workStartedAt: null }), false, 'not started');
  assert.ok(!OPEN_FOR_TAG.includes('CHECKED_OUT') && !OPEN_FOR_TAG.includes('CLOSED'));
  const page = read('portal/app/(app)/workshop/job-cards/[id]/page.tsx');
  assert.match(page, /const showNoApprovalTag = mayReleaseHere && noCustomerApproval\(/);
  const list = read('portal/app/(app)/workshop/job-cards/page.tsx');
  assert.match(list, /seesNoApprovalTag = await allows\('workshop\.vehicle\.release'\)/);
  assert.match(list, /seesNoApprovalTag && OPEN_FOR_TAG\.includes\(jc\.status\) && noCustomerApproval\(/);
  // Never "the customer approved" for the MD's instruction: the job flow says what happened.
  const { jobFlowSteps } = await import('../lib/job-flow');
  const steps = jobFlowSteps({
    status: 'IN_PROGRESS', createdAt: new Date(), inspectedAt: null, inspectedByName: null, inspectionSkippedReason: null, needsSignOff: false, supervisorName: null, technicianName: null,
    supervisorSignedAt: null, technicianSignedAt: null, workStartedAt: new Date(), readyForCollectionAt: null, completedAt: null, checkedOutAt: null, closedAt: null, collectedByName: null,
    estimate: { status: 'DRAFT', managerApprovedAt: null, customerNotifiedAt: null, customerApprovedAt: null }, continuedWithoutCustomerHow: 'MD_INSTRUCTION',
  });
  const approved = steps.find((s) => s.key === 'approved')!;
  assert.equal(approved.detail, 'Continued on the MD\u2019s instruction (no customer approval)');
  assert.doesNotMatch(approved.detail ?? '', /customer approved/i);
  // The website never says "you approved" without an approval on record (nothing is stored for the MD's instruction).
  assert.match(read('website/lib/customer-portal/data.ts'), /jc\.estimate\.customerApprovedVia !== 'FREE_REWORK' && \(jc\.estimate\.customerApprovedAt \|\| jc\.estimate\.customerDeclinedAt\)/);
});

test('one control: where the new control is offered it is the only one; anywhere else (no permission, an undecided rework) the phone form', () => {
  const page = read('portal/app/(app)/workshop/job-cards/[id]/page.tsx');
  assert.match(page, /\{continueOffered \? null : <details[\s\S]{0,300}Customer approved by phone or WhatsApp/);
  assert.match(page, /\{continueOffered \? <ContinueWithoutCustomer /);
  assert.match(page, /\.filter\(\(s\) => !skipsTheCustomersAnswer\(jobCard\.status, s, Boolean\(estimate\?\.customerApprovedAt\)\)\)/);
  const form = read('portal/components/ContinueWithoutCustomer.tsx');
  assert.match(form, /Customer agreed by phone or in person/);
  assert.match(form, /MD&apos;s instruction/);
  assert.match(form, /name="note"[^>]*min-h-11|min-h-11[^>]*name="note"|id="continue-note" name="note"[\s\S]{0,200}min-h-11/);
  assert.match(form, /<SaveForm action=\{continueWithoutCustomerFormAction\}/);
  assert.match(form, /pendingLabel="Saving…"/);
});

test('Prepare the invoice: only with no price agreed and no invoice; issued exactly as shown; the original kept', async () => {
  const { prepareRefusal, PREPARED_STATUSES } = await import('../lib/continue-without-approval-core');
  const j = { status: 'COMPLETED', workStartedAt: new Date(), reworkOfId: null, reworkCharge: null, invoiced: false, approved: false };
  assert.equal(prepareRefusal(j), null);
  assert.match(prepareRefusal({ ...j, invoiced: true }) ?? '', /credit note/);
  assert.match(prepareRefusal({ ...j, approved: true }) ?? '', /approved/);
  assert.match(prepareRefusal({ ...j, status: 'CANCELLED' }) ?? '', /cancelled/);
  assert.match(prepareRefusal({ ...j, reworkOfId: 'r', reworkCharge: 'FREE' }) ?? '', /free/);
  assert.equal(prepareRefusal({ ...j, reworkOfId: 'r', reworkCharge: 'CHARGED' }), null);
  assert.equal(prepareRefusal({ ...j, status: 'IN_PROGRESS' }), null, 'the lines can be prepared while the work goes on');
  assert.ok(!PREPARED_STATUSES.includes('IN_PROGRESS'), 'issued once the work is finished');
  const a = read('portal/lib/actions/prepare-invoice.ts');
  assert.match(a, /export async function savePreparedLines[\s\S]{0,900}requirePreparer\(first\.branchId, 'savePreparedLines'\)[\s\S]{0,200}lockExisting\(tx, 'jobCard'/);
  assert.match(a, /const original = nothing \? false : await keepOriginal\(tx, j, userId\);/);
  assert.match(a, /was already requested from the Store or bought, so it stays on the invoice/);
  assert.match(a, /if \(!shownMatches\(o\.shownTotalKobo, t\.total\)\) throw new PrepareError\(PREPARED_CHANGED\);/);
  assert.match(a, /\(lines\.length === 0 \|\| toKobo\(t\.total\) === 0\) && !o\.confirmZero\) throw new PrepareError\(CONFIRM_ZERO\)/);
  assert.match(a, /issueInvoiceIn\(tx, jobCardId, user\.id, \{ totalKobo: Number\(o\.shownTotalKobo\), changed: PREPARED_CHANGED \}\)/);
  assert.match(a, /action: 'estimate\.approved_at_invoice'/);
  // The check is made again under the lock the invoice is frozen in.
  assert.match(read('portal/lib/invoices.ts'), /if \(expect && toKobo\(t\.total\) !== expect\.totalKobo\) throw new Error\(expect\.changed\);/);
  // The plain "Issue invoice" sends such a job to Prepare.
  assert.match(read('portal/lib/actions/invoices.ts'), /prepareRefusal\(\{[\s\S]{0,300}\}\) === null\) \{\s*throw new InvoiceActionError\('No price was agreed/);
  // The original estimate prints, marked as such.
  assert.match(read('portal/app/print/job-cards/[id]/estimate/page.tsx'), /version === 'original'/);
  assert.match(read('portal/components/print/EstimatePrintDocument.tsx'), /documentTitle=\{original \? 'Original estimate'/);
  // The page, the job and the release page lead to it; "Use the estimate as it is" is one tap.
  assert.match(read('portal/lib/authz/page-areas.ts'), /url: '\/workshop\/job-cards\/\[id\]\/invoice', needs: \['workshop\.payment\.record', 'workshop\.close\.approve'\], both: \['workshop\.job_card\.money'\]/);
  const release = read('portal/app/(app)/workshop/job-cards/[id]/release/page.tsx');
  assert.match(release, /v\.invoiceFirst \? <a href=\{`\/workshop\/job-cards\/\$\{id\}\/invoice`\}/);
  assert.match(release, /Use the estimate as it is/);
});
