import { test, expect } from '@playwright/test';
import { LIFE_MD, PORTAL_CUSTOMER, ORGANISATION_SLUG, who } from './people';
import { as, open } from './helpers';
import { db, freshVehicle, resetCustomerAccount } from './db';
import { WEB, customerSignedIn, websiteUp } from './customer';
import { jcForm, passQc } from './workflows';

/**
 * Fixes found by the independent review of the earlier stages: a refused
 * payment says why beside the payment form (never from words in the address,
 * never lost when the form is gone).
 */
const DESK = who('receptionist');
const FINANCE = who('finance-officer');
const S = { branchId: '', deskId: '' };
let mdWasActive = false;
const FALLBACK = 'The payment was not recorded. Check the amount and try again.';

test.beforeAll(async () => {
  const prisma = db();
  await resetCustomerAccount(PORTAL_CUSTOMER.email, PORTAL_CUSTOMER.password);
  // The MD who does the QC is switched off until a spec needs them: switch on, and put back after.
  mdWasActive = (await prisma.user.findUniqueOrThrow({ where: { email: LIFE_MD.email }, select: { isActive: true } })).isActive;
  await prisma.user.update({ where: { email: LIFE_MD.email }, data: { isActive: true } });
  const desk = await prisma.user.findUniqueOrThrow({ where: { email: DESK.email }, select: { id: true, branchId: true } });
  S.deskId = desk.id;
  S.branchId = desk.branchId ?? (await prisma.branch.findFirstOrThrow({
    where: { businessUnit: { organisation: { slug: ORGANISATION_SLUG } }, type: 'WORKSHOP' },
    orderBy: { createdAt: 'asc' }, select: { id: true },
  })).id;
});

type Kind = 'LABOUR' | 'SUNDRY' | 'EXTERNAL_PART' | 'STORE_PART';
test.afterAll(async () => {
  await db().user.update({ where: { email: LIFE_MD.email }, data: { isActive: mdWasActive } });
});

async function job(tag: string, status: 'IN_PROGRESS' | 'CLOSED' | 'QUALITY_CHECK', kinds: Kind[] = ['LABOUR']): Promise<string> {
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
          lineItems: { create: kinds.map((type, i) => ({ type, description: `${type} line ${i + 1}`, quantity: 1, unitPrice: 25000, amount: 25000, enteredById: S.deskId, position: i + 1 })) }, // (lines made in one go share a creation time: the position keeps the order typed)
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

test('QC: an incomplete check saves before the road test is answered; "Not performed" with a real reason passes and is recorded', async ({ page }) => {
  const id = await job('QCN', 'QUALITY_CHECK');
  await as(page, LIFE_MD);
  await open(page, `/workshop/job-cards/${id}/qc`);
  const form = page.getByTestId('qc-form');
  await form.getByTestId('qc-all-ok-1').click();
  await form.getByTestId('qc-item-q2-tyres').getByRole('button', { name: 'Not OK', exact: true }).click();
  await form.locator('#qc-note-q2-tyres').fill('Front left tyre low');
  await form.getByRole('button', { name: 'Save the QC' }).click();
  await expect(page.getByText(/1 item Not OK: fix and recheck before release/)).toBeVisible();
  const partial = await db().jobCardQualityCheck.findUniqueOrThrow({ where: { jobCardId: id } });
  expect(partial.passedAt).toBeNull();
  expect(partial.submittedAt).not.toBeNull();
  expect((partial.answers as Record<string, { answer: string }>)['q2-tyres']?.answer).toBe('NOT_OK');

  // Fixed, and the road test was not performed, with a real reason: it passes.
  const reason = 'The owner did not authorise a road test';
  await passQc(page, id, { notPerformed: reason });
  const done = await db().jobCardQualityCheck.findUniqueOrThrow({ where: { jobCardId: id } });
  expect(done.passedAt).not.toBeNull();
  const final = done.finalAnswers as Record<string, unknown>;
  expect(final.roadTestPerformed).toBe(false);
  expect(final.roadTestNotPerformedReason).toBe(reason);
  expect(done.roadTestKm).toBeNull();
  await open(page, `/workshop/job-cards/${id}/qc`);
  // Opened again, the form still says it was not performed, and why.
  await expect(page.getByRole('button', { name: 'Not performed', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#qc-road-test-reason')).toHaveValue(reason);
});

test('the customer\'s estimate shows each heading once, in the order Parts & Services, Labour, Sundry', async ({ page, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  // Lines entered in a mixed order.
  const id = await job('HDG', 'IN_PROGRESS', ['LABOUR', 'EXTERNAL_PART', 'SUNDRY', 'LABOUR', 'EXTERNAL_PART']);
  await customerSignedIn(page, PORTAL_CUSTOMER);
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${id}`);
  const estimate = page.getByTestId('customer-estimate');
  await expect(estimate).toBeVisible();
  const lines = estimate.getByTestId('estimate-line');
  await expect(lines).toHaveCount(5);
  const headings = await lines.evaluateAll((els) => els.map((el) => el.querySelector('p.uppercase')?.textContent?.trim() ?? '').filter(Boolean));
  expect(headings).toEqual(['Parts & Services', 'Labour', 'Sundry']);
  const order = await lines.evaluateAll((els) => els.map((el) => el.querySelector('p.font-medium')?.textContent?.trim()));
  expect(order).toEqual(['EXTERNAL_PART line 2', 'EXTERNAL_PART line 5', 'LABOUR line 1', 'LABOUR line 4', 'SUNDRY line 3']);
});
