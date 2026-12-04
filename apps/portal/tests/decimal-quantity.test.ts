/**
 * Estimate quantities to two decimal places (4.5 litres of oil, 1.5 hours of
 * labour): the shared rules in @ejo/utils/billing, the estimate entry, the
 * totals, the estimate PDF and the invoice lines, and the wiring of the
 * screen, the save, the Excel export and the customer's approval page.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isLineQuantity, lineQuantity, parseQuantity, quantityText, wholeQuantity } from '@ejo/utils/billing';
import { cleanEntry, entryTotals, EstimateEntryError, lineTotal, parsePastedLines } from '../lib/estimate-entry';
import { invoiceLinesFrom, jobEstimatePdfProps } from '../lib/pdf/document-props';

const REPO = join(__dirname, '..', '..', '..', '..');
const read = (p: string) => readFileSync(join(REPO, p), 'utf8');

test('4.5 × ₦3,500 = ₦15,750', () => {
  assert.equal(lineTotal({ quantity: 4.5, unitPrice: 3500 }), 15750);
  // The figures are worked in hundredths, so no rounding drift: 1.15 × ₦3 is ₦3.45, 0.01 × ₦1,000 is ₦10.
  assert.equal(lineTotal({ quantity: 1.15, unitPrice: 3 }), 3.45);
  assert.equal(lineTotal({ quantity: 0.01, unitPrice: 1000 }), 10);
  assert.equal(lineTotal({ quantity: 1.5, unitPrice: 12000 }), 18000);
  const t = entryTotals({ lines: [{ type: 'EXTERNAL_PART', description: 'Engine oil 5W-30 (litres)', quantity: 4.5, unitPrice: 3500 }, { type: 'LABOUR', description: 'Oil change', quantity: 1.5, unitPrice: 10000 }], discountAmount: 0, vatOn: true }, { vatEnabled: true, vatRate: 7.5 });
  assert.equal(t.subtotal, 30750);
  assert.equal(t.vatAmount, 2306.25);
  assert.equal(t.total, 33056.25);
});

test('a quantity is 0.01 or more, with up to 2 decimal places', () => {
  for (const [typed, read] of [['4.5', 4.5], ['4,5', 4.5], ['4.50', 4.5], ['1.25', 1.25], ['0.01', 0.01], ['3', 3], [' 12 ', 12], ['.5', 0.5]] as const) {
    assert.equal(parseQuantity(typed), read, `"${typed}" reads as ${read}`);
  }
  for (const typed of ['0', '0.00', '0.001', '4.555', '-1', 'abc', '', '1.2.3', '10000']) {
    assert.equal(parseQuantity(typed), null, `"${typed}" is not a quantity`);
  }
  assert.equal(isLineQuantity(4.5), true);
  assert.equal(isLineQuantity(0.009), false);
  assert.equal(isLineQuantity(2.345), false);
});

test('a save takes 4.5, and refuses 0 and a third decimal place in plain words', () => {
  const ok = cleanEntry({ lines: [{ type: 'EXTERNAL_PART', description: 'Engine oil', quantity: '4.5', unitPrice: '3500' }, { type: 'LABOUR', description: 'Labour', quantity: 1.5, unitPrice: 10000 }] });
  assert.deepEqual(ok.lines.map((l) => l.quantity), [4.5, 1.5]);
  const bad = (quantity: unknown) => assert.throws(
    () => cleanEntry({ lines: [{ type: 'EXTERNAL_PART', description: 'Engine oil', quantity, unitPrice: 3500 }] }),
    (e: unknown) => e instanceof EstimateEntryError && /0\.01 or more, with up to 2 decimal places/.test(e.message),
  );
  bad(0); bad('0'); bad(0.001); bad(4.555); bad(-2); bad('four');
});

test('pasted lines keep a decimal quantity', () => {
  assert.deepEqual(parsePastedLines('Engine oil 5W-30 4.5 x 3,500'), [{ type: 'EXTERNAL_PART', description: 'Engine oil 5W-30', quantity: 4.5, unitPrice: 3500 }]);
  assert.deepEqual(parsePastedLines('Engine oil\t4.5\t3500\t15750').map((l) => [l.quantity, l.unitPrice]), [[4.5, 3500]]);
  // More than two decimal places is not a quantity this screen takes: 1 is used, and the person corrects it.
  assert.equal(parsePastedLines('Grease 0.001 x 500')[0]!.quantity, 1);
});

test('the saved line: the exact quantity, and the whole number the Store counts', () => {
  assert.equal(lineQuantity({ quantity: 5, exactQuantity: '4.50' }), 4.5);
  // Lines saved before decimals were allowed have no exact quantity: their whole number is exact.
  assert.equal(lineQuantity({ quantity: 3, exactQuantity: null }), 3);
  assert.equal(lineQuantity({ quantity: 2 }), 2);
  assert.equal(wholeQuantity(4.5), 5);
  assert.equal(wholeQuantity(0.01), 1);
  assert.equal(wholeQuantity(3), 3);
  assert.equal(quantityText(4.5), '4.5');
  assert.equal(quantityText('4.50'), '4.5');
  assert.equal(quantityText(3), '3');
});

test('the estimate PDF and the invoice show 4.5 at ₦3,500 for ₦15,750', () => {
  const pdf = jobEstimatePdfProps({
    letterhead: { organisation: { name: 'Demo Autocare', legalName: null, hqAddress: null, poBox: null, rcNumber: null, hotlines: [], website: null, email: null }, branch: { name: 'Lekki', address: null, hotlines: [], email: null }, logoUrl: 'https://portal.example.com/images/logo/logo.png' },
    bank: { bankName: 'Example Bank', accountName: 'Demo', accountNumber: '0001112223' },
    jobNumber: 'JC-2026-000001', customer: { fullName: 'Example Fleet Limited', address: null }, vehicle: { make: 'Toyota', model: 'Hilux', plateNumber: null, chassisNumber: null },
    lineItems: [{ type: 'EXTERNAL_PART', description: 'Engine oil 5W-30', quantity: 5, exactQuantity: '4.50', amount: 15750, unitOfMeasure: 'litre' }],
  });
  assert.equal(pdf.lineItems[0]!.quantity, 4.5);
  assert.equal(pdf.lineItems[0]!.unitLabel, 'litres');
  assert.match(String(pdf.lineItems[0]!.unitPrice), /3,500\.00$/);
  assert.match(String(pdf.lineItems[0]!.amount), /15,750\.00$/);
  assert.match(String(pdf.totalAmount), /15,750\.00$/);
  const inv = invoiceLinesFrom([{ type: 'EXTERNAL_PART', description: 'Engine oil 5W-30', quantity: 5, exactQuantity: '4.50', unitPrice: 3500, amount: 15750, unitOfMeasure: 'litre' }]);
  assert.equal(inv[0]!.quantity, 4.5);
  assert.equal(inv[0]!.amount, 15750);
});

test('wiring: the decimal keypad, the save, the Excel export and every place a line is shown', () => {
  const editor = read('apps/portal/components/estimate/EstimateEditor.tsx');
  assert.match(editor, /aria-label=\{`Line \$\{n\} quantity`\} inputMode="decimal"/, 'the quantity box opens the decimal keypad on phones');
  assert.match(editor, /parseQuantity\(r\.quantity\)/);
  const save = read('apps/portal/lib/actions/workshop.ts');
  assert.match(save, /quantity: wholeQuantity\(l\.quantity\), exactQuantity: l\.quantity/, 'a new line keeps the exact quantity');
  assert.match(save, /quantity: wholeQuantity\(c\.after\.quantity\), exactQuantity: c\.after\.quantity/, 'a changed line keeps the exact quantity');
  assert.match(read('packages/database/prisma/schema.prisma'), /exactQuantity Decimal\?\s+@db\.Decimal\(10, 2\)/);
  const kinds = read('apps/portal/lib/exports/kinds.ts');
  assert.match(kinds, /quantity: lineQuantity\(li\)/, 'the Excel export writes the exact quantity');
  assert.match(kinds, /header: 'Quantity', type: 'number'/, 'as a number with its decimals, not a whole number');
  for (const f of ['apps/portal/lib/document-pdfs.ts', 'apps/portal/lib/invoices.ts', 'apps/portal/lib/exports/documents-server.ts', 'apps/website/lib/estimate-approval-core.ts']) {
    assert.match(read(f), /quantity: true, exactQuantity: true/, `${f} reads the exact quantity`);
  }
  assert.match(read('apps/website/app/estimate/approve/[token]/page.tsx'), /quantityText\(lineQuantity\(l\)\)/, 'the customer approves the exact quantity');
  assert.match(read('apps/website/lib/customer-portal/data.ts'), /quantity: lineQuantity\(l\)/);
});
