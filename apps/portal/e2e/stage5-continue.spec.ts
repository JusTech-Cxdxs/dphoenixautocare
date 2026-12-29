import { test, expect, type Page, type Request } from '@playwright/test';
import { CUSTOMER, SOLO_DESK, SOLO_OWNER, ORGANISATION_SLUG, who } from './people';
import { as, open, waitOutcome, urlError } from './helpers';
import { db, freshVehicle } from './db';
import { expectStatus, passQc, recordPayment, releaseVehicle, statusPanel } from './workflows';

/**
 * Stage 5 (the owner's decision of 27 December): continuing a job without the customer's approval.
 *  - One tap, two choices, an optional note; the MD and the Front Desk by default, a role the MD switches on, never
 *    a technician: on screen and by a forged request.
 *  - "Customer agreed by phone or in person": a staff-recorded approval of the total shown, never charged above it.
 *  - "MD's instruction": no approval and no price limit; the invoice is prepared from the work done (edited up, down
 *    or left as it is) and issued exactly as shown; the vehicle never leaves before it; the original is kept.
 *  - The MD's "No customer approval" tag, information only; double taps and two people at once record it once.
 */

test.describe.configure({ mode: 'serial' });

const S = { branchId: '', deskId: '', ownerId: '', depositWas: true, rolesWas: [] as string[] };
const people = [SOLO_DESK.email, SOLO_OWNER.email];
const RECEPTIONIST = who('receptionist');
const TECH = who('technician');

test.beforeAll(async () => {
  const prisma = db();
  await prisma.user.updateMany({ where: { email: { in: people } }, data: { isActive: true } });
  const desk = await prisma.user.findUniqueOrThrow({ where: { email: SOLO_DESK.email }, select: { id: true, branchId: true } });
  S.deskId = desk.id;
  S.ownerId = (await prisma.user.findUniqueOrThrow({ where: { email: SOLO_OWNER.email }, select: { id: true } })).id;
  S.branchId = desk.branchId ?? (await prisma.branch.findFirstOrThrow({ where: { businessUnit: { organisation: { slug: ORGANISATION_SLUG } }, type: 'WORKSHOP' }, orderBy: { createdAt: 'asc' }, select: { id: true } })).id;
  const org = await prisma.organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { depositRequired: true, continueWithoutApprovalRoles: true } });
  S.depositWas = org.depositRequired;
  S.rolesWas = org.continueWithoutApprovalRoles;
  // The deposit stays off (the owner's decision); the Front Desk on by default.
  await prisma.organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { depositRequired: false, continueWithoutApprovalRoles: ['front-desk-admin'] } });
});
test.afterAll(async () => {
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { depositRequired: S.depositWas, continueWithoutApprovalRoles: S.rolesWas } });
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: false } });
});

type Job = { id: string; url: string };
const LINES = [{ description: 'Brake pads, front', amount: 12000 }, { description: 'Fitting labour', amount: 5500 }];

/** A job waiting for the customer: its estimate approved by the MD (and sent, unless `sent: false`). */
async function waitingJob(tag: string, o: { sent?: boolean; techId?: string; rework?: 'CHARGED' | 'FREE' | null } = {}): Promise<Job> {
  const prisma = db();
  const customer = await prisma.customer.findUniqueOrThrow({ where: { email: CUSTOMER.email }, select: { id: true } });
  const vehicle = await freshVehicle(tag, { customerEmail: CUSTOMER.email });
  const stamp = Date.now().toString(36).toUpperCase();
  const base = { branchId: S.branchId, customerId: customer.id, vehicleId: vehicle.id, createdById: S.deskId };
  const original = o.rework !== undefined
    ? (await prisma.jobCard.create({ data: { ...base, jobNumber: `JC-E2E-CW-${tag}-O-${stamp}`, status: 'CHECKED_OUT', checkedOutAt: new Date(Date.now() - 86_400_000) }, select: { id: true } })).id
    : null;
  const jc = await prisma.jobCard.create({
    data: {
      ...base, jobNumber: `JC-E2E-CW-${tag}-${stamp}`, status: o.sent === false ? 'CHECKED_IN' : 'AWAITING_CUSTOMER_APPROVAL', mileageAtCheckIn: 64000,
      ...(o.techId ? { assignedTechnicianId: o.techId } : {}),
      ...(original ? { reworkOfId: original, reworkCharge: o.rework ?? null, ...(o.rework ? { reworkDecidedById: S.ownerId, reworkDecidedAt: new Date() } : {}) } : {}),
      complaints: { create: [{ sequenceNumber: 1, description: 'Brakes squeal' }] },
      estimate: {
        create: {
          createdById: S.deskId, status: 'MANAGER_APPROVED', managerApprovedAt: new Date(), managerApprovedById: S.ownerId, vatRate: 0,
          ...(o.sent === false ? {} : { customerNotifiedAt: new Date() }),
          lineItems: { create: LINES.map((l) => ({ type: 'LABOUR' as const, description: l.description, quantity: 1, unitPrice: l.amount, amount: l.amount, enteredById: S.deskId })) },
        },
      },
    },
    select: { id: true },
  });
  return { id: jc.id, url: `/workshop/job-cards/${jc.id}` };
}

