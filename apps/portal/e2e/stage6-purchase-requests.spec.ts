import { test, expect, type Page } from '@playwright/test';
import { unzipSync, strFromU8 } from 'fflate';
import { readFileSync } from 'node:fs';
import { PORTAL_CUSTOMER, SOLO_DESK, SOLO_OWNER, ORGANISATION_SLUG } from './people';
const REFUSED = "You don't have access to this page";
import { as, open, waitOutcome, latestMail } from './helpers';
import { db, freshVehicle, resetCustomerAccount } from './db';
import { WEB, customerSignedIn, websiteUp } from './customer';
import { expectStatus, jcForm, recordPayment } from './workflows';

/**
 * Stage 6, Purchase Requests and profit, on one job as the two people who
 * run D'Phoenix use them:
 *  - before the customer approves, the MD raises a Part (bought outside)
 *    request with a reason (the expected profit shows at once); once the
 *    customer approves the job waits for that part (Awaiting parts);
 *  - Front Desk raises an Outside job request: the line's selling price
 *    locks; Front Desk sees the selling price and the cash, never the
 *    profit (the MD's alone);
 *  - the MD approves (Front Desk's own try and a technician's are refused on
 *    the server);
 *  - Front Desk gives the cash with the collector and prints the Purchase
 *    Slip; the purchases are retired with the change and a receipt photo;
 *    one cost above the cash waits for the MD (refused to Front Desk on the
 *    server) and the MD approves the extra, paid by transfer like the cash;
 *  - the requests list shows the expected profit while open, the actual
 *    profit once retired and none for a request turned down (the MD only);
 *  - the reconciliation and profit on the job card; the reports on screen,
 *    in Excel and as PDF;
 *  - Front Desk and a technician are refused the MD's parts (pages, the PDF
 *    and the receipt photo too), and the customer's views show no cost,
 *    profit or Purchase Request.
 * Each new page and action is tried by the MD, the Administrator, the
 * Manager, Accounts, a technician and the receptionist (allowed and
 * refused: "You don't have access to this page"). Lists page at 25 or 50
 * with a search; money forms show they are saving and cannot be sent twice.
 * The new screens are checked at phone width (screenshots with STAGE_SHOTS_DIR).
 */
test.describe.configure({ mode: 'serial' });

const J = { url: '', id: '', number: '', plate: '', invoiceId: '' };
const A = { id: '', ref: '' }; // the part bought outside
const B = { id: '', ref: '' }; // the outside job, which costs more than the cash
const C = { id: '', ref: '' }; // a request on the labour line, turned down
const people = [SOLO_DESK.email, SOLO_OWNER.email];
const TECH_EMAIL = 'staff-e2e-solo-tech@no-login.invalid';
const COLLECTOR = 'Bayo Bench';
const SHOTS = process.env.STAGE_SHOTS_DIR;
const LINES = { part: 'Alternator (rebuilt)', job: 'Machining the cylinder head', labour: 'Fitting and testing' };
let techId = '';
let receiptId = '';
let since = 0;

test.beforeAll(async () => {
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: true } });
  const org = await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true } });
  techId = (await db().user.upsert({
    where: { email: TECH_EMAIL },
    create: { email: TECH_EMAIL, fullName: COLLECTOR, organisationId: org.id, accountType: 'EMPLOYEE', hasLogin: false, emailVerified: false, isActive: true },
    update: { isActive: true },
    select: { id: true },
  })).id;
  // The technician picker offers staff with the Technician role, never arbitrary staff records.
  const techRole = await db().role.findUniqueOrThrow({ where: { organisationId_slug: { organisationId: org.id, slug: 'technician' } }, select: { id: true } });
  await db().userRole.upsert({ where: { userId_roleId: { userId: techId, roleId: techRole.id } }, create: { userId: techId, roleId: techRole.id }, update: {} });
  // One approval (the MD's): the Finance check stays off.
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { estimateNeedsMdApproval: false, frontDeskSeesMoney: true, depositRequired: false, purchaseFinanceReview: false } });
  await resetCustomerAccount(PORTAL_CUSTOMER.email, PORTAL_CUSTOMER.password);
  J.plate = (await freshVehicle('S6', { customerEmail: PORTAL_CUSTOMER.email })).plate;
  since = Date.now();
});
test.afterAll(async () => {
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: false } });
});

async function phone(page: Page, path: string, shot?: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, path);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over, `${path} fits a phone`).toBeLessThanOrEqual(1);
  if (SHOTS && shot) await page.screenshot({ path: `${SHOTS}/${shot}.png`, fullPage: true });
  await page.setViewportSize({ width: 1280, height: 800 });
}

/** A real JPEG drawn in the page, so the browser can shrink it like a phone photo. */
async function receiptPhoto(page: Page): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
  const b64 = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 1600; c.height = 2000;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#f4f1e8'; ctx.fillRect(0, 0, 1600, 2000);
    ctx.fillStyle = '#222'; ctx.fillRect(200, 200, 1200, 80); ctx.fillRect(200, 400, 900, 60);
    return c.toDataURL('image/jpeg', 0.9).split(',')[1]!;
  });
  return { name: 'receipt.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') };
}

/**
 * Posts a form's server action as the person signed in on `page`, the way a
 * browser without JavaScript would: proves the SERVER refuses, not just that
 * the button is hidden. `fields` are the form's hidden fields (its action id among them).
 */
