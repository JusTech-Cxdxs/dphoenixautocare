import { test, expect } from '@playwright/test';
import { CUSTOMER, SOLO_DESK, SOLO_OWNER, ORGANISATION_SLUG, who } from './people';
import { as, open, urlError } from './helpers';
import { db, freshVehicle } from './db';
import { jcForm } from './workflows';

/**
 * Stage 5: a refund is owed again, on a Vehicle Service as on a Job Card.
 * Paid is payments less refunds (@ejo/utils/billing paidNet) on the
 * service's page, its payment check (also under its lock), its check-out
 * and close, and the printed estimates. A service paid in full and then
 * partly refunded asks for the balance; the exact balance is accepted and
 * one kobo more is refused; the close follows the same rule as the Job Card.
 *
 * Fixtures: the service (an existing one: the D'Phoenix edition opens no new
 * Vehicle Services) and its payment and refund are written to the throwaway
 * test database; the payment that settles it goes through the browser.
 */
test.describe.configure({ mode: 'serial' });

const people = [SOLO_DESK.email, SOLO_OWNER.email];
const S = { branchId: '', deskId: '', vsId: '', vsUrl: '', jobId: '' };
const naira = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

test.beforeAll(async () => {
  const prisma = db();
  await prisma.user.updateMany({ where: { email: { in: people } }, data: { isActive: true } });
  // The finance officer is part of the seed and stays as it was found (switched on here, never off).
  await prisma.user.updateMany({ where: { email: who('finance-officer').email }, data: { isActive: true } });
  const desk = await prisma.user.findUniqueOrThrow({ where: { email: SOLO_DESK.email }, select: { id: true, branchId: true } });
  S.deskId = desk.id;
  S.branchId = desk.branchId ?? (await prisma.branch.findFirstOrThrow({ where: { businessUnit: { organisation: { slug: ORGANISATION_SLUG } }, type: 'WORKSHOP' }, orderBy: { createdAt: 'asc' }, select: { id: true } })).id;
  const customer = await prisma.customer.findUniqueOrThrow({ where: { email: CUSTOMER.email }, select: { id: true } });
  const stamp = Date.now().toString(36).toUpperCase();
  const now = new Date();

  // A Vehicle Service ready for collection: ₦50,000, paid in full, then ₦20,000 refunded.
  const v = await freshVehicle('S5R', { customerEmail: CUSTOMER.email });
  const svc = await prisma.vehicleService.create({
    data: { serviceNumber: `SV-E2E-S5R-${stamp}`, branchId: S.branchId, customerId: customer.id, vehicleId: v.id, createdById: S.deskId, status: 'READY_FOR_COLLECTION', checkedInAt: now, workStartedAt: now, completedAt: now },
    select: { id: true },
  });
  await prisma.serviceEstimate.create({ data: { vehicleServiceId: svc.id, status: 'MANAGER_APPROVED', createdById: S.deskId, customerNotifiedAt: now, customerNotifiedById: S.deskId, lineItems: { create: [{ type: 'LABOUR', description: 'Full service', quantity: 1, unitPrice: 50000, amount: 50000, enteredById: S.deskId }] } } });
  await prisma.payment.create({ data: { vehicleServiceId: svc.id, amount: 50000, method: 'BANK_TRANSFER', notes: 'In full', recordedById: S.deskId } });
  await prisma.refund.create({ data: { referenceNumber: `RF-S5R-${stamp}`, vehicleServiceId: svc.id, amount: 20000, method: 'BANK_TRANSFER', paidToName: CUSTOMER.name, reason: 'Charged for a filter not fitted', recordedById: S.deskId } });
  S.vsId = svc.id;
  S.vsUrl = `/workshop/vehicle-service/${svc.id}`;

  // A Job Card with the same story, for its printed estimate.
  const w = await freshVehicle('S5P', { customerEmail: CUSTOMER.email });
  const jc = await prisma.jobCard.create({
    data: {
      jobNumber: `JC-E2E-S5P-${stamp}`, branchId: S.branchId, customerId: customer.id, vehicleId: w.id, createdById: S.deskId, status: 'IN_PROGRESS', workStartedAt: now,
      complaints: { create: [{ sequenceNumber: 1, description: 'Brake judder' }] },
      estimate: { create: { createdById: S.deskId, status: 'MANAGER_APPROVED', managerApprovedAt: now, managerApprovedById: S.deskId, customerNotifiedAt: now, customerApprovedAt: now, customerApprovedVia: 'PHONE', lineItems: { create: [{ type: 'LABOUR', description: 'Brake service', quantity: 1, unitPrice: 100000, amount: 100000, enteredById: S.deskId }] } } },
    },
    select: { id: true },
  });
  await prisma.payment.create({ data: { jobCardId: jc.id, amount: 100000, method: 'BANK_TRANSFER', notes: 'In full', recordedById: S.deskId } });
  await prisma.refund.create({ data: { referenceNumber: `RF-S5P-${stamp}`, jobCardId: jc.id, amount: 20000, method: 'BANK_TRANSFER', paidToName: CUSTOMER.name, reason: 'Overcharged', recordedById: S.deskId } });
  S.jobId = jc.id;
});
test.afterAll(async () => {
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: false } });
});