const jobOf = (id: string) => db().jobCard.findUniqueOrThrow({
  where: { id },
  select: { status: true, workStartedAt: true, continuedWithoutCustomerHow: true, continuedWithoutCustomerById: true, invoice: { select: { invoiceNumber: true, total: true, lines: true } }, estimate: { select: { id: true, customerApprovedAt: true, customerApprovedVia: true, customerApprovedTotal: true, customerApprovedByStaffId: true, status: true } } },
});
const continuedRows = (id: string) => db().auditLog.count({ where: { entityId: id, action: 'job_card.continued_without_customer' } });

async function readyForCollection(jobCardId: string) {
  await db().jobCard.update({ where: { id: jobCardId }, data: { status: 'READY_FOR_COLLECTION', completedAt: new Date() } });
  await db().jobCardQualityCheck.upsert({
    where: { jobCardId },
    create: { jobCardId, checkedByName: SOLO_OWNER.name, submittedAt: new Date(), passedAt: new Date(), mileageOut: 64010 },
    update: { passedAt: new Date() },
  });
}

/** Press "Continue the job" with a choice; the server action's request is captured so it can be forged later. */
async function pressContinue(page: Page, choice: 'agreed' | 'md', note = ''): Promise<Request> {
  const panel = page.getByTestId('continue-without-customer');
  await expect(panel).toBeVisible();
  await panel.getByLabel(choice === 'agreed' ? /Customer agreed by phone or in person/ : /MD.s instruction/).check();
  if (note) await panel.getByLabel('Note (optional)').fill(note);
  const press = page.waitForRequest((q) => q.method() === 'POST' && Boolean(q.headers()['next-action']), { timeout: 60_000 });
  await panel.getByRole('button', { name: 'Continue the job' }).click();
  return press;
}

/** The captured press sent again by whoever is signed in, for another job and choice: what a forged request does. */
async function forge(page: Page, captured: Request, job: Job, choice: 'CUSTOMER_AGREED' | 'MD_INSTRUCTION'): Promise<string> {
  const field = (name: string, value: string, body: string) => body.replace(new RegExp(`(name="(?:_?\\d+_)?${name}"\r?\n\r?\n)[^\r\n]*`), `$1${value}`);
  let body = captured.postDataBuffer()!.toString('latin1');
  body = field('jobCardId', job.id, body);
  body = field('choice', choice, body);
  expect(body).toContain(job.id);
  const res = await page.request.post(job.url, {
    headers: { 'next-action': captured.headers()['next-action']!, 'content-type': captured.headers()['content-type']!, accept: 'text/x-component', connection: 'close' },
    data: Buffer.from(body, 'latin1'), maxRedirects: 0, timeout: 60_000,
  });
  expect(res.status()).toBeLessThan(500);
  return decodeURIComponent(res.headers()['x-action-redirect'] ?? res.headers()['location'] ?? '');
}

let CAPTURED: Request | null = null;