async function postAction(page: Page, path: string, fields: Record<string, string>) {
  const origin = new URL(page.url()).origin;
  return page.request.post(path, { multipart: fields, headers: { Origin: origin }, maxRedirects: 0 });
}
/** The hidden action-id field of the form inside `scope` (the MD's own page). */
async function actionFields(page: Page, scopeTestId: string, formIndex = 0): Promise<Record<string, string>> {
  const form = page.getByTestId(scopeTestId).locator('form').nth(formIndex).or(page.locator(`form[data-testid="${scopeTestId}"]`)).first();
  const inputs = await form.locator('input[type="hidden"]').evaluateAll((els) => els.map((e) => [(e as HTMLInputElement).name, (e as HTMLInputElement).value] as [string, string]));
  const out = Object.fromEntries(inputs.filter(([n]) => n));
  expect(Object.keys(out).some((k) => k.startsWith('$ACTION_ID_')), 'the form carries its action id').toBe(true);
  return out;
}

async function openJob(page: Page): Promise<string> {
  await page.goto('/workshop/job-cards');
  const form = jcForm(page, 'Open Job Card');
  const reveal = page.getByRole('button', { name: 'Open a new Job Card' });
  if (await reveal.isVisible().catch(() => false)) {
    await expect(async () => {
      if (!(await form.isVisible()) && (await reveal.isVisible())) await reveal.click();
      await expect(form).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 30_000 });
  }
  await form.getByPlaceholder('Search by name, email, or phone…').fill(PORTAL_CUSTOMER.name);
  await page.getByRole('option', { name: new RegExp(PORTAL_CUSTOMER.name) }).first().click();
  const vehicle = form.locator('select[name="vehicleId"]');
  await expect(vehicle.locator('option', { hasText: J.plate })).toHaveCount(1);
  await vehicle.selectOption((await vehicle.locator('option', { hasText: J.plate }).first().getAttribute('value'))!);
  await form.locator('select[name="technicianId"]').selectOption(techId);
  await form.locator('input[name="mileageAtCheckIn"]').fill('88000');
  await form.locator('input[name="complaints"]').first().fill('Battery not charging; head gasket leaking');
  await form.getByRole('button', { name: 'Open Job Card' }).click();
  await waitOutcome(page, /\/workshop\/job-cards\/[^/?]+\?status=job_card_created/);
  const url = new URL(page.url()).pathname;
  const accept = page.getByTestId('technician-answer').getByRole('button', { name: /^Accept for / });
  if (await accept.isVisible().catch(() => false)) { await accept.click(); await waitOutcome(page, /status=technician-accepted/); }
  return url;
}

test('the estimate: a part bought outside, an outside job and labour; only once the customer approves can Front Desk raise a Purchase Request', async ({ page }) => {
  await as(page, SOLO_DESK);
  J.url = await openJob(page);
  J.id = J.url.split('/').pop()!;
  J.number = (await db().jobCard.findUniqueOrThrow({ where: { id: J.id }, select: { jobNumber: true } })).jobNumber;

  const editor = page.getByTestId('estimate-editor');
  await expect(editor).toBeVisible();
  const lines: [string, number, string][] = [[LINES.part, 60_000, 'Part'], [LINES.job, 40_000, 'External'], [LINES.labour, 20_000, 'Labour']];
  for (const [i, [description, price, type]] of lines.entries()) {
    const n = i + 1;
    if (i > 0) await editor.getByRole('button', { name: '+ Add a line' }).click();
    await editor.getByLabel(`Line ${n} description`).fill(description);
    await editor.getByLabel(`Line ${n} quantity`).fill('1');
    await editor.getByLabel(`Line ${n} unit price`).fill(String(price));
    await editor.getByLabel(`Line ${n} type`).selectOption(type);
  }
  await editor.getByRole('button', { name: 'Save estimate' }).click();
  await expect(editor.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Approve estimate', exact: true }).click();
  await waitOutcome(page, /status=estimate-approved-alone/);
  await page.getByRole('button', { name: 'Send estimate', exact: true }).click();
  await expect(page.getByTestId('estimate-sent')).toBeVisible();

  // Row 19: no go-ahead yet. The Front Desk may still raise one: a one-line warning, recorded; the MD approves the cash.
  await page.getByTestId('open-purchases').click();
  await page.waitForURL(/\/purchases$/);
  await expect(page.getByTestId('purchase-not-approved')).toContainText('it is recorded, and the MD still approves the cash');
  const deskPart = page.getByTestId('purchase-line').filter({ hasText: LINES.part });
  await deskPart.getByText('Raise a Purchase Request').click();
  await expect(deskPart.getByTestId('purchase-before-go-ahead')).toContainText('The customer has not given the go-ahead yet');
  await expect(deskPart.getByLabel('Why now? (optional)')).not.toHaveAttribute('required', /.*/);
  await as(page, SOLO_OWNER);
  await open(page, `${J.url}/purchases`);
  // The MD raises the part now (it is scarce), with the reason; the expected profit shows at once (item 32).
  const mdPart = page.getByTestId('purchase-line').filter({ hasText: LINES.part });
  await mdPart.getByText('Raise a Purchase Request').click();
  const mf = mdPart.getByTestId('purchase-raise-form');
  await mf.getByLabel('Cash needed (₦)').fill('45000');
  await expect(mf.getByTestId('purchase-expected-profit')).toContainText('Selling price ₦60,000.00 · expected profit ₦15,000.00 (25.0%)');
  await mf.getByLabel('Why now? (optional)').fill('Alternators are scarce; the customer agreed on the phone');
  await mf.getByLabel('Where from, or a note (optional)').fill('Ladipo market');
  await mf.getByRole('button', { name: 'Raise the Purchase Request' }).click();
  await waitOutcome(page, /status=raised/);
  await expect(mdPart).toContainText('price locked');
  const a = await db().externalProcurementRequest.findFirstOrThrow({ where: { jobCardId: J.id }, select: { id: true, referenceNumber: true, status: true, overrideReason: true } });
  expect(a.status, 'the MD’s own request is approved at once').toBe('APPROVED');
  expect(a.overrideReason).toContain('scarce');
  // On the MD's page of skipped steps, with the reason.
  expect(await db().auditLog.count({ where: { action: 'step.skipped', entityId: J.id, metadata: { path: ['kind'], equals: 'purchase-before-go-ahead' } } })).toBe(1);
  Object.assign(A, { id: a.id, ref: a.referenceNumber });
  // Still waiting for the customer: the job is not moved.
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: J.id }, select: { status: true } })).status).toBe('AWAITING_CUSTOMER_APPROVAL');

  // The customer agrees by phone (recorded by Front Desk, Stage 5's one control): work starts, and the job waits for the part being bought.
  await as(page, SOLO_DESK);
  await open(page, J.url);
  const go = page.getByTestId('continue-without-customer');
  await go.getByLabel(/Customer agreed by phone or in person/).check();
  await go.getByLabel('Note (optional)').fill(`Spoke with ${PORTAL_CUSTOMER.name} on WhatsApp`);
  await go.getByRole('button', { name: 'Continue the job' }).click();
  await waitOutcome(page, /status=continued_agreed/);
  await expectStatus(page, 'Awaiting Parts');
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: J.id }, select: { status: true } })).status).toBe('AWAITING_PARTS');
});

