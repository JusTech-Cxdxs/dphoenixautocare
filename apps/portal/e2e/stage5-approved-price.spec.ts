import { test, expect, type Page } from '@playwright/test';
import { CUSTOMER, PORTAL_CUSTOMER, SOLO_DESK, SOLO_OWNER, ORGANISATION_SLUG } from './people';
import { as, open, waitOutcome, urlError } from './helpers';
import { db, freshVehicle, resetCustomerAccount } from './db';
import { WEB, customerSignedIn, websiteUp } from './customer';
import { expectStatus, statusPanel } from './workflows';
import { createHash, randomBytes } from 'node:crypto';

/**
 * Stage 5: never charge more than the customer agreed to. One rule
 * (lib/approved-price-core) for the MD's rework decision, a change of who
 * pays for a line, and a rework's invoice:
 *  - a rework approved at ₦0 (by the emailed link, in the client portal),
 *    or never approved (the approval step skipped while undecided), cannot
 *    be charged once its work has started: not by the decision, not by
 *    moving a line to the customer, not by its invoice;
 *  - before the work starts, Charged sets a lower-price approval aside and
 *    the customer is asked again;
 *  - approved at the real price, then Free, then Charged is allowed up to it;
 *  - an ordinary job, once approved, cannot have a line moved to the
 *    customer above the approved price ("Extra work found" asks the
 *    customer), and an approval from before the price was kept is read as
 *    the total at the time, so nothing gets stuck.
 *
 * Fixtures: each job is written to the throwaway test database already
 * waiting for the customer's answer (the steps before it are covered by
 * stage5-money-rules and stage4-customer-docs). Every answer, decision and
 * change goes through the browser.
 */
test.describe.configure({ mode: 'serial' });

const S = { branchId: '', deskId: '', ownerId: '', depositWas: true, setBank: false };
const people = [SOLO_DESK.email, SOLO_OWNER.email];
const BANK = { bankName: 'E2E Bank', bankAccountName: "D'Phoenix Autocare E2E", bankAccountNumber: '0123456789' };
const freeNote = (original: string) => `Rework of job card ${original}: free (our workmanship, the MD's decision)`;
const hash = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');

test.beforeAll(async () => {
  const prisma = db();
  await prisma.user.updateMany({ where: { email: { in: people } }, data: { isActive: true } });
  await resetCustomerAccount(PORTAL_CUSTOMER.email, PORTAL_CUSTOMER.password);
  const desk = await prisma.user.findUniqueOrThrow({ where: { email: SOLO_DESK.email }, select: { id: true, branchId: true } });
  S.deskId = desk.id;
  S.ownerId = (await prisma.user.findUniqueOrThrow({ where: { email: SOLO_OWNER.email }, select: { id: true } })).id;
  S.branchId = desk.branchId ?? (await prisma.branch.findFirstOrThrow({ where: { businessUnit: { organisation: { slug: ORGANISATION_SLUG } }, type: 'WORKSHOP' }, orderBy: { createdAt: 'asc' }, select: { id: true } })).id;
  // No deposit: an approval starts the work at once. Put back after.
  S.depositWas = (await prisma.organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { depositRequired: true } })).depositRequired;
  await prisma.organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { depositRequired: false } });
  const b = await prisma.branch.findUniqueOrThrow({ where: { id: S.branchId }, select: { bankAccountNumber: true } });
  if (!b.bankAccountNumber) { await prisma.branch.update({ where: { id: S.branchId }, data: BANK }); S.setBank = true; }
});
test.afterAll(async () => {
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { depositRequired: S.depositWas } });
  if (S.setBank) await db().branch.update({ where: { id: S.branchId }, data: { bankName: null, bankAccountName: null, bankAccountNumber: null } });
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: false } });
});

type Line = { description: string; amount: number; billTo?: 'CUSTOMER' | 'GOODWILL' | 'INTERNAL'; note?: string | null };
type Job = { id: string; number: string; url: string; original: string };

