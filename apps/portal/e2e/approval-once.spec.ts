import { test, expect, type Page, type APIRequestContext, type Route } from '@playwright/test';
import { PORTAL_CUSTOMER, ORGANISATION_SLUG, who } from './people';
import { as, open, countMail, latestMail, waitOutcome } from './helpers';
import { db, freshVehicle, resetCustomerAccount } from './db';
import { WEB, customerSignedIn, websiteUp } from './customer';
import { expectStatus } from './workflows';
import { createHash, randomBytes } from 'node:crypto';

/**
 * An estimate is approved once, whatever is pressed: a double tap on a
 * phone, "Approve and pay" pressed twice, two pages answering at the same
 * moment, or the front desk recording a phone approval twice. Each shows
 * the same "approved" result, never an error, and the database holds one
 * approval, one history entry, no payment, one email to the staff and one
 * "Work on your vehicle has started" to the customer.
 *
 * And the answer is never stuck: when the server's answer does not come
 * back (held here with page.route), the form is usable again after its
 * time limit and shows what was really recorded.
 *
 * Fixtures: each test starts from a job already waiting for the customer's
 * answer (written to the throwaway test database; the steps before it are
 * covered by approval-credit and stage4-customer-docs). The answer itself
 * always goes through the browser.
 */
test.describe.configure({ mode: 'serial' });

const DESK = who('receptionist');
const BANK = { bankName: 'E2E Bank', bankAccountName: "D'Phoenix Autocare E2E", bankAccountNumber: '0123456789' };
const S = { branchId: '', deskId: '', setBank: false, depositWas: false };
const PHONE = { width: 390, height: 844 };

test.beforeAll(async () => {
  const prisma = db();
  await resetCustomerAccount(PORTAL_CUSTOMER.email, PORTAL_CUSTOMER.password);
  const desk = await prisma.user.findUniqueOrThrow({ where: { email: DESK.email }, select: { id: true, branchId: true } });
  S.deskId = desk.id;
  S.branchId = desk.branchId ?? (await prisma.branch.findFirstOrThrow({ where: { businessUnit: { organisation: { slug: ORGANISATION_SLUG } }, type: 'WORKSHOP' }, orderBy: { createdAt: 'asc' }, select: { id: true } })).id;
  // No deposit here: the approval starts the work at once (so "work has started" is sent once). Put back after.
  S.depositWas = (await prisma.organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { depositRequired: true } })).depositRequired;
  if (S.depositWas) await prisma.organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { depositRequired: false } });
  // "Approve and pay" shows the branch's account: set one only if there is none (and put it back after).
  const b = await prisma.branch.findUniqueOrThrow({ where: { id: S.branchId }, select: { bankAccountNumber: true } });
  if (!b.bankAccountNumber) { await prisma.branch.update({ where: { id: S.branchId }, data: BANK }); S.setBank = true; }
});
test.afterAll(async () => {
  if (S.depositWas) await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { depositRequired: true } });
  if (S.setBank) await db().branch.update({ where: { id: S.branchId }, data: { bankName: null, bankAccountName: null, bankAccountNumber: null } });
});

/** A job waiting for the customer's answer: one priced labour line, the estimate sent to them. */
async function jobAwaitingAnswer(tag: string): Promise<{ id: string; number: string }> {
  const prisma = db();
  const customer = await prisma.customer.findUniqueOrThrow({ where: { email: PORTAL_CUSTOMER.email }, select: { id: true } });
  const vehicle = await freshVehicle(tag, { customerEmail: PORTAL_CUSTOMER.email });
  const number = `JC-E2E-${tag}-${Date.now().toString(36).toUpperCase()}`;
  const jc = await prisma.jobCard.create({
    data: {
      jobNumber: number, branchId: S.branchId, customerId: customer.id, vehicleId: vehicle.id, createdById: S.deskId,
      status: 'AWAITING_CUSTOMER_APPROVAL', complaints: { create: [{ sequenceNumber: 1, description: 'Brakes squeal' }] },
      estimate: {
        create: {
          createdById: S.deskId, status: 'MANAGER_APPROVED', managerApprovedAt: new Date(), managerApprovedById: S.deskId, customerNotifiedAt: new Date(),
          lineItems: { create: [{ type: 'LABOUR', description: 'Brake service', quantity: 1, unitPrice: 25000, amount: 25000, enteredById: S.deskId }] },
        },
      },
    },
    select: { id: true },
  });
  return { id: jc.id, number };
}