test('Front Desk raises an Outside job request: the price locks; Front Desk sees the selling price and the cash, never the profit', async ({ page }) => {
  await as(page, SOLO_DESK);
  await open(page, `${J.url}/purchases`);
  await expect(page.getByTestId('purchase-not-approved')).toHaveCount(0);
  await expect(page.getByTestId('purchase-line').filter({ hasText: LINES.part }).getByTestId('line-request-link')).toBeVisible();

  const job = page.getByTestId('purchase-line').filter({ hasText: LINES.job });
  await job.getByText('Raise a Purchase Request').click();
  const jf = job.getByTestId('purchase-raise-form');
  await expect(jf.getByLabel('Outside job')).toBeChecked();
  await jf.getByLabel('Cash needed (₦)').fill('30000');
  // The locked selling price, never the profit (only the MD sees profit).
  await expect(jf.getByTestId('purchase-expected-profit')).toHaveText('Selling price ₦40,000.00');
  await expect(jf).not.toContainText(/profit|10,000/i);
  await jf.getByRole('button', { name: 'Raise the Purchase Request' }).click();
  await waitOutcome(page, /status=raised/);
  await expect(job).toContainText('price locked');

  const reqs = await db().externalProcurementRequest.findMany({ where: { jobCardId: J.id }, orderBy: { createdAt: 'asc' }, select: { id: true, referenceNumber: true, status: true, purchaseType: true, sellingPrice: true, estimatedAmount: true } });
  expect(reqs.map((r) => [r.purchaseType, r.status, Number(r.sellingPrice), Number(r.estimatedAmount)])).toEqual([['PART', 'APPROVED', 60_000, 45_000], ['OUTSIDE_JOB', 'PENDING_MANAGER_APPROVAL', 40_000, 30_000]]);
  expect(reqs[0]!.id).toBe(A.id);
  Object.assign(B, { id: reqs[1]!.id, ref: reqs[1]!.referenceNumber });
  expect(A.ref).toMatch(/^EPR-\d{4}-\d{6}$/);
  // The job still waits for the parts (EJO 100's Awaiting parts), until both are retired.
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: J.id }, select: { status: true } })).status).toBe('AWAITING_PARTS');

  // No profit for Front Desk anywhere: the job's purchases, the list and each request.
  await expect(page.getByTestId('job-purchase-request')).toHaveCount(2);
  await expect(page.getByTestId('job-purchase-requests')).not.toContainText(/profit/i);
  await open(page, '/workshop/purchase-requests?show=all');
  await expect(page.getByTestId('purchase-row').filter({ hasText: A.ref })).toContainText('₦45,000.00');
  await expect(page.getByTestId('purchase-list')).not.toContainText(/profit/i);
  await expect(page.getByTestId('purchase-row-profit')).toHaveCount(0);

  // The labour line is free; the two bought lines show their requests on the job card.
  await open(page, `${J.url}/purchases`);
  await expect(page.getByTestId('purchase-line').filter({ hasText: LINES.labour }).getByText('Raise a Purchase Request')).toBeVisible();
  await open(page, J.url);
  await expect(page.getByTestId('job-purchases-panel').getByTestId('job-purchase-row')).toHaveCount(2);
  // Front Desk waits for the MD: no approve button, and no profit on the request.
  await open(page, `/workshop/purchase-requests/${B.id}`);
  await expect(page.getByTestId('purchase-waiting-md')).toBeVisible();
  await expect(page.getByTestId('purchase-approve')).toHaveCount(0);
  await expect(page.getByTestId('purchase-selling')).toHaveText('₦40,000.00');
  await expect(page.getByTestId('purchase-expected')).toHaveCount(0);
  await expect(page.getByTestId('purchase-facts')).not.toContainText(/profit/i);
});

