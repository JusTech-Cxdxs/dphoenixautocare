/**
 * Phase 3: the Terms and Conditions and the check-in tick boxes (Organisation → Documents), the letterhead's one
 * block, and the access rules of the documents page.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  TERMS_AGREE_LINE, checklistOf, cleanChecklist, cleanLine, cleanPoints, documentTermsOf, hasPrintableTerms, missingRequired, missingRequiredMessage, sameChecklist,
} from '@ejo/utils/document-terms';
import { letterheadBlocks } from '../lib/pdf/letterhead-core';
import { MD_ONLY_KEYS, PERMISSIONS, ROLE_GRANTS } from '../lib/authz/catalogue';

const portal = join(__dirname, '..', '..');
const web = join(portal, '..', 'website');
const read = (p: string) => readFileSync(join(portal, p), 'utf8');
const readWeb = (p: string) => readFileSync(join(web, p), 'utf8');

test('Terms are cleaned as typed: trimmed, blanks dropped, in order; an empty line is null', () => {
  assert.deepEqual(cleanPoints(['  Pay before release.  ', '', '   ', 'Parts left 30 days are disposed of.']), ['Pay before release.', 'Parts left 30 days are disposed of.']);
  assert.equal(cleanLine('   '), null);
  assert.equal(cleanLine(' Thank you '), 'Thank you');
  assert.equal(cleanPoints(Array.from({ length: 60 }, (_, i) => `Point ${i}`)).length, 40, 'at most 40 points');
});

test('tick boxes: wording kept, "required" a plain yes or no, stored JSON read defensively', () => {
  assert.deepEqual(cleanChecklist([{ text: ' Valuables removed ', required: 'on' }, { text: '', required: true }, { text: 'Old parts kept', required: false }]), [
    { text: 'Valuables removed', required: true }, { text: 'Old parts kept', required: false },
  ]);
  assert.deepEqual(checklistOf('not a list'), []);
  assert.deepEqual(checklistOf(null), []);
  assert.ok(sameChecklist([{ text: 'A', required: true }], [{ text: 'A', required: true }]));
  assert.ok(!sameChecklist([{ text: 'A', required: true }], [{ text: 'A', required: false }]));
});

test('a required box not ticked is named in the refusal; ticked, nothing is missing', () => {
  const items = [{ text: 'Valuables removed', required: true }, { text: 'Old parts kept', required: false }, { text: 'Road test agreed', required: true }];
  assert.deepEqual(missingRequired(items, []), ['Valuables removed', 'Road test agreed']);
  assert.deepEqual(missingRequired(items, [0, 2]), []);
  assert.deepEqual(missingRequired(items, new Set([0])), ['Road test agreed']);
  assert.equal(missingRequiredMessage(['Road test agreed']), 'Tick “Road test agreed” with the customer before saving the check-in.');
  assert.equal(missingRequiredMessage([]), '');
});

test('a version with nothing in it prints nothing; a document with no version prints no Terms', () => {
  assert.equal(hasPrintableTerms(null), false);
  assert.equal(hasPrintableTerms(documentTermsOf({ version: 3, terms: [], notes: [], tagline: ' ', closing: null })), false);
  const t = documentTermsOf({ version: 2, terms: ['Pay before release.'], notes: [], tagline: null, closing: null });
  assert.ok(hasPrintableTerms(t));
  assert.equal(t?.version, 2);
  assert.equal(documentTermsOf(null), null);
  assert.equal(TERMS_AGREE_LINE, 'By approving you agree to our Terms and Conditions.');
});

test('the letterhead is one block: "Registered business" beside "Workshop", a shared detail printed once', () => {
  const org = { name: 'Example Autocare', legalName: 'Example Autocare Ltd', hqAddress: '1 Example Road', poBox: null, rcNumber: '12345', hotlines: ['0800 000 0000'], website: null, email: 'hello@example.com' };
  const same = letterheadBlocks(org, { name: 'Example Autocare Ltd', address: '1 Example Road', hotlines: ['+234 800 000 0000'], email: 'hello@example.com' });
  assert.equal(same.registered.eyebrow, 'REGISTERED BUSINESS');
  assert.equal(same.workshop, null, 'the same place, nothing of its own: not printed twice');
  const other = letterheadBlocks(org, { name: 'Ikeja workshop', address: '9 Other Street', hotlines: ['0800 000 0000', '0801 111 1111'], email: 'hello@example.com' });
  assert.equal(other.workshop?.eyebrow, 'WORKSHOP');
  assert.deepEqual(other.workshop?.lines, ['9 Other Street', 'Phone: 0801 111 1111'], 'the shared phone and email are left out');
  // Every letterhead (print and PDF) uses it.
  assert.match(read('components/print/DocumentHeader.tsx'), /letterheadBlocks\(organisation, branch\)/);
  assert.match(read('lib/pdf/document-parts.tsx'), /letterheadBlocks\(/);
  assert.doesNotMatch(read('components/print/DocumentHeader.tsx'), /HEAD OFFICE/);
});

test('Organisation → Documents: the MD edits, the Administrator reads, nobody else holds either key', () => {
  assert.ok('documents.settings.view' in PERMISSIONS && 'documents.settings.manage' in PERMISSIONS);
  assert.ok((MD_ONLY_KEYS as readonly string[]).includes('documents.settings.manage'));
  for (const [role, grants] of Object.entries(ROLE_GRANTS)) {
    if (role === 'owner' || role === 'front-desk-admin') continue;
    assert.equal((grants as Record<string, unknown>)['documents.settings.manage'], undefined, `${role} must not edit the Terms`);
  }
  const actions = read('lib/actions/document-settings.ts');
  assert.match(actions, /authorize\('documents\.settings\.manage'/, 'every save checks the MD key on the server');
  assert.match(actions, /authorize\('documents\.settings\.view'/);
});

test('every issued document is stamped with the version in force, and a reprint reads that version', () => {
  assert.match(read('lib/invoices.ts'), /termsVersion: await currentTermsVersion\(/, 'invoice at issue');
  assert.match(read('lib/actions/workshop.ts'), /customerNotifiedById: user\.id, termsVersion \}/, 'estimate when sent');
  assert.match(read('lib/actions/workshop.ts'), /receiptNumber,\n\s*termsVersion,/, 'receipt when the payment is recorded');
  assert.match(read('lib/actions/check-in.ts'), /create: \{ jobCardId, \.\.\.data, termsVersion \}, update: data/, 'the Job Order when first saved, never moved by a later save');
  assert.match(read('lib/invoices.ts'), /terms: await termsForVersion\(inv\.organisationId, inv\.termsVersion\)/);
  assert.match(read('app/print/job-cards/[id]/check-in/page.tsx'), /termsForVersion\(v\.organisationId, v\.termsVersion\)/);
});

test('the check-in refuses without the required ticks, on the server, before anything is saved', () => {
  const s = read('lib/actions/check-in.ts');
  const check = s.indexOf('if (!ticks.ok) throw new CheckInError(ticks.message);');
  assert.ok(check > 0 && check < s.indexOf('await tx.jobCardCheckIn.upsert('), 'the refusal comes before the save');
  const w = read('lib/actions/walk-in.ts');
  assert.ok(w.indexOf('if (!ticks.ok) return keep(') > 0 && w.indexOf('if (!ticks.ok) return keep(') < w.indexOf('await createJobCard('), 'the quick check-in refuses before the customer is saved');
});

test('the customer ticks only an unticked box on their own Job Card, and sees no staff names', () => {
  const a = readWeb('lib/customer-portal/actions.ts');
  assert.match(a, /jobCard: \{ customerId: me\.id \}/);
  assert.match(a, /where: \{ id: box\.id, tickedAt: null \}/);
  assert.doesNotMatch(readWeb('lib/customer-portal/ticks.ts'), /tickedByName/);
  // Approvals in the client portal and by the link note the Terms version.
  assert.match(readWeb('lib/estimate-approval-core.ts'), /customerApprovedTermsVersion: agreed/);
  assert.match(read('lib/actions/customer-approval.ts'), /customerApprovedTermsVersion: termsVersion/);
});

// ---------------------------------------------------------------- Second round

test('a customer\'s tick carries no name to a staff page: the data is built without it', () => {
  const ticks = read('lib/check-in/ticks.ts');
  // Where the boxes are built for the check-in form, the summary and the printout.
  assert.match(ticks, /tickedByName: t\.tickedByCustomer \? null : t\.tickedByName/);
  // No staff surface prints a customer's name from the tick, whoever is looking.
  for (const f of ['components/CheckInSummary.tsx', 'app/print/job-cards/[id]/check-in/page.tsx']) {
    const src = read(f);
    assert.doesNotMatch(src, /tickedByCustomer \?[^:]*tickedByName/, `${f}: a customer tick is never shown with a name`);
  }
  // The walk-in form gets only the wording.
  assert.match(read('app/(app)/workshop/walk-in/page.tsx'), /t\.boxes\.map\(\(b\) => \(\{ position: b\.position, text: b\.text, required: b\.required \}\)\)/);
});

test('a staff save never removes the customer\'s tick, and unticks only what its own form showed ticked', async () => {
  const { tickChanges } = await import('../lib/check-in/ticks-core');
  const boxes = [
    { position: 0, ticked: true, tickedByCustomer: false },  // a colleague's tick, shown on the form
    { position: 1, ticked: true, tickedByCustomer: true },   // the customer's, ticked after the form was opened
    { position: 2, ticked: true, tickedByCustomer: false },  // a colleague's, ticked after the form was opened
    { position: 3, ticked: false, tickedByCustomer: false },
  ];
  // A form opened before 1 and 2 were ticked: it showed only 0, and sends 0 and 3.
  let r = tickChanges(boxes, [0, 3], [0]);
  assert.deepEqual(r.tick, [3]);
  assert.deepEqual(r.untick, [], 'nothing it did not show is cleared');
  assert.deepEqual([...r.after].sort(), [0, 1, 2, 3]);
  // The same form unticks 0 (it showed it ticked): only that one is cleared.
  r = tickChanges(boxes, [], [0]);
  assert.deepEqual(r.untick, [0]);
  assert.deepEqual([...r.after].sort(), [1, 2]);
  // Even a form that showed the customer's tick cannot clear it.
  r = tickChanges(boxes, [], [0, 1, 2]);
  assert.deepEqual(r.untick, [0, 2]);
  assert.deepEqual([...r.after], [1]);
  // The statement itself keeps the customer's tick too.
  assert.match(read('lib/check-in/ticks.ts'), /where: \{ jobCardId: plan\.jobCardId, position, tickedByCustomer: false \}/);
  // The form sends what it showed ticked.
  assert.match(read('components/CheckInForm.tsx'), /ticksShown: values\.ticks\.filter\(\(t\) => t\.ticked\)\.map\(\(t\) => t\.position\)/);
});

test('printouts: no empty fuel boxes on a filled Job Order, no empty fields, the releaser and the Terms on the Job Card', () => {
  const order = read('app/print/job-cards/[id]/check-in/page.tsx');
  assert.match(order, /\{!filled \|\| v\.fuelLevel \? \(/, 'filled with no level: no fuel section');
  const jc = read('app/print/job-cards/[id]/page.tsx');
  assert.doesNotMatch(jc, /'—'\)\} \/>/, 'no field printed as a dash');
  assert.doesNotMatch(jc, /collected by \{jobCard\.collectedByName \?\? '—'\}/);
  assert.match(jc, /issuerName=\{wasCancelled \? null : release\?\.releasedByName \?\? null\}/, 'the person who released it, not the supervisor');
  assert.match(jc, /<DocumentTermsBlock terms=\{terms\} \/>/);
  assert.match(jc, /stamped\?\.invoice\?\.termsVersion \?\? stamped\?\.checkIn\?\.termsVersion/);
  // Line kinds stay on the organisation's copy.
  assert.match(jc, /\{isOrgCopy \? <td style=\{\{ padding: '6px 4px' \}\}>\{TYPE_LABEL\[line\.type\]/);
});

test('no money for technicians: no price box in the estimate entry for someone without money, and the server refuses a price from them', () => {
  const editor = read('components/estimate/EstimateEditor.tsx');
  assert.match(editor, /\{hideMoney \? null : \(\s*<div className="min-w-0">\s*<label htmlFor=\{`p-\$\{r\.key\}`\} className=\{LABEL\}>Unit price \(₦\)<\/label>/);
  assert.match(read('app/(app)/workshop/job-cards/[id]/page.tsx'), /canPrice=\{isApprover \? \[\.\.\.ENTRY_TYPES\] : mayMoney \? \['EXTERNAL_PART', 'EXTERNAL_JOB'\] : \[\]\}/);
  assert.match(read('components/EstimateLinesTable.tsx'), /\{!isStorePart && !hidePrice \? \(/);
  assert.match(read('components/EstimateLineItemForm.tsx'), /canPrice=\{\(\) => !isTechnicianOnly\}/);
  const server = read('lib/actions/workshop.ts');
  const at = server.indexOf('async function requirePricingAuthority(');
  assert.match(server.slice(at, at + 600), /if \(!\(await allows\('workshop\.job_card\.money'\)\)\) \{\s*return refuse\(/, 'checked first, before any role');
});

test('the page keeps room for the assistant launcher after its last control (a spacer: the page box does not grow)', () => {
  assert.match(read('components/enyo/EnyoPanel.tsx'), /#main>\.ejo-page::after\{content:"";display:block;height:var\(--ejo-launcher-room\)\}/);
});
