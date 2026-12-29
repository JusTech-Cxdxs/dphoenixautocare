import { test, expect, type Page } from '@playwright/test';
import { CUSTOMER, SOLO_DESK, SOLO_OWNER, ORGANISATION_SLUG } from './people';
import { as, open, waitOutcome } from './helpers';
import { db, freshVehicle } from './db';
import { recordPayment } from './workflows';

/**
 * Stage 6 with the direct invoice (Phase 5, Part 2): profit and cash count a
 * direct invoice like any job.
 *  - Two direct invoices on one day: one with no purchase cost (a part and
 *    labour, no cost price), one with a part bought outside (a Purchase
 *    Request on the CLOSED direct invoice: raised by the Front Desk, approved
 *    by the MD, cash given, retired with change still to come back).
 *  - Profit by job: each under its invoice number, said to be a direct
 *    invoice, first with the cash given as the cost, then the retired cost.
 *  - Profit by month: the month grows by exactly what the two invoices add.
 *  - Daily cash: "Payment on direct invoice INV-…" and the purchase's cash
 *    and change; cash outstanding: what is still with the collector.
 */
test.describe.configure({ mode: 'serial' });

const people = [SOLO_DESK.email, SOLO_OWNER.email];
// A collector of this run only, so that what is still out with them is this test's alone.
const STAMP = Date.now().toString(36).toUpperCase();
const COLLECTOR_EMAIL = `staff-e2e-direct-collector-${STAMP.toLowerCase()}@no-login.invalid`;
const COLLECTOR = `Collector ${STAMP}`;
const S = { orgId: '', rolesWas: [] as string[], collectorId: '' };
const D1 = { id: '', invoice: '', jobNumber: '' }; // no purchase cost
const D2 = { id: '', invoice: '', jobNumber: '', requestId: '', ref: '' }; // a part bought outside
let monthBefore: Figures = { charged: 0, cost: 0, profit: 0 };

type Figures = { charged: number; cost: number; profit: number };
const naira = (t: string | null) => Number((t ?? '').match(/-?₦[\d,]+\.\d{2}/)?.[0]?.replace(/[₦,]/g, '') ?? NaN);

test.beforeAll(async () => {
  const prisma = db();
  await prisma.user.updateMany({ where: { email: { in: people } }, data: { isActive: true } });
  const org = await prisma.organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true, directInvoiceRoles: true } });
  S.orgId = org.id;
  S.rolesWas = org.directInvoiceRoles;
  // One approval (the MD's): the Finance check stays off. The Front Desk may issue a direct invoice.
  await prisma.organisation.update({ where: { id: org.id }, data: { directInvoiceRoles: ['front-desk-admin'], purchaseFinanceReview: false, frontDeskSeesMoney: true } });
  S.collectorId = (await prisma.user.upsert({
    where: { email: COLLECTOR_EMAIL },
    create: { email: COLLECTOR_EMAIL, fullName: COLLECTOR, organisationId: org.id, accountType: 'EMPLOYEE', hasLogin: false, emailVerified: false, isActive: true },
    update: { isActive: true },
    select: { id: true },
  })).id;
});
test.afterAll(async () => {
  await db().organisation.update({ where: { id: S.orgId }, data: { directInvoiceRoles: S.rolesWas } });
  await db().user.updateMany({ where: { email: { in: [...people, COLLECTOR_EMAIL] } }, data: { isActive: false } });
});

/** The current month's row of the profit report, by month (newest first). */
async function monthFigures(page: Page): Promise<Figures> {
  await open(page, '/workshop/profit?tab=profit&by=month');
  const row = page.getByTestId('profit-row').first();
  await expect(row).toBeVisible();
  return {
    charged: naira(await row.locator('[data-label="Charged"]').textContent()),
    cost: naira(await row.locator('[data-label="Cost"]').textContent()),
    profit: naira(await row.locator('[data-label="Profit"]').textContent()),
  };
}

