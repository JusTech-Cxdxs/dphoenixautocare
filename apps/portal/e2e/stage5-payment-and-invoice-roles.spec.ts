import { test, expect, type Browser, type Page, type Request } from '@playwright/test';
import { CUSTOMER, SOLO_DESK, SOLO_OWNER, ORGANISATION_SLUG, who } from './people';
import { as, open, waitOutcome } from './helpers';
import { db, freshVehicle } from './db';
import { jcForm, recordPayment } from './workflows';

/**
 * Stage 5, the owner's decisions of 28 December.
 *  1. A payment while the estimate waits: the deposit in full starts the job by itself ("Started on a payment"),
 *     counted across payments, once; anything else is recorded only, and the job keeps waiting.
 *  2. Preparing and issuing invoices: the MD switches it for each role; a role switched off is refused on screen and
 *     by a forged request; a release by the MD never waits for anyone else.
 */

test.describe.configure({ mode: 'serial' });

const REFUSED = "You don't have access to this page";
const FINANCE = who('finance-officer');
const S = { branchId: '', deskId: '', ownerId: '', deposit: { required: true, percent: 70 }, invoiceRoles: [] as string[] };
const people = [SOLO_DESK.email, SOLO_OWNER.email];
const DEFAULT_INVOICE_ROLES = ['finance-officer', 'front-desk-admin', 'workshop-manager'];

test.beforeAll(async () => {
  const prisma = db();
  await prisma.user.updateMany({ where: { email: { in: people } }, data: { isActive: true } });
  const desk = await prisma.user.findUniqueOrThrow({ where: { email: SOLO_DESK.email }, select: { id: true, branchId: true } });
  S.deskId = desk.id;
  S.ownerId = (await prisma.user.findUniqueOrThrow({ where: { email: SOLO_OWNER.email }, select: { id: true } })).id;
  S.branchId = desk.branchId ?? (await prisma.branch.findFirstOrThrow({ where: { businessUnit: { organisation: { slug: ORGANISATION_SLUG } }, type: 'WORKSHOP' }, orderBy: { createdAt: 'asc' }, select: { id: true } })).id;
  const org = await prisma.organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { depositRequired: true, depositPercent: true, invoiceRoles: true } });
  S.deposit = { required: org.depositRequired, percent: org.depositPercent };
  S.invoiceRoles = org.invoiceRoles;
  await prisma.organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { depositRequired: true, depositPercent: 70, invoiceRoles: DEFAULT_INVOICE_ROLES } });
});
test.afterAll(async () => {
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { depositRequired: S.deposit.required, depositPercent: S.deposit.percent, invoiceRoles: S.invoiceRoles } });
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: false } });
});

type Job = { id: string; url: string; estimateId: string };
const LINES = [{ description: 'Brake pads, front', amount: 12000 }, { description: 'Fitting labour', amount: 5500 }];

/**
 * A job waiting for the customer, its estimate sent at ₦17,500 (the 70% deposit ₦12,250), as "Send estimate" leaves
 * it (the figures sent kept in the history). `ready`: instead, gone ahead on the MD's instruction, ready to invoice.
 */