/** One approval, one history entry, the work started once, no payment, one email each way. */
async function expectApprovedOnce(request: APIRequestContext, job: { id: string; number: string }, since: number) {
  const prisma = db();
  const est = await prisma.estimate.findUniqueOrThrow({ where: { jobCardId: job.id }, select: { customerApprovedAt: true } });
  expect(est.customerApprovedAt, 'approved').not.toBeNull();
  const audits = (action: string) => prisma.auditLog.count({ where: { entityType: 'JobCard', entityId: job.id, action } });
  expect(await audits('estimate.customer_approved'), 'one approval in the history').toBe(1);
  expect(await audits('estimate.customer_declined')).toBe(0);
  expect(await prisma.auditLog.count({ where: { entityType: 'JobCard', entityId: job.id, action: 'job_card.status_updated', metadata: { path: ['to'], equals: 'IN_PROGRESS' } } }), 'the work started once').toBe(1);
  expect((await prisma.jobCard.findUniqueOrThrow({ where: { id: job.id }, select: { status: true } })).status).toBe('IN_PROGRESS');
  expect(await prisma.payment.count({ where: { jobCardId: job.id } }), 'no payment').toBe(0);
  const started = new RegExp(`^Work on your vehicle has started: job card ${job.number}$`);
  await latestMail(request, PORTAL_CUSTOMER.email, started, { since, ms: 30_000 });
  // Anything sent twice would have arrived by now.
  await new Promise((r) => setTimeout(r, 4000));
  expect(await countMail(request, PORTAL_CUSTOMER.email, started), 'one "work has started" email').toBe(1);
  return audits;
}

async function staffEmails(request: APIRequestContext, job: { number: string }, since: number): Promise<number> {
  const subject = new RegExp(`^Customer approved .*: Job Card ${job.number}$`);
  await latestMail(request, DESK.email, subject, { since, ms: 30_000 });
  return countMail(request, DESK.email, subject);
}