test('the MD approves; Front Desk or a technician posting the approval is refused on the server', async ({ page }) => {
  await as(page, SOLO_OWNER);
  await open(page, '/workshop/purchase-requests?show=all');
  await expect(page.getByTestId('purchase-row').filter({ hasText: B.ref }).getByTestId('purchase-row-profit')).toHaveText('Expected profit ₦10,000.00 (25.0%)');
  await open(page, `/workshop/purchase-requests/${B.id}`);
  await expect(page.getByTestId('purchase-expected')).toContainText('₦10,000.00');
  const approve = await actionFields(page, 'purchase-approve');

  await as(page, SOLO_DESK);
  await open(page, `/workshop/purchase-requests/${B.id}`);
  const res = await postAction(page, `/workshop/purchase-requests/${B.id}`, approve);
  expect(res.headers()['location'] ?? '', 'sent back with the refusal').toContain('error=');
  // A technician: a plain refusal too (not a server error), and nothing changes.
  await as(page, 'technician');
  await open(page, '/workshop');
  const tech = await postAction(page, `/workshop/purchase-requests/${B.id}`, approve);
  expect(tech.status(), 'a refusal, not a server error').toBeLessThan(500);
  expect(tech.headers()['location'] ?? '').toContain('error=');
  expect((await db().externalProcurementRequest.findUniqueOrThrow({ where: { id: B.id }, select: { status: true } })).status).toBe('PENDING_MANAGER_APPROVAL');

  await as(page, SOLO_OWNER);
  await open(page, `/workshop/purchase-requests/${B.id}`);
  await page.getByTestId('purchase-approve').getByRole('button', { name: 'Approve', exact: true }).click();
  await waitOutcome(page, /status=approved/);
  await expect(page.getByTestId('purchase-approved-by')).toContainText(SOLO_OWNER.name);
  await open(page, `/workshop/purchase-requests/${A.id}`);
  await expect(page.getByTestId('purchase-approved-by')).toContainText(SOLO_OWNER.name);
});

test('Front Desk gives the cash with the collector; the Purchase Slip prints', async ({ page }) => {
  await as(page, SOLO_DESK);
  for (const [r, method] of [[A, 'CASH'], [B, 'TRANSFER']] as const) {
    await open(page, `/workshop/purchase-requests/${r.id}`);
    const form = page.getByTestId('purchase-give-cash');
    await form.locator(`input[name="method"][value="${method}"]`).check();
    await expect(form.locator('#collector')).toHaveAttribute('data-search', 'person');
    await form.locator('#collector').selectOption(techId);
    if (method === 'TRANSFER') await form.locator('#reference').fill('TRF-881');
    await form.getByRole('button', { name: 'Cash given' }).click();
    await waitOutcome(page, /status=cash-given/);
    await expect(page.getByTestId('purchase-collector')).toHaveText(COLLECTOR);
  }
  await open(page, `/workshop/purchase-requests/${A.id}`);
  const href = await page.getByTestId('print-purchase-slip').getAttribute('href');
  await open(page, href!);
  const slip = page.getByTestId('purchase-slip');
  await expect(slip.getByTestId('slip-job')).toHaveText(J.number);
  await expect(slip.getByTestId('slip-item')).toContainText(`Part (bought outside): ${LINES.part}`);
  await expect(slip.getByTestId('slip-amount')).toHaveText('₦45,000.00');
  await expect(slip.getByTestId('slip-collector')).toHaveText(COLLECTOR);
  await expect(slip.getByTestId('slip-approver')).toHaveText(SOLO_OWNER.name);
  await expect(slip.getByText('Signature and date')).toHaveCount(3);
});