async function job(tag: string, o: { ready?: boolean; sentDeposit?: number } = {}): Promise<Job> {
  const prisma = db();
  const customer = await prisma.customer.findUniqueOrThrow({ where: { email: CUSTOMER.email }, select: { id: true } });
  const vehicle = await freshVehicle(tag, { customerEmail: CUSTOMER.email });
  const stamp = Date.now().toString(36).toUpperCase();
  const jc = await prisma.jobCard.create({
    data: {
      branchId: S.branchId, customerId: customer.id, vehicleId: vehicle.id, createdById: S.deskId, jobNumber: `JC-E2E-PI-${tag}-${stamp}`, mileageAtCheckIn: 64000,
      ...(o.ready
        ? { status: 'READY_FOR_COLLECTION' as const, workStartedAt: new Date(), completedAt: new Date(), continuedWithoutCustomerAt: new Date(), continuedWithoutCustomerHow: 'MD_INSTRUCTION', continuedWithoutCustomerById: S.ownerId }
        : { status: 'AWAITING_CUSTOMER_APPROVAL' as const }),
      complaints: { create: [{ sequenceNumber: 1, description: 'Brakes squeal' }] },
      estimate: {
        create: {
          createdById: S.deskId, status: 'MANAGER_APPROVED', managerApprovedAt: new Date(), managerApprovedById: S.ownerId, vatRate: 0, customerNotifiedAt: new Date(), customerNotifiedById: S.deskId,
          lineItems: { create: LINES.map((l, i) => ({ type: 'LABOUR' as const, description: l.description, quantity: 1, unitPrice: l.amount, amount: l.amount, position: i, enteredById: S.deskId })) },
        },
      },
    },
    select: { id: true, estimate: { select: { id: true } } },
  });
  await prisma.auditLog.create({ data: { userId: S.deskId, action: 'estimate.customer_notified', entityType: 'JobCard', entityId: jc.id, metadata: { total: 17500, deposit: o.sentDeposit ?? 12250 } } });
  if (o.ready) await prisma.jobCardQualityCheck.create({ data: { jobCardId: jc.id, checkedByName: SOLO_OWNER.name, submittedAt: new Date(), passedAt: new Date(), mileageOut: 64010 } });
  return { id: jc.id, url: `/workshop/job-cards/${jc.id}`, estimateId: jc.estimate!.id };
}

const stateOf = (id: string) => db().jobCard.findUniqueOrThrow({ where: { id }, select: { status: true, estimate: { select: { customerApprovedAt: true, customerApprovedVia: true, customerApprovedTotal: true } } } });
const historyCount = (id: string, action: string) => db().auditLog.count({ where: { entityId: id, action } });

async function signedIn(browser: Browser, person: Parameters<typeof as>[1]): Promise<Page> {
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const p = await ctx.newPage();
  await as(p, person);
  return p;
}

test('a payment below the deposit is recorded only: the job keeps waiting, nothing is approved; the Front Desk is offered the one tap, Accounts is told', async ({ page }) => {
  const j = await job('SHORT');
  await as(page, SOLO_DESK);
  await open(page, j.url);
  await recordPayment(page, 5000);
  await expect(page.getByTestId('payment-still-waiting')).toContainText('Payment recorded. The job is still waiting for the customer: to start it now');
  await expect(page.getByTestId('payment-still-waiting').getByRole('link', { name: 'Continue the job' })).toBeVisible();
  await expect(page.getByTestId('continue-without-customer')).toBeVisible();
  let s = await stateOf(j.id);
  expect(s.status).toBe('AWAITING_CUSTOMER_APPROVAL');
  expect(s.estimate?.customerApprovedAt, 'never stored as approved').toBeNull();
  expect(s.estimate?.customerApprovedTotal, 'no price kept').toBeNull();
  expect(await historyCount(j.id, 'estimate.started_on_payment')).toBe(0);
  await expect(page.getByTestId('started-on-payment')).toHaveCount(0);

  // Accounts: the same, in plain words, and no one-tap choice (not theirs).
  await as(page, FINANCE);
  await open(page, j.url);
  await recordPayment(page, 2000);
  await expect(page.getByTestId('payment-still-waiting')).toContainText('Payment recorded. The job is still waiting for the customer.');
  await expect(page.getByTestId('payment-still-waiting')).not.toContainText('to start it now');
  await expect(page.getByTestId('continue-without-customer')).toHaveCount(0);
  s = await stateOf(j.id);
  expect(s.status).toBe('AWAITING_CUSTOMER_APPROVAL');
  expect(s.estimate?.customerApprovedAt).toBeNull();
});

