import { test, expect, type Browser, type Page } from '@playwright/test';
import { CUSTOMER, PORTAL_CUSTOMER, SOLO_DESK, SOLO_OWNER, ORGANISATION_SLUG } from './people';
import { as, open, waitOutcome, urlError } from './helpers';
import { db, freshVehicle, resetCustomerAccount } from './db';
import { WEB, customerSignedIn, websiteUp } from './customer';
import { createHash, randomBytes } from 'node:crypto';

/**
 * Stage 5: an approval counts only for the amounts on the screen of the person approving.
 *
 *  - Route 1, an out-of-date page: the customer's page shows ₦2,500; a ₦15,000 goodwill line is then moved to the
 *    customer (allowed: nothing is approved yet); Approve on the old page is refused, nothing is stored, the link is
 *    not used up, and the page shows the new ₦17,500 with "The estimate has changed since you opened this page."
 *    By the emailed link and in the client portal.
 *  - Route 2, a change while a revision is open: ₦10,000 approved, another ₦10,000 line goodwill; the revision adds
 *    ₦12,000 and takes the approved ₦10,000 off. Moving the line being taken off to goodwill is refused while the
 *    revision is open; if the figures change anyway, the old page's Yes is refused; the price agreed after Yes is
 *    exactly the new total the customer was shown (₦12,000, never ₦22,000), so the other goodwill line cannot be
 *    billed afterwards. By the link and in the portal.
 *  - The same check for an approval a colleague records by phone from an old page, a discount changed after the page
 *    opened, a rework made free after the page opened, and an old page with no figure at all (asked to look again).
 *  - The normal approval, on a phone.
 *
 * Fixtures are written to the throwaway test database (a job waiting for the customer, a revision with the MD's
 * approval); every answer and every staff change that has a screen goes through the browser.
 */
test.describe.configure({ mode: 'serial' });

const CHANGED = 'The estimate has changed since you opened this page. Please check the new total.';
const CHANGED_STAFF = 'The estimate has changed since you opened this page. Please check the new total with the customer';
const S = { branchId: '', deskId: '', ownerId: '', depositWas: true, setBank: false };
const people = [SOLO_DESK.email, SOLO_OWNER.email];
const BANK = { bankName: 'E2E Bank', bankAccountName: "D'Phoenix Autocare E2E", bankAccountNumber: '0123456789' };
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
type Job = { id: string; number: string; url: string };

/** A job waiting for the customer's answer to an estimate the MD approved and sent (a rework of a finished job when asked). */
async function jobAwaitingAnswer(tag: string, o: { customerEmail: string; lines: Line[]; rework?: 'CHARGED'; approved?: number }): Promise<Job> {
  const prisma = db();
  const customer = await prisma.customer.findUniqueOrThrow({ where: { email: o.customerEmail }, select: { id: true } });
  const vehicle = await freshVehicle(tag, { customerEmail: o.customerEmail });
  const stamp = Date.now().toString(36).toUpperCase();
  const base = { branchId: S.branchId, customerId: customer.id, vehicleId: vehicle.id, createdById: S.deskId };
  const reworkOfId = o.rework
    ? (await prisma.jobCard.create({ data: { ...base, jobNumber: `JC-E2E-SH-${tag}-O-${stamp}`, status: 'CHECKED_OUT', checkedOutAt: new Date(Date.now() - 86_400_000), complaints: { create: [{ sequenceNumber: 1, description: 'Engine mount knocking' }] } }, select: { id: true } })).id
    : null;
  const number = `JC-E2E-SH-${tag}-${stamp}`;
  const now = new Date();
  const approved = o.approved !== undefined;
  const jc = await prisma.jobCard.create({
    data: {
      ...base, jobNumber: number, status: approved ? 'IN_PROGRESS' : 'AWAITING_CUSTOMER_APPROVAL', ...(approved ? { workStartedAt: now } : {}),
      complaints: { create: [{ sequenceNumber: 1, description: 'Service and checks' }] },
      ...(reworkOfId ? { reworkOfId, reworkCharge: o.rework!, reworkDecidedById: S.ownerId, reworkDecidedAt: now } : {}),
      estimate: {
        create: {
          createdById: S.deskId, status: 'MANAGER_APPROVED', managerApprovedAt: now, managerApprovedById: S.ownerId, customerNotifiedAt: now,
          ...(approved ? { customerApprovedAt: now, customerApprovedVia: 'PHONE', customerApprovedByStaffId: S.deskId, customerApprovedTotal: o.approved } : {}),
          lineItems: { create: o.lines.map((l, i) => ({ type: 'LABOUR' as const, description: l.description, quantity: 1, unitPrice: l.amount, amount: l.amount, enteredById: S.deskId, billTo: l.billTo ?? 'CUSTOMER', billToNote: l.note ?? null, position: i })) },
        },
      },
    },
    select: { id: true },
  });
  return { id: jc.id, number, url: `/workshop/job-cards/${jc.id}` };
}

