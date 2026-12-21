/**
 * Sections on an estimate (Engine, Brakes…), the unit suggestions on every
 * line, the descriptions this workshop has written before, and the order
 * lines are kept in: a heading groups the lines below it, each section shows
 * its subtotal (what the customer pays), an estimate without headings reads
 * exactly as before, and every screen and document reads the lines in the
 * order they were placed (older estimates in the order they were added).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToBuffer } from '@react-pdf/renderer';
import { cleanSection, COMMON_SECTION_HEADINGS, ESTIMATE_UNITS, estimateLineOrder, groupBySection, hasSections, MAX_SECTION, mergeDescriptionSuggestions, OTHER_SECTION, pastLineSuggestions, suggestionFor } from '../lib/estimate-sections';
import { cleanEntry, placementChanges } from '../lib/estimate-entry';
import { estimateSections, jobEstimatePdfProps, letterhead } from '../lib/pdf/document-props';
import { EstimatePdf } from '../lib/pdf/estimate-pdf';

const ROOT = join(__dirname, '..', '..');
const REPO = join(ROOT, '..', '..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const repo = (p: string) => readFileSync(join(REPO, p), 'utf8');

test('a heading: spaces tidied, kept short, nothing = no heading', () => {
  assert.equal(cleanSection('  Air   conditioning '), 'Air conditioning');
  for (const none of ['', '   ', null, undefined, 7]) assert.equal(cleanSection(none), null, String(none));
  assert.equal(cleanSection('x'.repeat(MAX_SECTION + 20))!.length, MAX_SECTION);
  assert.deepEqual([...COMMON_SECTION_HEADINGS], ['Engine', 'Brakes', 'Suspension', 'Electrical', 'Body', 'Service', 'Tyres', 'Air conditioning', 'Transmission', 'Steering']);
});

test('without headings: one list, one untitled group, nothing changes', () => {
  const lines = [{ amount: 1000 }, { amount: 2500.5, section: null }, { amount: null, section: '  ' }];
  assert.equal(hasSections(lines), false);
  const g = groupBySection(lines);
  assert.equal(g.length, 1);
  assert.equal(g[0]!.title, null);
  assert.deepEqual(g[0]!.indexes, [0, 1, 2]);
  assert.equal(g[0]!.subtotal, 3500.5);
  assert.deepEqual(groupBySection([]), []);
});

test('headings group the lines below them, each with its subtotal to the kobo', () => {
  const lines = [
    { description: 'Diagnosis', amount: 5000, section: null },
    { description: 'Oil', amount: 0.1, section: 'Engine' },
    { description: 'Filter', amount: 0.2, section: 'engine' },
    { description: 'Pads', amount: 45000, section: 'Brakes' },
    { description: 'Discs', amount: '30000.00', section: 'Brakes' },
    { description: 'Bulb', amount: 1500, section: null },
  ];
  assert.equal(hasSections(lines), true);
  const g = groupBySection(lines);
  assert.deepEqual(g.map((s) => [s.title, s.lines.map((l) => l.description), s.subtotal]), [
    [null, ['Diagnosis'], 5000],
    // The same heading in other capitals is the same section (the first spelling is shown).
    ['Engine', ['Oil', 'Filter'], 0.3],
    ['Brakes', ['Pads', 'Discs'], 75000],
    // A line with no heading after a section never seems to belong to it.
    [OTHER_SECTION, ['Bulb'], 1500],
  ]);
  assert.deepEqual(g.map((s) => s.indexes), [[0], [1, 2], [3, 4], [5]]);
  // The section subtotals add up to the lines.
  assert.equal(g.reduce((k, s) => k + Math.round(s.subtotal * 100), 0) / 100, 81500.3);
});

test('a section subtotal counts only what amountOf says (the customer’s lines on the PDF)', () => {
  const lines = [
    { section: 'Engine', amount: 10000, billTo: 'CUSTOMER' },
    { section: 'Engine', amount: 9000, billTo: 'WARRANTY' },
  ];
  const [engine] = groupBySection(lines, { amountOf: (l) => (l.billTo === 'CUSTOMER' ? l.amount : 0) });
  assert.equal(engine!.subtotal, 10000);
  // Headings are read where the caller says.
  const [x] = groupBySection([{ heading: 'Body', value: 2 }], { sectionOf: (l) => l.heading, amountOf: (l) => l.value });
  assert.deepEqual([x!.title, x!.subtotal], ['Body', 2]);
});

test('units: the everyday ones first, then the catalog’s others, no word twice, never required', () => {
  assert.deepEqual(ESTIMATE_UNITS.slice(0, 11), ['pcs', 'set', 'pair', 'kit', 'litre', 'gallon', 'drum', 'kg', 'metre', 'hour', 'job']);
  assert.ok(ESTIMATE_UNITS.length > 11, 'the unit catalog adds more');
  for (const extra of ['bottle', 'carton', 'lot', 'man-hour']) assert.ok(ESTIMATE_UNITS.includes(extra), extra);
  // The catalog's Piece, Liter and Kilogram are pcs, litre and kg already.
  for (const same of ['piece', 'liter', 'kilogram']) assert.ok(!ESTIMATE_UNITS.includes(same), same);
  assert.equal(new Set(ESTIMATE_UNITS.map((u) => u.toLowerCase())).size, ESTIMATE_UNITS.length);
  // A line saves with no unit, or with any word typed.
  const e = cleanEntry({ lines: [{ type: 'EXTERNAL_PART', description: 'Bolt', quantity: 4, unitPrice: 200 }, { type: 'EXTERNAL_PART', description: 'Rope', quantity: 2, unitPrice: 50, unitOfMeasure: 'yards' }] });
  assert.deepEqual(e.lines.map((l) => l.unitOfMeasure), [null, 'yards']);
});

test('past lines as suggestions: one per description whatever the capitals, the most used first, the newest type, unit and price', () => {
  // Newest first, as the action reads them.
  const rows = [
    { description: 'Brake pads (front)', type: 'EXTERNAL_PART', unitOfMeasure: 'set', unitPrice: '47000.00' },
    { description: 'Engine oil 5W-30', type: 'EXTERNAL_PART', unitOfMeasure: 'litre', unitPrice: 3500 },
    { description: 'brake  pads (FRONT) ', type: 'LABOUR', unitOfMeasure: null, unitPrice: 45000 },
    { description: 'Wheel alignment', type: 'EXTERNAL_JOB', unitOfMeasure: null, unitPrice: null },
    { description: 'Brake pads (front)', type: 'EXTERNAL_PART', unitOfMeasure: 'pair', unitPrice: 40000 },
    { description: '   ', type: 'LABOUR', unitOfMeasure: null, unitPrice: 1 },
    { description: 'Engine oil 5W-30', type: 'EXTERNAL_PART', unitOfMeasure: 'litre', unitPrice: 3000 },
  ];
  const s = pastLineSuggestions(rows);
  assert.deepEqual(s.map((x) => [x.description, x.uses]), [['Brake pads (front)', 3], ['Engine oil 5W-30', 2], ['Wheel alignment', 1]]);
  assert.deepEqual(s[0], { description: 'Brake pads (front)', type: 'EXTERNAL_PART', unit: 'set', unitPrice: 47000, uses: 3 });
  assert.deepEqual([s[2]!.unit, s[2]!.unitPrice], [null, null]);
  assert.equal(pastLineSuggestions(rows, 2).length, 2, 'at most the limit');
  // The newest first among descriptions used as often.
  assert.deepEqual(pastLineSuggestions([{ description: 'B', type: 'LABOUR', unitOfMeasure: null, unitPrice: 1 }, { description: 'A', type: 'LABOUR', unitOfMeasure: null, unitPrice: 1 }]).map((x) => x.description), ['B', 'A']);
});

test('the description list: this workshop’s own first, then the common ones not already there; a match fills the line', () => {
  const past = pastLineSuggestions([
    { description: 'Wheel Alignment', type: 'EXTERNAL_JOB', unitOfMeasure: 'job', unitPrice: 8000 },
    { description: 'Brake pads (front)', type: 'EXTERNAL_PART', unitOfMeasure: 'set', unitPrice: 47000 },
  ]);
  assert.deepEqual(mergeDescriptionSuggestions(past, ['wheel alignment', 'Wheel Balancing', 'Body Job', 'Wheel Balancing ']), ['Wheel Alignment', 'Brake pads (front)', 'Wheel Balancing', 'Body Job']);
  assert.equal(suggestionFor(past, ' brake PADS (front)')?.unitPrice, 47000);
  assert.equal(suggestionFor(past, 'Brake pads'), undefined, 'only an exact match');
  assert.equal(suggestionFor(past, ''), undefined);
});

test('a save keeps each line’s heading; a line’s place is where it is in the list', () => {
  const e = cleanEntry({ lines: [
    { id: 'a', type: 'EXTERNAL_PART', description: 'Pads', quantity: 1, unitPrice: 45000, section: '  Brakes ' },
    { type: 'LABOUR', description: 'Fit pads', quantity: 1, unitPrice: 10000, section: 'Brakes' },
    { id: 'c', type: 'EXTERNAL_PART', description: 'Bulb', quantity: 1, unitPrice: 1500, section: '' },
  ] });
  assert.deepEqual(e.lines.map((l) => l.section), ['Brakes', 'Brakes', null]);
  const saved = [
    { id: 'a', section: null, position: null },
    { id: 'c', section: null, position: 2 },
    { id: 'gone', section: 'Engine', position: 3 },
  ];
  // Line a moves under Brakes and gets its first place; c is where it was, as it was.
  assert.deepEqual(placementChanges(saved, e.lines), [{ id: 'a', section: 'Brakes', position: 0 }]);
  // An older estimate (no places yet) gets them all on its first save.
  assert.deepEqual(placementChanges([{ id: 'x', section: null, position: null }, { id: 'y', section: null, position: null }], [
    { id: 'y', type: 'LABOUR', description: 'Y', quantity: 1, unitPrice: null },
    { id: 'x', type: 'LABOUR', description: 'X', quantity: 1, unitPrice: null },
  ]), [{ id: 'y', section: null, position: 0 }, { id: 'x', section: null, position: 1 }]);
});

test('the order lines are read in: their place first (none last), then when they were added', () => {
  assert.deepEqual(estimateLineOrder(), [{ position: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }]);
  // The same rule, applied by hand: an older estimate (no places) keeps the order it was written in.
  const order = estimateLineOrder();
  const sort = <T extends { position: number | null; createdAt: number }>(ls: T[]) => [...ls].sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity) || a.createdAt - b.createdAt);
  assert.equal(order.length, 2);
  assert.deepEqual(sort([{ position: null, createdAt: 3 }, { position: null, createdAt: 1 }, { position: 1, createdAt: 9 }, { position: 0, createdAt: 8 }]).map((l) => l.createdAt), [8, 9, 1, 3]);
  // Every place that reads a Job Card estimate's lines for a screen or a document uses it.
  for (const f of ['lib/actions/workshop.ts', 'lib/document-pdfs.ts', 'lib/exports/documents-server.ts', 'lib/exports/kinds.ts', 'lib/invoices.ts', 'lib/enyo/tools/records.ts']) {
    const code = src(f);
    assert.match(code, /lineItems: \{\s*orderBy: estimateLineOrder\(\)/, f);
  }
  const workshop = src('lib/actions/workshop.ts');
  assert.equal((workshop.match(/lineItems: \{\s*orderBy: estimateLineOrder\(\)/g) ?? []).length, 3, 'the Job Card, its estimate, and the customer’s email');
  for (const f of ['apps/website/lib/estimate-approval-core.ts', 'apps/website/lib/customer-portal/data.ts']) {
    assert.match(repo(f), /lineItems: \{ where: \{ billTo: 'CUSTOMER' as const \}, orderBy: \[\{ position: \{ sort: 'asc' as const, nulls: 'last' as const \} \}, \{ createdAt: 'asc' as const \}\]/, f);
  }
  // Stored additively: two new nullable columns, nothing renamed or dropped.
  const schema = repo('packages/database/prisma/schema.prisma');
  const model = schema.slice(schema.indexOf('model EstimateLineItem {'), schema.indexOf('@@map("estimate_line_items")'));
  assert.match(model, /\n\s+section\s+String\?\n/);
  assert.match(model, /\n\s+position\s+Int\?\n/);
});

const head = letterhead({ name: 'Demo Autocare Limited', legalName: null, hqAddress: null, poBox: null, rcNumber: null, hotlines: [], website: null, email: null }, { name: 'Lekki', address: null, hotlines: [], email: null }, 'https://portal.example.com');
const bank = { bankName: 'Example Bank', accountName: 'Demo Autocare', accountNumber: '0001112223' };
const vehicle = { make: 'Toyota', model: 'Corolla', plateNumber: 'LND-123AB', chassisNumber: null };
const customer = { fullName: 'Ada Example', address: null };

test('the PDF: a heading and a subtotal per section (what the customer pays); without headings, as before', () => {
  const plain = [
    { type: 'EXTERNAL_PART', description: 'Pads', quantity: 1, amount: 45000, unitOfMeasure: 'set' },
    { type: 'LABOUR', description: 'Fit', quantity: 1, amount: 10000, unitOfMeasure: null },
  ];
  const p = jobEstimatePdfProps({ letterhead: head, bank, jobNumber: 'JC-1', customer, vehicle, lineItems: plain });
  assert.equal(p.sections, null);
  assert.deepEqual(Object.keys(p.lineItems[0]!).sort(), ['amount', 'description', 'quantity', 'typeLabel', 'unitLabel', 'unitPrice'], 'no heading on the line itself');
  const sectioned = [
    { ...plain[0]!, section: 'Brakes' },
    { ...plain[1]!, section: 'Brakes' },
    { type: 'LABOUR', description: 'Warranty labour', quantity: 1, amount: 9000, unitOfMeasure: null, billTo: 'WARRANTY', section: 'Engine' },
    { type: 'EXTERNAL_PART', description: 'Oil', quantity: 4.5, exactQuantity: 4.5, amount: 15750, unitOfMeasure: 'litre', section: 'Engine' },
  ];
  const s = jobEstimatePdfProps({ letterhead: head, bank, jobNumber: 'JC-1', customer, vehicle, lineItems: sectioned });
  assert.deepEqual(s.sections, [{ title: 'Brakes', lineCount: 2, subtotal: '₦55,000.00' }, { title: 'Engine', lineCount: 2, subtotal: '₦15,750.00' }]);
  assert.equal(s.lineItems.length, 4);
  assert.equal(s.totalAmount, '₦70,750.00');
  assert.equal(estimateSections(plain), null);
});

test('the PDF draws with sections and without', async () => {
  const localHead = { ...head, logoUrl: join(ROOT, 'public', 'images', 'logo', 'logo.png') };
  const lines = [
    { type: 'EXTERNAL_PART', description: 'Pads', quantity: 1, amount: 45000, unitOfMeasure: 'set', section: 'Brakes' },
    { type: 'LABOUR', description: 'Fit', quantity: 1, amount: 10000, unitOfMeasure: null, section: 'Brakes' },
    { type: 'EXTERNAL_PART', description: 'Oil', quantity: 4, amount: 14000, unitOfMeasure: 'litre', section: 'Engine' },
  ];
  for (const lineItems of [lines, lines.map((l) => ({ ...l, section: null }))]) {
    const pdf = await renderToBuffer(EstimatePdf(jobEstimatePdfProps({ letterhead: localHead, bank, jobNumber: 'JC-2', customer, vehicle, lineItems })));
    assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
  }
  const pdfSrc = src('lib/pdf/estimate-pdf.tsx');
  assert.match(pdfSrc, /sections\?\.length \? \(/);
  assert.match(pdfSrc, /\{sec\.title\} subtotal/);
  // Without headings the lines are drawn one after another, exactly as before.
  assert.match(pdfSrc, /\) : lineItems\.map\(\(li, i\) => lineRow\(li, i\)\)\}/);
});

test('the screen: an optional heading row with its subtotal, a unit on every line, suggestions from this workshop', () => {
  const c = src('components/estimate/EstimateEditor.tsx');
  assert.match(c, /\+ Add section/);
  assert.match(c, /data-testid="estimate-section"/);
  assert.match(c, /data-testid="estimate-section-subtotal"/);
  assert.match(c, /data-field="section" value=\{h\.title\} maxLength=\{MAX_SECTION\} list="estimate-section-suggestions"/);
  assert.match(c, /<datalist id="estimate-section-suggestions">\{COMMON_SECTION_HEADINGS\.map/);
  // The unit is on every line (not behind More), with suggestions, and never required.
  assert.match(c, /aria-label=\{`Line \$\{n\} unit`\} data-field="unit" list="estimate-unit-suggestions"/);
  assert.match(c, /<datalist id="estimate-unit-suggestions">\{ESTIMATE_UNITS\.map/);
  assert.doesNotMatch(c, /\{more \? \(\s*<div[^>]*>\s*<label htmlFor=\{`u-/, 'the unit no longer waits for More');
  assert.doesNotMatch(c, /data-field="unit"[^>]*required/);
  // This workshop's descriptions, loaded once, then the common ones.
  assert.match(c, /estimateLineSuggestionsAction\(jobCardId\)/);
  assert.match(c, /mergeDescriptionSuggestions\(past, suggestions\)/);
  assert.match(c, /\}, \[jobCardId\]\);/);
  // Choosing one fills only what is still empty (or the default type).
  assert.match(c, /r\.type === DEFAULT_TYPE \? s\.type : r\.type/);
  assert.match(c, /if \(!r\.unit\.trim\(\) && s\.unit\)/);
  assert.match(c, /if \(!hideMoney && !r\.price\.trim\(\) && s\.unitPrice !== null && canPrice\.includes\(type\)\)/);
  // Heading rows are not lines: the browser tests' line count and "Line n" labels stay as they were.
  assert.doesNotMatch(c, /data-testid="estimate-section"[^\n]*data-testid="estimate-row"/);
  assert.match(c, /const n = \(lineNo \+= 1\);/);
});

test('the save: headings and places stored with the lines, under the same checks', () => {
  const a = src('lib/actions/workshop.ts');
  const fn = a.slice(a.indexOf('export async function saveEstimate('), a.indexOf('/** An informal "please take a look" email'));
  assert.match(fn, /placementChanges\(/);
  assert.match(fn, /section: l\.section \?\? null, position: entry\.lines\.indexOf\(l\)/);
  const s = a.slice(a.indexOf('export async function estimateLineSuggestions('), a.indexOf('export async function saveEstimate('));
  assert.ok(s.length > 200, 'the suggestions action is in workshop.ts');
  // The same check as saveEstimate, and only the organisation's own lines.
  assert.match(s, /await requireEstimateContributor\(jobCard\);/);
  assert.match(s, /inMyOrganisation\(organisationId\)/);
  assert.match(s, /estimate: \{ jobCard: \{ branch: \{ businessUnit: \{ organisationId \} \} \} \}/);
  assert.match(s, /MAX_SUGGESTIONS/);
});

test('every place that lists the lines shows the headings: the Job Card, the print page, the customer’s approval page', () => {
  const page = src('app/(app)/workshop/job-cards/[id]/page.tsx');
  assert.match(page, /sections=\{lineSections\}/);
  assert.match(page, /isCustomerLine\(li\) \? getLiveLineAmount\(li\) : 0/);
  assert.match(page, /unitOfMeasure: li\.unitOfMeasure, section: li\.section,/);
  assert.match(src('components/EstimateLinesTable.tsx'), /data-testid="estimate-section-heading"/);
  assert.match(src('app/print/job-cards/[id]/estimate/page.tsx'), /section: l\.section,/);
  assert.match(src('components/print/EstimatePrintDocument.tsx'), /hasSections\(lines\) \? groupBySection\(lines, \{ amountOf: \(l\) => \(charged\(l\) \? l\.amount : 0\) \}\)/);
  const approve = repo('apps/website/app/estimate/approve/[token]/page.tsx');
  assert.match(approve, /hasSections\(f\.lines\) \? groupBySection\(f\.lines\)/);
  assert.match(approve, /\{sec\.title\} subtotal/);
  assert.match(repo('apps/website/lib/estimate-approval-core.ts'), /discountAmount: true, section: true \}/);
});
