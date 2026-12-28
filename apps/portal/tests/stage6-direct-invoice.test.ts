/**
 * Stage 6 with the direct invoice (Phase 5, Part 2). A direct invoice is a
 * CLOSED job with an issued invoice and no workshop steps. Profit (by job and
 * by month), the daily cash and the cash outstanding count it like any job:
 *  - by job it reads under its invoice number, said to be a direct invoice;
 *  - with no purchase cost its lines have no cost price (profit = what was
 *    charged, with "no cost price" counted); with one the retired purchase
 *    is the cost (or the cash given while it is still out);
 *  - a part bought outside for it is raised, approved and paid for as on any
 *    job, though the job is CLOSED; every other finished job takes nothing more;
 *  - the daily cash says "Payment on direct invoice INV-…", and the
 *    purchase screens, the Purchase Slip and the messages name it the same way.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { jobProfit, lineCostFor, outstandingByPerson, outstandingOf, sumProfits } from '../lib/purchase-requests/rules';
import { DIRECT_LABEL, jobLabel, jobRef } from '../lib/direct-invoice-core';

/** A line for jobProfit, its cost read the way the report reads it. */
const line = (type: string, charged: number, c: Parameters<typeof lineCostFor>[0]) => {
  const k = lineCostFor(c);
  return { type, charged, cost: k.cost, costSource: k.source };
};

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

function body(src: string, fn: string): string {
  const at = src.search(new RegExp(`(export )?(async )?function ${fn}\\(`));
  assert.ok(at >= 0, `${fn} is there`);
  const next = src.slice(at + 10).search(/\n(export )?(async )?function /);
  return next < 0 ? src.slice(at) : src.slice(at, at + 10 + next);
}

const DIRECT = { jobNumber: 'JC-2026-000120', directInvoice: true, invoice: { invoiceNumber: 'INV-2026-000041' } };
const WORKSHOP = { jobNumber: 'JC-2026-000121', directInvoice: false, invoice: { invoiceNumber: 'INV-2026-000042' } };

test('a direct invoice is named by its invoice number; every other job by its Job Card number', () => {
  assert.equal(jobRef(DIRECT), 'INV-2026-000041');
  assert.equal(jobLabel(DIRECT), 'Direct invoice INV-2026-000041');
  assert.equal(jobRef(WORKSHOP), 'JC-2026-000121');
  assert.equal(jobLabel(WORKSHOP), 'Job Card JC-2026-000121');
  // Not issued yet (never the case for a direct invoice): the Job Card number, never an empty name.
  assert.equal(jobRef({ jobNumber: 'JC-1', directInvoice: true, invoice: null }), 'JC-1');
  assert.equal(DIRECT_LABEL, 'Direct invoice');
});

test('profit of a direct invoice: no purchase cost, then one; by month with a workshop job', () => {
  // No purchase cost: a part and labour, no cost price on either line.
  const none = jobProfit([
    line('PART', 20_000, {}),
    line('LABOUR', 5_000, {}),
  ]);
  assert.equal(none.charged, 25_000);
  assert.equal(none.cost, 0);
  assert.equal(none.profit, 25_000);
  assert.equal(none.missingCost, 2, 'both lines say they have no cost price');

  // One purchase: cash of ₦35,000 given for the part, still out (provisional), then retired at ₦33,000.
  const out = jobProfit([
    line('PART', 50_000, { openCashGiven: 35_000 }),
    line('LABOUR', 10_000, {}),
  ]);
  assert.equal(out.cost, 35_000);
  assert.equal(out.provisional, 1);
  const retired = jobProfit([
    line('PART', 50_000, { costAmount: 33_000, costSource: 'PURCHASE' }),
    line('LABOUR', 10_000, {}),
  ]);
  assert.deepEqual([retired.charged, retired.cost, retired.profit, retired.margin], [60_000, 33_000, 27_000, 0.45]);
  assert.equal(retired.provisional, 0);

  // The month: both direct invoices and a workshop job, added together.
  const workshop = jobProfit([line('PART', 120_000, { costAmount: 74_000, costSource: 'ENTERED' })]);
  const month = sumProfits([none, retired, workshop]);
  assert.deepEqual([month.charged, month.cost, month.profit], [205_000, 107_000, 98_000]);
  assert.equal(month.missingCost, 3);
});

