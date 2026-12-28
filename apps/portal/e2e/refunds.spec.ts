import { test, expect } from '@playwright/test';
import { PORTAL_CUSTOMER, ORGANISATION_SLUG, who } from './people';
import { as, open, urlError, waitOutcome } from './helpers';
import { db, freshVehicle } from './db';

const DESK = who('receptionist');
const FINANCE = who('finance-officer');
const S = { branchId: '', deskId: '', financeId: '' };

test.beforeAll(async () => {
  const prisma = db();
  const desk = await prisma.user.findUniqueOrThrow({ where: { email: DESK.email }, select: { id: true, branchId: true } });
  S.deskId = desk.id;
  S.financeId = (await prisma.user.findUniqueOrThrow({ where: { email: FINANCE.email }, select: { id: true } })).id;
  S.branchId = desk.branchId ?? (await prisma.branch.findFirstOrThrow({
    where: { businessUnit: { organisation: { slug: ORGANISATION_SLUG } }, type: 'WORKSHOP' },
    orderBy: { createdAt: 'asc' }, select: { id: true },
  })).id;
});

test('Finance records partial refunds once and the balance reaches zero', async ({ page }) => {
  const prisma = db();
  const customer = await prisma.customer.findUniqueOrThrow({ where: { email: PORTAL_CUSTOMER.email }, select: { id: true } });
  const vehicle = await freshVehicle('RFD', { customerEmail: PORTAL_CUSTOMER.email });
  const number = `JC-E2E-REFUND-${Date.now().toString(36).toUpperCase()}`;
  const job = await prisma.jobCard.create({
    data: {
      jobNumber: number, branchId: S.branchId, customerId: customer.id, vehicleId: vehicle.id,
      createdById: S.deskId, status: 'CANCELLED',
      complaints: { create: [{ sequenceNumber: 1, description: 'Cancelled after deposit' }] },
      estimate: {
        create: {
          createdById: S.deskId, status: 'MANAGER_APPROVED', managerApprovedAt: new Date(),
          managerApprovedById: S.deskId, customerNotifiedAt: new Date(),
          lineItems: { create: [{ type: 'LABOUR', description: 'Brake service', quantity: 1, unitPrice: 25000, amount: 25000, enteredById: S.deskId }] },
        },
      },
    },
    select: { id: true },
  });
  await prisma.payment.create({
    data: { jobCardId: job.id, amount: 25000, method: 'BANK_TRANSFER', notes: 'E2E deposit', recordedById: S.deskId },
  });

  await as(page, FINANCE);
  await open(page, `/workshop/job-cards/${job.id}`);
  const panel = page.locator('#refunds');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('Still to refund');
  await expect(panel).toContainText('₦25,000.00');

  // A double press must not create two refunds with the same form submission.
  await panel.getByLabel('Amount refunded (₦)').fill('10000');
  await panel.getByLabel('Paid by').selectOption('BANK_TRANSFER');
  await panel.getByLabel('Received by (full name)').fill('Ada Refund Recipient');
  await panel.getByLabel('Transfer reference / note (optional)').fill('E2E-REFUND-001');
  await panel.getByLabel('Reason').fill('Cancelled job deposit return');
  await panel.getByRole('button', { name: 'Record refund' }).dblclick();
  await waitOutcome(page, /status=refund_recorded/);

  let rows = await prisma.refund.findMany({ where: { jobCardId: job.id }, orderBy: { recordedAt: 'asc' } });
  expect(rows).toHaveLength(1);
  expect(Number(rows[0]!.amount)).toBe(10000);
  expect(rows[0]!.referenceNumber).toMatch(/^RF-\d{4}-\d{6}$/);
  await expect(page.locator('#refunds')).toContainText('₦15,000.00');

  // A second, separate part-refund settles the exact remaining balance.
  await page.locator('#refunds').getByLabel('Amount refunded (₦)').fill('15000');
  await page.locator('#refunds').getByLabel('Paid by').selectOption('CASH');
  await page.locator('#refunds').getByLabel('Received by (full name)').fill('Ada Refund Recipient');
  await page.locator('#refunds').getByLabel('Reason').fill('Final balance returned');
  await page.locator('#refunds').getByRole('button', { name: 'Record refund' }).click();
  await waitOutcome(page, /status=refund_recorded/);
  await expect.poll(() => prisma.refund.count({ where: { jobCardId: job.id } }), { timeout: 15_000 }).toBe(2);

  rows = await prisma.refund.findMany({ where: { jobCardId: job.id }, orderBy: { recordedAt: 'asc' } });
  expect(rows).toHaveLength(2);
  expect(rows.reduce((sum, row) => sum + Number(row.amount), 0)).toBe(25000);
  expect(new Set(rows.map((row) => row.referenceNumber)).size).toBe(2);
  expect(rows.every((row) => row.recordedById === S.financeId)).toBe(true);
  expect(await prisma.payment.count({ where: { jobCardId: job.id } })).toBe(1);
  await expect(page.locator('#refunds')).toContainText('Fully refunded');
  await expect(page.locator('#refunds')).toContainText('₦0.00');
  await expect(page.locator('#refunds').getByRole('button', { name: 'Record refund' })).toHaveCount(0);
});

