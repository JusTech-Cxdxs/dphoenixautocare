import { test, expect, type Page } from '@playwright/test';
import { SOLO_OWNER, ORGANISATION_SLUG } from './people';
import { as, open } from './helpers';
import { db } from './db';
import { outstandingOf } from '../lib/purchase-requests/rules';

/**
 * Stage 6 at scale: the MD's money reports must add up every row, however
 * many there are. In a quiet month long ago (January 2019) this adds:
 *  - 5,100 invoiced jobs, ₦10,000 of labour each, 50 with a ₦1,000 credit
 *    note and one with a credit note above its total (counted up to the
 *    total, as on Owed). The profit report used to read 5,000 invoices.
 *  - on 15 January 2019: 20,400 payments of ₦500 and 100 refunds of ₦200.
 *    The daily cash used to read 20,000 of each.
 *  - 5,100 purchases with ₦1,000 cash given and not yet retired, all held by
 *    one collector. The cash outstanding used to read 5,000.
 * Everything made here is removed afterwards.
 */
test.describe.configure({ mode: 'serial' });

const TAG = 'S6SCALE';
const JOBS = 5_100;
const PAYMENTS_PER_JOB = 4; // 20,400 payments on one day
const REFUNDS = 100;
const CREDITED = 50;
const COLLECTOR = 'E2E Scale Collector';
const DAY_ONE = Date.UTC(2019, 0, 1, 9); // 10:00 in Lagos
const CASH_DAY = new Date(Date.UTC(2019, 0, 15, 11)); // 12:00 in Lagos, 15 January 2019
const ids = { org: '', branch: '', md: '', customer: '', vehicle: '' };
const times: Record<string, number> = {};

async function cleanUp() {
  await db().purchaseCashMovement.deleteMany({ where: { request: { referenceNumber: { startsWith: `PR-${TAG}-` } } } });
  await db().jobCard.deleteMany({ where: { jobNumber: { startsWith: `JC-${TAG}-` } } });
}

/** ₦ text on a figure, in kobo. */
async function figureKobo(page: Page, testId: string): Promise<number> {
  const text = (await page.getByTestId(testId).textContent()) ?? '';
  const n = Number(text.replace(/[^\d.-]/g, ''));
  expect(Number.isFinite(n), `${testId}: "${text}"`).toBe(true);
  return Math.round(n * 100);
}

async function timed(name: string, page: Page, url: string, ready: string) {
  const t0 = Date.now();
  await open(page, url);
  await expect(page.getByTestId(ready)).toBeVisible({ timeout: 120_000 });
  times[name] = Date.now() - t0;
}