/** A job waiting for the customer's answer to an estimate the MD approved and sent. A rework: of a finished job on the same vehicle. */
async function jobAwaitingAnswer(tag: string, o: { customerEmail: string; rework?: { charge: 'FREE' | 'CHARGED' | null }; lines: (orig: string) => Line[] }): Promise<Job> {
  const prisma = db();
  const customer = await prisma.customer.findUniqueOrThrow({ where: { email: o.customerEmail }, select: { id: true } });
  const vehicle = await freshVehicle(tag, { customerEmail: o.customerEmail });
  const stamp = Date.now().toString(36).toUpperCase();
  const base = { branchId: S.branchId, customerId: customer.id, vehicleId: vehicle.id, createdById: S.deskId };
  let original = '';
  let reworkOfId: string | null = null;
  if (o.rework) {
    original = `JC-E2E-AP-${tag}-O-${stamp}`;
    reworkOfId = (await prisma.jobCard.create({
      data: { ...base, jobNumber: original, status: 'CHECKED_OUT', checkedOutAt: new Date(Date.now() - 86_400_000), complaints: { create: [{ sequenceNumber: 1, description: 'Engine mount knocking' }] } },
      select: { id: true },
    })).id;
  }
  const number = `JC-E2E-AP-${tag}-${stamp}`;
  const jc = await prisma.jobCard.create({
    data: {
      ...base, jobNumber: number, status: 'AWAITING_CUSTOMER_APPROVAL', complaints: { create: [{ sequenceNumber: 1, description: 'Knocking again' }] },
      ...(reworkOfId ? { reworkOfId, reworkCharge: o.rework!.charge, ...(o.rework!.charge ? { reworkDecidedById: S.ownerId, reworkDecidedAt: new Date() } : {}) } : {}),
      estimate: {
        create: {
          createdById: S.deskId, status: 'MANAGER_APPROVED', managerApprovedAt: new Date(), managerApprovedById: S.ownerId, customerNotifiedAt: new Date(),
          lineItems: { create: o.lines(original).map((l) => ({ type: 'LABOUR' as const, description: l.description, quantity: 1, unitPrice: l.amount, amount: l.amount, enteredById: S.deskId, billTo: l.billTo ?? 'CUSTOMER', billToNote: l.note ?? null })) },
        },
      },
    },
    select: { id: true },
  });
  return { id: jc.id, number, url: `/workshop/job-cards/${jc.id}`, original };
}

const estimateOf = (jobCardId: string) => db().estimate.findUniqueOrThrow({
  where: { jobCardId },
  select: { id: true, customerApprovedAt: true, customerApprovedVia: true, customerApprovedTotal: true, lineItems: { select: { description: true, billTo: true }, orderBy: { description: 'asc' } } },
});
const approvedNaira = async (jobCardId: string) => {
  const t = (await estimateOf(jobCardId)).customerApprovedTotal;
  return t === null ? null : Number(t);
};

/** An emailed approval link for the job's estimate (as the "Send estimate" email carries). */
async function approvalLink(jobCardId: string): Promise<{ token: string; tokenHash: string }> {
  const est = await estimateOf(jobCardId);
  const token = randomBytes(32).toString('base64url');
  await db().estimateApprovalLink.create({ data: { estimateId: est.id, tokenHash: hash(token), expiresAt: new Date(Date.now() + 86_400_000), createdById: S.deskId } });
  return { token, tokenHash: hash(token) };
}

/**
 * The MD's decision form, saved as Free while Charged is still allowed (before any approval), captured so it can be
 * replayed later as Charged: the server must refuse it once it would charge above what the customer agreed to.
 */
async function captureDecision(page: Page, job: Job) {
  await as(page, SOLO_OWNER);
  await open(page, job.url);
  const decide = page.getByTestId('rework-decide');
  await expect(decide.getByTestId('rework-charged'), 'Charged is offered before any approval and before the work').toBeVisible();
  await decide.getByTestId('rework-free').check();
  const press = page.waitForRequest((q) => q.method() === 'POST' && Boolean(q.headers()['next-action']), { timeout: 60_000 });
  await decide.getByRole('button', { name: 'Save decision' }).click();
  const decided = await press;
  await waitOutcome(page, /status=rework_decided/);
  const body = Buffer.from(decided.postDataBuffer()!.toString('latin1').replace(/(name="(?:_?\d+_)?charge"\r?\n\r?\n)FREE/, '$1CHARGED'), 'latin1');
  expect(body.toString('latin1')).toContain('CHARGED');
  return async () => {
    const res = await page.request.post(job.url, {
      headers: { 'next-action': decided.headers()['next-action']!, 'content-type': decided.headers()['content-type']!, accept: 'text/x-component', connection: 'close' },
      data: body, maxRedirects: 0, timeout: 60_000,
    });
    expect(res.status()).toBeLessThan(500);
    return decodeURIComponent(res.headers()['x-action-redirect'] ?? res.headers()['location'] ?? '');
  };
}

