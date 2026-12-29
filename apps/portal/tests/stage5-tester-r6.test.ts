/** Stage 5, tester round 6: what the last check found, kept fixed. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { estimateStatusWords } from '@ejo/utils/document-terms';
import { depositThatStarts, paymentGoesAhead } from '../lib/started-on-payment-core';
import { issuedByWords } from '../lib/invoice-gate-core';

const read = (rel: string) => readFileSync(join(__dirname, '..', '..', rel), 'utf8');

test('the printed copy of an automatic invoice names no one: the document reads how it was issued', () => {
  const lib = read('lib/invoices.ts');
  const select = lib.slice(lib.indexOf('export const INVOICE_DOCUMENT_SELECT'), lib.indexOf('export type InvoiceDocument'));
  assert.match(select, /issuedAutomatically: true/);
  assert.equal(issuedByWords({ issuedAutomatically: 'JOB_COMPLETED', issuedBy: { fullName: 'Someone' } }), 'Issued automatically when the job was completed');
  assert.equal(issuedByWords({ issuedAutomatically: null, issuedBy: { fullName: 'Front Desk' } }), 'Issued by Front Desk');
});

test('the printed estimate is headed "Approved" only when the customer approved it', () => {
  for (const how of ['own', 'recorded', 'imported'] as const) assert.equal(estimateStatusWords(how), 'Approved');
  assert.equal(estimateStatusWords('payment', true), 'Work gone ahead on your payment');
  assert.equal(estimateStatusWords('none'), 'Waiting for the customer’s approval');
  assert.equal(estimateStatusWords('free', true), 'Work gone ahead');
  assert.equal(estimateStatusWords('free'), 'Free rework: no approval needed');
  assert.match(read('app/print/job-cards/[id]/estimate/page.tsx'), /goAhead=\{goAheadHow\(estimate\)\}/);
  assert.doesNotMatch(read('components/print/EstimatePrintDocument.tsx'), /: 'Approved'\}/);
});

test('the deposit setting changed after the estimate was sent: the page shows the amount that really starts the job', () => {
  const sent = { totalKobo: 1_000_000, depositKobo: 500_000 };
  const at = (depositKobo: number) => depositThatStarts({ depositKobo, totalKobo: 1_000_000, sent });
  assert.equal(at(700_000), 700_000, 'raised: the higher one');
  assert.equal(at(300_000), 500_000, 'lowered: the one asked');
  assert.equal(at(0), 500_000, 'switched off: the one asked');
  assert.equal(at(500_000), 500_000);
  // Whatever the page shows starts the job when it is paid, and a kobo less does not.
  for (const depositKobo of [0, 300_000, 500_000, 700_000]) {
    const pay = (paidAfterKobo: number) => paymentGoesAhead({ waiting: true, depositKobo, totalKobo: 1_000_000, sent, paidAfterKobo }).goesAhead;
    assert.equal(pay(at(depositKobo)), true);
    assert.equal(pay(at(depositKobo) - 1), false);
  }
  assert.equal(depositThatStarts({ depositKobo: 0, totalKobo: 1_000_000, sent: { totalKobo: 1_000_000, depositKobo: 0 } }), 0, 'no deposit: none');
  assert.match(read('app/(app)/workshop/job-cards/[id]/page.tsx'), /const minimumDeposit = sentWith \? depositThatStarts\(/);
});

test('a discount is checked against every line the customer pays, the Store’s included, by both savers', () => {
  assert.doesNotMatch(read('lib/estimate-entry.ts'), /cannot be more than the subtotal/);
  assert.match(read('lib/actions/workshop.ts'), /if \(entry\.discountAmount > totals\.subtotal\) throw/);
  assert.match(read('lib/actions/prepare-invoice.ts'), /\.\.\.store\], discountAmount: entry\.discountAmount[\s\S]{0,120}if \(entry\.discountAmount > totals\.subtotal\) throw/);
});

test('Save and Issue wait until the page has started, so a tap is never lost', () => {
  const editor = read('components/estimate/EstimateEditor.tsx');
  assert.match(editor, /const ready = useHydrated\(\);/);
  assert.match(editor, /onClick=\{save\} disabled=\{!ready \|\| pending/);
  assert.match(editor, /onClick=\{issueNow\} disabled=\{!ready \|\| pending\}/);
});

test('a finished job done on the MD’s instruction is on the to-do list until its invoice is prepared', () => {
  const todo = read('lib/actions/workflow-actions.ts');
  assert.match(todo, /\{ continuedWithoutCustomerHow: MD_INSTRUCTION \}\] \}, reachJobs\]/);
  assert.match(todo, /if \(!toPrepare && !invoiceIssuesItself\(/);
});

test('search-and-pick: the list stands still while an option is held down', () => {
  const select = read('components/SearchableSelect.tsx');
  assert.match(select, /if \(pressedRef\.current\) heldRef\.current = apply; else apply\(\);/);
  assert.equal(select.match(/=> show\(\(\) => \{/g)?.length, 4, 'every answer goes through it');
});