test('the Front Desk continues on the customer\u2019s word by phone: a staff-recorded approval of the total shown, no tag', async ({ page }) => {
  const job = await waitingJob('AGR');
  await as(page, SOLO_DESK);
  await open(page, job.url);
  // One control: the old phone form is not offered to someone who has the new one.
  await expect(page.getByText('Customer approved by phone or WhatsApp')).toHaveCount(0);
  await expect(page.getByTestId('continue-without-customer')).toContainText('They agreed to ₦17,500.00');
  CAPTURED = await pressContinue(page, 'agreed', 'Spoke with the customer at 10:05');
  await waitOutcome(page, /status=continued_agreed/);
  await expectStatus(page, 'In Progress');
  const j = await jobOf(job.id);
  expect(j.estimate?.customerApprovedVia).toBe('IN_PERSON');
  expect(Number(j.estimate?.customerApprovedTotal), 'the total on the screen is the price agreed').toBe(17500);
  expect(j.estimate?.customerApprovedByStaffId).toBe(S.deskId);
  expect(j.continuedWithoutCustomerHow).toBe('CUSTOMER_AGREED');
  await expect(page.getByText(`Customer agreed by phone or in person, recorded by ${SOLO_DESK.name}`)).toBeVisible();
  // The MD sees no tag: the customer agreed.
  await as(page, SOLO_OWNER);
  await open(page, job.url);
  await expect(page.getByTestId('no-customer-approval')).toHaveCount(0);
});

test('a technician never continues a job, on screen or by a forged request; a receptionist only once the MD switches it on', async ({ page }) => {
  expect(CAPTURED, 'a press was captured in the test before').not.toBeNull();
  const tech = await db().user.findUniqueOrThrow({ where: { email: TECH.email }, select: { id: true } });
  const job = await waitingJob('TEC', { techId: tech.id });
  await as(page, TECH);
  await open(page, job.url);
  await expect(page.getByTestId('continue-without-customer')).toHaveCount(0);
  const err = await forge(page, CAPTURED!, job, 'MD_INSTRUCTION');
  expect(err).toMatch(/error=/);
  expect((await jobOf(job.id)).status, 'nothing moved').toBe('AWAITING_CUSTOMER_APPROVAL');
  expect(await continuedRows(job.id)).toBe(0);

  // The receptionist: off by default (screen and forged request).
  await as(page, RECEPTIONIST);
  await open(page, job.url);
  await expect(page.getByTestId('continue-without-customer')).toHaveCount(0);
  expect(await forge(page, CAPTURED!, job, 'MD_INSTRUCTION')).toMatch(/error=/);
  expect(await continuedRows(job.id)).toBe(0);

  // The MD switches it on for the receptionist (recorded) and never sees a technician's role in the list.
  await as(page, SOLO_OWNER);
  await open(page, '/roles');
  const list = page.getByTestId('continue-without-approval-roles');
  await expect(list.locator('[data-role="technician"]')).toHaveCount(0);
  await expect(list.locator('[data-role="owner"]')).toHaveCount(0);
  await list.locator('[data-role="receptionist"]').getByRole('button', { name: /Switch on/ }).click();
  await waitOutcome(page, /status=continue-on/);
  expect((await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { continueWithoutApprovalRoles: true } })).continueWithoutApprovalRoles).toContain('receptionist');
  expect(await db().auditLog.count({ where: { action: 'role.permission_granted', userId: S.ownerId, createdAt: { gte: new Date(Date.now() - 120_000) } } })).toBeGreaterThan(0);
  // A forged request for the technician's role is refused too.
  const techRole = await db().role.findFirstOrThrow({ where: { slug: 'technician', organisation: { slug: ORGANISATION_SLUG } }, select: { id: true } });
  const roleForm = list.locator('[data-role="receptionist"] form');
  await roleForm.evaluate((f, id) => { (f.querySelector('input[name="roleId"]') as HTMLInputElement).value = id; (f.querySelector('input[name="on"]') as HTMLInputElement).value = 'true'; }, techRole.id);
  await roleForm.getByRole('button').click();
  await page.waitForURL(/error=/);
  expect(urlError(page)).toContain('never continues a job');

  await as(page, RECEPTIONIST);
  await open(page, job.url);
  await pressContinue(page, 'md');
  await waitOutcome(page, /status=continued_md/);
  expect((await jobOf(job.id)).continuedWithoutCustomerHow).toBe('MD_INSTRUCTION');
  // And the technician still cannot, whatever the list says.
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { continueWithoutApprovalRoles: ['front-desk-admin', 'receptionist', 'technician'] } });
  const job2 = await waitingJob('TEC2', { techId: tech.id });
  await as(page, TECH);
  expect(await forge(page, CAPTURED!, job2, 'MD_INSTRUCTION')).toMatch(/error=/);
  expect(await continuedRows(job2.id)).toBe(0);
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { continueWithoutApprovalRoles: ['front-desk-admin'] } });
});

