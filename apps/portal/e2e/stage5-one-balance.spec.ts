import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { SOLO_OWNER, ORGANISATION_SLUG } from './people';
import { as, open } from './helpers';
import { db, freshVehicle } from './db';

/**
 * Stage 5: one balance rule for every "owed" figure (the invoice's total,
 * less its approved credit notes never above it, less payments less
 * refunds), side by side for one company with a credit note, a refund, a
 * part payment and an overpaid job: Owed, the fleet page, the dashboard and
 * Analytics, the Invoices export (its state too), the Job Card, the
 * printed invoice and the printed estimate all read the same ₦30,000.
 *
 *   A  ₦40,000, a ₦15,000 credit note, ₦5,000 paid        → ₦20,000 owed
 *   B  ₦30,000, paid in full, ₦10,000 refunded             → ₦10,000 owed
 *   C  ₦20,000, ₦25,000 paid (overpaid)                    → nothing owed
 *
 * Fixtures: the company, its jobs, invoices, payments, refund and credit
 * note are written to the throwaway test database; every figure is read
 * from the screens and the downloaded file.
 */
test.describe.configure({ mode: 'serial' });

const T = Date.now().toString(36).toUpperCase();
const COMPANY = `E2E One Balance ${T} Limited`;
const S = { orgId: '', branchId: '', mdId: '', customerId: '', jobs: [] as { id: string; number: string; invoiceId: string; invoiceNumber: string }[] };
const naira = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const money = (text: string | null) => Number((text ?? '').replace(/[^\d.]/g, ''));
const CASES = [
  { tag: 'A', total: 40000, credit: 15000, paid: [5000], refund: 0, owed: 20000 },
  { tag: 'B', total: 30000, credit: 0, paid: [30000], refund: 10000, owed: 10000 },
  { tag: 'C', total: 20000, credit: 0, paid: [25000], refund: 0, owed: 0 },
];

test.beforeAll(async () => {
  const prisma = db();
  await prisma.user.updateMany({ where: { email: SOLO_OWNER.email }, data: { isActive: true } });
  const md = await prisma.user.findUniqueOrThrow({ where: { email: SOLO_OWNER.email }, select: { id: true, branchId: true } });
  S.mdId = md.id;
  S.orgId = (await prisma.organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true } })).id;
  S.branchId = md.branchId ?? (await prisma.branch.findFirstOrThrow({ where: { businessUnit: { organisationId: S.orgId }, type: 'WORKSHOP' }, orderBy: { createdAt: 'asc' }, select: { id: true } })).id;
});
test.afterAll(async () => {
  await db().user.updateMany({ where: { email: SOLO_OWNER.email }, data: { isActive: false } });
});

/** The company and its three invoiced jobs, finished now (so they count in this month's dashboard). */
async function seed() {
  const prisma = db();
  const customer = await prisma.customer.create({ data: { organisationId: S.orgId, customerType: 'ORGANIZATION', fullName: COMPANY, email: `one-balance-${T.toLowerCase()}@e2e.test`, phone: `0803${String(Date.now()).slice(-7)}`, address: '1 Marina, Lagos' } });
  await prisma.customerCompany.create({ data: { customerId: customer.id, companyName: COMPANY } });
  S.customerId = customer.id;
  const v = await freshVehicle('S1B', { customerEmail: customer.email! });
  const now = new Date();
  for (const c of CASES) {
    const number = `JC-E2E-1B-${c.tag}-${T}`;
    const jc = await prisma.jobCard.create({
      data: {
        jobNumber: number, branchId: S.branchId, customerId: customer.id, vehicleId: v.id, createdById: S.mdId, status: 'CHECKED_OUT', workStartedAt: now, completedAt: now, checkedOutAt: now,
        complaints: { create: [{ sequenceNumber: 1, description: 'Fleet service' }] },
        estimate: { create: { createdById: S.mdId, status: 'MANAGER_APPROVED', managerApprovedAt: now, managerApprovedById: S.mdId, customerNotifiedAt: now, customerApprovedAt: now, customerApprovedVia: 'PHONE', customerApprovedTotal: c.total, vatRate: 0, lineItems: { create: [{ type: 'LABOUR', description: 'Fleet service', quantity: 1, unitPrice: c.total, amount: c.total, enteredById: S.mdId }] } } },
      },
      select: { id: true },
    });
    const invoiceNumber = `INV-E2E-1B-${c.tag}-${T}`;
    const inv = await prisma.invoice.create({
      data: { invoiceNumber, organisationId: S.orgId, branchId: S.branchId, jobCardId: jc.id, customerId: customer.id, subtotal: c.total, lineDiscounts: 0, discountAmount: 0, vatRate: 0, vatAmount: 0, total: c.total, amountPaidAtIssue: 0, lines: [], issuedAt: now, dueDate: now, issuedById: S.mdId },
      select: { id: true },
    });
    for (const amount of c.paid) await prisma.payment.create({ data: { jobCardId: jc.id, amount, method: 'BANK_TRANSFER', recordedById: S.mdId } });
    if (c.refund) await prisma.refund.create({ data: { referenceNumber: `RF-1B-${c.tag}-${T}`, jobCardId: jc.id, amount: c.refund, method: 'BANK_TRANSFER', paidToName: COMPANY, reason: 'Charged twice', recordedById: S.mdId } });
    if (c.credit) await prisma.creditNote.create({ data: { invoiceId: inv.id, amount: c.credit, reason: 'Part not fitted', status: 'APPROVED', requestedById: S.mdId, decidedById: S.mdId, decidedAt: now } });
    S.jobs.push({ id: jc.id, number, invoiceId: inv.id, invoiceNumber });
  }
}