test('retiring: the change and a receipt photo; a cost above the cash waits for the MD (Front Desk refused on the server)', async ({ page }) => {
  await as(page, SOLO_DESK);
  // The part: ₦42,000 spent of ₦45,000; ₦2,000 back so far (₦1,000 still out with the collector).
  await open(page, `/workshop/purchase-requests/${A.id}`);
  let form = page.getByTestId('purchase-retire-form');
  await form.getByLabel('Actually spent (₦)').fill('42000');
  await form.getByLabel('Change brought back (₦)').fill('2000');
  await expect(form.getByTestId('purchase-retire-hint')).toContainText('₦3,000.00 was left; ₦1,000.00 is still to come back.');
  await form.getByLabel('Photo of the receipt (optional)').setInputFiles(await receiptPhoto(page));
  await form.getByRole('button', { name: 'Retire the purchase' }).click();
  await waitOutcome(page, /status=retired(&|$)/);
  await expect(page.getByTestId('purchase-actual')).toHaveText('₦42,000.00');
  await expect(page.getByTestId('purchase-change')).toHaveText('₦2,000.00');
  await expect(page.getByTestId('purchase-outstanding')).toHaveText('₦1,000.00');
  const a = await db().externalProcurementRequest.findUniqueOrThrow({ where: { id: A.id }, select: { receiptPhotoId: true } });
  receiptId = a.receiptPhotoId!;
  expect(receiptId).toBeTruthy();
  expect((await page.request.get(`/api/job-cards/${J.id}/photos/${receiptId}`)).status()).toBe(200);
  // The receipt is not one of the job's work photos.
  expect(await db().jobCardPhoto.findUniqueOrThrow({ where: { id: receiptId }, select: { stage: true } })).toEqual({ stage: 'PURCHASE' });

  // The outside job: ₦32,000 spent of ₦30,000 given.
  await open(page, `/workshop/purchase-requests/${B.id}`);
  form = page.getByTestId('purchase-retire-form');
  await form.getByLabel('Actually spent (₦)').fill('32000');
  await expect(form.getByTestId('purchase-retire-hint')).toContainText('It cost ₦2,000.00 more than the cash given. The MD approves the extra.');
  await form.getByRole('button', { name: 'Retire the purchase' }).click();
  await waitOutcome(page, /status=retired-excess/);
  await expect(page.getByTestId('purchase-excess-waiting')).toBeVisible();
  await expect(page.getByTestId('purchase-excess-decide')).toHaveCount(0);

  // The MD's form, posted by Front Desk: refused on the server.
  await as(page, SOLO_OWNER);
  await open(page, `/workshop/purchase-requests/${B.id}`);
  const decide = await actionFields(page, 'purchase-excess-decide');
  await as(page, SOLO_DESK);
  await open(page, `/workshop/purchase-requests/${B.id}`);
  const res = await postAction(page, `/workshop/purchase-requests/${B.id}`, { ...decide, decision: 'APPROVE' });
  expect(res.headers()['location'] ?? '').toContain('error=');
  expect((await db().externalProcurementRequest.findUniqueOrThrow({ where: { id: B.id }, select: { excessStatus: true } })).excessStatus).toBe('PENDING');

  await as(page, SOLO_OWNER);
  await open(page, `/workshop/purchase-requests/${B.id}`);
  // How the extra is paid: the way the cash was given (a transfer) unless the MD says otherwise.
  await expect(page.getByTestId('purchase-excess-decide').locator('input[name="method"][value="TRANSFER"]')).toBeChecked();
  await page.getByTestId('purchase-excess-decide').getByRole('button', { name: 'Approve the extra' }).click();
  await waitOutcome(page, /status=excess-approved/);
  await expect(page.getByTestId('purchase-excess')).toContainText('approved and paid to the collector');
  await expect(page.getByTestId('purchase-movements')).toContainText('Extra paid (cost above the cash)');
  expect(await db().purchaseCashMovement.findMany({ where: { requestId: B.id, kind: 'EXTRA_PAID' }, select: { method: true, amount: true } })).toEqual([{ method: 'TRANSFER', amount: expect.anything() }]);
  // Both retired: the job is back in progress.
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: J.id }, select: { status: true } })).status).toBe('IN_PROGRESS');

  // The lines take their cost from the purchases.
  await open(page, `${J.url}/purchases`);
  await expect(page.getByTestId('purchase-line').filter({ hasText: LINES.part }).getByTestId('line-cost')).toHaveText('Cost ₦42,000.00 (from the purchase)');
  await expect(page.getByTestId('purchase-line').filter({ hasText: LINES.job }).getByTestId('line-cost')).toHaveText('Cost ₦32,000.00 (from the purchase)');
  // Retired: the actual profit (the selling price less what it cost), for the MD.
  await expect(page.getByTestId('job-purchase-request').filter({ hasText: A.ref }).getByTestId('purchase-row-profit')).toHaveText('Profit ₦18,000.00 (30.0%)');
  await open(page, `/workshop/purchase-requests/${A.id}`);
  await expect(page.getByTestId('purchase-profit')).toContainText('₦18,000.00');
  await expect(page.getByTestId('purchase-expected')).toContainText('₦15,000.00');
});

test('a request turned down: the job goes back in progress, and the list shows the profit only where there is one', async ({ page }) => {
  await as(page, SOLO_OWNER);
  await open(page, `${J.url}/purchases`);
  const labour = page.getByTestId('purchase-line').filter({ hasText: LINES.labour });
  await labour.getByText('Raise a Purchase Request').click();
  const f = labour.getByTestId('purchase-raise-form');
  await f.getByLabel('Outside job').check();
  await f.getByLabel('Cash needed (₦)').fill('5000');
  await f.getByRole('button', { name: 'Raise the Purchase Request' }).click();
  await waitOutcome(page, /status=raised/);
  const c = await db().externalProcurementRequest.findFirstOrThrow({ where: { jobCardId: J.id, id: { notIn: [A.id, B.id] } }, select: { id: true, referenceNumber: true } });
  Object.assign(C, { id: c.id, ref: c.referenceNumber });
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: J.id }, select: { status: true } })).status, 'raising one: the job waits for it').toBe('AWAITING_PARTS');

  await open(page, '/workshop/purchase-requests?show=all');
  const row = (ref: string) => page.getByTestId('purchase-row').filter({ hasText: ref });
  await expect(row(C.ref).getByTestId('purchase-row-profit')).toHaveText('Expected profit ₦15,000.00 (75.0%)');
  await expect(row(A.ref).getByTestId('purchase-row-profit')).toHaveText('Profit ₦18,000.00 (30.0%)');
  await expect(row(B.ref).getByTestId('purchase-row-profit')).toHaveText('Profit ₦8,000.00 (20.0%)');

  await open(page, `/workshop/purchase-requests/${C.id}`);
  await page.getByText('Turn it down', { exact: true }).first().click();
  await page.locator('#reject-reason').fill('We will do the work in-house');
  await page.getByRole('button', { name: 'Turn it down' }).click();
  await waitOutcome(page, /status=rejected/);
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: J.id }, select: { status: true } })).status, 'turned down: back in progress').toBe('IN_PROGRESS');
  await expect(page.getByTestId('purchase-expected')).toHaveCount(0);
  await open(page, '/workshop/purchase-requests?show=all');
  await expect(row(C.ref)).toContainText('Rejected');
  await expect(row(C.ref).getByTestId('purchase-row-profit')).toHaveCount(0);
});