test('no deposit required: even payment in full is recorded only', async ({ page }) => {
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { depositRequired: false } });
  try {
    // The history is append-only: the job is made as sent with no deposit.
    const j = await job('NODEP', { sentDeposit: 0 });
    await as(page, SOLO_DESK);
    await open(page, j.url);
    await recordPayment(page, 17500);
    await expect(page.getByTestId('payment-still-waiting')).toBeVisible();
    const s = await stateOf(j.id);
    expect(s.status).toBe('AWAITING_CUSTOMER_APPROVAL');
    expect(s.estimate?.customerApprovedAt).toBeNull();
  } finally {
    await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { depositRequired: true } });
  }
});

test('two part payments that reach the deposit, recorded at the same moment, start the job once: "Started on a payment", the price sent kept', async ({ page, browser }) => {
  const j = await job('TWO');
  const desk = await signedIn(browser, SOLO_DESK);
  const finance = await signedIn(browser, FINANCE);
  await Promise.all([open(desk, j.url), open(finance, j.url)]);
  // Each half of the ₦12,250 deposit, pressed together by two people.
  const fill = async (p: Page, amount: number) => {
    const form = jcForm(p, 'Record payment');
    await form.locator('select').first().selectOption('OTHER');
    await form.getByPlaceholder('Enter amount').fill(String(amount));
    return form.getByRole('button', { name: 'Record payment' });
  };
  const [a, b] = await Promise.all([fill(desk, 6125), fill(finance, 6125)]);
  await Promise.all([a.click(), b.click()]);
  await expect.poll(() => db().payment.count({ where: { jobCardId: j.id } }), { timeout: 45_000 }).toBe(2);
  await expect.poll(async () => (await stateOf(j.id)).status, { timeout: 30_000 }).toBe('IN_PROGRESS');
  const s = await stateOf(j.id);
  expect(s.estimate?.customerApprovedVia).toBe('DEPOSIT');
  expect(Number(s.estimate?.customerApprovedTotal), 'the price the customer was sent stays the limit').toBe(17500);
  expect(await historyCount(j.id, 'estimate.started_on_payment'), 'once').toBe(1);
  expect(await historyCount(j.id, 'payment.approved'), 'started once').toBe(1);
  expect(await historyCount(j.id, 'estimate.customer_approved'), 'never the customer’s approval').toBe(0);
  await as(page, SOLO_OWNER);
  await open(page, j.url);
  // Round 5: all that was received towards the deposit (both parts), not only the last one.
  await expect(page.getByTestId('started-on-payment')).toContainText('Started on a payment: ₦12,250.00 received, recorded by');
  // The MD sees "No customer approval" on it (information only): a payment is not the customer's approval.
  await expect(page.getByTestId('no-customer-approval')).toBeVisible();
  await expect(page.getByText('Approved by the customer')).toHaveCount(0);
  // A refund later does not stop a job that started.
  await db().refund.create({ data: { referenceNumber: `RF-E2E-PI-${Date.now()}`, jobCardId: j.id, amount: 6125, method: 'BANK_TRANSFER', paidToName: CUSTOMER.name, reason: 'Paid twice by mistake', recordedById: S.ownerId } });
  await open(page, j.url);
  expect((await stateOf(j.id)).status).toBe('IN_PROGRESS');
  await desk.context().close();
  await finance.context().close();
});

test('the estimate changed since it was sent: the deposit paid in full is recorded only', async ({ page }) => {
  const j = await job('CHG');
  await db().estimateLineItem.updateMany({ where: { estimateId: j.estimateId, description: 'Fitting labour' }, data: { unitPrice: 8000, amount: 8000 } });
  await as(page, SOLO_DESK);
  await open(page, j.url);
  // 70% of the new ₦20,000.
  await recordPayment(page, 14000);
  await expect(page.getByTestId('payment-still-waiting')).toBeVisible();
  const s = await stateOf(j.id);
  expect(s.status).toBe('AWAITING_CUSTOMER_APPROVAL');
  expect(s.estimate?.customerApprovedAt).toBeNull();
});

