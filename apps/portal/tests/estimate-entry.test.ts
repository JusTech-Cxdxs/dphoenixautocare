/**
 * The simple estimate entry (lib/estimate-entry.ts): pasted text becomes
 * lines, a save is checked in plain words, the figures are the one billing
 * calculation, and a save changes only what was changed. Then the wiring,
 * read from the source: the save action keeps the workshop's rules and the
 * screen offers Part, Labour and External first with everything else under "More".
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanEntry, diffLines, entryTotals, EstimateEntryError, lineTotal, parseMoney, parsePastedLines, DEFAULT_TYPE, MAX_LINES, type EntryLine, type SavedLine } from '../lib/estimate-entry';

const ROOT = join(__dirname, '..', '..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const line = (o: Partial<EntryLine> = {}): EntryLine => ({ type: 'EXTERNAL_PART', description: 'Brake pads', quantity: 2, unitPrice: 45000, ...o });

test('money as people type it', () => {
  assert.equal(parseMoney('12,500'), 12500);
  assert.equal(parseMoney('₦ 12 500.50'), 12500.5);
  assert.equal(parseMoney('NGN45000'), 45000);
  assert.equal(parseMoney('abc'), null);
  assert.equal(parseMoney(''), null);
  assert.equal(parseMoney('-5'), null);
});

test('a line total is quantity × unit price to the kobo; no price, no total', () => {
  assert.equal(lineTotal({ quantity: 3, unitPrice: 1999.99 }), 5999.97);
  assert.equal(lineTotal({ quantity: 2, unitPrice: null }), null);
});

test('several lines pasted at once: free text, with and without a price', () => {
  const got = parsePastedLines('Brake pads 2 45,000\nOil filter 9500\nWheel alignment\n\nLabour: front brake overhaul 20000');
  assert.deepEqual(got, [
    { type: 'EXTERNAL_PART', description: 'Brake pads', quantity: 2, unitPrice: 45000 },
    { type: 'EXTERNAL_PART', description: 'Oil filter', quantity: 1, unitPrice: 9500 },
    { type: 'EXTERNAL_PART', description: 'Wheel alignment', quantity: 1, unitPrice: null },
    { type: 'LABOUR', description: 'front brake overhaul', quantity: 1, unitPrice: 20000 },
  ]);
});

test('a spreadsheet paste: tabs, a header row, a line total that is ignored, bullets and numbering', () => {
  const got = parsePastedLines('Description\tQty\tUnit price\tTotal\nEngine oil 5W-30\t5\t9,500\t47,500\n1. Air filter\t1\t14000\n- Workmanship\t1\t25,000');
  assert.deepEqual(got, [
    { type: 'EXTERNAL_PART', description: 'Engine oil 5W-30', quantity: 5, unitPrice: 9500 },
    { type: 'EXTERNAL_PART', description: 'Air filter', quantity: 1, unitPrice: 14000 },
    { type: 'LABOUR', description: 'Workmanship', quantity: 1, unitPrice: 25000 },
  ]);
  // "x" and "@" between quantity and price; a number inside the words stays in the description.
  assert.deepEqual(parsePastedLines('Tyre 215/60 R17 4 x 145,000'), [{ type: DEFAULT_TYPE, description: 'Tyre 215/60 R17', quantity: 4, unitPrice: 145000 }]);
  assert.equal(parsePastedLines(Array.from({ length: 100 }, (_, i) => `Part ${i} 100`).join('\n')).length, MAX_LINES);
});

test('the figures: subtotal, discount, VAT on or off per estimate, total', () => {
  const lines = [line(), line({ type: 'LABOUR', description: 'Fitting', quantity: 1, unitPrice: 10000 }), line({ description: 'Not priced yet', unitPrice: null })];
  const vat = { vatEnabled: true, vatRate: 7.5 };
  const on = entryTotals({ lines, discountAmount: 5000, vatOn: true }, vat);
  assert.deepEqual([on.subtotal, on.discountAmount, on.vatAmount, on.total], [100000, 5000, 7125, 102125]);
  const off = entryTotals({ lines, discountAmount: 5000, vatOn: false }, vat);
  assert.deepEqual([off.vatRate, off.vatAmount, off.total], [0, 0, 95000]);
  // An organisation that does not charge VAT never adds it, whatever the estimate says.
  assert.equal(entryTotals({ lines, discountAmount: 0, vatOn: true }, { vatEnabled: false, vatRate: 7.5 }).vatAmount, 0);
  assert.equal(entryTotals({ lines, discountAmount: 0, vatOn: true }, null).total, 100000);
});

test('a save is checked in plain words, and blank rows are dropped', () => {
  const ok = cleanEntry({ lines: [line(), { type: 'EXTERNAL_PART', description: '  ', quantity: 1, unitPrice: null }, { type: 'LABOUR', description: ' Fitting   the pads ', quantity: '1', unitPrice: '10000' }], discountAmount: 0, discountReason: '', vatOn: false, mileage: '88000' });
  assert.equal(ok.lines.length, 2);
  assert.equal(ok.lines[1]!.description, 'Fitting the pads');
  assert.equal(ok.vatOn, false);
  assert.equal(ok.mileage, 88000);
  const bad = (raw: unknown, re: RegExp) => assert.throws(() => cleanEntry(raw), (e: unknown) => e instanceof EstimateEntryError && re.test(e.message));
  bad({ lines: [{ type: 'LABOUR', description: '', quantity: 1, unitPrice: 500 }] }, /price but no description/);
  bad({ lines: [line({ quantity: 1.555 })] }, /up to 2 decimal places/);
  bad({ lines: [line({ quantity: 0 })] }, /0\.01 or more/);
  bad({ lines: [line({ unitPrice: -1 })] }, /zero or more/);
  bad({ lines: [{ ...line(), type: 'STORE_PART' }] }, /Part, Labour or External/);
  bad({ lines: [line()], discountAmount: 500, discountReason: '' }, /reason for the discount/);
  // The subtotal limit is the savers' (they know the Store's lines, which are not on this form).
  assert.equal(cleanEntry({ lines: [line()], discountAmount: 90001, discountReason: 'Loyal' }).discountAmount, 90001);
  bad({ lines: [line()], mileage: 12.5 }, /whole number of kilometres/);
  bad({ lines: [line({ type: 'SUNDRY' }), line({ type: 'SUNDRY', description: 'Rags' })] }, /one Sundry line/);
  bad({ lines: Array.from({ length: MAX_LINES + 1 }, (_, i) => line({ description: `Part ${i}` })) }, /up to 60 lines/);
  // No VAT choice sent means VAT stays on (the organisation's setting decides).
  assert.equal(cleanEntry({ lines: [line()] }).vatOn, true);
});

test('a save changes only what changed', () => {
  const saved: SavedLine[] = [
    { id: 'a', type: 'EXTERNAL_PART', description: 'Brake pads', quantity: 2, unitPrice: 45000, unitOfMeasure: null },
    { id: 'b', type: 'LABOUR', description: 'Fitting', quantity: 1, unitPrice: 10000, unitOfMeasure: null },
    { id: 'c', type: 'SUNDRY', description: 'Cleaner', quantity: 1, unitPrice: 1500, unitOfMeasure: null },
  ];
  const d = diffLines(saved, [
    { id: 'a', type: 'EXTERNAL_PART', description: 'Brake pads', quantity: 2, unitPrice: 45000, unitOfMeasure: null },
    { id: 'b', type: 'LABOUR', description: 'Fitting', quantity: 1, unitPrice: 12000 },
    { type: 'EXTERNAL_PART', description: 'Brake fluid', quantity: 1, unitPrice: 6000 },
    { id: 'zz', type: 'LABOUR', description: 'Ghost', quantity: 1, unitPrice: 1 },
  ]);
  assert.deepEqual(d.added.map((l) => l.description), ['Brake fluid']);
  assert.deepEqual(d.changed.map((c) => [c.before.id, c.priceChanged]), [['b', true]]);
  assert.deepEqual(d.removed.map((l) => l.id), ['c']);
  assert.deepEqual(d.unknownIds, ['zz']);
  // A new description at the same price is a change, but not a price change.
  assert.equal(diffLines(saved, [{ ...saved[0]!, type: 'EXTERNAL_PART', description: 'Front brake pads' }]).changed[0]!.priceChanged, false);
});

test('the save action keeps the workshop rules', () => {
  const a = src('lib/actions/workshop.ts');
  const fn = a.slice(a.indexOf('export async function saveEstimate('), a.indexOf('/** An informal "please take a look" email'));
  assert.ok(fn.length > 500, 'saveEstimate is in workshop.ts');
  for (const must of ['cleanEntry(', 'requireEstimateContributor(', 'requirePricingAuthority(', 'withEstimateUnchanged(', "approvalStatus !== 'APPROVED'", 'writeAuditLog(', 'vatExempt', 'mileageAtCheckIn', 'discountApprovedById: null']) {
    assert.ok(fn.includes(must), `saveEstimate uses ${must}`);
  }
  // The amount is always worked out on the server, never taken from the browser.
  assert.ok(!/input\.\w*amount\b(?!Reason)/i.test(fn.replace(/discountAmount/g, '')), 'no amount is read from the input');
  // "No VAT on this estimate" survives the Manager's approval and a send-back.
  assert.match(a, /vatRate: estimate\.vatExempt \? 0 : /);
  assert.match(a, /where: \{ id: estimate\.id, vatExempt: true \}, data: \{ vatRate: 0 \}/);
});

test('the screen: a Type dropdown with Part, Labour and External, the rest under More, a sticky total on phones', () => {
  const c = src('components/estimate/EstimateEditor.tsx');
  assert.match(c, /EVERYDAY_TYPES/);
  assert.match(c, />\s*More\s*</);
  assert.match(c, /onPaste=/);
  assert.match(c, /e\.key !== 'Enter'/);
  assert.match(c, /sticky bottom-\[calc\(-1\*var\(--ejo-launcher-room,0px\)\)\]/);
  // One set of fields: cards in a narrow box (a phone), a table's columns in a wide one.
  assert.match(c, /@container/);
  assert.match(c, /hidden gap-2 .*@\[38rem\]:grid/);
  assert.match(c, /@\[38rem\]:grid-cols-\[minmax\(0,1fr\)/);
  assert.match(c, /min-h-12 @\[38rem\]:min-h-10/);
  // Nothing from the Store is needed to write or save an estimate.
  assert.ok(!/partType|matchedPart|Store match/i.test(c), 'no part-type search or stock matching in the editor');
});