test('the reconciliation and profit on the job card (the MD only)', async ({ page }) => {
  await as(page, SOLO_DESK);
  await open(page, J.url);
  await expect(page.getByTestId('open-reconciliation-job')).toHaveCount(0);
  await open(page, `${J.url}/reconciliation`);
  await expect(page.getByRole('heading', { name: REFUSED })).toBeVisible();
  await expect(page.getByTestId('recon-figures')).toHaveCount(0);

  await as(page, SOLO_OWNER);
  await open(page, J.url);
  await page.getByTestId('open-reconciliation-job').click();
  await page.waitForURL(/\/reconciliation$/);
  await expect(page.getByTestId('recon-charged')).toHaveText('₦120,000.00');
  await expect(page.getByTestId('recon-cost')).toHaveText('₦74,000.00');
  await expect(page.getByTestId('recon-profit')).toHaveText('₦46,000.00');
  await expect(page.getByTestId('recon-margin')).toHaveText('38.3%');
  const part = page.getByTestId('recon-row').filter({ hasText: LINES.part });
  for (const v of ['₦60,000.00', '₦45,000.00', '₦42,000.00', '₦2,000.00', '₦18,000.00']) await expect(part).toContainText(v);
  await expect(page.getByTestId('recon-row').filter({ hasText: LINES.job })).toContainText('₦8,000.00');
  await expect(page.getByTestId('recon-notes')).toContainText('1 line has no cost price');
});

test('the MD’s reports: profit per job, vehicle, customer and month; daily cash; cash outstanding; Excel and PDF', async ({ page }) => {
  // Invoiced (Stage 3 and 5 cover the steps to here), and ₦50,000 paid in cash.
  await db().jobCard.update({ where: { id: J.id }, data: { status: 'READY_FOR_COLLECTION', completedAt: new Date() } });
  await db().jobCardQualityCheck.upsert({ where: { jobCardId: J.id }, create: { jobCardId: J.id, checkedByName: SOLO_OWNER.name, submittedAt: new Date(), passedAt: new Date(), mileageOut: 88010 }, update: { passedAt: new Date() } });
  await as(page, SOLO_DESK);
  await open(page, J.url);
  await page.getByRole('button', { name: 'Issue invoice' }).click();
  await waitOutcome(page, /status=invoice-issued/);
  J.invoiceId = (await db().invoice.findFirstOrThrow({ where: { jobCardId: J.id }, select: { id: true } })).id;
  await recordPayment(page, 50_000, 'CASH');

  // Front Desk: no reports.
  await open(page, '/workshop');
  await expect(page.getByRole('link', { name: /Profit and cash/ })).toHaveCount(0);
  await open(page, '/workshop/profit');
  await expect(page.getByRole('heading', { name: REFUSED })).toBeVisible();
  await expect(page.getByTestId('profit-figures')).toHaveCount(0);
  expect((await page.request.get('/api/reports/profit?tab=profit')).status()).toBe(403);

  await as(page, SOLO_OWNER);
  await open(page, '/workshop');
  await page.getByRole('link', { name: /Profit and cash/ }).first().click();
  await page.waitForURL(/\/workshop\/profit/);
  const row = page.getByTestId('profit-row').filter({ hasText: J.number });
  await expect(row).toContainText('₦120,000.00');
  await expect(row).toContainText('₦74,000.00');
  await expect(row).toContainText('₦46,000.00');
  await expect(row).toContainText('38.3%');
  await page.getByTestId('profit-by-vehicle').click();
  await expect(page.getByTestId('profit-row').filter({ hasText: J.plate })).toContainText('₦46,000.00');
  await page.getByTestId('profit-by-customer').click();
  await expect(page.getByTestId('profit-row').filter({ hasText: PORTAL_CUSTOMER.name }).first()).toBeVisible();
  await page.getByTestId('profit-by-month').click();
  await expect(page.getByTestId('profit-row').first()).toBeVisible();
  await page.getByTestId('profit-by-job').click();
  // The date boxes start with the period shown (this month so far), and the page prints days as dd/mm/yyyy.
  await expect(page.locator('#from')).toHaveValue(/^\d{4}-\d{2}-01$/);
  await expect(page.locator('#to')).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
  const [y, m] = (await page.locator('#from').inputValue()).split('-');
  await expect(page.getByTestId('profit-period')).toContainText(`Jobs invoiced 01/${m}/${y} to `);
  await expect(page.getByTestId('profit-period')).toHaveText(/\d{2}\/\d{2}\/\d{4} to \d{2}\/\d{2}\/\d{4}\.$/);

  // Excel: the same rows.
  await page.getByRole('button', { name: 'Excel', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /^Excel \(\.xlsx\)(?!,)/ }).click();
  const textOf = (file: Uint8Array) => {
    const x = unzipSync(file);
    const sheets = Object.keys(x).filter((k) => k.startsWith('xl/worksheets/')).map((k) => strFromU8(x[k]!)).join('\n');
    return `${sheets}${x['xl/sharedStrings.xml'] ? strFromU8(x['xl/sharedStrings.xml']) : ''}`;
  };
  let excel = textOf(new Uint8Array(readFileSync((await (await download).path())!)));
  // The test servers cut an export into parts of a few rows (EXPORT_PART_MAX_ROWS): the other jobs invoiced this
  // month by earlier specs push the total row into a later part. Take every part, as the "Download part N" button does.
  const exportLink = page.getByRole('status').getByRole('link', { name: /^EXP-\d{4}-\d{6}$/ });
  await expect(exportLink).toBeVisible();
  const exportId = (await exportLink.getAttribute('href'))!.split('/').pop()!;
  for (let part = 2; part < 50; part++) {
    const next = await page.request.get(`/data-exchange/exports/${exportId}/download`);
    if (next.status() !== 200) break;
    excel += textOf(new Uint8Array(await next.body()));
  }
  expect(excel).toContain(J.number);
  // …and a total row, as on the PDF.
  expect(excel).toMatch(/>Total</);
  // PDF: on the letterhead.
  for (const tab of ['profit', 'cash', 'outstanding']) {
    const pdf = await page.request.get(`/api/reports/profit?tab=${tab}&download=1`);
    expect(pdf.status(), `${tab} PDF`).toBe(200);
    expect(pdf.headers()['content-type']).toContain('application/pdf');
    expect((await pdf.body()).subarray(0, 4).toString()).toBe('%PDF');
  }
  expect(await page.getByTestId('report-pdf').getAttribute('href')).toContain('/api/reports/profit?');

  // Daily cash: the payment, the cash given, the change and the extra; "Cash only" leaves out the transfer.
  await page.getByTestId('report-tab-cash').click();
  const entries = page.getByTestId('cash-entries');
  for (const t of [`Payment on ${J.number}`, `Cash for ${A.ref}`, `Change back on ${A.ref}`, `Cash for ${B.ref}`, `Extra paid on ${B.ref}`]) await expect(entries).toContainText(t);
  await expect(page.locator('#from')).toHaveValue(/^\d{4}-\d{2}-01$/);
  await expect(page.getByTestId('cash-period')).toHaveText(/\d{2}\/\d{2}\/\d{4} to \d{2}\/\d{2}\/\d{4}\.$/);
  await expect(entries).toContainText(/\d{2}\/\d{2}\/\d{4}, \d{1,2}:\d{2}/);
  await page.getByTestId('cash-only').click();
  await expect(page.getByTestId('cash-entries')).toContainText(`Cash for ${A.ref}`);
  await expect(page.getByTestId('cash-entries')).not.toContainText(`Cash for ${B.ref}`);
  // The extra on B was paid by transfer like its cash: not in the cash-only figures.
  await expect(page.getByTestId('cash-entries')).not.toContainText(`Extra paid on ${B.ref}`);

  // Cash outstanding: ₦1,000.00 still with the collector.
  await page.getByTestId('report-tab-outstanding').click();
  await expect(page.getByTestId('outstanding-row').filter({ hasText: COLLECTOR })).toContainText('₦1,000.00');
});

