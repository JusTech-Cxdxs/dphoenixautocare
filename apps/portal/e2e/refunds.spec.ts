import { test, expect } from '@playwright/test';
import { PORTAL_CUSTOMER, ORGANISATION_SLUG, who } from './people';
import { as, open, waitOutcome } from './helpers';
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
  const firstRefund = rows[0]!;
  expect(Number(firstRefund.amount)).toBe(10000);
  expect(firstRefund.referenceNumber).toMatch(/^RF-\d{4}-\d{6}$/);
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