test('the MD switches the Front Desk off: they keep the phone form and the old skip is refused; switched back on', async ({ page }) => {
  const job = await waitingJob('OFF');
  await as(page, SOLO_OWNER);
  await open(page, '/roles');
  await page.getByTestId('continue-without-approval-roles').locator('[data-role="front-desk-admin"]').getByRole('button', { name: /Switch off/ }).click();
  await waitOutcome(page, /status=continue-off/);
  await as(page, SOLO_DESK);
  await open(page, job.url);
  await expect(page.getByTestId('continue-without-customer')).toHaveCount(0);
  await expect(page.getByText('Customer approved by phone or WhatsApp')).toBeVisible();
  expect(await forge(page, CAPTURED!, job, 'MD_INSTRUCTION')).toMatch(/error=/);
  // Running the job alone no longer moves it past the customer's answer.
  const move = page.getByRole('link', { name: 'Move to another step, or skip one' });
  if (await move.count()) {
    await move.click();
    await page.waitForURL(/editStatus=true/);
    const form = statusPanel(page).locator('form').filter({ has: page.getByLabel('New status') });
    if (await form.count()) await expect(form.getByLabel('New status').locator('option[value="IN_PROGRESS"]')).toHaveCount(0);
  }
  expect((await jobOf(job.id)).status).toBe('AWAITING_CUSTOMER_APPROVAL');
  await as(page, SOLO_OWNER);
  await open(page, '/roles');
  await page.getByTestId('continue-without-approval-roles').locator('[data-role="front-desk-admin"]').getByRole('button', { name: /Switch on/ }).click();
  await waitOutcome(page, /status=continue-on/);
});