const estimateOf = (jobCardId: string) => db().estimate.findUniqueOrThrow({
  where: { jobCardId },
  select: { id: true, customerApprovedAt: true, customerApprovedVia: true, customerApprovedTotal: true, version: true },
});
const approvedNaira = async (jobCardId: string) => {
  const t = (await estimateOf(jobCardId)).customerApprovedTotal;
  return t === null ? null : Number(t);
};
const lineOf = (jobCardId: string, description: string) => db().estimateLineItem.findFirstOrThrow({ where: { estimate: { jobCardId }, description }, select: { id: true, billTo: true } });

/** An emailed approval link (for the estimate, or for a revision). */
async function approvalLink(jobCardId: string, revisionId?: string): Promise<{ token: string; tokenHash: string }> {
  const est = await estimateOf(jobCardId);
  const token = randomBytes(32).toString('base64url');
  await db().estimateApprovalLink.create({ data: { estimateId: est.id, tokenHash: hash(token), expiresAt: new Date(Date.now() + 86_400_000), createdById: S.deskId, revisionId: revisionId ?? null } });
  return { token, tokenHash: hash(token) };
}
const linkUsed = async (tokenHash: string) => Boolean((await db().estimateApprovalLink.findUniqueOrThrow({ where: { tokenHash }, select: { usedAt: true } })).usedAt);

/** Route 2's revision: approved by the MD and sent, adding ₦12,000 and taking the approved line off. */
async function revisionWaiting(job: Job, removeDescription: string): Promise<string> {
  const est = await estimateOf(job.id);
  const off = await lineOf(job.id, removeDescription);
  const now = new Date();
  return (await db().estimateRevision.create({
    data: {
      estimateId: est.id, number: est.version + 1, reason: 'Timing belt worn', status: 'MD_APPROVED', createdById: S.deskId, submittedAt: now, submittedById: S.deskId, mdApprovedAt: now, mdApprovedById: S.ownerId, customerNotifiedAt: now, customerNotifiedById: S.deskId,
      removals: [{ id: off.id, description: removeDescription, amount: 10_000, reason: 'Not needed after all' }],
      lines: { create: [{ type: 'LABOUR', description: 'Timing belt', exactQuantity: 1, unitPrice: 12_000, amount: 12_000, enteredById: S.deskId }] },
    },
    select: { id: true },
  })).id;
}

/** A colleague on their own screen, signed in to the staff portal in a separate browser (the customer's stays open). */
async function colleague(browser: Browser, person = SOLO_OWNER): Promise<Page> {
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const p = await ctx.newPage();
  await as(p, person);
  return p;
}

/** Who pays for one line, changed on the job page (the Who pays panel). Returns the error shown, or null. */
async function whoPays(page: Page, job: Job, description: string, billTo: 'Customer' | 'Goodwill' | 'Internal', note = '') {
  await open(page, job.url);
  const details = page.locator('details#who-pays');
  if (await details.count()) await details.locator('summary').click();
  const row = page.locator('li').filter({ hasText: description }).filter({ has: page.getByLabel('Who pays') }).filter({ hasNot: page.locator('li') });
  await row.getByLabel('Who pays').selectOption({ label: billTo });
  await row.getByLabel('Reason').fill(note);
  await row.getByRole('button', { name: 'Save' }).click();
  await page.waitForURL(/(status=bill_to_set|error=)/, { timeout: 45_000 });
  return urlError(page);
}

