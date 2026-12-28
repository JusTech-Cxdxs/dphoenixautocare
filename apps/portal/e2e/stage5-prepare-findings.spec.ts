import { test, expect, type Browser, type Page } from '@playwright/test';
import { PORTAL_CUSTOMER, SOLO_DESK, SOLO_OWNER, ORGANISATION_SLUG } from './people';
import { as, open, waitOutcome, urlError } from './helpers';
import { db, freshVehicle, resetCustomerAccount } from './db';
import { WEB, customerSignedIn, websiteUp } from './customer';
import { recordPayment } from './workflows';

/**
 * Stage 5, "Prepare the invoice": the tester's findings a to d, and a payment while the estimate waits (M5).
 *  a. A save from an older page is refused: nothing saved, what was typed stays, what changed is listed.
 *  b. "Issue the invoice" issues exactly what is on the screen (unsaved changes too), in one step.
 *  c. The original is what the customer was sent: kept before who pays first changes.
 *  d. Until the invoice is issued, the Client Portal shows only what the customer was sent.
 *  M5. A payment while the estimate waits reads "Started on a payment", never "the customer approved".
 */

test.describe.configure({ mode: 'serial' });

const S = { branchId: '', deskId: '', ownerId: '', depositWas: true };
const people = [SOLO_DESK.email, SOLO_OWNER.email];

test.beforeAll(async () => {
  const prisma = db();
  await prisma.user.updateMany({ where: { email: { in: people } }, data: { isActive: true } });
  await resetCustomerAccount(PORTAL_CUSTOMER.email, PORTAL_CUSTOMER.password);
  const desk = await prisma.user.findUniqueOrThrow({ where: { email: SOLO_DESK.email }, select: { id: true, branchId: true } });
  S.deskId = desk.id;
  S.ownerId = (await prisma.user.findUniqueOrThrow({ where: { email: SOLO_OWNER.email }, select: { id: true } })).id;
  S.branchId = desk.branchId ?? (await prisma.branch.findFirstOrThrow({ where: { businessUnit: { organisation: { slug: ORGANISATION_SLUG } }, type: 'WORKSHOP' }, orderBy: { createdAt: 'asc' }, select: { id: true } })).id;
  const org = await prisma.organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { depositRequired: true } });
  S.depositWas = org.depositRequired;
  await prisma.organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { depositRequired: false } });
});
test.afterAll(async () => {
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { depositRequired: S.depositWas } });
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: false } });
});

type Job = { id: string; url: string; estimateId: string };
const LINES = [{ description: 'Brake pads, front', amount: 12000 }, { description: 'Fitting labour', amount: 5500 }];

/**
 * A job that went ahead on the MD's instruction and is ready for collection: its invoice is prepared, not issued.
 * `waiting`: instead, a job whose estimate waits for the customer (M5).
 */
async function preparedJob(tag: string, o: { waiting?: boolean; customerEmail?: string } = {}): Promise<Job> {
  const prisma = db();
  const customer = await prisma.customer.findUniqueOrThrow({ where: { email: o.customerEmail ?? PORTAL_CUSTOMER.email }, select: { id: true } });
  const vehicle = await freshVehicle(tag, { customerEmail: o.customerEmail ?? PORTAL_CUSTOMER.email });
  const stamp = Date.now().toString(36).toUpperCase();
  const jc = await prisma.jobCard.create({
    data: {
      branchId: S.branchId, customerId: customer.id, vehicleId: vehicle.id, createdById: S.deskId, jobNumber: `JC-E2E-PF-${tag}-${stamp}`, mileageAtCheckIn: 64000,
      ...(o.waiting
        ? { status: 'AWAITING_CUSTOMER_APPROVAL' as const }
        : { status: 'READY_FOR_COLLECTION' as const, workStartedAt: new Date(), completedAt: new Date(), continuedWithoutCustomerAt: new Date(), continuedWithoutCustomerHow: 'MD_INSTRUCTION', continuedWithoutCustomerById: S.ownerId }),
      complaints: { create: [{ sequenceNumber: 1, description: 'Brakes squeal' }] },
      estimate: {
        create: {
          createdById: S.deskId, status: 'MANAGER_APPROVED', managerApprovedAt: new Date(), managerApprovedById: S.ownerId, vatRate: 0, customerNotifiedAt: new Date(),
          lineItems: { create: LINES.map((l, i) => ({ type: 'LABOUR' as const, description: l.description, quantity: 1, unitPrice: l.amount, amount: l.amount, position: i, enteredById: S.deskId })) },
        },
      },
    },
    select: { id: true, estimate: { select: { id: true } } },
  });
  if (!o.waiting) {
    await prisma.jobCardQualityCheck.create({ data: { jobCardId: jc.id, checkedByName: SOLO_OWNER.name, submittedAt: new Date(), passedAt: new Date(), mileageOut: 64010 } });
  }
  return { id: jc.id, url: `/workshop/job-cards/${jc.id}`, estimateId: jc.estimate!.id };
}