test('only the MD switches it: the Front Desk and the Organisation Administrator are refused, on screen and by a forged request, even with the key added', async ({ page }) => {
  const ADMIN = who('administrator');
  const listed = async () => (await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { continueWithoutApprovalRoles: true } })).continueWithoutApprovalRoles;
  const receptionistRole = await db().role.findFirstOrThrow({ where: { slug: 'receptionist', organisation: { slug: ORGANISATION_SLUG } }, select: { id: true } });
  // The MD's own press (switching the receptionist on), captured so others can send it again; then switched back off.
  await as(page, SOLO_OWNER);
  await open(page, '/roles');
  const list = page.getByTestId('continue-without-approval-roles');
  const press = page.waitForRequest((q) => q.method() === 'POST' && Boolean(q.headers()['next-action']), { timeout: 60_000 });
  await list.locator('[data-role="receptionist"]').getByRole('button', { name: /Switch on/ }).click();
  const captured = await press;
  await waitOutcome(page, /status=continue-on/);
  await list.locator('[data-role="receptionist"]').getByRole('button', { name: /Switch off/ }).click();
  await waitOutcome(page, /status=continue-off/);
  expect(await listed()).toEqual(['front-desk-admin']);
  /** The MD's press sent again by whoever is signed in: switch the receptionist on. */
  const forgeSwitch = async () => {
    let body = captured.postDataBuffer()!.toString('latin1');
    body = body.replace(/(name="(?:_?\d+_)?roleId"\r?\n\r?\n)[^\r\n]*/, `$1${receptionistRole.id}`).replace(/(name="(?:_?\d+_)?on"\r?\n\r?\n)[^\r\n]*/, '$1true');
    const res = await page.request.post('/roles', {
      headers: { 'next-action': captured.headers()['next-action']!, 'content-type': captured.headers()['content-type']!, accept: 'text/x-component', connection: 'close' },
      data: Buffer.from(body, 'latin1'), maxRedirects: 0, timeout: 60_000,
    });
    expect(res.status()).toBeLessThan(500);
    return decodeURIComponent(res.headers()['x-action-redirect'] ?? res.headers()['location'] ?? '');
  };
  const refusals = async () => db().auditLog.count({ where: { action: { in: ['role.permission_granted', 'role.permission_revoked'] }, entityId: receptionistRole.id, createdAt: { gte: new Date(Date.now() - 300_000) }, userId: { not: S.ownerId } } });
  // The Front Desk: no Roles page (it is the MD's), and the forged press is refused.
  await as(page, SOLO_DESK);
  await open(page, '/roles');
  await expect(page.getByTestId('continue-without-approval-roles')).toHaveCount(0);
  expect(await forgeSwitch()).toMatch(/error=/);
  expect(await listed(), 'nothing changed').toEqual(['front-desk-admin']);
  // The Organisation Administrator manages roles, but the switch is not theirs: not shown, and the forged press refused.
  await as(page, ADMIN);
  await open(page, '/roles');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByTestId('continue-without-approval-roles')).toHaveCount(0);
  expect(await forgeSwitch()).toMatch(/error=/);
  expect(await listed()).toEqual(['front-desk-admin']);
  // Even with the MD's key added to the Administrator's role in the database: refused.
  const key = await db().permission.upsert({ where: { key: 'admin.approval_switches.set' }, update: {}, create: { key: 'admin.approval_switches.set' } });
  const adminRole = await db().role.findFirstOrThrow({ where: { slug: 'administrator', organisation: { slug: ORGANISATION_SLUG } }, select: { id: true } });
  const extra = await db().rolePermission.create({ data: { roleId: adminRole.id, permissionId: key.id } });
  try {
    await open(page, '/roles');
    await expect(page.getByTestId('continue-without-approval-roles')).toHaveCount(0);
    expect(await forgeSwitch()).toMatch(/error=/);
    expect(await listed(), 'nothing changed, even with the key added').toEqual(['front-desk-admin']);
  } finally {
    await db().rolePermission.delete({ where: { id: extra.id } });
  }
  expect(await refusals(), 'no change was recorded for anyone but the MD').toBe(0);
});

test('a double tap and two people at once: recorded once', async ({ page, browser }) => {
  const job = await waitingJob('DBL');
  await as(page, SOLO_DESK);
  await open(page, job.url);
  const panel = page.getByTestId('continue-without-customer');
  await panel.getByLabel(/MD.s instruction/).check();
  await panel.getByRole('button', { name: 'Continue the job' }).dblclick();
  await waitOutcome(page, /status=continued_md/);
  expect(await continuedRows(job.id), 'one record for a double tap').toBe(1);

  // Two people at the same moment, each from their own screen.
  const both = await waitingJob('TWO');
  const other = await browser.newContext();
  const md = await other.newPage();
  await as(md, SOLO_OWNER);
  await open(md, both.url);
  await open(page, both.url);
  for (const p of [page, md]) await p.getByTestId('continue-without-customer').getByLabel(/MD.s instruction/).check();
  await Promise.all([page, md].map((p) => p.getByTestId('continue-without-customer').getByRole('button', { name: 'Continue the job' }).click()));
  await Promise.all([page, md].map((p) => p.waitForURL(/status=continued_md|error=/, { timeout: 45_000 })));
  expect(await continuedRows(both.id), 'one record for two people').toBe(1);
  const loser = [page, md].map((p) => urlError(p)).filter(Boolean);
  for (const e of loser) expect(e).toMatch(/already continues on the MD’s instruction|moved on/);
  await other.close();
});