async function issueDirect(page: Page, plate: string, items: [kind: 'Part' | 'Labour', description: string, price: string][]): Promise<{ id: string; invoice: string; jobNumber: string }> {
  await open(page, '/workshop/invoices/new');
  const form = page.getByTestId('direct-invoice-form');
  await form.getByPlaceholder('Search by name, email, or phone…').fill(CUSTOMER.name);
  await page.getByRole('option', { name: new RegExp(CUSTOMER.name) }).first().click();
  const pick = form.getByTestId('direct-vehicle');
  await expect(pick.locator('option', { hasText: plate })).toHaveCount(1);
  await pick.selectOption((await pick.locator('option', { hasText: plate }).getAttribute('value'))!);
  for (const [i, [kind, description, price]] of items.entries()) {
    const n = i + 1;
    if (i > 0) await form.getByTestId('direct-add-line').click();
    if (kind !== 'Part') await form.getByLabel(`Item ${n}: kind`).selectOption({ label: kind });
    await form.getByLabel(`Item ${n}: description`).fill(description);
    await form.getByLabel(`Item ${n}: unit price`).fill(price);
  }
  await page.getByTestId('direct-issue').click();
  await waitOutcome(page, /\/workshop\/job-cards\/[^/?]+\?status=invoice-issued/);
  const id = new URL(page.url()).pathname.split('/').pop()!;
  const j = await db().jobCard.findUniqueOrThrow({ where: { id }, select: { jobNumber: true, directInvoice: true, status: true, invoice: { select: { invoiceNumber: true } } } });
  expect([j.directInvoice, j.status]).toEqual([true, 'CLOSED']);
  return { id, invoice: j.invoice!.invoiceNumber, jobNumber: j.jobNumber };
}

test('two direct invoices, one with a part bought outside: the purchase is raised, approved and paid on the CLOSED invoice', async ({ page }) => {
  await as(page, SOLO_OWNER);
  monthBefore = await monthFigures(page);

  await as(page, SOLO_DESK);
  const v1 = await freshVehicle('DP1');
  Object.assign(D1, await issueDirect(page, v1.plate, [['Part', 'Brake pads, front', '20000'], ['Labour', 'Fitting the brake pads', '5000']]));
  await recordPayment(page, 10_000, 'CASH', 'Part payment in cash');
  await expect.poll(() => db().payment.count({ where: { jobCardId: D1.id } }), { timeout: 15_000 }).toBe(1);

  const v2 = await freshVehicle('DP2');
  Object.assign(D2, await issueDirect(page, v2.plate, [['Part', 'Starter motor (bought outside)', '50000'], ['Labour', 'Fitting the starter', '10000']]));

  // The direct invoice's Purchases page: named by its invoice number; the customer is billed, so no "not approved yet".
  await page.getByRole('link', { name: 'Purchases and costs' }).first().click();
  await page.waitForURL(/\/purchases$/);
  await expect(page.getByText(`Back to Direct invoice ${D2.invoice}`)).toBeVisible();
  await expect(page.getByTestId('purchase-not-approved')).toHaveCount(0);
  const part = page.getByTestId('purchase-line').filter({ hasText: 'Starter motor' });
  await part.getByText('Raise a Purchase Request').click();
  const rf = part.getByTestId('purchase-raise-form');
  await rf.getByLabel('Cash needed (₦)').fill('35000');
  await rf.getByRole('button', { name: 'Raise the Purchase Request' }).click();
  await waitOutcome(page, /status=raised/);
  const r = await db().externalProcurementRequest.findFirstOrThrow({ where: { jobCardId: D2.id }, select: { id: true, referenceNumber: true, status: true, purchaseType: true, sellingPrice: true } });
  expect([r.status, r.purchaseType, Number(r.sellingPrice)]).toEqual(['PENDING_MANAGER_APPROVAL', 'PART', 50_000]);
  Object.assign(D2, { requestId: r.id, ref: r.referenceNumber });
  // The direct invoice stays CLOSED: a purchase never moves it.
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: D2.id }, select: { status: true } })).status).toBe('CLOSED');

  await as(page, SOLO_OWNER);
  await open(page, `/workshop/purchase-requests/${D2.requestId}`);
  await expect(page.getByRole('link', { name: `Direct invoice ${D2.invoice}` })).toBeVisible();
  await page.getByTestId('purchase-approve').getByRole('button', { name: 'Approve', exact: true }).click();
  await waitOutcome(page, /status=approved/);

  await as(page, SOLO_DESK);
  await open(page, `/workshop/purchase-requests/${D2.requestId}`);
  const give = page.getByTestId('purchase-give-cash');
  await give.locator('input[name="method"][value="CASH"]').check();
  await give.locator('#collector').selectOption(S.collectorId);
  await give.getByRole('button', { name: 'Cash given' }).click();
  await waitOutcome(page, /status=cash-given/);
  // The Purchase Slip names the invoice.
  await open(page, (await page.getByTestId('print-purchase-slip').getAttribute('href'))!);
  await expect(page.getByTestId('slip-job')).toHaveText(D2.invoice);
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: D2.id }, select: { status: true } })).status).toBe('CLOSED');
});

