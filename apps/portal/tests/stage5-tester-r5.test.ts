/**
 * Stage 5, tester round 5 (N2, N3 and the LOW items; N1 is tests/go-ahead-readers).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AUTO_ISSUE_WORDS, INVOICE_WAITING, issuedByWords, selfIssuer } from '../lib/invoice-gate-core';

const ROOT = join(__dirname, '..', '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
function body(src: string, fn: string): string {
  const at = src.search(new RegExp(`(export )?(async )?function ${fn}\\b`));
  assert.ok(at >= 0, `${fn} exists`);
  const next = src.slice(at + 10).search(/\n(export )?(async )?function \w+/);
  return next < 0 ? src.slice(at) : src.slice(at, at + 10 + next);
}

test('N2: before the invoice is issued, the ready-for-collection text and the fleet report use only what was last sent', () => {
  const page = read('portal/app/(app)/workshop/job-cards/[id]/page.tsx');
  assert.match(page, /const keptForCustomer = [\s\S]{0,200}prisma\.estimateSnapshot\.findMany\(\{ where: \{ estimateId: estimate\.id, \.\.\.KEPT_ORIGINAL_SELECT\.where \}/);
  assert.match(page, /shownToCustomer\(estimate, \{ snapshots: keptForCustomer as KeptOriginal\[\], invoiced: false \}\)/);
  assert.match(page, /readyForCollectionMessage\(\{[^}]*balance: customerOutstanding,/);
  const fleet = read('portal/lib/fleet-server.ts');
  assert.match(fleet, /estimate: \{ select: \{ \.\.\.ESTIMATE_TOTALS_SELECT, snapshots: KEPT_ORIGINAL_SELECT \} \}/);
  assert.match(fleet, /billed: jobCardTotals\(j\.estimate \? shownToCustomer\(j\.estimate, \{ snapshots: [^)]*invoiced: Boolean\(j\.invoice\) \}\) : null, billingOf\(j\)\)\.total,/);
  // The receipt, the estimate PDF and the WhatsApp document links already read the same rule.
  assert.match(read('portal/lib/receipt-money.ts'), /snapshots: KEPT_ORIGINAL_SELECT,/);
  assert.match(read('portal/lib/document-pdfs.ts'), /shownToCustomer\(jc\.estimate, \{ snapshots: jc\.estimate\.snapshots, invoiced: Boolean\(jc\.invoice\) \}\)/);
  assert.match(read('portal/lib/whatsapp/documents.ts'), /shownToCustomer\(jc\.estimate, \{ snapshots: jc\.estimate\.snapshots, invoiced: Boolean\(jc\.invoice\) \}\)/);
});

test('N3: who issues the invoice a step issues by itself follows the MD’s switch', () => {
  assert.equal(selfIssuer({ issuesInvoices: true, handlesMoney: true }), 'person', 'switched on (the MD always): in their name');
  assert.equal(selfIssuer({ issuesInvoices: false, handlesMoney: true }), 'wait', 'a money role switched off: the invoice waits');
  assert.equal(selfIssuer({ issuesInvoices: false, handlesMoney: false }), 'automatic', 'a role the switch is not for (a supervisor): issued automatically');
  assert.equal(issuedByWords({ issuedAutomatically: 'JOB_COMPLETED', issuedBy: { fullName: 'A colleague' } }), AUTO_ISSUE_WORDS.JOB_COMPLETED);
  assert.equal(issuedByWords({ issuedAutomatically: null, issuedBy: { fullName: 'A colleague' } }), 'Issued by A colleague');
  assert.equal(AUTO_ISSUE_WORDS.JOB_COMPLETED, 'Issued automatically when the job was completed');

  const inv = read('portal/lib/invoices.ts');
  const after = body(inv, 'issueAfterStep');
  assert.match(after, /allows\(INVOICE_ISSUE\), allows\('workshop\.payment\.record'\), allows\('workshop\.close\.approve'\)/);
  assert.match(after, /if \(who === 'wait'\) \{[\s\S]*action: 'invoice\.waiting'[\s\S]*return who;\s*\}/, 'waiting: recorded, nothing issued or emailed');
  assert.ok(after.indexOf("who === 'wait'") < after.indexOf('sendInvoiceEmail'), 'no email before the wait returns');
  assert.match(after, /ensureInvoice\(jobCardId, userId, undefined, who === 'automatic' \? step : undefined\)/);
  // Issued automatically: never recorded as the person's act.
  assert.match(body(inv, 'ensureInvoice'), /automatic\s*\? \{ userId: null, action: 'invoice\.issued'[^}]*automatic: AUTO_ISSUE_WORDS\[automatic\], stepBy: issuedById \}/);
  assert.match(body(inv, 'issueInvoiceIn'), /issuedAutomatically: automatic \?\? null,/);
  assert.match(read('../packages/database/prisma/schema.prisma'), /model Invoice \{[\s\S]*?issuedAutomatically String\?/);

  // Completing the work and the rework decision both go through it.
  assert.match(read('portal/lib/actions/workshop.ts'), /if \(issuesItself\) \{\s*try \{\s*await issueAfterStep\(id, user\.id, 'JOB_COMPLETED'\);/);
  const rework = read('portal/lib/actions/rework.ts');
  assert.match(rework, /await issueAfterStep\(j\.id, user\.id, 'REWORK_DECIDED'\);/);
  assert.doesNotMatch(rework, /ensureInvoice\(j\.id, user\.id\)/);
  // The vehicle still never leaves without its invoice, and the MD is never stuck (the MD issues invoices always).
  assert.match(body(inv, 'invoiceBeforeLeaving'), /if \(!\(await allows\(INVOICE_ISSUE\)\)\) return INVOICE_FIRST_SWITCHED_OFF;/);

  // Every copy says who, or that the step did.
  assert.match(read('portal/app/print/invoices/[id]/page.tsx'), /\{issuedByWords\(inv\)\} on \{invoiceDate\(inv\.issuedAt\)\}\./);
  assert.match(read('portal/lib/exports/kinds.ts'), /r\.issuedAutomatically \? 'Automatically \(the job’s step\)' : r\.issuedBy\?\.fullName/);
});

test('N3: "Invoice waiting" on the job and on the to-do list of the MD and of those who issue invoices', () => {
  const page = read('portal/app/(app)/workshop/job-cards/[id]/page.tsx');
  assert.match(page, /\{mayMoney && \(invoice \|\| invoiceable \|\| needsPrepare\) \? \(/);
  assert.match(page, /\) : !mayInvoice \? \([\s\S]{0,400}data-testid="invoice-waiting"[\s\S]{0,200}\{INVOICE_WAITING\}\.<\/span> \{INVOICE_WAITING_NOTE\}/);
  const todo = read('portal/lib/actions/workflow-actions.ts');
  assert.match(todo, /if \(await allows\(INVOICE_ISSUE\)\) \{[\s\S]*status: \{ in: \['COMPLETED', 'READY_FOR_COLLECTION'\] \}, invoice: null,[\s\S]*invoiceIssuesItself\([\s\S]*title: `\$\{INVOICE_WAITING\} — \$\{j\.jobNumber\}`/);
  assert.equal(INVOICE_WAITING, 'Invoice waiting');
});

test('LOW: "Started on a payment" shows all that was received towards the deposit', () => {
  const page = read('portal/app/(app)/workshop/job-cards/[id]/page.tsx');
  assert.match(page, /const paid = \[\.\.\.payments\]\.filter\(\(p\) => new Date\(p\.recordedAt\)\.getTime\(\) <= by\);/);
  assert.match(page, /return \{ amount: paid\.reduce\(\(sum, p\) => sum \+ Number\(p\.amount\), 0\) - back, recordedBy: paid\[paid\.length - 1\]!\.recordedBy \};/);
});

test('LOW: Store lines on the prepare page are shown read-only and counted, so Issue issues the total on the screen', () => {
  const page = read('portal/app/(app)/workshop/job-cards/[id]/invoice/page.tsx');
  assert.match(page, /fixedLines=\{lines\.filter\(\(li\) => !isEntryType\(li\.type\)\)\.map/);
  const editor = read('portal/components/estimate/EstimateEditor.tsx');
  assert.match(editor, /const store = fixedLines\.filter\(\(l\) => l\.charged\)[\s\S]{0,200}entryTotals\(\{ lines: \[\.\.\.priced, \.\.\.store\]/);
  assert.match(editor, /data-testid="store-lines"/);
  assert.match(read('portal/lib/actions/prepare-invoice.ts'), /const store = existing\.filter\(\(l\) => l\.type === 'STORE_PART' && isCustomerLine\(l\)\)/);
});

test('LOW: action links in stacked tables (e.g. "See invoices") are 44 px tall on a phone', () => {
  const css = read('portal/app/globals.css');
  assert.equal((css.match(/td\[data-actions\] > :is\(a, button, form, div\) \{ min-height: 2\.75rem;/g) ?? []).length, 2);
});
