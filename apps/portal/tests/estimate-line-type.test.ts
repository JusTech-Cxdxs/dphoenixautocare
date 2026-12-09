/**
 * The kind of each estimate line (Part, Labour, External): one dropdown on
 * the estimate screen, the word on the PDF and the Excel export, and the
 * subtotals by kind above the discount and VAT. A line saved without a kind
 * reads as a Part; older lines keep the kind they were saved with.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { lineTypeOf, lineTypeWord, subtotalRows, subtotalsByType, typeGroupOf } from '../lib/estimate-line-types';
import { DEFAULT_TYPE, ENTRY_TYPES, ENTRY_TYPE_LABEL, EVERYDAY_TYPES, lineTotal, parsePastedLines } from '../lib/estimate-entry';

const ROOT = join(__dirname, '..', '..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');

test('the dropdown offers Part, Labour and External, with Part first and the default', () => {
  assert.deepEqual([...EVERYDAY_TYPES], ['EXTERNAL_PART', 'LABOUR', 'EXTERNAL_JOB']);
  assert.equal(DEFAULT_TYPE, 'EXTERNAL_PART');
  assert.deepEqual(EVERYDAY_TYPES.map((t) => ENTRY_TYPE_LABEL[t]), ['Part', 'Labour', 'External']);
  for (const t of EVERYDAY_TYPES) assert.ok(ENTRY_TYPES.includes(t), t);
});

test('each kind in one word, the same on the screen, the PDF and the Excel export', () => {
  assert.equal(lineTypeWord('EXTERNAL_PART'), 'Part');
  assert.equal(lineTypeWord('LABOUR'), 'Labour');
  assert.equal(lineTypeWord('EXTERNAL_JOB'), 'External');
  // Older lines keep their kind.
  assert.equal(lineTypeWord('INTERNAL_JOB'), 'Workshop job');
  assert.equal(lineTypeWord('SUNDRY'), 'Sundry');
  assert.equal(lineTypeWord('STORE_PART'), 'Part');
});

test('a line saved without a kind reads as a Part', () => {
  for (const missing of [undefined, null, '', 'SOMETHING_ELSE', 7]) {
    assert.equal(lineTypeOf(missing), 'EXTERNAL_PART', String(missing));
    assert.equal(lineTypeWord(missing), 'Part', String(missing));
    assert.equal(typeGroupOf(missing), 'parts', String(missing));
  }
});

test('subtotals by kind: Parts, Labour and External add up to the lines, to the kobo', () => {
  const lines = [
    { type: 'EXTERNAL_PART', amount: lineTotal({ quantity: 2, unitPrice: 45000 }) },   // 90,000
    { type: 'EXTERNAL_PART', amount: lineTotal({ quantity: 4.5, unitPrice: 3500 }) },  // 15,750
    { type: 'LABOUR', amount: lineTotal({ quantity: 1.5, unitPrice: 10000 }) },        // 15,000
    { type: 'EXTERNAL_JOB', amount: lineTotal({ quantity: 1, unitPrice: 8000 }) },     // 8,000
    { type: 'EXTERNAL_JOB', amount: 0.1 },
    { type: 'EXTERNAL_JOB', amount: 0.2 },
    { type: undefined, amount: 1000 },                                                  // reads as a Part
  ];
  const s = subtotalsByType(lines);
  assert.deepEqual(s, { parts: 106750, labour: 15000, external: 8000.3, sundry: 0 });
  assert.equal(s.parts + s.labour + s.external + s.sundry, 129750.3);
  assert.deepEqual(subtotalRows(s).map((r) => [r.label, r.amount]), [['Parts', 106750], ['Labour', 15000], ['External', 8000.3]]);
});

test('Parts, Labour and External always show (even at ₦0); Sundries only when there are any', () => {
  assert.deepEqual(subtotalRows(subtotalsByType([])).map((r) => r.label), ['Parts', 'Labour', 'External']);
  const withSundry = subtotalsByType([{ type: 'SUNDRY', amount: 500 }, { type: 'INTERNAL_JOB', amount: 2000 }]);
  assert.deepEqual(subtotalRows(withSundry).map((r) => [r.label, r.amount]), [['Parts', 0], ['Labour', 2000], ['External', 0], ['Sundries', 500]]);
});

test('pasted text: "External:" makes an External line', () => {
  const [l] = parsePastedLines('External: Cylinder head machining\t1\t35000');
  assert.equal(l?.type, 'EXTERNAL_JOB');
  assert.equal(l?.description, 'Cylinder head machining');
});

test('the screen: one Type dropdown per line, reached by Tab, Enter moves to the next line', () => {
  const c = src('components/estimate/EstimateEditor.tsx');
  assert.doesNotMatch(c, /role="radiogroup"|type="radio"/, 'no Part / Labour switch');
  assert.match(c, /<select\s+id=\{`t-\$\{r\.key\}`\} aria-label=\{`Line \$\{n\} type`\} data-field="type"/);
  assert.match(c, /data-field="type"[\s\S]{0,300}onKeyDown=\{\(e\) => onEnter\(e, r\)\}/);
  assert.doesNotMatch(c, /data-field="type"[^>]*tabIndex=\{-1\}/);
  // The same field style as the rest of the form.
  assert.match(c, /data-field="type"[\s\S]{0,300}className=\{`\$\{FIELD\} cursor-pointer`\}/);
  // A line keeps its own kind even when it is not in the short list.
  assert.match(c, /types\.includes\(r\.type\) \? types : \[\.\.\.types, r\.type\]/);
  assert.match(c, /subtotalRows\(subtotalsByType\(/);
  assert.match(c, /data-testid=\{`estimate-subtotal-\$\{g\.group\}`\}/);
});

test('the PDF: a Group column and the subtotals by customer group above the discount and VAT', () => {
  const props = src('lib/pdf/document-props.ts');
  // Stage 4: the customer sees Parts & Services, Labour and Sundry only.
  assert.match(props, /typeLabel: customerGroupLabel\(li\.type\)/);
  assert.match(props, /subtotalsByType: customerSubtotalRows\(/);
  assert.doesNotMatch(props, /lineTypeWord\(/);
  const pdf = src('lib/pdf/estimate-pdf.tsx');
  assert.match(pdf, />Group<\/Text>/);
  const byType = pdf.indexOf('subtotalsByType?.length ? subtotalsByType.map');
  assert.ok(byType > 0, 'the subtotals by kind are drawn');
  assert.ok(byType < pdf.indexOf('{discountAmount ? ('), 'above the discount');
  assert.ok(byType < pdf.indexOf('{vatLabel && vatAmount ? ('), 'above the VAT');
});

test('the Excel export names the kind in the same words', () => {
  const k = src('lib/exports/kinds.ts');
  assert.match(k, /type: lineTypeWord\(li\.type\)/);
});