async function dashboardOwed(page: Page): Promise<number> {
  await open(page, '/dashboard');
  const tile = page.locator('a').filter({ hasText: 'Owed on finished jobs' }).first();
  await expect(tile).toBeVisible({ timeout: 30_000 });
  return money(await tile.locator('p').first().textContent());
}
async function analyticsOwed(page: Page): Promise<number> {
  await open(page, '/analytics');
  return Number(await page.getByTestId('analytics-receivables').getAttribute('data-amount'));
}

test('Owed, the fleet page, the dashboard, Analytics, the export, the Job Card and the printed invoice read the same balance', async ({ page }) => {
  test.setTimeout(240_000);
  await as(page, SOLO_OWNER);
  // The dashboard and Analytics count the whole workshop: read them before and after the company's jobs.
  const dashBefore = await dashboardOwed(page);
  const analyticsBefore = await analyticsOwed(page);
  await seed();
  const owedTotal = CASES.reduce((s, c) => s + c.owed, 0);

  // Owed and overdue, this company.
  await open(page, `/workshop/owed?customer=${S.customerId}`);
  expect(Number(await page.getByTestId('owed-figures').getAttribute('data-owed')), 'Owed').toBeCloseTo(owedTotal, 2);
  for (const [i, c] of CASES.entries()) {
    const row = page.locator(`[data-testid="owed-invoice"][data-invoice="${S.jobs[i]!.invoiceNumber}"]`);
    if (c.owed > 0) await expect(row.getByTestId('owed-balance'), `Owed: ${c.tag}`).toHaveText(naira(c.owed));
    else await expect(row, `Owed: ${c.tag} is not listed`).toHaveCount(0);
  }

  // The fleet page's Still owed, and the list behind it.
  await open(page, `/fleet/jobs?show=owed&company=${S.customerId}`);
  expect(Number(await page.getByTestId('fleet-list-total').getAttribute('data-amount')), 'fleet: Still owed').toBeCloseTo(owedTotal, 2);

  // The dashboard and Analytics: up by exactly the company's balance.
  expect(await dashboardOwed(page) - dashBefore, 'dashboard: Owed on finished jobs').toBeCloseTo(owedTotal, 2);
  expect(await analyticsOwed(page) - analyticsBefore, 'Analytics: Receivables').toBeCloseTo(owedTotal, 2);

  // The Invoices export (CSV): its balance and its state.
  await open(page, `/workshop/job-cards?q=${encodeURIComponent(COMPANY)}`);
  await page.getByRole('button', { name: /^Export invoices/ }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /^CSV(?!,)/ }).click();
  // The file opens with "# …" lines about the export, then the header row; every cell is quoted.
  const csv = readFileSync((await (await download).path())!, 'utf8').replace(/^\uFEFF/, '').split('\r\n').filter(Boolean).filter((l) => !l.startsWith('"#'));
  const header = csv[0]!.split('","').map((h) => h.replace(/"/g, ''));
  expect(header, 'the Invoices export header').toContain('Balance');
  const col = (name: string) => header.indexOf(name);
  for (const [i, c] of CASES.entries()) {
    const line = csv.find((l) => l.includes(S.jobs[i]!.invoiceNumber));
    expect(line, `export: ${c.tag}`).toBeTruthy();
    const cells = line!.split('","').map((x) => x.replace(/"/g, ''));
    expect(Number(cells[col('Balance')]), `export balance: ${c.tag}`).toBeCloseTo(c.owed, 2);
    expect(cells[col('Status')], `export state: ${c.tag}`).toBe(c.owed > 0 ? 'Owing' : 'Paid'); // due today: owing, not yet overdue
  }

  // The Job Card, its printed invoice and its printed estimate.
  const row = (label: string) => page.locator('tr').filter({ has: page.locator('td', { hasText: new RegExp(`^${label}$`) }) }).locator('td').last();
  for (const [i, c] of CASES.entries()) {
    await open(page, `/print/job-cards/${S.jobs[i]!.id}/estimate`);
    await expect(row('Balance Remaining'), `estimate print: ${c.tag}`).toHaveText(naira(c.owed));
    if (c.credit) await expect(page.getByTestId('estimate-print-credited'), `estimate print credit note: ${c.tag}`).toHaveText(naira(c.credit));
    await open(page, `/print/invoices/${S.jobs[i]!.invoiceId}`);
    await expect(page.locator('body'), `print: ${c.tag}`).toContainText(c.owed > 0 ? `Balance due ${naira(c.owed)}` : 'PAID');
    await open(page, `/workshop/job-cards/${S.jobs[i]!.id}`);
    const remaining = page.locator('div').filter({ has: page.locator('span', { hasText: /^Balance remaining$/ }) }).last();
    if (c.owed > 0) await expect(remaining, `job card: ${c.tag}`).toContainText(naira(c.owed));
    else await expect(page.locator('span', { hasText: /^Balance remaining$/ }), `job card: ${c.tag}`).toHaveCount(0);
  }
});