test('the MD\u2019s instruction on a phone: no approval, the tag for the MD, the invoice prepared up from the work done, paid and released', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const job = await waitingJob('PHN', { sent: false });
  await as(page, SOLO_DESK);
  await open(page, job.url);
  // Before the estimate is sent: the MD's instruction is offered.
  await pressContinue(page, 'md', 'The MD said go ahead');
  await waitOutcome(page, /status=continued_md/);
  let j = await jobOf(job.id);
  expect(j.status).toBe('IN_PROGRESS');
  expect(j.estimate?.customerApprovedAt, 'never an approval').toBeNull();
  expect(j.estimate?.customerApprovedTotal ?? null, 'no price stored').toBeNull();
  await expect(page.getByTestId('no-customer-approval'), 'the Front Desk does not see the tag').toHaveCount(0);
  // The job flow never says "the customer approved".
  await expect(page.getByText('Continued on the MD’s instruction (no customer approval)').first()).toBeVisible();

  // The work is done and QC passes (the MD); the invoice is not issued by itself.
  await page.getByTestId('flow-send-to-qc').filter({ visible: true }).getByRole('button', { name: 'Work done: send to QC' }).click();
  await waitOutcome(page, /status=flow-qc-sent/);
  await as(page, SOLO_OWNER);
  await page.setViewportSize({ width: 390, height: 844 });
  await passQc(page, job.id);
  await open(page, job.url);
  await expect(page.getByTestId('no-customer-approval').filter({ visible: true }).first()).toBeVisible();
  await as(page, SOLO_DESK);
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, job.url);
  await page.getByTestId('flow-ready').filter({ visible: true }).getByRole('button', { name: 'QC passed: ready for collection' }).click();
  await waitOutcome(page, /status=flow-ready/);
  expect((await jobOf(job.id)).invoice, 'not issued by itself').toBeNull();

  // Prepare the invoice: the brake pads cost more than estimated, and an extra line.
  await page.getByTestId('prepare-invoice-panel').getByRole('link', { name: 'Prepare the invoice' }).click();
  await page.waitForURL(/\/invoice$/);
  const editor = page.getByTestId('estimate-editor');
  await editor.getByLabel('Line 1 unit price').fill('14000');
  await editor.getByRole('button', { name: /Add a line/ }).first().click();
  await editor.getByLabel('Line 3 description').fill('Brake fluid');
  await editor.getByLabel('Line 3 unit price').fill('3000');
  await editor.getByRole('button', { name: 'Save the lines' }).click();
  await expect(editor.getByRole('button', { name: 'Saved', exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('prepare-total')).toHaveText('₦22,500.00');
  await expect(page.getByTestId('original-estimate')).toContainText('₦17,500.00');
  await page.getByTestId('prepare-issue').getByRole('button', { name: 'Issue the invoice' }).click();
  await waitOutcome(page, /status=invoice-issued/);
  j = await jobOf(job.id);
  expect(Number(j.invoice?.total)).toBe(22500);
  expect(await db().auditLog.count({ where: { entityId: job.id, action: 'estimate.original_kept' } })).toBe(1);
  const snap = await db().estimateSnapshot.findFirstOrThrow({ where: { estimateId: j.estimate!.id, kind: 'ORIGINAL' }, select: { total: true } });
  expect(Number(snap.total), 'the original estimate is kept').toBe(17500);
  // The original prints, marked as such.
  await open(page, `/print/job-cards/${job.id}/estimate?version=original`);
  await expect(page.getByTestId('original-notice')).toBeVisible();

  // Paid and released by the MD. The job page and the invoice agree.
  await open(page, job.url);
  await recordPayment(page, 22500);
  await as(page, SOLO_OWNER);
  await page.setViewportSize({ width: 390, height: 844 });
  await releaseVehicle(page, job.id);
  expect((await jobOf(job.id)).status).toBe('CHECKED_OUT');
});