async function openJobAsCustomer(page: Page, id: string) {
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${id}`);
  await expect(page.getByTestId('estimate-answer')).toBeVisible();
}

test('a double tap on "Approve" on a phone: one approval, the answer on screen at once and after the page refreshes', async ({ page, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  const job = await jobAwaitingAnswer('DBA');
  const since = Date.now();
  await page.setViewportSize(PHONE);
  await customerSignedIn(page, PORTAL_CUSTOMER);
  await openJobAsCustomer(page, job.id);
  await page.getByRole('button', { name: 'Approve the estimate' }).dblclick();
  const done = page.getByTestId('estimate-answer-done');
  await expect(done).toBeVisible({ timeout: 15_000 });
  await expect(done).toContainText('your estimate is approved and our team can start work');
  // One clear message: the page's own words give way to the form's answer.
  await expect(page.getByText(/estimate is approved|you approved the estimate/i)).toHaveCount(1);
  await expect(page.getByText(/couldn’t send your answer|taking longer than usual/i)).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('estimate-just-approved')).toBeVisible();
  await expectApprovedOnce(request, job, since);
  expect(await staffEmails(request, job, since), 'one email to the staff').toBe(1);
});

test('"Approve and pay" pressed twice on a phone: one approval, one message, the amount and account, and no payment', async ({ page, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  const job = await jobAwaitingAnswer('DBP');
  const since = Date.now();
  await page.setViewportSize(PHONE);
  await customerSignedIn(page, PORTAL_CUSTOMER);
  await openJobAsCustomer(page, job.id);
  await page.getByTestId('estimate-approve-pay').dblclick();
  await expect(page.getByTestId('estimate-answer-done')).toBeVisible({ timeout: 15_000 });
  const pay = page.getByTestId('estimate-pay-details');
  await expect(pay).toBeVisible();
  await expect(pay).toContainText(BANK.bankAccountNumber.slice(0, 4));
  await expect(page.getByText(/estimate is approved/i)).toHaveCount(1);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over, 'fits a phone').toBeLessThanOrEqual(1);
  await expectApprovedOnce(request, job, since);
  expect(await staffEmails(request, job, since)).toBe(1);
});

test('a customer double-taps "Decline" on a phone: the same thanks, no error, one decline in the database', async ({ page, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  const job = await jobAwaitingAnswer('DBD');
  await page.setViewportSize(PHONE);
  await customerSignedIn(page, PORTAL_CUSTOMER);
  await openJobAsCustomer(page, job.id);
  await page.getByRole('button', { name: 'Decline', exact: true }).click();
  const decline = page.getByRole('button', { name: 'Decline the estimate' });
  await expect(decline).toBeVisible();
  await decline.dblclick();
  const done = page.getByTestId('estimate-answer-done');
  await expect(done).toBeVisible({ timeout: 15_000 });
  await expect(done).toContainText('Thank you for letting us know. We have told the team');
  // Next.js keeps an empty, visually-hidden route announcer with role=alert; reject only real error messages.
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);
  const estimate = await db().estimate.findUniqueOrThrow({ where: { jobCardId: job.id }, select: { customerDeclinedAt: true, customerApprovedAt: true } });
  expect(estimate.customerDeclinedAt).not.toBeNull();
  expect(estimate.customerApprovedAt).toBeNull();
  expect(await db().auditLog.count({ where: { entityType: 'JobCard', entityId: job.id, action: 'estimate.customer_declined' } })).toBe(1);
});

test('two pages answer at the same moment: both see "approved", the job is approved once', async ({ browser, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  const job = await jobAwaitingAnswer('DB2');
  const since = Date.now();
  const ctx = await browser.newContext({ viewport: PHONE });
  try {
    const a = await ctx.newPage();
    await customerSignedIn(a, PORTAL_CUSTOMER);
    const b = await ctx.newPage();
    await openJobAsCustomer(a, job.id);
    await openJobAsCustomer(b, job.id);
    await Promise.all([
      a.getByRole('button', { name: 'Approve the estimate' }).click(),
      b.getByRole('button', { name: 'Approve the estimate' }).click(),
    ]);
    for (const p of [a, b]) {
      await expect(p.getByTestId('estimate-answer-done')).toBeVisible({ timeout: 15_000 });
      await expect(p.getByTestId('estimate-answer-done')).toContainText('your estimate is approved');
    }
    await expectApprovedOnce(request, job, since);
    expect(await staffEmails(request, job, since)).toBe(1);
  } finally {
    await ctx.close();
  }
});

test('no answer from the server: after its time limit the form is usable again and shows what was really recorded', async ({ page, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  test.setTimeout(240_000);
  const job = await jobAwaitingAnswer('DBT');
  const since = Date.now();
  await page.setViewportSize(PHONE);
  await customerSignedIn(page, PORTAL_CUSTOMER);
  await openJobAsCustomer(page, job.id);
  const approve = page.getByRole('button', { name: 'Approve the estimate' });
  const isAnswer = (r: { method: () => string; headers: () => Record<string, string> }) => r.method() === 'POST' && Boolean(r.headers()['next-action']);

  await test.step('the press never reaches the server: usable again, and it says so', async () => {
    // Held, then aborted: a request merely left paused is let through to the server when the
    // route is removed (the browser stops intercepting), and would approve behind the next step.
    const held: Route[] = [];
    await page.route(`${WEB}/customer-portal/**`, (route) => { if (isAnswer(route.request())) held.push(route); else return route.fallback(); });
    await approve.click();
    await expect(approve).toBeDisabled();
    await expect(page.getByText('This is taking longer than usual. Please refresh the page to check whether it went through.')).toBeVisible({ timeout: 35_000 });
    await expect(approve).toBeEnabled();
    expect(held.length).toBeGreaterThan(0);
    for (const r of held.splice(0)) await r.abort().catch(() => undefined);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    expect((await db().estimate.findUniqueOrThrow({ where: { jobCardId: job.id }, select: { customerApprovedAt: true } })).customerApprovedAt).toBeNull();
  });

  await test.step('the press is recorded but its answer never comes back: the real result is shown', async () => {
    await page.route(`${WEB}/customer-portal/**`, async (route) => {
      if (!isAnswer(route.request())) return route.fallback();
      await route.fetch(); // reaches the server, which records it; the answer is held back
    });
    await approve.click();
    const done = page.getByTestId('estimate-answer-done');
    await expect(done).toBeVisible({ timeout: 35_000 });
    await expect(done).toContainText('your estimate is approved');
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
  await expectApprovedOnce(request, job, since);
});

test('the front desk records a phone approval twice: the same result, recorded once', async ({ page, request }) => {
  const job = await jobAwaitingAnswer('DBS');
  const since = Date.now();
  await page.setViewportSize(PHONE);
  await as(page, DESK);
  await open(page, `/workshop/job-cards/${job.id}`);
  await page.getByText('Customer approved by phone or WhatsApp').click();
  await page.locator('input[name="spokeWith"]').fill('The customer, on the phone');
  await page.getByRole('button', { name: 'Record the approval' }).dblclick();
  await waitOutcome(page, /status=customer_approved_started/);
  await expectStatus(page, 'In Progress');
  await expect(page.getByTestId('customer-approval')).toContainText('by phone');
  const audits = await expectApprovedOnce(request, job, since);
  expect(await audits('estimate.customer_approved')).toBe(1);
});

test('a fresh link sent after a decline takes the customer\'s new decline: its note is kept, the staff are told, the other links stop', async ({ page, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  const prisma = db();
  const job = await jobAwaitingAnswer('DBL');
  const since = Date.now();
  const estimate = await prisma.estimate.findUniqueOrThrow({ where: { jobCardId: job.id }, select: { id: true } });
  // The customer declined once (no note); the estimate was not changed, and the staff sent a fresh link, plus a second one that is still unused.
  await prisma.estimate.update({ where: { id: estimate.id }, data: { customerDeclinedAt: new Date(Date.now() - 3_600_000), customerDeclineNote: null } });
  const token = randomBytes(32).toString('base64url');
  const other = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + 86_400_000);
  const hash = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');
  await prisma.estimateApprovalLink.create({ data: { estimateId: estimate.id, tokenHash: hash(token), expiresAt, createdById: S.deskId } });
  await prisma.estimateApprovalLink.create({ data: { estimateId: estimate.id, tokenHash: hash(other), expiresAt, createdById: S.deskId } });

  await page.setViewportSize(PHONE);
  await page.goto(`${WEB}/estimate/approve/${token}`);
  await page.getByRole('button', { name: 'Decline', exact: true }).click();
  await page.locator('textarea[name="note"]').fill('Too dear, I will go elsewhere');
  await page.getByRole('button', { name: 'Decline the estimate' }).click();
  await expect(page.getByTestId('estimate-answer-done')).toContainText('Thank you for letting us know', { timeout: 15_000 });

  const after = await prisma.estimate.findUniqueOrThrow({ where: { id: estimate.id }, select: { customerDeclineNote: true, customerDeclinedAt: true } });
  expect(after.customerDeclineNote, 'the new note is kept').toBe('Too dear, I will go elsewhere');
  expect(Date.now() - after.customerDeclinedAt!.getTime(), 'the decline is dated now').toBeLessThan(120_000);
  expect(await prisma.auditLog.count({ where: { entityType: 'JobCard', entityId: job.id, action: 'estimate.customer_declined' } })).toBe(1);
  expect((await prisma.estimateApprovalLink.findUniqueOrThrow({ where: { tokenHash: hash(other) }, select: { revokedAt: true } })).revokedAt, 'the other link stops').not.toBeNull();
  await latestMail(request, DESK.email, new RegExp(`^Customer declined .*: Job Card ${job.number}$`), { since, ms: 30_000 });
});