test('invoices: the MD switches Accounts off; Accounts is refused on screen and by a forged request; the MD still issues and releases', async ({ page, browser }) => {
  const listed = async () => (await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { invoiceRoles: true } })).invoiceRoles;
  // The MD's Roles screen: the switch beside the other one, the roles that issued invoices before, all on.
  await as(page, SOLO_OWNER);
  await open(page, '/roles');
  const list = page.getByTestId('invoice-roles');
  for (const slug of DEFAULT_INVOICE_ROLES) await expect(list.locator(`[data-role="${slug}"]`)).toContainText('On');
  await expect(list.locator('[data-role="technician"]'), 'never a role that works on the vehicle').toHaveCount(0);
  const switchPress = page.waitForRequest((q) => q.method() === 'POST' && Boolean(q.headers()['next-action']), { timeout: 60_000 });
  await list.locator('[data-role="finance-officer"]').getByRole('button', { name: /Switch off/ }).click();
  const capturedSwitch = await switchPress;
  await waitOutcome(page, /status=invoice-off/);
  expect(await listed()).toEqual(['front-desk-admin', 'workshop-manager']);
  expect(await db().auditLog.count({ where: { action: 'role.permission_revoked', userId: S.ownerId, createdAt: { gte: new Date(Date.now() - 120_000) } } })).toBeGreaterThan(0);

  // The MD issues one job's invoice with the one tap; the press is captured so Accounts can send it again for another.
  const first = await job('MD', { ready: true });
  const second = await job('ACC', { ready: true });
  await open(page, first.url);
  const issuePress = page.waitForRequest((q: Request) => q.method() === 'POST' && Boolean(q.headers()['next-action']), { timeout: 60_000 });
  await page.getByTestId('prepare-invoice-panel').getByRole('button', { name: /Use the estimate as it is/ }).click();
  const capturedIssue = await issuePress;
  await waitOutcome(page, /status=invoice-issued/);

  // Accounts, switched off: no Prepare or Issue on the job; a pasted link refused; the forged press refused, nothing issued.
  const acc = await signedIn(browser, FINANCE);
  await open(acc, second.url);
  await expect(acc.getByTestId('prepare-invoice-panel')).toHaveCount(0);
  await expect(acc.getByRole('button', { name: 'Issue invoice' })).toHaveCount(0);
  await open(acc, `${second.url}/invoice`);
  await expect(acc.getByRole('heading', { name: REFUSED })).toBeVisible();
  let body = capturedIssue.postDataBuffer()!.toString('latin1');
  body = body.split(first.id).join(second.id);
  const res = await acc.request.post(second.url, {
    headers: { 'next-action': capturedIssue.headers()['next-action']!, 'content-type': capturedIssue.headers()['content-type']!, accept: 'text/x-component', connection: 'close' },
    data: Buffer.from(body, 'latin1'), maxRedirects: 0, timeout: 60_000,
  });
  expect(res.status()).toBeLessThan(500);
  expect(decodeURIComponent(res.headers()['x-action-redirect'] ?? res.headers()['location'] ?? '')).toMatch(/switched off for your role|access-denied/);
  expect(await db().invoice.count({ where: { jobCardId: second.id } }), 'nothing issued').toBe(0);

  // The Front Desk: the switch is not theirs (not shown, and the MD's press sent again is refused).
  const desk = await signedIn(browser, SOLO_DESK);
  await open(desk, '/roles');
  await expect(desk.getByTestId('invoice-roles')).toHaveCount(0);
  let sw = capturedSwitch.postDataBuffer()!.toString('latin1');
  sw = sw.replace(/(name="(?:_?\d+_)?on"\r?\n\r?\n)[^\r\n]*/, '$1true');
  const forged = await desk.request.post('/roles', {
    headers: { 'next-action': capturedSwitch.headers()['next-action']!, 'content-type': capturedSwitch.headers()['content-type']!, accept: 'text/x-component', connection: 'close' },
    data: Buffer.from(sw, 'latin1'), maxRedirects: 0, timeout: 60_000,
  });
  expect(forged.status()).toBeLessThan(500);
  expect(await listed(), 'nothing changed').toEqual(['front-desk-admin', 'workshop-manager']);

  // Everyone else switched off: the MD's release is never stuck (the MD always issues).
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { invoiceRoles: [] } });
  await open(page, `${second.url}/release`);
  await page.getByRole('button', { name: /^Use the estimate as it is/ }).click();
  await waitOutcome(page, /status=invoice-issued/);
  expect(await db().invoice.count({ where: { jobCardId: second.id } })).toBe(1);
  // The Front Desk, switched off too, no longer sees Prepare the invoice.
  const third = await job('FD', { ready: true });
  await open(desk, third.url);
  await expect(desk.getByTestId('prepare-invoice-panel')).toHaveCount(0);
  await acc.context().close();
  await desk.context().close();
});