/** An amount as the customer sees it (a phone and a wide screen each show their own copy: the one on screen). */
const amount = (page: Page, text: string) => page.getByText(text).locator('visible=true').first();
const approveButton = (page: Page) => page.getByTestId('estimate-answer').getByRole('button', { name: 'Approve the estimate', exact: true });
const approveExtra = (page: Page) => page.getByTestId('estimate-answer').getByRole('button', { name: 'Approve the extra work' });

/** Approve on a page that no longer shows the current figures: refused in words, nothing stored, the new price shown. */
async function refusedThenShown(page: Page, press: () => Promise<void>, newTotal: string) {
  await press();
  await expect(page.getByTestId('estimate-changed')).toHaveText(CHANGED, { timeout: 30_000 });
  await expect(page.getByTestId('estimate-answer-done')).toHaveCount(0);
  await expect(amount(page, newTotal), 'the page shows the new price').toBeVisible({ timeout: 30_000 });
}

const route1Lines: Line[] = [
  { description: 'Brake fluid', amount: 2_500 },
  { description: 'Brake pads', amount: 15_000, billTo: 'GOODWILL', note: 'Goodwill for a loyal customer' },
];

test('route 1 by the emailed link: the ₦2,500 page cannot approve ₦17,500; the link stays usable and approves the new total', async ({ page, browser, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  const job = await jobAwaitingAnswer('L1', { customerEmail: CUSTOMER.email, lines: route1Lines });
  const link = await approvalLink(job.id);
  await page.goto(`${WEB}/estimate/approve/${link.token}`);
  await expect(amount(page, '₦2,500.00')).toBeVisible();

  // The Administrator moves the goodwill line to the customer (nothing is approved yet, so it is allowed).
  const staff = await colleague(browser);
  expect(await whoPays(staff, job, 'Brake pads', 'Customer')).toBeNull();

  await refusedThenShown(page, () => approveButton(page).click(), '₦17,500.00');
  expect((await estimateOf(job.id)).customerApprovedAt, 'nothing stored').toBeNull();
  expect(await approvedNaira(job.id)).toBeNull();
  expect(await linkUsed(link.tokenHash), 'the link is not used up').toBe(false);
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: job.id }, select: { status: true } })).status).toBe('AWAITING_CUSTOMER_APPROVAL');

  // The same page, now showing ₦17,500: Approve counts for exactly that.
  await approveButton(page).click();
  await expect(page.getByTestId('estimate-answer-done')).toBeVisible({ timeout: 30_000 });
  expect(await approvedNaira(job.id)).toBe(17_500);
  expect(await linkUsed(link.tokenHash)).toBe(true);
  // A repeated press after a good approval: the same thanks (a second request with the same figures).
  await staff.context().close();
});