test('cash outstanding: the purchase on a direct invoice is under its collector until the change is back', () => {
  const left = outstandingOf({ cashGiven: 35_000, retired: true, actualCost: 33_000, changeReturned: 1_000 });
  assert.equal(left, 1_000);
  const people = outstandingByPerson([{ personId: 'p1', personName: 'A collector', cashGiven: 35_000, retired: true, actualCost: 33_000, changeReturned: 1_000, givenAt: new Date('2026-12-28T09:00:00Z') }]);
  assert.equal(people.length, 1);
  assert.equal(people[0]!.personName, 'A collector');
  assert.equal(people[0]!.amount, 1_000);
  assert.equal(outstandingOf({ cashGiven: 35_000, retired: true, actualCost: 33_000, changeReturned: 2_000 }), 0);
});

test('the reports, the purchase screens and the messages name a direct invoice by its invoice number (pins)', () => {
  const server = read('lib/purchase-requests/server.ts');
  const profit = body(server, 'profitReport');
  assert.match(profit, /directInvoice: true/);
  assert.match(profit, /i\.jobCard\.directInvoice \? i\.invoiceNumber : i\.jobCard\.jobNumber/);
  assert.match(profit, /i\.jobCard\.directInvoice \? DIRECT_LABEL : null/);
  // Every invoice in the period is counted, a direct invoice too (no directInvoice filter on the invoices).
  assert.doesNotMatch(profit, /directInvoice: false/);
  const cash = body(server, 'dailyCashReport');
  assert.match(cash, /Payment on \$\{p\.jobCard \? cashRef\(p\.jobCard\)/);
  assert.match(cash, /Refund on \$\{r\.jobCard \? cashRef\(r\.jobCard\)/);
  assert.match(cash, /cashRef\(m\.request\.jobCard\)/);
  assert.doesNotMatch(cash, /directInvoice: false/);
  assert.doesNotMatch(body(server, 'outstandingReport'), /directInvoice: false/);
  assert.match(server, /const cashRef = .*j\.directInvoice \? `\$\{DIRECT_LABEL\.toLowerCase\(\)\} \$\{jobRef\(j\)\}` : j\.jobNumber/);
  assert.match(server, /ref: jobRef\(r\.jobCard\), label: jobLabel\(r\.jobCard\)/);

  const actions = read('lib/actions/purchase-requests.ts');
  // A direct invoice is CLOSED from the start: its purchases are still raised, approved and paid.
  assert.match(actions, /if \(!job\.directInvoice\) await assertJobStillOpen\(prisma, \{ jobCardId: job\.id \}\);/);
  for (const fn of ['raisePurchaseRequest', 'approvePurchaseRequest', 'givePurchaseCash']) {
    const b = body(actions, fn);
    assert.match(b, /await purchasesStillTaken\(job\);/, `${fn} checks the job the direct-invoice way`);
    assert.doesNotMatch(b, /assertJobStillOpen/, `${fn} never refuses a direct invoice for being closed`);
  }
  assert.match(body(actions, 'raisePurchaseRequest'), /const approved = job\.directInvoice \|\| customerApproved\(line\.estimate\);/);
  assert.doesNotMatch(actions, /Job Card \$\{job\.jobNumber\}/, 'every message names the job with jobLabel');

  assert.match(read('app/print/purchase-requests/[id]/page.tsx'), /value=\{r\.job\.ref\} testId="slip-job"/);
  assert.match(read('app/(app)/workshop/purchase-requests/[id]/page.tsx'), /\{r\.job\.label\}<\/Link>/);
  // …and the request's page offers the cash on a direct invoice, as the server allows.
  assert.match(read('app/(app)/workshop/purchase-requests/[id]/page.tsx'), /const openJob = r\.job\.direct \|\| !\['CANCELLED', 'CLOSED', 'CHECKED_OUT'\]\.includes\(r\.job\.status\);/);
  assert.match(read('app/(app)/workshop/purchase-requests/page.tsx'), /\{q\.job\.label\}/);
  assert.match(read('app/(app)/workshop/job-cards/[id]/purchases/page.tsx'), /Back to \{data\.job\.label\}/);
  assert.match(read('app/(app)/workshop/job-cards/[id]/reconciliation/page.tsx'), /Back to \{data\.label\}/);
});