/** The decision form with a Charged choice put in by hand (the screen does not offer it): what a forged request sends. */
async function forceCharged(page: Page) {
  const decide = page.getByTestId('rework-decide');
  await expect(decide).toBeVisible();
  await expect(decide.getByTestId('rework-charged'), 'Charged is not offered').toHaveCount(0);
  await decide.evaluate((form) => {
    form.querySelectorAll<HTMLInputElement>('input[name="charge"]').forEach((i) => { i.checked = false; i.required = false; });
    const forged = document.createElement('input');
    forged.type = 'radio'; forged.name = 'charge'; forged.value = 'CHARGED'; forged.checked = true;
    form.appendChild(forged);
  });
  await decide.getByRole('button', { name: 'Save decision' }).click();
  await page.waitForURL(/error=/, { timeout: 45_000 });
  return urlError(page) ?? '';
}

/** A who-pays save, captured once so it can be replayed on a job whose screen does not offer the change. */
const WHO_PAYS = { action: '', contentType: '', body: '' };

/** Who pays for one line, changed on the job page (the MD's Who pays panel). */
async function whoPays(page: Page, job: Job, description: string, billTo: 'Customer' | 'Goodwill' | 'Internal', note = '', capture = false) {
  await open(page, job.url);
  const details = page.locator('details#who-pays');
  if (await details.count()) await details.locator('summary').click();
  // The line's own row (not a list around it): an li with this line's Who pays and no row inside it.
  const row = page.locator('li').filter({ hasText: description }).filter({ has: page.getByLabel('Who pays') }).filter({ hasNot: page.locator('li') });
  await row.getByLabel('Who pays').selectOption({ label: billTo });
  await row.getByLabel('Reason').fill(note);
  const press = capture ? page.waitForRequest((q) => q.method() === 'POST' && Boolean(q.headers()['next-action']), { timeout: 60_000 }) : null;
  await row.getByRole('button', { name: 'Save' }).click();
  if (press) {
    const q = await press;
    Object.assign(WHO_PAYS, { action: q.headers()['next-action']!, contentType: q.headers()['content-type']!, body: q.postDataBuffer()!.toString('latin1') });
  }
  await page.waitForURL(/(status=bill_to_set|error=)/, { timeout: 45_000 });
  return urlError(page);
}

/**
 * The same save sent for a line of another job, moving it to the customer. On a ₦0 estimate every line is covered
 * by us, so the panel reads as settled and offers no change: this is what a forged request would send.
 */
async function replayToCustomer(page: Page, job: Job, description: string): Promise<string> {
  expect(WHO_PAYS.action, 'a who-pays save was captured earlier in this file').not.toBe('');
  const line = await db().estimateLineItem.findFirstOrThrow({ where: { estimate: { jobCardId: job.id }, description }, select: { id: true } });
  const field = (name: string, value: string, body: string) => body.replace(new RegExp(`(name="(?:_?\\d+_)?${name}"\r?\n\r?\n)[^\r\n]*`), `$1${value}`);
  let body = WHO_PAYS.body;
  body = field('jobCardId', job.id, body);
  body = field('lineId', line.id, body);
  body = field('billTo', 'CUSTOMER', body);
  body = field('note', '', body);
  expect(body).toContain(line.id);
  const res = await page.request.post(job.url, {
    headers: { 'next-action': WHO_PAYS.action, 'content-type': WHO_PAYS.contentType, accept: 'text/x-component', connection: 'close' },
    data: Buffer.from(body, 'latin1'), maxRedirects: 0, timeout: 60_000,
  });
  expect(res.status()).toBeLessThan(500);
  return decodeURIComponent(res.headers()['x-action-redirect'] ?? res.headers()['location'] ?? '');
}

async function readyForCollection(jobCardId: string) {
  await db().jobCard.update({ where: { id: jobCardId }, data: { status: 'READY_FOR_COLLECTION', completedAt: new Date() } });
  await db().jobCardQualityCheck.upsert({
    where: { jobCardId },
    create: { jobCardId, checkedByName: SOLO_OWNER.name, submittedAt: new Date(), passedAt: new Date(), mileageOut: 72010 },
    update: { passedAt: new Date() },
  });
}