// A Vehicle Service's payment form is offered to the branch's finance officer (the page's own rule).
const CASHIER = 'finance-officer';

test('a Vehicle Service paid in full, then ₦20,000 refunded: the page asks for the balance; no close until it is paid', async ({ page }) => {
  await as(page, CASHIER);
  await open(page, S.vsUrl);
  await expect(page.getByText('Paid in full — nothing further to record.')).toHaveCount(0);
  await expect(page.getByTestId('paid-less-refunds')).toContainText(naira(30000));
  await expect(page.getByTestId('vs-balance-remaining')).toContainText(naira(20000));
  // The close, the same rule as the Job Card: refused while the refunded amount is owed.
  await expect(page.getByText(`The balance must be paid in full before a close can be requested. Outstanding: ${naira(20000)}.`)).toBeVisible();
  const pay = jcForm(page, 'Record payment');
  await expect(pay.locator('select').first().locator('option', { hasText: `Remaining balance (${naira(20000)})` })).toHaveCount(1);
});

test('one kobo more than the balance is refused; the exact balance is accepted, and the service reads paid in full', async ({ page }) => {
  await as(page, CASHIER);
  await open(page, S.vsUrl);
  const pay = jcForm(page, 'Record payment');
  await pay.locator('select').first().selectOption('OTHER');
  await pay.getByPlaceholder('Enter amount').fill('20000.01');
  await pay.getByRole('button', { name: 'Record payment' }).click();
  await page.waitForURL(/error=/, { timeout: 45_000 });
  expect(urlError(page)).toContain(`up to ${naira(20000)} can be recorded`);
  expect(await db().payment.count({ where: { vehicleServiceId: S.vsId } }), 'nothing recorded').toBe(1);

  await open(page, S.vsUrl);
  const again = jcForm(page, 'Record payment');
  await again.locator('select').first().selectOption('REMAINING');
  await again.getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByText('Paid in full — nothing further to record.')).toBeVisible({ timeout: 45_000 });
  const paid = await db().payment.findMany({ where: { vehicleServiceId: S.vsId }, select: { amount: true } });
  expect(paid.map((p) => Number(p.amount)).sort((a, b) => a - b)).toEqual([20000, 50000]);
  await expect(page.getByText('The balance must be paid in full before a close can be requested.')).toHaveCount(0);
});

test('the printed estimates read paid less refunds and ask for the right balance', async ({ page }) => {
  await as(page, SOLO_OWNER);
  // The Job Card (the tester's case): ₦100,000 paid, ₦20,000 back: ₦80,000 kept, ₦20,000 to pay.
  await open(page, `/print/job-cards/${S.jobId}/estimate`);
  const body = page.locator('body');
  await expect(body).toContainText('Total Paid (less refunds)');
  const row = (label: string) => page.locator('tr').filter({ has: page.locator('td', { hasText: new RegExp(`^${label}$`) }) }).locator('td').last();
  await expect(row('Refunded')).toHaveText(naira(20000));
  await expect(row('Total Paid \\(less refunds\\)')).toHaveText(naira(80000));
  await expect(row('Balance Remaining')).toHaveText(naira(20000));
  // The Vehicle Service, now settled: ₦70,000 recorded, ₦20,000 back, nothing left.
  await open(page, `/print/vehicle-service/${S.vsId}/estimate`);
  await expect(row('Total Paid \\(less refunds\\)')).toHaveText(naira(50000));
  await expect(row('Balance Remaining')).toHaveText(naira(0));
});