test('route 1 in the client portal: the old page is refused and shows the new total; Approve then agrees to it', async ({ page, browser, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  const job = await jobAwaitingAnswer('P1', { customerEmail: PORTAL_CUSTOMER.email, lines: route1Lines });
  await customerSignedIn(page, PORTAL_CUSTOMER);
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${job.id}`);
  await expect(amount(page, '₦2,500.00')).toBeVisible();
  const staff = await colleague(browser);
  expect(await whoPays(staff, job, 'Brake pads', 'Customer')).toBeNull();
  await staff.context().close();

  await refusedThenShown(page, () => approveButton(page).click(), '₦17,500.00');
  expect((await estimateOf(job.id)).customerApprovedAt).toBeNull();
  await approveButton(page).click();
  await expect(page.getByTestId('estimate-answer-done')).toBeVisible({ timeout: 30_000 });
  expect(await approvedNaira(job.id)).toBe(17_500);
  expect((await estimateOf(job.id)).customerApprovedVia).toBe('PORTAL');
});

const route2Lines: Line[] = [
  { description: 'Wiper blades', amount: 10_000 },
  { description: 'Cabin filter', amount: 10_000, billTo: 'GOODWILL', note: 'Goodwill for a loyal customer' },
];

/** Route 2 on one page: shown +₦2,000 / ₦12,000; who pays frozen; a change anyway refuses the old page; Yes agrees to ₦12,000. */
async function route2(page: Page, browser: Browser, job: Job, revisionId: string, reopen: () => Promise<void>) {
  await reopen();
  await expect(page.getByTestId('revision-change')).toHaveText('+₦2,000.00');
  await expect(page.getByTestId('revision-new-total')).toHaveText('₦12,000.00');

  // While the revision is open, who pays for the line being taken off (or any other line) cannot change.
  // Stage 5: the job page says so and offers no form (the server refuses a forged save: lib/actions/estimate-billing).
  const staff = await colleague(browser);
  await open(staff, job.url);
  const frozen = staff.getByTestId('who-pays-frozen');
  await expect(frozen, 'who pays is frozen while the revision is open').toContainText('is open on this job, so who pays for a line cannot change until the customer answers it or it is withdrawn');
  await expect(frozen).toContainText('withdraw the revision');
  await expect(staff.getByLabel('Who pays')).toHaveCount(0);
  expect((await lineOf(job.id, 'Wiper blades')).billTo).toBe('CUSTOMER');
  await staff.context().close();

  // If the figures change anyway (here written straight in, as any other change would), the old page's Yes is refused.
  const wipers = await lineOf(job.id, 'Wiper blades');
  await db().estimateLineItem.update({ where: { id: wipers.id }, data: { billTo: 'GOODWILL', billToNote: 'Customer was unhappy' } });
  await refusedThenShown(page, () => approveExtra(page).click(), '+₦12,000.00');
  await expect(page.getByTestId('revision-new-total')).toHaveText('₦12,000.00');
  const r = await db().estimateRevision.findUniqueOrThrow({ where: { id: revisionId }, select: { status: true, customerApprovedAt: true } });
  expect(r.status, 'nothing stored').toBe('MD_APPROVED');
  expect(await approvedNaira(job.id)).toBe(10_000);

  // Yes on the page as it is now: the price agreed is exactly the new total shown, ₦12,000 (never 10,000 + 12,000).
  await approveExtra(page).click();
  await expect(page.getByTestId('estimate-answer-done')).toBeVisible({ timeout: 30_000 });
  expect(await approvedNaira(job.id)).toBe(12_000);
  expect((await db().estimateRevision.findUniqueOrThrow({ where: { id: revisionId }, select: { status: true } })).status).toBe('APPROVED');

  // The other goodwill line cannot be billed afterwards: above the ₦12,000 agreed.
  const md = await colleague(browser);
  expect(await whoPays(md, job, 'Cabin filter', 'Customer'), 'above the price agreed').toContain('Extra work found');
  expect((await lineOf(job.id, 'Cabin filter')).billTo).toBe('GOODWILL');
  await md.context().close();
}

test('route 2 by the revision link: who pays frozen while it is open; a changed figure refuses the old page; Yes agrees to the ₦12,000 shown', async ({ page, browser, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  const job = await jobAwaitingAnswer('L2', { customerEmail: CUSTOMER.email, lines: route2Lines, approved: 10_000 });
  const revisionId = await revisionWaiting(job, 'Wiper blades');
  const link = await approvalLink(job.id, revisionId);
  await route2(page, browser, job, revisionId, () => page.goto(`${WEB}/estimate/approve/${link.token}`).then(() => undefined));
  expect(await linkUsed(link.tokenHash)).toBe(true);
});

test('route 2 in the client portal: the same', async ({ page, browser, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  const job = await jobAwaitingAnswer('P2', { customerEmail: PORTAL_CUSTOMER.email, lines: route2Lines, approved: 10_000 });
  const revisionId = await revisionWaiting(job, 'Wiper blades');
  await customerSignedIn(page, PORTAL_CUSTOMER);
  await route2(page, browser, job, revisionId, () => page.goto(`${WEB}/customer-portal/dashboard/services/jc/${job.id}`).then(() => undefined));
});

test('a colleague records the customer\u2019s word from an old page: refused, nothing stored; the page shows the new total to read out', async ({ page }) => {
  // The one control ("Continue without the customer"), for the Front Desk who holds the permission.
  const job = await jobAwaitingAnswer('PH', { customerEmail: CUSTOMER.email, lines: route1Lines });
  await as(page, SOLO_DESK);
  await open(page, job.url);
  const panel = page.getByTestId('continue-without-customer');
  await expect(panel).toContainText('₦2,500.00');
  await panel.getByLabel(/Customer agreed by phone or in person/).check();
  // Meanwhile the goodwill line goes to the customer (here written straight in: the colleague's page is not reloaded).
  const pads = await lineOf(job.id, 'Brake pads');
  await db().estimateLineItem.update({ where: { id: pads.id }, data: { billTo: 'CUSTOMER', billToNote: null } });
  await panel.getByRole('button', { name: 'Continue the job' }).click();
  await page.waitForURL(/error=/, { timeout: 45_000 });
  expect(urlError(page)).toContain(CHANGED_STAFF);
  expect((await estimateOf(job.id)).customerApprovedAt, 'nothing stored').toBeNull();
  expect(await db().auditLog.count({ where: { entityId: job.id, action: 'job_card.continued_without_customer' } }), 'nothing recorded').toBe(0);
  // The page as it is now: read out ₦17,500, then record it.
  await open(page, job.url);
  await expect(panel, 'the page shows the new total').toContainText('₦17,500.00');
  await expect(panel.locator('input[name="shownTotalKobo"]'), 'and its form carries it').toHaveValue('1750000');
  await panel.getByLabel(/Customer agreed by phone or in person/).check();
  await panel.getByRole('button', { name: 'Continue the job' }).click();
  await waitOutcome(page, /status=continued_agreed/);
  expect(await approvedNaira(job.id)).toBe(17_500);
});

test('the phone form, for someone the MD has not given the new control: the same check on an old page', async ({ page }) => {
  // The MD switched the Front Desk off: they keep the older phone form, with the same shown-total check.
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { continueWithoutApprovalRoles: [] } });
  try {
    const job = await jobAwaitingAnswer('PF', { customerEmail: CUSTOMER.email, lines: route1Lines });
    await as(page, SOLO_DESK);
    await open(page, job.url);
    await expect(page.getByTestId('continue-without-customer')).toHaveCount(0);
    const form = page.locator('form').filter({ has: page.getByLabel('Who approved? (name)') });
    await page.getByText('Customer approved by phone or WhatsApp').click();
    await form.getByLabel('Who approved? (name)').fill('Customer on the phone');
    const pads = await lineOf(job.id, 'Brake pads');
    await db().estimateLineItem.update({ where: { id: pads.id }, data: { billTo: 'CUSTOMER', billToNote: null } });
    await form.getByRole('button', { name: 'Record the approval' }).click();
    await page.waitForURL(/error=/, { timeout: 45_000 });
    expect(urlError(page)).toContain(CHANGED_STAFF);
    expect((await estimateOf(job.id)).customerApprovedAt, 'nothing stored').toBeNull();
    await open(page, job.url);
    await expect(form.locator('input[name="shownTotalKobo"]'), 'the form carries the new total').toHaveValue('1750000');
    await page.getByText('Customer approved by phone or WhatsApp').click();
    await form.getByLabel('Who approved? (name)').fill('Customer on the phone');
    await form.getByRole('button', { name: 'Record the approval' }).click();
    await waitOutcome(page, /status=customer_approved/);
    expect(await approvedNaira(job.id)).toBe(17_500);
  } finally {
    await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { continueWithoutApprovalRoles: ['front-desk-admin'] } });
  }
});

test('a discount changed after the page opened (sent back and approved again): the old page is refused', async ({ page, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  const job = await jobAwaitingAnswer('DS', { customerEmail: PORTAL_CUSTOMER.email, lines: [{ description: 'Full service', amount: 20_000 }] });
  await customerSignedIn(page, PORTAL_CUSTOMER);
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${job.id}`);
  await expect(amount(page, '₦20,000.00')).toBeVisible();
  // The estimate went back, the discount came off ₦1,000 less, and the MD approved it again (written straight in).
  await db().estimate.update({ where: { jobCardId: job.id }, data: { discountAmount: 1_000, discountReason: 'Loyal customer' } });
  await refusedThenShown(page, () => approveButton(page).click(), '₦19,000.00');
  expect((await estimateOf(job.id)).customerApprovedAt).toBeNull();
  await approveButton(page).click();
  await expect(page.getByTestId('estimate-answer-done')).toBeVisible({ timeout: 30_000 });
  expect(await approvedNaira(job.id)).toBe(19_000);
});