async function colleague(browser: Browser, person = SOLO_OWNER): Promise<Page> {
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const p = await ctx.newPage();
  await as(p, person);
  return p;
}

const lineOf = (estimateId: string, description: string) => db().estimateLineItem.findFirstOrThrow({ where: { estimateId, description }, select: { unitPrice: true } }).then((l) => Number(l.unitPrice));
const invoiceOf = (id: string) => db().invoice.findUnique({ where: { jobCardId: id }, select: { total: true } });

test('a and b: a save from an older page is refused with what changed; Issue issues exactly what is on the screen', async ({ page, browser }) => {
  const job = await preparedJob('AB');
  await as(page, SOLO_DESK);
  await open(page, `${job.url}/invoice`);
  const editor = page.getByTestId('estimate-editor');
  await expect(editor.getByLabel('Line 2 unit price')).toHaveValue(/5,?500/);

  // The MD changes the price on another screen and saves.
  const md = await colleague(browser);
  await open(md, `${job.url}/invoice`);
  const mdEditor = md.getByTestId('estimate-editor');
  await mdEditor.getByLabel('Line 1 unit price').fill('10000');
  await mdEditor.getByRole('button', { name: 'Save the lines' }).click();
  await expect(mdEditor.getByRole('button', { name: 'Saved', exact: true })).toBeVisible({ timeout: 30_000 });
  expect(await lineOf(job.estimateId, 'Brake pads, front')).toBe(10000);
  await md.context().close();

  // The Front Desk's older page: refused, nothing saved, what they typed stays, what changed is listed.
  await editor.getByLabel('Line 2 unit price').fill('6000');
  await editor.getByRole('button', { name: 'Save the lines' }).click();
  await expect(page.getByTestId('editor-error')).toContainText('Someone else changed this invoice after you opened it', { timeout: 30_000 });
  await expect(page.getByTestId('editor-changes')).toContainText('Brake pads, front');
  await expect(page.getByTestId('editor-changes')).toContainText('₦10,000.00');
  await expect(editor.getByLabel('Line 2 unit price')).toHaveValue(/6,?000/);
  expect(await lineOf(job.estimateId, 'Brake pads, front'), 'the MD’s figure is not overwritten').toBe(10000);
  expect(await lineOf(job.estimateId, 'Fitting labour')).toBe(5500);
  // Now they have seen it: they take the MD's figure and save their own change.
  await editor.getByLabel('Line 1 unit price').fill('10000');
  await editor.getByRole('button', { name: 'Save the lines' }).click();
  await expect(editor.getByRole('button', { name: 'Saved', exact: true })).toBeVisible({ timeout: 30_000 });
  expect(await lineOf(job.estimateId, 'Fitting labour')).toBe(6000);
  expect(await lineOf(job.estimateId, 'Brake pads, front')).toBe(10000);

  // b: typed but not saved, then Issue: exactly what is on the screen is saved and issued, at the screen's total.
  await editor.getByLabel('Line 2 unit price').fill('9999');
  await expect(page.getByTestId('prepare-issue-total')).toHaveText('₦19,999.00');
  await page.getByTestId('prepare-issue').getByRole('button', { name: 'Issue the invoice' }).click();
  await waitOutcome(page, /status=invoice-issued/);
  expect(Number((await invoiceOf(job.id))?.total)).toBe(19999);
  expect(await lineOf(job.estimateId, 'Fitting labour'), 'saved with it').toBe(9999);
  // The original kept is what the customer was sent.
  const snap = await db().estimateSnapshot.findFirstOrThrow({ where: { estimateId: job.estimateId, kind: 'ORIGINAL' }, select: { total: true } });
  expect(Number(snap.total)).toBe(17500);
});