test('an approved credit note can be refunded; more than is owed back is refused; the same form with another amount is refused', async ({ page }) => {
  const prisma = db();
  const customer = await prisma.customer.findUniqueOrThrow({ where: { email: PORTAL_CUSTOMER.email }, select: { id: true } });
  const branch = await prisma.branch.findUniqueOrThrow({ where: { id: S.branchId }, select: { businessUnit: { select: { organisationId: true } } } });
  const vehicle = await freshVehicle('RCN', { customerEmail: PORTAL_CUSTOMER.email });
  const stamp = Date.now().toString(36).toUpperCase();
  // A finished job the customer paid in full (₦100,000), then the MD approved a ₦20,000 credit note.
  const job = await prisma.jobCard.create({
    data: {
      jobNumber: `JC-E2E-RCN-${stamp}`, branchId: S.branchId, customerId: customer.id, vehicleId: vehicle.id,
      createdById: S.deskId, status: 'COMPLETED',
      complaints: { create: [{ sequenceNumber: 1, description: 'Full service' }] },
      estimate: {
        create: {
          createdById: S.deskId, status: 'MANAGER_APPROVED', managerApprovedAt: new Date(),
          managerApprovedById: S.deskId, customerNotifiedAt: new Date(),
          lineItems: { create: [{ type: 'LABOUR', description: 'Full service', quantity: 1, unitPrice: 100000, amount: 100000, enteredById: S.deskId }] },
        },
      },
    },
    select: { id: true },
  });
  await prisma.payment.create({ data: { jobCardId: job.id, amount: 100000, method: 'BANK_TRANSFER', notes: 'E2E paid in full', recordedById: S.deskId } });
  const invoice = await prisma.invoice.create({
    data: {
      invoiceNumber: `INV-E2E-RCN-${stamp}`, organisationId: branch.businessUnit.organisationId, branchId: S.branchId, jobCardId: job.id, customerId: customer.id,
      subtotal: 100000, lineDiscounts: 0, discountAmount: 0, vatRate: 0, vatAmount: 0, total: 100000, amountPaidAtIssue: 100000, lines: [], issuedById: S.deskId,
    },
    select: { id: true },
  });
  await prisma.creditNote.create({
    data: { creditNoteNumber: `CN-E2E-RCN-${stamp}`, invoiceId: invoice.id, amount: 20000, reason: 'Goodwill after a delay', status: 'APPROVED', requestedById: S.deskId, decidedById: S.financeId, decidedAt: new Date() },
  });

  await as(page, FINANCE);
  await open(page, `/workshop/job-cards/${job.id}`);
  const panel = page.locator('#refunds');
  // Paid ₦100,000, owes ₦80,000 after the credit note: ₦20,000 is owed back.
  await expect(panel).toBeVisible();
  await expect(panel.getByText('Still to refund').locator('xpath=..')).toContainText('₦20,000.00');
  const key = await panel.locator('input[name="idempotencyKey"]').inputValue();
  expect(key.length).toBeGreaterThan(8);

  // More than is owed back is refused (the browser's own limit is lifted so the server decides).
  await panel.getByLabel('Amount refunded (₦)').evaluate((el: HTMLInputElement) => el.removeAttribute('max'));
  await panel.getByLabel('Amount refunded (₦)').fill('25000');
  await panel.getByLabel('Received by (full name)').fill('Ada Refund Recipient');
  await panel.getByLabel('Reason').fill('Credit note refunded');
  await panel.getByRole('button', { name: 'Record refund' }).click();
  await page.waitForURL((u) => u.searchParams.has('error'), { timeout: 45_000 });
  expect(urlError(page)).toMatch(/more than is still owed back/);
  expect(await prisma.refund.count({ where: { jobCardId: job.id } })).toBe(0);

  // Part of it is refunded.
  await open(page, `/workshop/job-cards/${job.id}#refunds`);
  const again = page.locator('#refunds');
  const key2 = await again.locator('input[name="idempotencyKey"]').inputValue();
  await again.getByLabel('Amount refunded (₦)').fill('12000');
  await again.getByLabel('Received by (full name)').fill('Ada Refund Recipient');
  await again.getByLabel('Reason').fill('Credit note refunded');
  await again.getByRole('button', { name: 'Record refund' }).click();
  await waitOutcome(page, /status=refund_recorded/);
  expect(await prisma.refund.count({ where: { jobCardId: job.id } })).toBe(1);
  await expect(page.locator('#refunds').getByText('Still to refund').locator('xpath=..')).toContainText('₦8,000.00');

  // The same form (its key) used again with a different amount is refused, and nothing is recorded.
  await page.locator('#refunds').locator('input[name="idempotencyKey"]').evaluate((el: HTMLInputElement, k) => { el.value = k; }, key2);
  await page.locator('#refunds').getByLabel('Amount refunded (₦)').fill('5000');
  await page.locator('#refunds').getByLabel('Received by (full name)').fill('Ada Refund Recipient');
  await page.locator('#refunds').getByLabel('Reason').fill('Credit note refunded');
  await page.locator('#refunds').getByRole('button', { name: 'Record refund' }).click();
  await page.waitForURL((u) => u.searchParams.has('error') && !u.searchParams.has('status'), { timeout: 45_000 });
  expect(urlError(page)).toMatch(/already used for a different refund/);
  expect(await prisma.refund.count({ where: { jobCardId: job.id } })).toBe(1);

  // The rest settles it: never more than paid less credit less refunded.
  await open(page, `/workshop/job-cards/${job.id}#refunds`);
  await page.locator('#refunds').getByLabel('Received by (full name)').fill('Ada Refund Recipient');
  await page.locator('#refunds').getByLabel('Reason').fill('Credit note refunded, the rest');
  await page.locator('#refunds').getByRole('button', { name: 'Record refund' }).click();
  await waitOutcome(page, /status=refund_recorded/);
  const rows = await prisma.refund.findMany({ where: { jobCardId: job.id } });
  expect(rows.reduce((sum, r) => sum + Number(r.amount), 0)).toBe(20000);
  await expect(page.locator('#refunds')).toContainText('Refunded: nothing more is owed back');
  expect(key).not.toBe(key2);
});