test('a rework made free after the link page opened: the old page is refused, the ₦0 shown is what Approve agrees to', async ({ page, browser, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  const job = await jobAwaitingAnswer('RW', { customerEmail: CUSTOMER.email, rework: 'CHARGED', lines: [{ description: 'Refit engine mount', amount: 17_500 }] });
  const link = await approvalLink(job.id);
  await page.goto(`${WEB}/estimate/approve/${link.token}`);
  await expect(amount(page, '₦17,500.00')).toBeVisible();
  // The MD decides it is our workmanship: free.
  const md = await colleague(browser);
  await open(md, job.url);
  await md.getByTestId('rework-decide').getByTestId('rework-free').check();
  await md.getByTestId('rework-decide').getByRole('button', { name: 'Save decision' }).click();
  await waitOutcome(md, /status=rework_decided/);
  await md.context().close();
  await refusedThenShown(page, () => approveButton(page).click(), '₦0.00');
  expect(await linkUsed(link.tokenHash)).toBe(false);
  await approveButton(page).click();
  await expect(page.getByTestId('estimate-answer-done')).toBeVisible({ timeout: 30_000 });
  expect(await approvedNaira(job.id)).toBe(0);
});

test('a page opened before this check (no figure on its form) is asked to look again, not shown an error page', async ({ page, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  const job = await jobAwaitingAnswer('OLD', { customerEmail: CUSTOMER.email, lines: [{ description: 'Oil change', amount: 8_000 }] });
  const link = await approvalLink(job.id);
  await page.goto(`${WEB}/estimate/approve/${link.token}`);
  await expect(approveButton(page)).toBeEnabled();
  // The form as an old page carried it: no figure. (Renamed, not removed: the page's own code still owns these nodes.)
  await page.getByTestId('estimate-answer').evaluate((el) => el.querySelectorAll('input[name^="shown"]').forEach((i) => i.setAttribute('name', `old-${i.getAttribute('name')}`)));
  await refusedThenShown(page, () => approveButton(page).click(), '₦8,000.00');
  expect(await linkUsed(link.tokenHash)).toBe(false);
  await approveButton(page).click();
  await expect(page.getByTestId('estimate-answer-done')).toBeVisible({ timeout: 30_000 });
  expect(await approvedNaira(job.id)).toBe(8_000);
});

test('the normal approval on a phone: the page fits, Approve agrees to the total shown, and a decline needs no figure', async ({ page, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  await page.setViewportSize({ width: 390, height: 844 });
  const job = await jobAwaitingAnswer('MOB', { customerEmail: CUSTOMER.email, lines: [{ description: 'Front tyres', amount: 64_000 }] });
  const link = await approvalLink(job.id);
  await page.goto(`${WEB}/estimate/approve/${link.token}`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 'fits a phone').toBeLessThanOrEqual(1);
  await expect(amount(page, '₦64,000.00')).toBeVisible();
  const box = await approveButton(page).boundingBox();
  expect(box!.height, 'a thumb-sized button').toBeGreaterThanOrEqual(44);
  await approveButton(page).click();
  await expect(page.getByTestId('estimate-answer-done')).toBeVisible({ timeout: 30_000 });
  expect(await approvedNaira(job.id)).toBe(64_000);

  // A decline carries no figure and is never refused for it.
  const other = await jobAwaitingAnswer('MOD', { customerEmail: CUSTOMER.email, lines: [{ description: 'Rear tyres', amount: 60_000 }] });
  const link2 = await approvalLink(other.id);
  await page.goto(`${WEB}/estimate/approve/${link2.token}`);
  await page.getByRole('button', { name: 'Decline', exact: true }).click();
  await page.getByRole('button', { name: 'Decline the estimate' }).click();
  await expect(page.getByTestId('estimate-answer-done')).toBeVisible({ timeout: 30_000 });
  expect((await db().estimate.findUniqueOrThrow({ where: { jobCardId: other.id }, select: { customerDeclinedAt: true } })).customerDeclinedAt).not.toBeNull();
});

test('a discount and VAT inside the approved price: the customer agrees to the total after both, and the invoice is that total', async ({ page, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  test.setTimeout(180_000);
  // The answers by link before this one are many from one address: the link page allows ten a minute from one
  // address ("Please wait a moment, then try again."), so this one waits out that minute first.
  await new Promise((r) => setTimeout(r, 61_000));
  const job = await jobAwaitingAnswer('DV', { customerEmail: CUSTOMER.email, lines: [{ description: 'Full service', amount: 20_000 }] });
  // ₦20,000 less a ₦2,000 discount, plus 7.5% VAT on the rest: ₦19,350 (as approved by the MD).
  await db().estimate.update({ where: { jobCardId: job.id }, data: { discountAmount: 2_000, discountReason: 'Loyal customer', discountApprovedAt: new Date(), discountApprovedById: S.ownerId, vatRate: 7.5 } });
  const link = await approvalLink(job.id);
  await page.goto(`${WEB}/estimate/approve/${link.token}`);
  await expect(amount(page, '₦19,350.00')).toBeVisible();
  await approveButton(page).click();
  await expect(page.getByTestId('estimate-answer-done')).toBeVisible({ timeout: 30_000 });
  expect(await approvedNaira(job.id), 'the price agreed is after the discount and VAT').toBe(19_350);
  // The work is finished; the invoice comes out at exactly what was agreed (inside the price: nothing refused).
  await db().jobCard.update({ where: { id: job.id }, data: { status: 'READY_FOR_COLLECTION', completedAt: new Date(), workStartedAt: new Date() } });
  await as(page, SOLO_DESK);
  await open(page, job.url);
  await page.getByTestId('invoice-panel').getByRole('button', { name: 'Issue invoice' }).click();
  await waitOutcome(page, /status=invoice-issued/);
  const inv = await db().invoice.findUniqueOrThrow({ where: { jobCardId: job.id }, select: { total: true, discountAmount: true, vatAmount: true } });
  expect(Number(inv.total)).toBe(19_350);
  expect(Number(inv.discountAmount)).toBe(2_000);
  expect(Number(inv.vatAmount)).toBe(1_350);
});

test('a revision sent back and approved again: the customer\u2019s old page is refused and shows the new figure; Yes agrees to it', async ({ page, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  const job = await jobAwaitingAnswer('SB', { customerEmail: PORTAL_CUSTOMER.email, lines: [{ description: 'Full service', amount: 10_000 }], approved: 10_000 });
  const est = await estimateOf(job.id);
  const now = new Date();
  const rev = await db().estimateRevision.create({
    data: {
      estimateId: est.id, number: est.version + 1, reason: 'Timing belt worn', status: 'MD_APPROVED', createdById: S.deskId, submittedAt: now, submittedById: S.deskId, mdApprovedAt: now, mdApprovedById: S.ownerId, customerNotifiedAt: now,
      lines: { create: [{ type: 'LABOUR', description: 'Timing belt', exactQuantity: 1, unitPrice: 12_000, amount: 12_000, enteredById: S.deskId }] },
    },
    select: { id: true, lines: { select: { id: true } } },
  });
  await customerSignedIn(page, PORTAL_CUSTOMER);
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${job.id}`);
  await expect(amount(page, '₦12,000.00')).toBeVisible();
  // The MD sends it back, the price is corrected to ₦13,000, and the MD approves it again (written straight in, as the
  // revision screen does: back to a draft, then approved and sent again).
  await db().estimateRevision.update({ where: { id: rev.id }, data: { status: 'DRAFT', submittedAt: null, mdApprovedAt: null, mdApprovedById: null, mdReturnReason: 'Use the dealer price' } });
  await db().estimateRevisionLine.update({ where: { id: rev.lines[0]!.id }, data: { unitPrice: 13_000, amount: 13_000 } });
  await db().estimateRevision.update({ where: { id: rev.id }, data: { status: 'MD_APPROVED', submittedAt: new Date(), submittedById: S.deskId, mdApprovedAt: new Date(), mdApprovedById: S.ownerId, mdReturnReason: null, customerNotifiedAt: new Date() } });
  await refusedThenShown(page, () => approveExtra(page).click(), '₦13,000.00');
  expect((await db().estimateRevision.findUniqueOrThrow({ where: { id: rev.id }, select: { customerApprovedAt: true } })).customerApprovedAt, 'nothing stored').toBeNull();
  await approveExtra(page).click();
  await expect(page.getByTestId('estimate-answer-done')).toBeVisible({ timeout: 30_000 });
  expect(await approvedNaira(job.id), 'the approved price grows by the figure the customer saw').toBe(23_000);
});