const freeLines = (orig: string): Line[] => [
  { description: 'Refit engine mount', amount: 15000, billTo: 'INTERNAL', note: freeNote(orig) },
  { description: 'Mount bolts', amount: 2500, billTo: 'INTERNAL', note: freeNote(orig) },
];

test('an undecided rework whose approval step was skipped: the work started with no price agreed, so Charged is refused; Free goes through', async ({ page }) => {
  const job = await jobAwaitingAnswer('SKP', { customerEmail: CUSTOMER.email, rework: { charge: null }, lines: () => [{ description: 'Refit engine mount', amount: 17500 }] });
  // Today an undecided rework cannot get past the customer's answer: no step past it on the status form, and no
  // "Continue without the customer" (the MD decides free or charged first).
  await as(page, SOLO_DESK);
  await open(page, job.url);
  await expect(page.getByTestId('continue-without-customer')).toHaveCount(0);
  const move = page.getByRole('link', { name: 'Move to another step, or skip one' });
  if (await move.count()) {
    await move.click();
    await page.waitForURL(/editStatus=true/);
    const form = statusPanel(page).locator('form').filter({ has: page.getByLabel('New status') });
    if (await form.count()) await expect(form.getByLabel('New status').locator('option[value="IN_PROGRESS"]')).toHaveCount(0);
  }
  // A job skipped that way before this change (its history kept): the work started, nobody approved.
  await db().jobCard.update({ where: { id: job.id }, data: { status: 'IN_PROGRESS', workStartedAt: new Date() } });
  await open(page, job.url);
  await expectStatus(page, 'In Progress');
  expect((await estimateOf(job.id)).customerApprovedAt, 'nobody approved').toBeNull();

  await as(page, SOLO_OWNER);
  await open(page, job.url);
  await expect(page.getByTestId('rework-charge-refused')).toContainText('the customer never approved a price, so it cannot be charged now');
  const err = await forceCharged(page);
  expect(err).toContain('the customer never approved a price');
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: job.id }, select: { reworkCharge: true } })).reworkCharge, 'still undecided').toBeNull();
  // Route two, a line moved to the customer: lowering it is fine, moving it back is refused (no price agreed).
  expect(await whoPays(page, job, 'Refit engine mount', 'Internal', 'Our fitting', true)).toBeNull();
  // Now nothing is owed, so the panel reads as settled and offers no change; the move back, sent anyway, is refused.
  await open(page, job.url);
  await expect(page.locator('#who-pays').getByLabel('Who pays')).toHaveCount(0);
  expect(await replayToCustomer(page, job, 'Refit engine mount'), 'a line moved to the customer is refused').toContain('the customer never approved a price');
  // Free is still the MD's to choose.
  await open(page, job.url);
  await page.getByTestId('rework-decide').getByTestId('rework-free').check();
  await page.getByTestId('rework-decide').getByRole('button', { name: 'Save decision' }).click();
  await waitOutcome(page, /status=rework_decided/);
  expect((await estimateOf(job.id)).lineItems.every((l) => l.billTo === 'INTERNAL')).toBe(true);
});

test('a free rework approved at ₦0 by the emailed link: once started, neither Charged nor a line moved to the customer gets through', async ({ page, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  const job = await jobAwaitingAnswer('LNK', { customerEmail: CUSTOMER.email, rework: { charge: 'FREE' }, lines: freeLines });
  const replayCharged = await captureDecision(page, job);
  const link = await approvalLink(job.id);

  // The customer approves the ₦0 estimate by the link: the price agreed is kept, ₦0.
  await page.goto(`${WEB}/estimate/approve/${link.token}`);
  await page.getByRole('button', { name: 'Approve the estimate' }).click();
  await expect(page.getByTestId('estimate-answer-done')).toBeVisible({ timeout: 30_000 });
  const est = await estimateOf(job.id);
  expect(est.customerApprovedVia).toBe('LINK');
  expect(await approvedNaira(job.id), 'the price agreed is kept with the approval').toBe(0);
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: job.id }, select: { status: true } })).status).toBe('IN_PROGRESS');

  // On screen: no Charged choice, and why.
  await as(page, SOLO_OWNER);
  await open(page, job.url);
  await expect(page.getByTestId('rework-decide')).toHaveCount(0);
  await expect(page.getByTestId('rework-charged')).toHaveCount(0);
  await expect(page.getByTestId('rework-charge-refused')).toContainText('The work on this rework has started and the customer approved ₦0.00');
  // The decision replayed as Charged: refused on the server.
  const back = await replayCharged();
  expect(back, 'refused in plain words').toContain('The work on this rework has started');
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: job.id }, select: { reworkCharge: true } })).reworkCharge).toBe('FREE');
  // A line moved to the customer: the screen offers no change (nothing is owed), and a forged one is refused.
  await expect(page.locator('#who-pays').getByLabel('Who pays')).toHaveCount(0);
  // A free rework: the refusal says so, and does not offer "Extra work found" (refused on a free rework).
  expect(await replayToCustomer(page, job, 'Refit engine mount'), 'a line moved to the customer is refused').toContain('This rework is free and its work has started, so it cannot be charged ₦15,000.00');
  expect((await estimateOf(job.id)).lineItems.every((l) => l.billTo === 'INTERNAL'), 'every line still covered by us').toBe(true);
});