test.beforeAll(async () => {
  test.setTimeout(600_000);
  await cleanUp();
  const org = await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true } });
  ids.org = org.id;
  ids.branch = (await db().branch.findFirstOrThrow({ where: { businessUnit: { organisationId: org.id }, isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true } })).id;
  await db().user.updateMany({ where: { email: SOLO_OWNER.email }, data: { isActive: true } });
  ids.md = (await db().user.findUniqueOrThrow({ where: { email: SOLO_OWNER.email }, select: { id: true } })).id;
  ids.customer = (await db().customer.upsert({
    where: { email: 's6.scale@e2e.test' }, update: { isPrivate: false },
    create: { organisationId: ids.org, customerType: 'INDIVIDUAL', fullName: 'Kelechi Scaleprofit', email: 's6.scale@e2e.test', phone: '08031230001' },
  })).id;
  ids.vehicle = (await db().customerVehicle.create({ data: { customerId: ids.customer, make: 'Toyota', model: 'Hilux', year: 2018, vehicleType: 'PASSENGER', plateNumber: `S6S-${Date.now().toString(36).toUpperCase().slice(-5)}`, mileage: 50000 }, select: { id: true } })).id;

  const n = Array.from({ length: JOBS }, (_, i) => i);
  const inBatches = async <T>(rows: T[], write: (batch: T[]) => Promise<unknown>) => { for (let i = 0; i < rows.length; i += 1000) await write(rows.slice(i, i + 1000)); };
  const jobId = (i: number) => `jc${TAG.toLowerCase()}${i}`;
  const at = (i: number) => new Date(DAY_ONE + (i % 28) * 86_400_000 + i * 1000);
  await inBatches(n.map((i) => ({ id: jobId(i), jobNumber: `JC-${TAG}-${i}`, branchId: ids.branch, customerId: ids.customer, vehicleId: ids.vehicle, createdById: ids.md, status: 'CHECKED_OUT' as const, createdAt: at(i) })), (data) => db().jobCard.createMany({ data }));
  await inBatches(n.map((i) => ({ id: `es${TAG.toLowerCase()}${i}`, jobCardId: jobId(i), createdById: ids.md, status: 'MANAGER_APPROVED' as const, vatRate: 0 })), (data) => db().estimate.createMany({ data }));
  await inBatches(n.map((i) => ({ estimateId: `es${TAG.toLowerCase()}${i}`, type: 'LABOUR' as const, description: 'Service labour', quantity: 1, unitPrice: 10_000, amount: 10_000, billTo: 'CUSTOMER' as const, enteredById: ids.md })), (data) => db().estimateLineItem.createMany({ data }));
  await inBatches(n.map((i) => ({
    id: `in${TAG.toLowerCase()}${i}`, invoiceNumber: `INV-${TAG}-${i}`, organisationId: ids.org, branchId: ids.branch, jobCardId: jobId(i), customerId: ids.customer,
    subtotal: 10_000, lineDiscounts: 0, discountAmount: 0, vatRate: 0, vatAmount: 0, total: 10_000, amountPaidAtIssue: 0, lines: [], issuedAt: at(i), dueDate: at(i), issuedById: ids.md,
  })), (data) => db().invoice.createMany({ data }));
  const notes = [
    ...Array.from({ length: CREDITED }, (_, i) => ({ invoiceId: `in${TAG.toLowerCase()}${i}`, amount: 1_000 })),
    { invoiceId: `in${TAG.toLowerCase()}${JOBS - 1}`, amount: 15_000 }, // above the ₦10,000 total: counts as ₦10,000
  ];
  await db().creditNote.createMany({ data: notes.map((c) => ({ ...c, reason: 'Scale test', status: 'APPROVED' as const, requestedById: ids.md, decidedAt: new Date(DAY_ONE), decidedById: ids.md })) });
  await inBatches(n.flatMap((i) => Array.from({ length: PAYMENTS_PER_JOB }, () => ({ jobCardId: jobId(i), amount: 500, method: 'BANK_TRANSFER' as const, recordedById: ids.md, recordedAt: CASH_DAY }))), (data) => db().payment.createMany({ data }));
  await db().refund.createMany({ data: Array.from({ length: REFUNDS }, (_, i) => ({ referenceNumber: `RF-${TAG}-${i}`, jobCardId: jobId(i), amount: 200, method: 'BANK_TRANSFER' as const, paidToName: 'Kelechi Scaleprofit', reason: 'Scale test', recordedById: ids.md, recordedAt: CASH_DAY })) });
  await inBatches(n.map((i) => ({
    id: `pr${TAG.toLowerCase()}${i}`, referenceNumber: `PR-${TAG}-${i}`, jobCardId: jobId(i), branchId: ids.branch, requestedById: ids.md, description: 'Brake disc resurfacing',
    estimatedAmount: 1_000, approvedTotal: 1_000, status: 'DISBURSED' as const, managerApprovedAt: new Date(DAY_ONE), managerApprovedById: ids.md,
    disbursedAt: CASH_DAY, disbursedAmount: 1_000, disbursedById: ids.md, paymentMethod: 'CASH' as const, collectedByName: COLLECTOR,
  })), (data) => db().externalProcurementRequest.createMany({ data }));
  await inBatches(n.map((i) => ({ requestId: `pr${TAG.toLowerCase()}${i}`, branchId: ids.branch, jobCardId: jobId(i), kind: 'CASH_GIVEN', amount: 1_000, personName: COLLECTOR, method: 'CASH', at: CASH_DAY, recordedById: ids.md })), (data) => db().purchaseCashMovement.createMany({ data }));
});

