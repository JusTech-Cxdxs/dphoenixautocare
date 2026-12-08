import { test, expect, type Browser, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { db } from './db';
import { latestMail, linkIn, noSidewaysScroll, signIn, waitOutcome } from './helpers';
import { WEB } from './customer';
import { expectStatus, passQc, recordPayment, releaseVehicle, showOpenJobCardForm } from './workflows';
import { DEMO_CUSTOMERS, demoPerson } from '../lib/demo/people';
import { DEMO_ORG_SLUG, REAL_ORG_SLUG } from '../lib/demo/organisation';

/**
 * The clean start, rehearsed on a copy (never in the normal suite: it needs a
 * database prepared by hand, see the owner's checklist). Two phases:
 *
 *  E2E_CLEAN_START=demo-in-use — BEFORE the reset, on a production-like copy
 *    with the demo loaded as on the live site (DEMO_STAFF_PASSWORD set): the
 *    demo's own people use it through the app — a job card with its check-in,
 *    photos and signatures, an estimate sent to the customer, the approval,
 *    QC, the invoice and the receipt, the release.
 *
 *  E2E_CLEAN_START=fresh — AFTER scripts/reset/empty-application-tables.sql
 *    and a production deploy step (scripts/db-push-if-vercel.js, which made the
 *    first install): only D'Phoenix Autocare and the platform account exist.
 *    The platform account signs in (MASTER_ADMIN_EMAIL / MASTER_ADMIN_PASSWORD),
 *    appoints the Owner / MD (on-screen link), the MD adds the Front Desk
 *    (link), the Front Desk adds a technician, and one job runs check-in →
 *    estimate → the customer's approval by link → QC → invoice → payment →
 *    release. Every document is number 1 of its series.
 *
 * Phone (390 × 844, scale 2) screenshots go to E2E_CLEAN_START_SHOTS, the
 * numbers to E2E_CLEAN_START_OUT (JSON).
 */
const PHASE = process.env.E2E_CLEAN_START ?? '';
const SHOTS = process.env.E2E_CLEAN_START_SHOTS ?? '';
const OUT = process.env.E2E_CLEAN_START_OUT ?? '';
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const DESKTOP = { viewport: { width: 1366, height: 860 } };
const YEAR = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', year: 'numeric' }).format(new Date());

test.describe.configure({ mode: 'serial' });
test.setTimeout(300_000);

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${PHASE}-${name}.png`), fullPage: true });
}

/** A real JPEG drawn in the page (so the browser shrinks it like a phone photo). */
async function photo(page: Page, colour: string) {
  const b64 = await page.evaluate((c) => {
    const canvas = document.createElement('canvas');
    canvas.width = 2400; canvas.height = 1800;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = c; ctx.fillRect(0, 0, 2400, 1800);
    ctx.fillStyle = '#fff'; ctx.fillRect(200, 200, 800, 400);
    return canvas.toDataURL('image/jpeg', 0.9).split(',')[1]!;
  }, colour);
  return { name: 'camera.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') };
}

/** A few strokes on a signature pad (a finger on a phone). */
async function sign(page: Page, name: string) {
  const pad = page.getByTestId(`signature-${name}`);
  await pad.scrollIntoViewIfNeeded();
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + 20 + i * 18, box.y + box.height / 2 + (i % 2 ? -18 : 18), { steps: 3 });
  await page.mouse.up();
}

async function signedIn(browser: Browser, email: string, password: string, phone = true) {
  const ctx = await browser.newContext(phone ? PHONE : DESKTOP);
  const page = await ctx.newPage();
  await signIn(page, email, password);
  return { ctx, page };
}

/** Set a password from a one-time link in a fresh browser, then sign in with it. */
async function setPasswordFromLink(browser: Browser, link: string, email: string, password: string) {
  const ctx = await browser.newContext(PHONE);
  const page = await ctx.newPage();
  await ready(page, link);
  await expect(page.getByRole('heading', { name: 'Set your password' })).toBeVisible();
  await page.getByLabel('New password').fill(password);
  await page.getByLabel('Type it again').fill(password);
  await page.getByRole('button', { name: 'Set password' }).click();
  await page.waitForURL(/\/login\?reset=done/);
  await signIn(page, email, password);
  return { ctx, page };
}

type Job = { desk: { email: string; password: string; name: string }; md: { email: string; password: string }; tech: { id: string; name: string; email?: string; password?: string }; customer: { name: string; email: string }; plate: string; approval: 'phone' | 'link'; deposit: boolean };

/** Open a page and let it finish loading: its buttons work only once its scripts have run. */
async function ready(page: Page, url: string) {
  await page.goto(url);
  await page.waitForLoadState('networkidle');
}

/** One whole job, from check-in to release, through the app. Returns the Job Card's id. */
async function runOneJob(browser: Browser, request: import('@playwright/test').APIRequestContext, job: Job): Promise<string> {
  const desk = await signedIn(browser, job.desk.email, job.desk.password);
  const page = desk.page;
  // Open the Job Card: the customer, the vehicle, the technician from the staff list.
  await ready(page, '/workshop/job-cards');
  const form = await showOpenJobCardForm(page);
  await form.getByPlaceholder('Search by name, email, or phone…').fill(job.customer.name);
  await page.getByRole('option', { name: new RegExp(job.customer.name) }).first().click();
  const vehicle = form.locator('select[name="vehicleId"]');
  await expect(vehicle.locator('option', { hasText: job.plate })).toHaveCount(1);
  await vehicle.selectOption((await vehicle.locator('option', { hasText: job.plate }).first().getAttribute('value'))!);
  const supervisor = form.locator('select[name="supervisorId"]');
  if (await supervisor.count()) await supervisor.selectOption({ index: 1 });
  const techPick = form.locator('select[name="technicianId"]');
  if (await techPick.count()) await techPick.selectOption(job.tech.id);
  await form.locator('input[name="mileageAtCheckIn"]').fill('61250');
  await form.locator('input[name="complaints"]').first().fill('Brakes squeal and the engine light is on');
  await shot(page, '10-open-job-card');
  await form.getByRole('button', { name: 'Open Job Card' }).click();
  await waitOutcome(page, /\/workshop\/job-cards\/[^/?]+\?status=job_card_created/);
  const url = new URL(page.url()).pathname;
  const id = url.split('/').pop()!;

  // The technician accepts (for a staff record without a login, the Front Desk taps it for them).
  const forThem = page.getByTestId('technician-answer').getByRole('button', { name: /^Accept for / });
  if (await forThem.count()) {
    await forThem.click();
    await waitOutcome(page, /status=technician-accepted/);
  } else if (job.tech.email) {
    const tech = await signedIn(browser, job.tech.email, job.tech.password!);
    await ready(tech.page, url);
    await tech.page.getByTestId('technician-answer').getByRole('button', { name: 'Accept', exact: true }).click();
    await expect(tech.page.getByTestId('technician-answer')).toHaveCount(0);
    await tech.ctx.close();
  }

  // The check-in: the inventory, a photo, both signatures.
  await ready(page, `${url}/check-in`);
  const checkIn = page.getByTestId('check-in-form');
  for (const s of ['A', 'B', 'C', 'D']) await page.getByTestId(`inventory-${s}`).getByRole('button', { name: 'Mark all present' }).click();
  await page.getByTestId('fuel-level').getByRole('radio', { name: '½' }).click();
  await checkIn.getByRole('button', { name: 'Save the Job Order' }).click();
  await expect(checkIn.getByText('Job Order saved.')).toBeVisible();
  await page.getByTestId('photo-input-front').setInputFiles(await photo(page, '#336699'));
  await expect(page.getByTestId('guided-photos').getByTestId('guided-front')).toHaveAttribute('data-done', 'yes', { timeout: 30_000 });
  const signForm = page.getByTestId('check-in-sign');
  await sign(page, 'customerSignature');
  const consultant = signForm.getByLabel('Service consultant', { exact: true });
  if (await consultant.count()) await consultant.selectOption({ label: job.desk.name });
  await sign(page, 'consultantSignature');
  await shot(page, '11-check-in');
  await signForm.getByRole('button', { name: 'Finish the check-in' }).click();
  await waitOutcome(page, /status=check-in-done/);

  // The estimate: written, approved and sent to the customer.
  await ready(page, url);
  const editor = page.getByTestId('estimate-editor');
  await expect(editor).toBeVisible();
  await editor.getByLabel('Line 1 description').fill('Front brake pads (set)');
  await editor.getByLabel('Line 1 quantity').fill('1');
  await editor.getByLabel('Line 1 unit price').fill('45000');
  await editor.getByRole('button', { name: '+ Add a line' }).click();
  await editor.getByLabel('Line 2 description').fill('Fit pads and bleed the brakes');
  await editor.getByLabel('Line 2 quantity').fill('1');
  await editor.getByLabel('Line 2 unit price').fill('20000');
  await editor.getByLabel('Line 2 type').selectOption('Labour');
  await editor.getByRole('button', { name: 'Save estimate' }).click();
  await expect(editor.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Approve estimate', exact: true }).click();
  await waitOutcome(page, /status=estimate-approved/);
  const since = Date.now();
  await page.getByRole('button', { name: 'Send estimate', exact: true }).click();
  await expect(page.getByTestId('estimate-sent')).toBeVisible();
  await expectStatus(page, 'Awaiting Customer Approval');
  await shot(page, '12-estimate-sent');

  // The customer's approval.
  if (job.approval === 'link') {
    const mail = await latestMail(request, job.customer.email, /^Estimate ready for/, { since, ms: 60_000 });
    const link = linkIn(mail.html, /\/estimate\/approve\/[A-Za-z0-9_-]{43}$/);
    const cust = await browser.newContext(PHONE);
    const cp = await cust.newPage();
    await ready(cp, `${WEB}${new URL(link).pathname}`);
    await cp.getByRole('button', { name: 'Approve the estimate' }).click();
    await expect(cp.getByTestId('estimate-answer-done')).toContainText('your estimate is approved');
    if (SHOTS) await cp.screenshot({ path: join(SHOTS, `${PHASE}-13-customer-approves.png`), fullPage: true });
    await cust.close();
    await ready(page, url);
  } else {
    await page.getByText('Customer approved by phone').click();
    await page.locator('input[name="spokeWith"]').fill(job.customer.name);
    await page.getByRole('button', { name: 'Record approval by phone' }).click();
  }
  // Where the organisation asks for a deposit, the work starts once it is paid.
  if (job.deposit) await recordPayment(page, 'DEPOSIT', 'BANK_TRANSFER', 'Deposit');
  await expectStatus(page, 'In Progress');

  // Work done → QC by the MD → ready → payment → release by the MD.
  await page.getByTestId('flow-send-to-qc').getByRole('button', { name: 'Work done: send to QC' }).click();
  await waitOutcome(page, /status=flow-qc-sent/);
  const md = await signedIn(browser, job.md.email, job.md.password, false);
  await passQc(md.page, id);
  await ready(page, url);
  await page.getByTestId('flow-ready').getByRole('button', { name: 'QC passed: ready for collection' }).click();
  await waitOutcome(page, /status=flow-ready/);
  await recordPayment(page, job.deposit ? 'REMAINING' : 'FULL', 'CASH', 'Paid at collection');
  await shot(page, '14-paid');
  await releaseVehicle(md.page, id, 'Ada Driver');
  await expect(md.page.locator('#status-panel').locator('span').first()).toHaveText('Checked Out', { timeout: 30_000 });
  await md.page.setViewportSize(PHONE.viewport);
  await ready(md.page, url);
  await shot(md.page, '15-released');
  await md.ctx.close();
  await desk.ctx.close();
  return id;
}

test.describe('before the reset: the demo in use, by its own people', () => {
  test.skip(PHASE !== 'demo-in-use', 'Rehearsal only: E2E_CLEAN_START=demo-in-use on a production-like copy with the demo loaded.');
  const password = process.env.DEMO_STAFF_PASSWORD ?? '';

  test('the demo people run a whole job: check-in with a photo, estimate sent, approval, QC, invoice, receipt, release', async ({ browser, request }) => {
    expect(password.length, 'DEMO_STAFF_PASSWORD is set as on the live site').toBeGreaterThanOrEqual(8);
    const org = await db().organisation.findUniqueOrThrow({ where: { slug: DEMO_ORG_SLUG }, select: { id: true, isDemo: true, depositRequired: true } });
    expect(org.isDemo).toBe(true);
    const deskP = demoPerson('receptionist', 'VI');
    const mdP = demoPerson('executive');
    const techP = demoPerson('technician', 'VI');
    const tech = await db().user.findUniqueOrThrow({ where: { email: techP.email }, select: { id: true } });
    const custP = DEMO_CUSTOMERS.find((c) => c.kind === 'INDIVIDUAL')!;
    const customer = await db().customer.findFirstOrThrow({ where: { email: custP.email, organisationId: org.id }, select: { id: true, fullName: true } });
    const plate = `DMO${Date.now().toString(36).slice(-3).toUpperCase()}AA`.slice(0, 8);
    await db().customerVehicle.create({ data: { customerId: customer.id, plateNumber: plate, make: 'Toyota', model: 'Corolla', year: 2019, vehicleType: 'PASSENGER', mileage: 61000 } });
    const id = await runOneJob(browser, request, {
      desk: { email: deskP.email, password, name: deskP.name }, md: { email: mdP.email, password },
      tech: { id: tech.id, name: techP.name, email: techP.email, password },
      customer: { name: customer.fullName, email: custP.email }, plate, approval: 'phone', deposit: org.depositRequired,
    });
    const job = await db().jobCard.findUniqueOrThrow({ where: { id }, select: { jobNumber: true, status: true, invoice: { select: { invoiceNumber: true } }, payments: { select: { receiptNumber: true } }, photos: { select: { objectPath: true } } } });
    expect(job.status).toBe('CHECKED_OUT');
    expect(job.photos.length).toBeGreaterThanOrEqual(1);
    expect(job.photos.every((p) => p.objectPath.startsWith(`${org.id}/`))).toBe(true);
    if (OUT) writeFileSync(OUT, JSON.stringify({ phase: PHASE, demoJob: job }, null, 2));
  });
});

test.describe('after the reset: a fresh installation', () => {
  test.skip(PHASE !== 'fresh', 'Rehearsal only: E2E_CLEAN_START=fresh right after the reset and the first install.');
  const PLATFORM = { email: process.env.MASTER_ADMIN_EMAIL ?? '', password: process.env.MASTER_ADMIN_PASSWORD ?? '' };
  const tag = Date.now().toString(36);
  const MD = { name: 'Ola Owner', email: `md.${tag}@e2e.test`, phone: '0803 123 4567', password: `Md-${tag}-Pass-2026!` };
  const DESK = { name: 'Dami Desk', email: `desk.${tag}@e2e.test`, password: `Desk-${tag}-Pass-2026!` };
  const TECH = 'Kunle Technician';
  const CUSTOMER = { name: 'Chidi Firstcustomer', email: `chidi.${tag}@e2e.test` };
  const S = { mdLink: '', deskLink: '', jobId: '' };

  test('the database holds only D\'Phoenix Autocare with its details, roles and departments, and the platform account', async () => {
    const orgs = await db().organisation.findMany({ select: { id: true, slug: true, name: true, legalName: true, hqAddress: true, email: true, isDemo: true } });
    expect(orgs).toHaveLength(1);
    expect(orgs[0]).toMatchObject({ slug: REAL_ORG_SLUG, name: "D'Phoenix Autocare", legalName: "D'PHOENIX AUTOCARE LIMITED", isDemo: false });
    expect(orgs[0]!.hqAddress).toContain('Victoria Island');
    const roles = (await db().role.findMany({ where: { organisationId: orgs[0]!.id }, select: { slug: true } })).map((r) => r.slug);
    for (const r of ['owner', 'front-desk-admin', 'technician', 'workshop-supervisor', 'master-administrator', 'administrator', 'it-administrator', 'branch-assistant']) expect(roles, r).toContain(r);
    const depts = (await db().department.findMany({ select: { slug: true } })).map((d) => d.slug).sort();
    expect(depts).toEqual(['front-office', 'workshop', 'workshop-commercial', 'workshop-passenger']);
    const users = await db().user.findMany({ select: { email: true, employeeId: true, branchId: true } });
    expect(users).toEqual([{ email: PLATFORM.email, employeeId: null, branchId: null }]);
    for (const n of [await db().customer.count(), await db().jobCard.count(), await db().invoice.count(), await db().payment.count(), await db().demoRecord.count(), await db().recycleBinItem.count()]) expect(n).toBe(0);
  });

  test('the platform account signs in and appoints the Owner / MD; the MD sets a password and signs in', async ({ browser }) => {
    expect(PLATFORM.email && PLATFORM.password, 'MASTER_ADMIN_EMAIL and MASTER_ADMIN_PASSWORD in the environment').toBeTruthy();
    const { ctx, page } = await signedIn(browser, PLATFORM.email, PLATFORM.password);
    await ready(page, '/dashboard');
    await expect(page.getByTestId('no-owner-pointer')).toContainText('has no Owner / MD yet');
    await shot(page, '01-platform-dashboard');
    await ready(page, '/organisation');
    const card = page.getByTestId('owner-md-card').filter({ visible: true });
    const form = card.getByTestId('appoint-owner');
    await form.getByLabel('Full name').fill(MD.name);
    await form.getByLabel('Email').fill(MD.email);
    await form.getByLabel('Phone').fill(MD.phone);
    await noSidewaysScroll(page);
    await form.getByRole('button', { name: 'Appoint the Owner / MD' }).click();
    const shown = page.getByTestId('one-time-link');
    await expect(shown).toBeVisible();
    S.mdLink = await shown.getByTestId('one-time-link-value').inputValue();
    await shown.scrollIntoViewIfNeeded();
    await shot(page, '02-md-appointed-link');
    await ctx.close();
    const md = await setPasswordFromLink(browser, S.mdLink, MD.email, MD.password);
    await expect(md.page.getByText(/Good (morning|afternoon|evening), Ola/).first()).toBeVisible({ timeout: 30_000 });
    await shot(md.page, '03-md-dashboard');
    await md.ctx.close();
  });

  test('the MD switches on the Technician role, adds the Front Desk (Admin) with an on-screen link; the Front Desk signs in', async ({ browser }) => {
    const { ctx, page } = await signedIn(browser, MD.email, MD.password);
    // A new installation runs on two roles (Owner / MD, Front Desk); every other role is
    // switched off until the MD switches it on (Roles → Other roles).
    await ready(page, '/roles');
    await page.getByRole('button', { name: 'Switch on Technician', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Switch off Technician', exact: true })).toBeVisible();
    await shot(page, '035-technician-switched-on');
    await ready(page, '/users/new');
    const form = page.locator('#add-staff');
    await form.getByLabel('Full name').fill(DESK.name);
    await form.getByLabel('Job title').fill('Front office');
    await form.getByLabel('Work email').fill(DESK.email);
    await form.getByLabel('Show me a set-password link now (no email needed)').check();
    await form.getByRole('textbox', { name: 'First role' }).fill('Front Desk');
    await page.getByRole('option', { name: 'Front Desk (Admin)' }).first().click();
    await form.getByRole('button', { name: 'Add and show the link' }).click();
    const shown = page.getByTestId('one-time-link');
    await expect(shown).toBeVisible();
    S.deskLink = await shown.getByTestId('one-time-link-value').inputValue();
    await shot(page, '04-front-desk-link');
    await ctx.close();
    const desk = await setPasswordFromLink(browser, S.deskLink, DESK.email, DESK.password);
    await expect(desk.page).toHaveURL(/\/dashboard/);
    await desk.ctx.close();
  });

  test('the Front Desk adds a technician staff record and registers the first customer', async ({ browser }) => {
    const { ctx, page } = await signedIn(browser, DESK.email, DESK.password);
    await ready(page, '/workshop/staff');
    const form = page.getByTestId('add-staff-record');
    await form.getByLabel('Full name').fill(TECH);
    await form.getByTestId('staff-record-role').selectOption({ label: 'Technician' });
    await form.getByLabel('Job title').fill('Technician');
    await form.getByRole('button', { name: 'Add the staff record' }).click();
    await waitOutcome(page, /status=record_added/);
    await expect(page.getByTestId('staff-record').filter({ hasText: TECH }).getByTestId('staff-record-role-line')).toHaveText('Technician');
    await shot(page, '05-technician-added');
    await ready(page, '/crm?register=1');
    const reg = page.locator('#register');
    await reg.getByLabel('Full name').fill(CUSTOMER.name);
    await reg.getByLabel('Email').fill(CUSTOMER.email);
    await reg.getByLabel('Primary phone').fill('0803 111 2222');
    await reg.getByLabel('Primary address').fill('12 Allen Avenue, Ikeja');
    await reg.getByRole('button', { name: 'Register customer' }).click();
    await page.waitForURL(/\/crm\/customers\/[^/?]+\?status=registered/);
    await ctx.close();
  });

  test('one job: check-in → estimate → the customer approves by link → QC → invoice → payment → release; every document is number 1', async ({ browser, request }) => {
    const customer = await db().customer.findFirstOrThrow({ where: { email: CUSTOMER.email }, select: { id: true } });
    // The vehicle (registering one has its own spec); the first vehicle of the installation.
    const plate = `LAG${tag.slice(-3).toUpperCase()}AA`.slice(0, 8);
    await db().customerVehicle.create({ data: { customerId: customer.id, plateNumber: plate, make: 'Toyota', model: 'Camry', year: 2018, vehicleType: 'PASSENGER', mileage: 61000 } });
    const tech = await db().user.findFirstOrThrow({ where: { fullName: TECH }, select: { id: true } });
    S.jobId = await runOneJob(browser, request, {
      desk: { email: DESK.email, password: DESK.password, name: DESK.name }, md: { email: MD.email, password: MD.password },
      tech: { id: tech.id, name: TECH }, customer: CUSTOMER, plate, approval: 'link',
      deposit: (await db().organisation.findUniqueOrThrow({ where: { slug: REAL_ORG_SLUG }, select: { depositRequired: true } })).depositRequired,
    });
    const job = await db().jobCard.findUniqueOrThrow({ where: { id: S.jobId }, select: { jobNumber: true, status: true, estimate: { select: { status: true } }, invoice: { select: { invoiceNumber: true } }, payments: { select: { receiptNumber: true } }, photos: { select: { objectPath: true } } } });
    const staff = await db().user.findMany({ where: { employeeId: { not: null } }, orderBy: { createdAt: 'asc' }, select: { fullName: true, employeeId: true } });
    const numbers = {
      jobCard: job.jobNumber,
      estimate: `the estimate of ${job.jobNumber} (${job.estimate?.status})`,
      invoices: job.invoice ? [job.invoice.invoiceNumber] : [],
      receipts: job.payments.map((p) => p.receiptNumber),
      staffIds: staff.map((s) => `${s.fullName}: ${s.employeeId}`),
      photos: job.photos.length,
    };
    if (OUT) writeFileSync(OUT, JSON.stringify({ phase: PHASE, year: YEAR, status: job.status, numbers }, null, 2));
    expect(job.status).toBe('CHECKED_OUT');
    expect(job.jobNumber).toBe(`JC-${YEAR}-000001`);
    expect(numbers.invoices).toEqual([`INV-${YEAR}-000001`]);
    expect(numbers.receipts).toEqual([`RCT-${YEAR}-000001`]);
    expect(staff.map((s) => s.employeeId)).toEqual(['DPA-DPA-0001', 'DPA-DPA-0002', 'DPA-DPA-0003']);
    expect(staff.map((s) => s.fullName)).toEqual([MD.name, DESK.name, TECH]);
  });
});