test('a free rework approved at ₦0 in the client portal: once started, Charged is refused, and its invoice charges nothing', async ({ page, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  const job = await jobAwaitingAnswer('PRT', { customerEmail: PORTAL_CUSTOMER.email, rework: { charge: 'FREE' }, lines: freeLines });
  const replayCharged = await captureDecision(page, job);

  await customerSignedIn(page, PORTAL_CUSTOMER);
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${job.id}`);
  await page.getByTestId('estimate-answer').getByRole('button', { name: 'Approve the estimate' }).click();
  await expect(page.getByTestId('estimate-answer-done')).toBeVisible({ timeout: 30_000 });
  expect((await estimateOf(job.id)).customerApprovedVia).toBe('PORTAL');
  expect(await approvedNaira(job.id)).toBe(0);

  await as(page, SOLO_OWNER);
  await open(page, job.url);
  await expect(page.getByTestId('rework-charged')).toHaveCount(0);
  expect(await replayCharged()).toContain('The work on this rework has started');
  expect(await replayToCustomer(page, job, 'Mount bolts')).toContain('This rework is free and its work has started, so it cannot be charged');

  // Where money leaves: even with every line put on the customer behind the screens' back (here straight in the
  // database), the rework's invoice is refused: nothing above the ₦0 the customer agreed to.
  await db().jobCard.update({ where: { id: job.id }, data: { reworkCharge: 'CHARGED' } });
  await db().estimateLineItem.updateMany({ where: { estimate: { jobCardId: job.id } }, data: { billTo: 'CUSTOMER', billToNote: null } });
  await readyForCollection(job.id);
  await open(page, job.url);
  await page.getByRole('button', { name: 'Issue invoice' }).click();
  await page.waitForURL(/error=/);
  expect(urlError(page)).toContain('Nothing is invoiced above what the customer agreed to');
  expect(await db().invoice.count({ where: { jobCardId: job.id } })).toBe(0);
});

test('before the work starts, Charged above a ₦0 approval sets that approval aside: links withdrawn, the customer asked again, the history says why', async ({ page }) => {
  const job = await jobAwaitingAnswer('AGN', { customerEmail: CUSTOMER.email, rework: { charge: 'FREE' }, lines: freeLines });
  const est = await estimateOf(job.id);
  // Approved at ₦0 by phone while free, the work not started yet (here: written straight in, as the deposit wait leaves it).
  await db().estimate.update({ where: { id: est.id }, data: { customerApprovedAt: new Date(), customerApprovedVia: 'PHONE', customerApprovedTotal: 0, customerApprovedByStaffId: S.deskId } });
  const link = await approvalLink(job.id);

  await as(page, SOLO_OWNER);
  await open(page, job.url);
  const decide = page.getByTestId('rework-decide');
  await expect(decide.getByTestId('rework-charge-asks-again')).toContainText('The customer approved a lower price');
  await decide.getByTestId('rework-charged').check();
  await decide.getByRole('button', { name: 'Save decision' }).click();
  await waitOutcome(page, /status=rework_decided/);
  const after = await estimateOf(job.id);
  expect(after.customerApprovedAt, 'the ₦0 approval no longer counts').toBeNull();
  expect(after.customerApprovedTotal).toBeNull();
  expect(after.lineItems.every((l) => l.billTo === 'CUSTOMER')).toBe(true);
  expect((await db().estimateApprovalLink.findUniqueOrThrow({ where: { tokenHash: link.tokenHash }, select: { revokedAt: true } })).revokedAt, 'the open link is withdrawn').not.toBeNull();
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: job.id }, select: { status: true } })).status, 'still waiting for the customer').toBe('AWAITING_CUSTOMER_APPROVAL');
  const why = await db().auditLog.findFirst({ where: { entityId: job.id, action: 'estimate.customer_approval_set_aside' }, select: { metadata: true } });
  expect(JSON.stringify(why?.metadata)).toContain('they are asked again at the new price');
});

test('approved at the real price, then Free, then Charged again: allowed, up to the price the customer approved', async ({ page }) => {
  const job = await jobAwaitingAnswer('RL5', { customerEmail: CUSTOMER.email, rework: { charge: null }, lines: () => [{ description: 'Refit engine mount', amount: 15000 }, { description: 'Mount bolts', amount: 2500 }] });
  await as(page, SOLO_DESK);
  await open(page, job.url);
  await page.getByText('Customer approved by phone or WhatsApp').click();
  await page.locator('input[name="spokeWith"]').fill('The customer, on the phone');
  await page.getByRole('button', { name: 'Record the approval' }).click();
  await waitOutcome(page, /status=customer_approved_started/);
  const agreed = await approvedNaira(job.id);
  expect(agreed, 'the phone approval keeps the price').toBeGreaterThanOrEqual(17500);

  await as(page, SOLO_OWNER);
  for (const choice of ['rework-free', 'rework-charged'] as const) {
    await open(page, job.url);
    await page.getByTestId('rework-decide').getByTestId(choice).check();
    await page.getByTestId('rework-decide').getByRole('button', { name: 'Save decision' }).click();
    await waitOutcome(page, /status=rework_decided/);
  }
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: job.id }, select: { reworkCharge: true } })).reworkCharge).toBe('CHARGED');
  expect((await estimateOf(job.id)).lineItems.every((l) => l.billTo === 'CUSTOMER'), 'back on the customer, at the approved price').toBe(true);
  expect(await approvedNaira(job.id), 'the approval stands').toBe(agreed);
});

test('an ordinary job approved in the client portal: a line moved to the customer above the approved price is refused; lower and back up are fine', async ({ page, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  const job = await jobAwaitingAnswer('ORD', {
    customerEmail: PORTAL_CUSTOMER.email,
    // Inspection stays on the customer throughout, so something is always owed and the Who pays panel stays open.
    lines: () => [{ description: 'Brake service', amount: 2500 }, { description: 'Inspection', amount: 1000 }, { description: 'Wheel alignment', amount: 15000, billTo: 'GOODWILL', note: 'Goodwill for a regular' }],
  });
  await customerSignedIn(page, PORTAL_CUSTOMER);
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${job.id}`);
  await page.getByTestId('estimate-answer').getByRole('button', { name: 'Approve the estimate' }).click();
  await expect(page.getByTestId('estimate-answer-done')).toBeVisible({ timeout: 30_000 });
  const agreed = (await approvedNaira(job.id))!;
  expect(agreed, 'the goodwill line is not in the price agreed').toBeLessThan(15000);
  expect(agreed).toBeGreaterThanOrEqual(3500);

  await as(page, SOLO_OWNER);
  const up = await whoPays(page, job, 'Wheel alignment', 'Customer');
  expect(up, 'refused in plain words').toContain('A higher price needs the customer’s approval: use "Extra work found" to ask them.');
  expect((await estimateOf(job.id)).lineItems.find((l) => l.description === 'Wheel alignment')!.billTo, 'still goodwill').toBe('GOODWILL');
  // Lower, then back up to the approved price: fine.
  expect(await whoPays(page, job, 'Brake service', 'Internal', 'Our mistake')).toBeNull();
  expect(await whoPays(page, job, 'Brake service', 'Customer')).toBeNull();

  // An approval from before the price was kept (no price stored): read as the total at the time, so it is never billed
  // more and never stuck.
  await db().estimate.update({ where: { jobCardId: job.id }, data: { customerApprovedTotal: null } });
  expect(await whoPays(page, job, 'Wheel alignment', 'Customer'), 'no price kept: still not above the total').toContain('Extra work found');
  expect(await whoPays(page, job, 'Brake service', 'Internal', 'Our mistake'), 'lower is fine').toBeNull();
  expect(await approvedNaira(job.id), 'the total at the time is kept from then on').toBe(agreed);
  expect(await whoPays(page, job, 'Brake service', 'Customer'), 'and back up to it').toBeNull();
});