test('profit by job: each direct invoice under its invoice number; the cash given is the cost until it is retired', async ({ page }) => {
  await as(page, SOLO_OWNER);
  await open(page, `/workshop/profit?tab=profit&by=job&q=${encodeURIComponent(D2.invoice)}`);
  let row = page.getByTestId('profit-row').filter({ hasText: D2.invoice });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Direct invoice');
  await expect(row).not.toContainText(D2.jobNumber);
  expect(naira(await row.locator('[data-label="Charged"]').textContent())).toBe(60_000);
  expect(naira(await row.locator('[data-label="Cost"]').textContent()), 'the cash given, while it is out').toBe(35_000);

  await as(page, SOLO_DESK);
  await open(page, `/workshop/purchase-requests/${D2.requestId}`);
  const form = page.getByTestId('purchase-retire-form');
  await form.getByLabel('Actually spent (₦)').fill('33000');
  await form.getByLabel('Change brought back (₦)').fill('1000');
  await form.getByRole('button', { name: 'Retire the purchase' }).click();
  await waitOutcome(page, /status=retired(&|$)/);
  await expect(page.getByTestId('purchase-outstanding')).toHaveText('₦1,000.00');

  await as(page, SOLO_OWNER);
  await open(page, `/workshop/profit?tab=profit&by=job&q=${encodeURIComponent(D2.invoice)}`);
  row = page.getByTestId('profit-row').filter({ hasText: D2.invoice });
  expect(naira(await row.locator('[data-label="Charged"]').textContent())).toBe(60_000);
  expect(naira(await row.locator('[data-label="Cost"]').textContent()), 'the retired cost').toBe(33_000);
  expect(naira(await row.locator('[data-label="Profit"]').textContent())).toBe(27_000);
  await expect(row.locator('[data-label="Profit"]')).toContainText('45.0%');

  await open(page, `/workshop/profit?tab=profit&by=job&q=${encodeURIComponent(D1.invoice)}`);
  row = page.getByTestId('profit-row').filter({ hasText: D1.invoice });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Direct invoice');
  expect(naira(await row.locator('[data-label="Charged"]').textContent())).toBe(25_000);
  expect(naira(await row.locator('[data-label="Cost"]').textContent()), 'no purchase cost and no cost price').toBe(0);
  expect(naira(await row.locator('[data-label="Profit"]').textContent())).toBe(25_000);

  // The reconciliation names it too.
  await open(page, `/workshop/job-cards/${D2.id}/reconciliation`);
  await expect(page.getByText(`Back to Direct invoice ${D2.invoice}`)).toBeVisible();
  await expect(page.getByTestId('recon-cost')).toHaveText('₦33,000.00');
});

test('profit by month grows by exactly the two direct invoices; daily cash and cash outstanding show them', async ({ page }) => {
  await as(page, SOLO_OWNER);
  const after = await monthFigures(page);
  const delta = { charged: after.charged - monthBefore.charged, cost: after.cost - monthBefore.cost, profit: after.profit - monthBefore.profit };
  expect(delta, 'this month: ₦25,000 + ₦60,000 charged, ₦33,000 cost').toEqual({ charged: 85_000, cost: 33_000, profit: 52_000 });

  await open(page, '/workshop/profit?tab=cash');
  const entries = page.getByTestId('cash-entries');
  await expect(entries).toContainText(`Payment on direct invoice ${D1.invoice}`);
  await expect(entries).toContainText(`Cash for ${D2.ref} (direct invoice ${D2.invoice})`);
  await expect(entries).toContainText(`Change back on ${D2.ref} (direct invoice ${D2.invoice})`);
  await expect(entries).not.toContainText(D1.jobNumber);
  await expect(entries).not.toContainText(D2.jobNumber);

  await open(page, '/workshop/profit?tab=outstanding');
  await expect(page.getByTestId('outstanding-row').filter({ hasText: COLLECTOR })).toContainText('₦1,000.00');
});