test('Front Desk and the technician are refused the MD-only parts, on the server too', async ({ page }) => {
  // Front Desk: Purchase Requests yes; the MD's parts no (above: approve, the extra, reconciliation, reports).
  await as(page, SOLO_DESK);
  await open(page, '/workshop/purchase-requests');
  await expect(page.getByRole('link', { name: /Profit and cash/ })).toHaveCount(0);
  expect((await page.request.get('/api/reports/profit?tab=outstanding')).status()).toBe(403);

  // A technician: none of it, not even the receipt photo or the slip (this job is not theirs).
  await as(page, 'technician');
  for (const path of ['/workshop/purchase-requests', `/workshop/purchase-requests/${A.id}`, `${J.url}/purchases`, '/workshop/profit', `${J.url}/reconciliation`]) {
    await open(page, path);
    await expect(page.getByRole('heading', { name: REFUSED }), `${path} is refused`).toBeVisible();
  }
  expect((await page.request.get('/api/reports/profit?tab=profit')).status()).toBe(403);
  expect((await page.request.get(`/api/job-cards/${J.id}/photos/${receiptId}`)).status()).toBe(404);
  const slip = await page.request.get(`/print/purchase-requests/${A.id}`);
  expect(await slip.text()).not.toContain(COLLECTOR);
  await open(page, '/workshop');
  await expect(page.getByRole('link', { name: /Purchase Requests/ })).toHaveCount(0);
});

test('the customer’s views show no cost, profit or Purchase Request', async ({ page, request }) => {
  const NEVER = [/cost/i, /profit/i, /Purchase Request/i, /Purchase Slip/i, /EPR-/, /Outside job/i, /\bStore\b/, /\bExternal\b/, /\bInternal\b/, /42,000/, /45,000/, /32,000/, /30,000/, /46,000/];
  const clean = (where: string, text: string) => { for (const w of NEVER) expect(text, `${where} shows ${w}`).not.toMatch(w); };

  // The vehicle is collected (the collection record prints only then; Stage 3 covers the release steps).
  await db().jobCard.update({ where: { id: J.id }, data: { status: 'CHECKED_OUT', checkedOutAt: new Date(), collectedByName: PORTAL_CUSTOMER.name } });
  // The customer's printed copies and the invoice, as staff print them: each one really prints.
  await as(page, SOLO_DESK);
  for (const path of [`/print/job-cards/${J.id}?variant=client`, `/print/job-cards/${J.id}/estimate?variant=client`, `/print/invoices/${J.invoiceId}`]) {
    await open(page, path);
    await expect(page.locator('body'), `${path} prints`).toContainText(J.number);
    clean(path, await page.locator('body').innerText());
  }
  // The staff copy does carry the references.
  await open(page, `/print/job-cards/${J.id}`);
  await expect(page.locator('body')).toContainText(A.ref);

  // The invoice email.
  const mail = await latestMail(request, PORTAL_CUSTOMER.email, /invoice/i, { since });
  clean('the invoice email', mail.html.replace(/<[^>]+>/g, ' '));

  // The client portal.
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  await customerSignedIn(page, PORTAL_CUSTOMER);
  for (const path of [`/customer-portal/dashboard/services/jc/${J.id}`, `/customer-portal/dashboard/services/jc/${J.id}/invoice`]) {
    await page.goto(`${WEB}${path}`);
    await expect(page.locator('main')).toContainText(J.number);
    clean(path, await page.locator('body').innerText());
  }
});