// ── Approvals from before the price was kept (no price stored) ──

test('an old free rework the customer approved before the price was kept: read as ₦0, so once started neither Charged nor a line moved to the customer gets through', async ({ page }) => {
  const job = await jobAwaitingAnswer('OLDF', { customerEmail: CUSTOMER.email, rework: { charge: 'FREE' }, lines: freeLines });
  const replayCharged = await captureDecision(page, job);
  // As an approval recorded before this release left it: approved, no price kept, the work under way.
  await db().estimate.update({ where: { jobCardId: job.id }, data: { customerApprovedAt: new Date(Date.now() - 86_400_000), customerApprovedVia: 'PHONE', customerApprovedTotal: null } });
  await db().jobCard.update({ where: { id: job.id }, data: { status: 'IN_PROGRESS', workStartedAt: new Date(Date.now() - 3_600_000) } });

  await as(page, SOLO_OWNER);
  await open(page, job.url);
  await expect(page.getByTestId('rework-charged')).toHaveCount(0);
  // No price is on record for that old approval: the refusal says so rather than naming a figure the customer never saw.
  await expect(page.getByTestId('rework-charge-refused')).toContainText('The work on this rework has started and no price the customer agreed to is on record, so it cannot be charged now');
  expect(await replayCharged(), 'Charged, replayed: refused').toContain('The work on this rework has started');
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: job.id }, select: { reworkCharge: true } })).reworkCharge).toBe('FREE');
  expect(await replayToCustomer(page, job, 'Refit engine mount'), 'a line moved to the customer: refused').toContain('The work on this rework has started');
  expect((await estimateOf(job.id)).lineItems.every((l) => l.billTo === 'INTERNAL'), 'every line still covered by us').toBe(true);
  expect(await approvedNaira(job.id), 'nothing is stamped on a rework: it stays read as ₦0').toBeNull();
});