test('the invoice edited down below what was paid (the overpayment shown), and left as it is in one tap', async ({ page }) => {
  // Edited down.
  const down = await waitingJob('DWN');
  await as(page, SOLO_OWNER);
  await open(page, down.url);
  await pressContinue(page, 'md');
  await waitOutcome(page, /status=continued_md/);
  await db().payment.create({ data: { jobCardId: down.id, amount: 17500, method: 'BANK_TRANSFER', recordedById: S.ownerId, notes: 'E2E prepaid' } });
  await readyForCollection(down.id);
  // The release is held: the invoice first, with the button.
  await open(page, `${down.url}/release`);
  await expect(page.getByTestId('release-blocked')).toContainText('Issue the invoice first');
  await page.getByTestId('release-prepare-invoice').click();
  await page.waitForURL(/\/invoice$/);
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
  const editor = page.getByTestId('estimate-editor');
  // A click that lands while the page is still hydrating is lost (the save then sent both lines): press until it is gone.
  await expect(async () => {
    if (await editor.getByLabel('Line 2 description').count()) await editor.getByRole('button', { name: 'Remove line 2' }).click();
    await expect(editor.getByLabel('Line 2 description')).toHaveCount(0, { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await editor.getByRole('button', { name: 'Save the lines' }).click();
  await expect(editor.getByRole('button', { name: 'Saved', exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('prepare-total')).toHaveText('₦12,000.00');
  await expect(page.getByTestId('prepare-overpaid')).toContainText('₦5,500.00');
  // Someone saves again from another screen before the issue: the old page is refused, nothing issued.
  await expect(page.getByTestId('prepare-issue-total')).toHaveText('₦12,000.00');
  await db().estimateLineItem.updateMany({ where: { estimate: { jobCardId: down.id }, description: 'Brake pads, front' }, data: { unitPrice: 11000, amount: 11000 } });
  await page.getByTestId('prepare-issue').getByRole('button', { name: 'Issue the invoice' }).click();
  await expect(page.getByTestId('editor-error')).toContainText('Someone else changed this invoice after you opened it, so nothing was saved or issued', { timeout: 30_000 });
  await expect(page.getByTestId('editor-changes')).toContainText('Brake pads, front');
  expect((await jobOf(down.id)).invoice).toBeNull();
  await open(page, `${down.url}/invoice`);
  await page.getByTestId('prepare-issue').getByRole('button', { name: 'Issue the invoice' }).click();
  await waitOutcome(page, /status=invoice-issued/);
  expect(Number((await jobOf(down.id)).invoice?.total)).toBe(11000);

  // Left as it is: one tap from the job page.
  const asIs = await waitingJob('ASIS');
  await open(page, asIs.url);
  await pressContinue(page, 'md');
  await waitOutcome(page, /status=continued_md/);
  await readyForCollection(asIs.id);
  await open(page, asIs.url);
  await page.getByTestId('prepare-invoice-panel').getByRole('button', { name: 'Use the estimate as it is (₦17,500.00)' }).click();
  await waitOutcome(page, /status=invoice-issued/);
  const j = await jobOf(asIs.id);
  expect(Number(j.invoice?.total)).toBe(17500);
  expect(await db().estimateSnapshot.count({ where: { estimateId: j.estimate!.id } }), 'nothing changed: no original kept').toBe(0);
  // After issue: changes go through a credit note.
  await open(page, `${asIs.url}/invoice`);
  await expect(page.getByText(/a change now goes through a credit note/)).toBeVisible();
});

test('a charged rework continues on the MD\u2019s instruction before its work starts; a free or undecided one does not', async ({ page }) => {
  const charged = await waitingJob('RWC', { rework: 'CHARGED' });
  const free = await waitingJob('RWF', { rework: 'FREE' });
  const undecided = await waitingJob('RWU', { rework: null });
  await as(page, SOLO_OWNER);
  for (const j of [free, undecided]) {
    await open(page, j.url);
    await expect(page.getByTestId('continue-without-customer')).toHaveCount(0);
    expect(await forge(page, CAPTURED!, j, 'MD_INSTRUCTION')).toMatch(/error=/);
  }
  expect(await continuedRows(undecided.id)).toBe(0);
  await open(page, charged.url);
  await pressContinue(page, 'md');
  await waitOutcome(page, /status=continued_md/);
  await readyForCollection(charged.id);
  await open(page, `${charged.url}/invoice`);
  await page.getByTestId('prepare-issue').getByRole('button', { name: 'Issue the invoice' }).click();
  await waitOutcome(page, /status=invoice-issued/);
  expect(Number((await jobOf(charged.id)).invoice?.total), 'invoiced as prepared, with no price limit').toBe(17500);
});