test('the new screens fit a phone', async ({ page }) => {
  await as(page, SOLO_OWNER);
  await phone(page, `${J.url}/purchases`, 'stage6-job-purchases');
  await phone(page, '/workshop/purchase-requests?show=all', 'stage6-purchase-requests');
  // On a phone the whole card is the tap target, not only its number.
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, '/workshop/purchase-requests?show=all');
  const card = page.getByTestId('purchase-row').filter({ hasText: B.ref });
  // The card may sit below the fold (earlier runs' requests are listed too): bring it on screen, as a thumb would,
  // before tapping by position (a click outside the viewport lands nowhere).
  await card.scrollIntoViewIfNeeded();
  const box = (await card.boundingBox())!;
  expect(box.height, 'the card is thumb-sized').toBeGreaterThanOrEqual(44);
  const amount = (await card.getByTestId('purchase-row-amount').boundingBox())!;
  await page.mouse.click(amount.x + amount.width / 2, amount.y + amount.height / 2);
  await page.waitForURL(new RegExp(`/workshop/purchase-requests/${B.id}$`));
  await open(page, `${J.url}/purchases`);
  const jobCard = page.getByTestId('job-purchase-request').filter({ hasText: A.ref });
  expect((await jobCard.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect((await page.getByTestId('line-request-link').first().boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.setViewportSize({ width: 1280, height: 800 });
  await phone(page, `/workshop/purchase-requests/${A.id}`, 'stage6-purchase-request');
  await phone(page, `${J.url}/reconciliation`, 'stage6-reconciliation');
  await phone(page, '/workshop/profit', 'stage6-profit');
  await phone(page, '/workshop/profit?tab=cash', 'stage6-daily-cash');
  await phone(page, '/workshop/profit?tab=outstanding', 'stage6-cash-outstanding');
});

test('Purchase Requests page at 25 or 50 with a search; the profit list too', async ({ page }) => {
  test.skip(!A.id || !J.id, 'needs the requests above');
  await as(page, SOLO_OWNER);
  await open(page, '/workshop/purchase-requests?show=all');
  await expect(page.getByTestId('purchase-pager')).toBeVisible();
  await page.getByTestId('purchase-search').locator('input[name="q"]').fill(A.ref);
  await page.waitForURL(/[?&]q=/);
  await expect(page.getByTestId('purchase-row').filter({ hasText: A.ref })).toHaveCount(1);
  await expect(page.getByTestId('purchase-row').filter({ hasText: B.ref })).toHaveCount(0);
  // The search keeps the tab; the size is in the address.
  expect(new URL(page.url()).searchParams.get('show')).toBe('all');
  await open(page, '/workshop/purchase-requests?show=all&size=50');
  await expect(page.getByTestId('purchase-row').filter({ hasText: B.ref })).toHaveCount(1);
  await open(page, '/workshop/profit');
  await page.getByTestId('profit-search').locator('input[name="q"]').fill(J.number);
  await page.waitForURL(/[?&]q=/);
  await expect(page.getByTestId('profit-row').filter({ hasText: J.number })).toHaveCount(1);
  await expect(page.getByTestId('profit-pager')).toBeVisible();
});

test('each new page and action, by role: the MD; the Administrator; the Manager; Accounts; a technician; the receptionist', async ({ page }) => {
  test.setTimeout(300_000);
  test.skip(!A.id || !J.id, 'needs the requests above');
  const pages = {
    list: '/workshop/purchase-requests', one: `/workshop/purchase-requests/${A.id}`, job: `${J.url}/purchases`,
    recon: `${J.url}/reconciliation`, profit: '/workshop/profit',
  };
  // Who works Purchase Requests (raise, give the cash, review): the MD, the Administrator and Accounts. Profit: the MD alone.
  const opens: Record<string, (keyof typeof pages)[]> = {
    owner: ['list', 'one', 'job', 'recon', 'profit'],
    'front-desk-admin': ['list', 'one', 'job'],
    'finance-officer': ['list', 'one', 'job'],
    'workshop-manager': [],
    technician: [],
    receptionist: [],
  };
  for (const [role, allowed] of Object.entries(opens)) {
    await as(page, role === 'owner' ? SOLO_OWNER : role === 'front-desk-admin' ? SOLO_DESK : role);
    for (const [key, path] of Object.entries(pages) as [keyof typeof pages, string][]) {
      await open(page, path);
      const refused = page.getByRole('heading', { name: /You don't have access to this page|Page not found/ });
      if (allowed.includes(key)) await expect(refused, `${role} opens ${path}`).toHaveCount(0);
      else await expect(refused.first(), `${role} is refused ${path}`).toBeVisible();
    }
    // The hub offers Purchase Requests only to those who work them, and Profit and cash only to the MD.
    await open(page, '/workshop');
    if (!(await page.getByRole('heading', { name: REFUSED }).count())) {
      await expect(page.getByRole('link', { name: /Purchase Requests/ }), role).toHaveCount(allowed.includes('list') ? 1 : 0);
      await expect(page.getByRole('link', { name: /Profit and cash/ }), role).toHaveCount(allowed.includes('profit') ? 1 : 0);
    }
    // On the request: approving, the extra cost and the profit are the MD's; nobody else gets the form or the figure.
    if (allowed.includes('one') && role !== 'owner') {
      await open(page, pages.one);
      await expect(page.getByRole('button', { name: 'Approve', exact: true }), role).toHaveCount(0);
      await expect(page.getByTestId('purchase-excess-decide'), role).toHaveCount(0);
      await expect(page.locator('main'), role).not.toContainText(/profit/i);
      expect((await page.request.get('/api/reports/profit?tab=profit')).status(), role).toBe(403);
    }
  }
});