test('an old ordinary job whose line was moved to the customer after approval, before the price was kept: that price stands, and nothing goes above it', async ({ page }) => {
  // Approved at ₦3,500 (brake service and inspection), then, before this release, the goodwill line was moved to the customer:
  // ₦18,500 now, with no price kept. The first change from now on keeps ₦18,500, the total just before it.
  const job = await jobAwaitingAnswer('OLDM', {
    customerEmail: CUSTOMER.email,
    lines: () => [{ description: 'Brake service', amount: 2500 }, { description: 'Inspection', amount: 1000 }, { description: 'Wheel alignment', amount: 15000 }, { description: 'Wiper blades', amount: 4000, billTo: 'GOODWILL', note: 'Goodwill for a regular' }],
  });
  await db().estimate.update({ where: { jobCardId: job.id }, data: { customerApprovedAt: new Date(Date.now() - 86_400_000), customerApprovedVia: 'PHONE', customerApprovedTotal: null } });
  await db().jobCard.update({ where: { id: job.id }, data: { status: 'IN_PROGRESS', workStartedAt: new Date(Date.now() - 3_600_000) } });

  await as(page, SOLO_OWNER);
  // Above the total at the time: refused, and nothing is stamped by a refusal.
  expect(await whoPays(page, job, 'Wiper blades', 'Customer'), 'above the total at the time: refused').toContain('Extra work found');
  expect((await estimateOf(job.id)).lineItems.find((l) => l.description === 'Wiper blades')!.billTo).toBe('GOODWILL');
  // Lower: allowed, and the price agreed is kept from now on as the total before this change.
  expect(await whoPays(page, job, 'Inspection', 'Internal', 'Our check')).toBeNull();
  const kept = (await approvedNaira(job.id))!;
  expect(kept, 'the total just before the first change (with VAT where it applies), the wiper blades not in it').toBeGreaterThanOrEqual(18500);
  expect(kept).toBeLessThan(22500);
  // Back up to it: fine. Above it: refused.
  expect(await whoPays(page, job, 'Inspection', 'Customer')).toBeNull();
  expect(await whoPays(page, job, 'Wiper blades', 'Customer'), 'still not above it').toContain('Extra work found');
});