test.afterAll(async () => {
  test.setTimeout(180_000);
  await cleanUp();
  await db().customerVehicle.deleteMany({ where: { customerId: ids.customer } });
  await db().user.updateMany({ where: { email: SOLO_OWNER.email }, data: { isActive: false } });
  console.log(`[stage6-reports-scale] times (ms): ${JSON.stringify(times)}`);
});

test('profit: every one of 5,100 jobs invoiced in the month is in the totals, credit notes up to each invoice’s total', async ({ page }) => {
  test.setTimeout(300_000);
  await as(page, SOLO_OWNER);
  await timed('profitMonth', page, '/workshop/profit?tab=profit&by=job&from=2019-01-01&to=2019-01-31', 'profit-figures');
  const charged = (JOBS * 10_000 - CREDITED * 1_000 - 10_000) * 100;
  expect(await figureKobo(page, 'profit-charged')).toBe(charged);
  expect(await figureKobo(page, 'profit-cost')).toBe(0);
  expect(await figureKobo(page, 'profit-total')).toBe(charged);
  await expect(page.getByTestId('profit-figures')).toContainText(`${JOBS} jobs`);
  await expect(page.getByTestId('profit-pager-range')).toHaveText(`1–25 of ${JOBS} rows`);
  // By month: one row for January 2019 with the same total.
  await timed('profitByMonth', page, '/workshop/profit?tab=profit&by=month&from=2019-01-01&to=2019-01-31', 'profit-figures');
  await expect(page.getByTestId('profit-row')).toHaveCount(1);
  expect(await figureKobo(page, 'profit-total')).toBe(charged);
});

test('daily cash: all 20,400 payments and 100 refunds on one day, and the 5,100 cash payouts', async ({ page }) => {
  test.setTimeout(300_000);
  await as(page, SOLO_OWNER);
  await timed('dailyCash', page, '/workshop/profit?tab=cash&from=2019-01-15&to=2019-01-15', 'cash-figures');
  const inKobo = JOBS * PAYMENTS_PER_JOB * 500 * 100;
  const refundKobo = REFUNDS * 200 * 100;
  const outKobo = JOBS * 1_000 * 100;
  expect(await figureKobo(page, 'cash-in')).toBe(inKobo);
  await expect(page.getByTestId('cash-figures')).toContainText(`₦${(refundKobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })} refunded`);
  expect(await figureKobo(page, 'cash-out')).toBe(outKobo);
  expect(await figureKobo(page, 'cash-balance')).toBe(inKobo - refundKobo - outKobo);
  await expect(page.getByTestId('cash-pager-range')).toContainText(` of ${JOBS * PAYMENTS_PER_JOB + REFUNDS + JOBS} movements`);
});

test('cash outstanding: every one of 5,100 purchases with cash still out, under its collector', async ({ page }) => {
  test.setTimeout(300_000);
  // What was out before this test's purchases, read the same way (every open purchase, from the database).
  const others = await db().externalProcurementRequest.findMany({ where: { status: 'DISBURSED', NOT: { referenceNumber: { startsWith: `PR-${TAG}-` } }, jobCard: { branch: { businessUnit: { organisationId: ids.org } } } }, select: { disbursedAmount: true, retiredAt: true, actualCost: true, changeReturned: true } });
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const othersKobo = others.reduce((s, r) => s + Math.round(outstandingOf({ cashGiven: num(r.disbursedAmount), retired: Boolean(r.retiredAt), actualCost: num(r.actualCost), changeReturned: num(r.changeReturned) }) * 100), 0);
  await as(page, SOLO_OWNER);
  await timed('cashOutstanding', page, '/workshop/profit?tab=outstanding', 'outstanding-total');
  const row = page.locator(`[data-testid="outstanding-row"][data-person="${COLLECTOR}"]`);
  await expect(row).toContainText(`₦${(JOBS * 1_000).toLocaleString('en-NG', { minimumFractionDigits: 2 })}`);
  expect(await figureKobo(page, 'outstanding-total')).toBe(othersKobo + JOBS * 1_000 * 100);
});