test('a: Issue from an older page is refused too, nothing issued; the job page’s one tap carries its version', async ({ page }) => {
  const job = await preparedJob('AI');
  await as(page, SOLO_OWNER);
  await open(page, `${job.url}/invoice`);
  await db().estimateLineItem.updateMany({ where: { estimateId: job.estimateId, description: 'Brake pads, front' }, data: { unitPrice: 11000, amount: 11000 } });
  await page.getByTestId('prepare-issue').getByRole('button', { name: 'Issue the invoice' }).click();
  await expect(page.getByTestId('editor-error')).toContainText('nothing was saved or issued', { timeout: 30_000 });
  expect(await invoiceOf(job.id)).toBeNull();

  // The job page's "Use the estimate as it is": refused once the estimate changed after the page opened.
  const asIs = await preparedJob('AS');
  await open(page, asIs.url);
  await db().estimateLineItem.updateMany({ where: { estimateId: asIs.estimateId, description: 'Fitting labour' }, data: { unitPrice: 6500, amount: 6500 } });
  await page.getByTestId('prepare-invoice-panel').getByRole('button', { name: /Use the estimate as it is/ }).click();
  await page.waitForURL(/error=/);
  expect(urlError(page)).toContain('Someone else changed this invoice after you opened it');
  expect(await invoiceOf(asIs.id)).toBeNull();
});

test('c and d: who pays changed first keeps the original; the Client Portal shows only what the customer was sent until the invoice', async ({ page, browser, request }) => {
  const job = await preparedJob('CD');
  await as(page, SOLO_OWNER);
  // Who pays changes on the job page before anything at Prepare: the original (17,500) is kept first.
  await open(page, job.url);
  const details = page.locator('details#who-pays');
  if (await details.count()) await details.locator('summary').click();
  const row = page.locator('li').filter({ hasText: 'Fitting labour' }).filter({ has: page.getByLabel('Who pays') }).filter({ hasNot: page.locator('li') });
  await row.getByLabel('Who pays').selectOption({ label: 'Goodwill' });
  await row.getByLabel('Reason').fill('Loyal customer');
  await row.getByRole('button', { name: 'Save' }).click();
  await page.waitForURL(/(status=bill_to_set|error=)/, { timeout: 45_000 });
  expect(urlError(page)).toBeNull();
  const snap = await db().estimateSnapshot.findFirstOrThrow({ where: { estimateId: job.estimateId, kind: 'ORIGINAL' }, select: { total: true } });
  expect(Number(snap.total), 'what the customer was sent').toBe(17500);
  expect(await db().auditLog.count({ where: { entityId: job.id, action: 'estimate.original_kept' } })).toBe(1);
  // Prepare: the goodwill line shows it is not in the total.
  await open(page, `${job.url}/invoice`);
  await expect(page.getByTestId('line-not-charged')).toContainText('not in the customer’s total');
  await expect(page.getByTestId('prepare-issue-total')).toHaveText('₦12,000.00');
  const editor = page.getByTestId('estimate-editor');
  await editor.getByLabel('Line 1 unit price').fill('50000');
  await editor.getByRole('button', { name: 'Save the lines' }).click();
  await expect(editor.getByRole('button', { name: 'Saved', exact: true })).toBeVisible({ timeout: 30_000 });

  // d: the customer sees only what they were sent, until the invoice.
  if (await websiteUp(request)) {
    const ctx = await browser.newContext();
    const c = await ctx.newPage();
    await customerSignedIn(c, PORTAL_CUSTOMER);
    await c.goto(`${WEB}/customer-portal/dashboard/services/jc/${job.id}`);
    await expect(c.getByText('₦17,500.00').locator('visible=true').first()).toBeVisible();
    await expect(c.getByText('₦50,000.00')).toHaveCount(0);
    // Issued: the invoice speaks.
    await page.getByTestId('prepare-issue').getByRole('button', { name: 'Issue the invoice' }).click();
    await waitOutcome(page, /status=invoice-issued/);
    await c.reload();
    await expect(c.getByText('₦50,000.00').locator('visible=true').first()).toBeVisible();
    await ctx.close();
  }
  // The shared estimate PDF (emails, shared links) carries the original too, before the invoice: checked in the unit tests.
});

test('M5: a payment while the estimate waits reads "Started on a payment", never the customer’s approval', async ({ page }) => {
  const job = await preparedJob('M5', { waiting: true });
  await as(page, SOLO_DESK);
  await open(page, job.url);
  await recordPayment(page, 100);
  const j = await db().jobCard.findUniqueOrThrow({ where: { id: job.id }, select: { status: true, estimate: { select: { customerApprovedVia: true } } } });
  expect(j.estimate?.customerApprovedVia).toBe('DEPOSIT');
  await open(page, job.url);
  await expect(page.getByTestId('started-on-payment')).toContainText('Started on a payment: ₦100.00 received, recorded by');
  await expect(page.getByText('Approved by the customer')).toHaveCount(0);
  expect(await db().auditLog.count({ where: { entityId: job.id, action: 'estimate.started_on_payment' } })).toBe(1);
  expect(await db().auditLog.count({ where: { entityId: job.id, action: 'estimate.customer_approved' } })).toBe(0);
});
