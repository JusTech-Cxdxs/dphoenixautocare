/**
 * Stage 5, "Prepare the invoice": the tester's four findings.
 *  a. A save or an issue from an older version of the invoice is refused: nothing saved, what was typed kept, and
 *     what changed listed.
 *  b. "Issue the invoice" issues exactly what is on the screen: the lines saved and the invoice issued in ONE
 *     transaction, at the screen's total.
 *  c. The "Original estimate" is what the customer was last sent: kept before who pays first changes too.
 *  d. Until the invoice is issued, the customer sees only what they were sent (and what they paid), everywhere.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const est = (over: Record<string, unknown> = {}) => ({
  discountAmount: null, discountReason: null, vatExempt: false,
  lineItems: [
    { id: 'b', type: 'LABOUR', description: 'Fit pads', quantity: 1, exactQuantity: null, unitPrice: '5000', billTo: 'CUSTOMER', discountAmount: null },
    { id: 'a', type: 'PART', description: 'Brake pads', quantity: 2, exactQuantity: '2', unitPrice: '6000.00', billTo: 'CUSTOMER', discountAmount: null },
  ],
  ...over,
});

test('a: the version is the invoice as the page opened it, in one order, and survives the round trip', async () => {
  const { preparedStateOf, preparedVersion, readPreparedVersion, samePrepared } = await import('../lib/prepare-invoice-core');
  const s = preparedStateOf(est());
  assert.deepEqual(s.lines.map((l) => l.id), ['a', 'b'], 'by line id, whatever order the database gave');
  assert.equal(s.lines[0]!.unitPrice, 6000);
  assert.equal(s.lines[0]!.quantity, 2);
  const v = preparedVersion(s);
  assert.match(v, /^[A-Za-z0-9_-]+$/, 'safe in a form field');
  assert.ok(samePrepared(readPreparedVersion(v)!, s));
  assert.ok(samePrepared(preparedStateOf(est({ lineItems: [...est().lineItems].reverse() })), s), 'the same invoice is the same version');
  assert.equal(readPreparedVersion(''), null);
  assert.equal(readPreparedVersion(undefined), null);
  assert.equal(readPreparedVersion('not json!'), null);
  assert.equal(readPreparedVersion(Buffer.from('{"x":1}').toString('base64url')), null);
  // Who pays, the discount and VAT are part of the version.
  const lines = est().lineItems;
  assert.ok(!samePrepared(preparedStateOf(est({ lineItems: [{ ...lines[0]!, billTo: 'GOODWILL' }, lines[1]!] })), s));
  assert.ok(!samePrepared(preparedStateOf(est({ discountAmount: '500', discountReason: 'Loyal' })), s));
  assert.ok(!samePrepared(preparedStateOf(est({ vatExempt: true })), s));
});

test('a: what changed, in plain words', async () => {
  const { preparedStateOf, preparedChanges, staleShort, PREPARED_STALE } = await import('../lib/prepare-invoice-core');
  const opened = preparedStateOf(est());
  const lines = est().lineItems;
  const now = preparedStateOf(est({
    discountAmount: '1000', discountReason: 'Loyal',
    lineItems: [
      { ...lines[1]!, unitPrice: '5000' },
      { id: 'c', type: 'PART', description: 'Brake fluid', quantity: 1, exactQuantity: null, unitPrice: '8000', billTo: 'CUSTOMER', discountAmount: null },
    ],
  }));
  const c = preparedChanges(opened, now);
  assert.ok(c.some((x) => /Brake pads.*2 × ₦6,000\.00 = ₦12,000\.00 → 2 × ₦5,000\.00 = ₦10,000\.00/.test(x)), c.join(' | '));
  assert.ok(c.some((x) => /added “Brake fluid”, ₦8,000\.00/.test(x)));
  assert.ok(c.some((x) => /removed “Fit pads”, ₦5,000\.00/.test(x)));
  assert.ok(c.some((x) => /discount ₦0\.00 → ₦1,000\.00/.test(x)));
  const who = preparedChanges(opened, preparedStateOf(est({ lineItems: [{ ...lines[0]!, billTo: 'GOODWILL' }, lines[1]!] })));
  assert.deepEqual(who, ['“Fit pads”: paid by the customer → goodwill']);
  const short = staleShort(c);
  assert.ok(short.startsWith(PREPARED_STALE));
  assert.ok(short.length <= 300, 'fits the one-line message of a form');
});

test('a: the server checks the version under the Job Card lock, for the save and the issue; the editor keeps what was typed', () => {
  const a = read('portal/lib/actions/prepare-invoice.ts');
  assert.match(a, /lockExisting\(tx, 'jobCard', \[jobCardId\][\s\S]{0,400}checkVersion\(j, version\);\s*const applied = await applyEntry/, 'save');
  assert.match(a, /lockExisting\(tx, 'jobCard', \[jobCardId\][\s\S]{0,1200}checkVersion\(j, o\.version\);\s*const applied = entry \? await applyEntry/, 'issue');
  assert.match(a, /if \(!opened\) throw new PrepareError\(PREPARED_RELOAD\);/, 'a page without a version is refused, never saved over');
  assert.match(a, /throw new PreparedStaleError\(preparedChanges\(opened, now\), preparedVersion\(now\)\)/);
  const h = read('portal/lib/actions/prepare-invoice-form-handlers.ts');
  assert.match(h, /if \(err instanceof PreparedStaleError\) return \{ ok: false, error: `\$\{err\.message\} \$\{PREPARED_STALE_NEXT\}`, changes: err\.changes, version: err\.version \}/);
  const e = read('portal/components/estimate/EstimateEditor.tsx');
  // Refused: the words, the changes and the version to save against next; the rows stay as typed.
  assert.match(e, /const onRefused = \(r: Refused\) => \{\s*setError\(r\.error\);\s*setChanges\(r\.changes \?\? \[\]\);\s*if \(r\.version\) setVer\(r\.version\);\s*\};/);
  assert.match(e, /data-testid="editor-changes"/);
  const page = read('portal/app/(app)/workshop/job-cards/[id]/invoice/page.tsx');
  assert.match(page, /version=\{version\}/);
  // The job page's one tap carries the version too.
  assert.match(read('portal/app/(app)/workshop/job-cards/[id]/page.tsx'), /<input type="hidden" name="version" value=\{preparedVersionShown\} \/>/);
});

test('b: Issue saves the lines on the screen and issues the invoice in one transaction, at the screen total', () => {
  const a = read('portal/lib/actions/prepare-invoice.ts');
  const issue = a.slice(a.indexOf('export async function issuePreparedInvoice'), a.indexOf('export type PrepareView'));
  const tx = issue.slice(issue.indexOf('prisma.$transaction(async (tx) => {'), issue.indexOf('.catch((err: unknown)'));
  assert.ok(tx.indexOf('applyEntry(tx, j, entry, user.id)') > 0, 'the lines are saved inside the transaction');
  assert.ok(tx.indexOf('issueInvoiceIn(tx, jobCardId') > tx.indexOf('applyEntry(tx'), 'and the invoice issued in the same one, after');
  assert.ok(tx.indexOf('shownMatches(o.shownTotalKobo, t.total)') > tx.indexOf('applyEntry(tx'), 'the total checked against the saved lines');
  assert.doesNotMatch(issue, /ensureInvoice\(/, 'never a second transaction');
  // The invoice is issued inside the caller's transaction.
  assert.match(read('portal/lib/invoices.ts'), /export async function issueInvoiceIn\(tx: Prisma\.TransactionClient, jobCardId: string, issuedById: string, expect\?:/);
  assert.match(read('portal/lib/invoices.ts'), /prisma\.\$transaction\(async \(tx\) => issueInvoiceIn\(tx, jobCardId, issuedById, expect, automatic\)\)/);
  // The editor's Issue sends the lines on the screen, the version and the screen's total; no separate form that ignores typing.
  const e = read('portal/components/estimate/EstimateEditor.tsx');
  assert.match(e, /await issue\.action\(jobCardId, now\.entry, ver, shownKobo\(figures\.total\), zeroOk\)/);
  const page = read('portal/app/(app)/workshop/job-cards/[id]/invoice/page.tsx');
  assert.match(page, /issue=\{\{ action: issuePreparedLinesAction, ready: view\.mayIssueNow \}\}/);
  assert.doesNotMatch(page, /issuePreparedInvoiceFormAction/);
  // A line someone else pays for is shown as not in the total (the editor's total is the customer's).
  assert.match(e, /rows\.filter\(\(r\) => !\(r\.id && notCharged\?\.\[r\.id\]\)\)/);
});

test('c: the original is kept before who pays first changes on a job whose invoice is prepared', () => {
  const b = read('portal/lib/actions/estimate-billing.ts');
  assert.match(b, /lockExisting\(tx, 'jobCard', \[jc\.id\]\);[\s\S]{0,900}originalKept = await keepOriginalIfPreparing\(tx, jc\.id, user\.id\);\s*return withinApprovedPrice/);
  assert.match(b, /if \(originalKept\) await writeAuditLog\(\{ userId: user\.id, action: 'estimate\.original_kept'/);
  const o = read('portal/lib/prepare-original.ts');
  assert.match(o, /export async function keepOriginalIfPreparing[\s\S]{0,300}if \(!j \|\| prepareRefusalOf\(j\)\) return false;\s*return keepOriginal\(tx, j, takenById\);/);
  assert.match(o, /if \(!e \|\| e\.snapshots\.length > 0 \|\| e\.lineItems\.length === 0\) return false;/, 'kept once, never changed');
});

test('d: until the invoice, the customer is shown the kept original, never the half-prepared lines', async () => {
  const { shownToCustomer, billingTotals } = await import('@ejo/utils/billing');
  const live = { discountAmount: null, vatRate: null, lineItems: [{ id: 'x', amount: 50000, billTo: 'CUSTOMER', discountAmount: null }, { id: 'y', amount: 9000, billTo: 'GOODWILL', discountAmount: null }] };
  const snap = { kind: 'ORIGINAL', discountAmount: 500, vatRate: 0, lines: [
    { type: 'PART', description: 'Pads', quantity: 1, unitOfMeasure: null, unitPrice: 4000, amount: 4000, billTo: 'CUSTOMER', discountAmount: null, section: null, position: 0 },
    { type: 'LABOUR', description: 'Fit', quantity: 1, unitOfMeasure: null, unitPrice: 1000, amount: 1000, billTo: 'INTERNAL', discountAmount: null, section: null, position: 1 },
  ] };
  const before = shownToCustomer(live, { snapshots: [snap], invoiced: false });
  assert.equal(before.kept, true);
  assert.equal(billingTotals({ lines: before.lineItems as never, discountAmount: before.discountAmount }).total, 3500, 'what they were sent: 4,000 less 500');
  assert.equal((shownToCustomer(live, { snapshots: [snap], invoiced: false, customerOnly: true }).lineItems as unknown[]).length, 1, 'only the lines they pay for');
  const after = shownToCustomer(live, { snapshots: [snap], invoiced: true });
  assert.equal(after.kept, false);
  assert.equal(after.lineItems, live.lineItems, 'once issued, the invoice speaks');
  assert.equal(shownToCustomer(live, { snapshots: [], invoiced: false }).lineItems, live.lineItems, 'nothing kept: the estimate as it is');
  // Every customer-facing reader goes through it.
  const readers: [string, RegExp][] = [
    ['website/lib/customer-portal/data.ts', /const shown = jc\.estimate \? shownToCustomer\(jc\.estimate, \{ snapshots: jc\.estimate\.snapshots, invoiced: Boolean\(jc\.invoice\), customerOnly: true \}\) : null;/],
    ['website/lib/customer-portal/data.ts', /shownToCustomer\(est, \{ snapshots: est\.snapshots, invoiced: Boolean\(est\.jobCard\?\.invoice\), customerOnly: true \}\)\.lineItems/],
    ['website/lib/estimate-approval-core.ts', /shownToCustomer\(jc\.estimate, \{ snapshots: jc\.estimate\.snapshots, invoiced: Boolean\(jc\.invoice\), customerOnly: true \}\)/],
    ['website/app/customer-portal/dashboard/services/jc/[id]/receipt/[paymentId]/page.tsx', /shownToCustomer\(jc\.estimate, \{ snapshots: jc\.estimate\.snapshots, invoiced: false, customerOnly: true \}\)/],
    ['portal/lib/document-pdfs.ts', /const shown = shownToCustomer\(jc\.estimate, \{ snapshots: jc\.estimate\.snapshots, invoiced: Boolean\(jc\.invoice\) \}\);/],
    ['portal/lib/receipt-money.ts', /shownToCustomer\(jc\.estimate, \{ snapshots: jc\.estimate\.snapshots, invoiced: false \}\)/],
    ['portal/lib/whatsapp/documents.ts', /jobCardTotals\(shownToCustomer\(jc\.estimate, \{ snapshots: jc\.estimate\.snapshots, invoiced: Boolean\(jc\.invoice\) \}\), billingOf\(jc\)\)/],
  ];
  for (const [file, re] of readers) assert.match(read(file), re, file);
  assert.match(read('website/lib/customer-portal/data.ts'), /lines: shown\?\.lineItems \?\? \[\], discountAmount: shown\?\.discountAmount/);
});