test('round 5: switched off, the Front Desk marks a customer-approved job ready: the job is saved, its invoice waits (nothing issued or emailed), on the MD’s list; the MD issues it', async ({ page, browser }) => {
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { invoiceRoles: [] } });
  try {
    const prisma = db();
    const j = await job('WAIT');
    // Approved by the customer by the link, the work done and QC passed.
    await prisma.estimate.update({ where: { id: j.estimateId }, data: { customerApprovedAt: new Date(), customerApprovedVia: 'LINK', customerApprovedTotal: 17500 } });
    await prisma.jobCard.update({ where: { id: j.id }, data: { status: 'QUALITY_CHECK', workStartedAt: new Date() } });
    await prisma.jobCardQualityCheck.create({ data: { jobCardId: j.id, checkedByName: SOLO_OWNER.name, submittedAt: new Date(), passedAt: new Date(), mileageOut: 64010 } });

    const desk = await signedIn(browser, SOLO_DESK);
    await open(desk, j.url);
    await desk.getByTestId('flow-ready').getByRole('button', { name: 'QC passed: ready for collection' }).click();
    await waitOutcome(desk, /status=flow-ready/);
    expect((await stateOf(j.id)).status).toBe('READY_FOR_COLLECTION');
    expect(await prisma.invoice.count({ where: { jobCardId: j.id } }), 'not issued in her name').toBe(0);
    expect(await historyCount(j.id, 'invoice.waiting')).toBe(1);
    // Nothing emailed: the waiting step returns before any send (unit: tests/stage5-tester-r5).
    await expect(desk.getByTestId('invoice-waiting')).toContainText('Invoice waiting.');
    await expect(desk.getByRole('button', { name: 'Issue invoice' })).toHaveCount(0);

    // The MD: on the list, then one press issues it in the MD's name.
    await as(page, SOLO_OWNER);
    await open(page, '/dashboard');
    const number = (await prisma.jobCard.findUniqueOrThrow({ where: { id: j.id }, select: { jobNumber: true } })).jobNumber;
    // Shown in "Needs your attention"; the assistant's collapsed brief lists it too, hidden until opened.
    await expect(page.getByText(`Invoice waiting — ${number}`).filter({ visible: true }).first()).toBeVisible();
    await open(page, j.url);
    await expect(page.getByTestId('invoice-waiting')).toBeVisible();
    await page.getByRole('button', { name: 'Issue invoice' }).click();
    await expect.poll(() => prisma.invoice.count({ where: { jobCardId: j.id } }), { timeout: 30_000 }).toBe(1);
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { jobCardId: j.id }, select: { issuedById: true, issuedAutomatically: true } });
    expect(inv.issuedById).toBe(S.ownerId);
    expect(inv.issuedAutomatically).toBeNull();
    await desk.context().close();
  } finally {
    await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { invoiceRoles: DEFAULT_INVOICE_ROLES } });
  }
});
