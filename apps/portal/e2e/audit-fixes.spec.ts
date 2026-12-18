import { test, expect } from '@playwright/test';
import { PORTAL_CUSTOMER, ORGANISATION_SLUG, who } from './people';
import { as, open } from './helpers';
import { db, freshVehicle } from './db';
import { jcForm } from './workflows';

/**
 * Fixes found by the independent review of the earlier stages: a refused
 * payment says why beside the payment form (never from words in the address,
 * never lost when the form is gone).
 */
const DESK = who('receptionist');
const FINANCE = who('finance-officer');
const S = { branchId: '', deskId: '' };
const FALLBACK = 'The payment was not recorded. Check the amount and try again.';

test.beforeAll(async () => {
  const prisma = db();
  const desk = await prisma.user.findUniqueOrThrow({ where: { email: DESK.email }, select: { id: true, branchId: true } });
  S.deskId = desk.id;
  S.branchId = desk.branchId ?? (await prisma.branch.findFirstOrThrow({
    where: { businessUnit: { organisation: { slug: ORGANISATION_SLUG } }, type: 'WORKSHOP' },
    orderBy: { createdAt: 'asc' }, select: { id: true },
  })).id;
});

async function job(tag: string, status: 'IN_PROGRESS' | 'CLOSED'): Promise<string> {
  const prisma = db();
  const customer = await prisma.customer.findUniqueOrThrow({ where: { email: PORTAL_CUSTOMER.email }, select: { id: true } });
  const vehicle = await freshVehicle(tag, { customerEmail: PORTAL_CUSTOMER.email });
  const jc = await prisma.jobCard.create({
    data: {
      jobNumber: `JC-E2E-${tag}-${Date.now().toString(36).toUpperCase()}`, branchId: S.branchId, customerId: customer.id, vehicleId: vehicle.id,
      createdById: S.deskId, status, workStartedAt: new Date(),
      complaints: { create: [{ sequenceNumber: 1, description: 'Brake service' }] },
      estimate: {
        create: {
          createdById: S.deskId, status: 'MANAGER_APPROVED', managerApprovedAt: new Date(), managerApprovedById: S.deskId, customerNotifiedAt: new Date(), customerApprovedAt: new Date(), customerApprovedVia: 'PORTAL',
          lineItems: { create: [{ type: 'LABOUR', description: 'Brake service', quantity: 1, unitPrice: 25000, amount: 25000, enteredById: S.deskId }] },
        },
      },
    },
    select: { id: true },
  });
  return jc.id;
}

test('a refused payment shows why beside the payment form, in view where the page lands; the address carries no words', async ({ page }) => {
  const id = await job('PEA', 'IN_PROGRESS');
  await as(page, FINANCE);
  await open(page, `/workshop/job-cards/${id}`);
  const form = jcForm(page, 'Record payment');
  await form.locator('select').first().selectOption('OTHER');
  await form.getByPlaceholder('Enter amount').fill('9999999');
  await form.getByRole('button', { name: 'Record payment' }).click();
  await page.waitForURL((u) => u.searchParams.has('paymentError'), { timeout: 45_000 });
  expect(new URL(page.url()).searchParams.get('paymentError')).toBe('1');
  expect(page.url()).not.toMatch(/exceeds/i);
  const banner = page.locator('#payment-error');
  await expect(banner).toContainText('This amount exceeds the remaining balance');
  // Beside the form, and in view without scrolling.
  await expect(page.locator('#payments').locator('#payment-error')).toHaveCount(1);
  await expect(banner).toBeInViewport();
  expect(await db().payment.count({ where: { jobCardId: id } })).toBe(0);

  // Words typed into the address are never shown.
  await open(page, `/workshop/job-cards/${id}?paymentError=Your%20account%20is%20locked`);
  await expect(page.getByText('Your account is locked')).toHaveCount(0);
});

test('when the payment form is not on the page, the refusal still shows at the top, in fixed words', async ({ page }) => {
  const id = await job('PEB', 'CLOSED');
  await as(page, FINANCE);
  await open(page, `/workshop/job-cards/${id}?paymentError=1`);
  await expect(page.locator('#payments')).toHaveCount(0);
  await expect(page.locator('#payment-error')).toHaveCount(0);
  const top = page.getByTestId('payment-error-top');
  await expect(top).toBeVisible();
  await expect(top).toContainText(FALLBACK);
  await expect(top).toBeInViewport();
  // Without the flag nothing is shown.
  await open(page, `/workshop/job-cards/${id}`);
  await expect(page.getByTestId('payment-error-top')).toHaveCount(0);
});
