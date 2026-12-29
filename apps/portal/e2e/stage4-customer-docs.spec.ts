import { test, expect, type Page } from '@playwright/test';
import { PORTAL_CUSTOMER, SOLO_DESK, SOLO_OWNER, ORGANISATION_SLUG } from './people';
import { as, open, waitOutcome, latestMail, countMail, expectNoUrlError } from './helpers';
import { db, freshVehicle, resetCustomerAccount } from './db';
import { WEB, customerSignedIn, websiteUp } from './customer';
import { expectStatus, jcForm, recordPayment } from './workflows';

/**
 * Stage 4, one job as the two people who run D'Phoenix and the customer see
 * it: the estimate with a Sundry line in the customer's three groups; the
 * customer presses "Approve and pay" in the CLIENT PORTAL; extra work found
 * becomes a revision with only the new line (the MD approves it, then the
 * customer); the invoice is issued once, a part-payment gets a receipt, a
 * credit note needs the MD, and the fully paid invoice reads PAID with no
 * bank details; the warranty line is a setting; a fleet customer gets a
 * proforma and approves on WhatsApp without paying. No quality-check email
 * reaches the customer, and every customer email says not to reply.
 */
test.describe.configure({ mode: 'serial' });

const J = { url: '', id: '', number: '', plate: '', techId: '', branchId: '' };
const F = { url: '', plate: '' };
const FLEET = { name: 'E2E Stage4 Fleet Limited', email: 'fleet.stage4@e2e.test' };
const people = [SOLO_DESK.email, SOLO_OWNER.email];
const TECH_EMAIL = 'staff-e2e-solo-tech@no-login.invalid';
const BANK = { bankName: 'E2E Bank', bankAccountName: "D'Phoenix Autocare E2E", bankAccountNumber: '0123456789' };
let bankBefore: { bankName: string | null; bankAccountName: string | null; bankAccountNumber: string | null } | null = null;
let since = 0;

test.beforeAll(async () => {
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: true } });
  const org = await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true } });
  J.techId = (await db().user.upsert({
    where: { email: TECH_EMAIL },
    create: { email: TECH_EMAIL, fullName: 'Bayo Bench', organisationId: org.id, accountType: 'EMPLOYEE', hasLogin: false, emailVerified: false, isActive: true },
    update: { isActive: true },
    select: { id: true },
  })).id;
  // The technician picker offers staff with the Technician role, never arbitrary staff records.
  const techRole = await db().role.findUniqueOrThrow({ where: { organisationId_slug: { organisationId: org.id, slug: 'technician' } }, select: { id: true } });
  await db().userRole.upsert({ where: { userId_roleId: { userId: J.techId, roleId: techRole.id } }, create: { userId: J.techId, roleId: techRole.id }, update: {} });
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { estimateNeedsMdApproval: false, frontDeskSeesMoney: true, invoiceWarrantyOn: false, invoiceWarrantyText: null } });
  await resetCustomerAccount(PORTAL_CUSTOMER.email, PORTAL_CUSTOMER.password);
  J.plate = (await freshVehicle('S4', { customerEmail: PORTAL_CUSTOMER.email })).plate;
  const fleet = await db().customer.upsert({
    where: { email: FLEET.email },
    update: { customerType: 'ORGANIZATION' },
    create: { organisationId: org.id, customerType: 'ORGANIZATION', fullName: FLEET.name, email: FLEET.email, phone: '08031234999', address: '9 Wharf Road, Apapa' },
  });
  await db().customerCompany.upsert({ where: { customerId: fleet.id }, update: {}, create: { customerId: fleet.id, companyName: FLEET.name } });
  F.plate = (await freshVehicle('S4F', { customerEmail: FLEET.email })).plate;
  since = Date.now();
});
test.afterAll(async () => {
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { invoiceWarrantyOn: false, invoiceWarrantyText: null } });
  if (J.branchId && bankBefore) await db().branch.update({ where: { id: J.branchId }, data: bankBefore });
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: false } });
});

async function openJob(page: Page, customer: string, plate: string, complaint: string): Promise<string> {
  await page.goto('/workshop/job-cards');
  const form = jcForm(page, 'Open Job Card');
  const reveal = page.getByRole('button', { name: 'Open a new Job Card' });
  if (await reveal.isVisible().catch(() => false)) {
    await expect(async () => {
      if (!(await form.isVisible()) && (await reveal.isVisible())) await reveal.click();
      await expect(form).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 30_000 });
  }
  await form.getByPlaceholder('Search by name, email, or phone…').fill(customer);
  await page.getByRole('option', { name: new RegExp(customer) }).first().click();
  const vehicle = form.locator('select[name="vehicleId"]');
  await expect(vehicle.locator('option', { hasText: plate })).toHaveCount(1);
  await vehicle.selectOption((await vehicle.locator('option', { hasText: plate }).first().getAttribute('value'))!);
  await form.locator('select[name="technicianId"]').selectOption(J.techId);
  await form.locator('input[name="mileageAtCheckIn"]').fill('64000');
  await form.locator('input[name="complaints"]').first().fill(complaint);
  await form.getByRole('button', { name: 'Open Job Card' }).click();
  await waitOutcome(page, /\/workshop\/job-cards\/[^/?]+\?status=job_card_created/);
  const url = new URL(page.url()).pathname;
  // The technician has no login: the desk accepts for them.
  const accept = page.getByTestId('technician-answer').getByRole('button', { name: /^Accept for / });
  if (await accept.isVisible().catch(() => false)) { await accept.click(); await waitOutcome(page, /status=technician-accepted/); }
  return url;
}

async function writeAndSend(page: Page, lines: { description: string; price: number; type?: 'Labour' | 'Sundry' }[]) {
  const editor = page.getByTestId('estimate-editor');
  await expect(editor).toBeVisible();
  if (lines.some((l) => l.type === 'Sundry')) await editor.getByRole('button', { name: 'More', exact: true }).click();
  for (const [i, l] of lines.entries()) {
    const n = i + 1;
    if (i > 0) await editor.getByRole('button', { name: '+ Add a line' }).click();
    await editor.getByLabel(`Line ${n} description`).fill(l.description);
    await editor.getByLabel(`Line ${n} quantity`).fill('1');
    await editor.getByLabel(`Line ${n} unit price`).fill(String(l.price));
    if (l.type) await editor.getByLabel(`Line ${n} type`).selectOption(l.type);
  }
  await editor.getByRole('button', { name: 'Save estimate' }).click();
  await expect(editor.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Approve estimate', exact: true }).click();
  await waitOutcome(page, /status=estimate-approved-alone/);
  await page.getByRole('button', { name: 'Send estimate', exact: true }).click();
  await expect(page.getByTestId('estimate-sent')).toBeVisible();
  await expectStatus(page, 'Awaiting Customer Approval');
}

test('the estimate with a Sundry line; the customer sees three groups and presses "Approve and pay" in the CLIENT PORTAL', async ({ page, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  await as(page, SOLO_DESK);
  J.url = await openJob(page, PORTAL_CUSTOMER.name, J.plate, 'Brakes squeal');
  J.id = J.url.split('/').pop()!;
  const jc = await db().jobCard.findUniqueOrThrow({ where: { id: J.id }, select: { jobNumber: true, branchId: true, branch: { select: { bankName: true, bankAccountName: true, bankAccountNumber: true } } } });
  J.number = jc.jobNumber;
  J.branchId = jc.branchId;
  bankBefore = jc.branch;
  if (!jc.branch.bankAccountNumber) await db().branch.update({ where: { id: jc.branchId }, data: BANK });
  await writeAndSend(page, [
    { description: 'Front brake pads (set)', price: 40000 },
    { description: 'Fit the pads', price: 15000, type: 'Labour' },
    { description: 'Workshop consumables', price: 2500, type: 'Sundry' },
  ]);

  // The estimate email: plain subject, the three groups, and the no-reply line.
  const mail = await latestMail(request, PORTAL_CUSTOMER.email, new RegExp(`^Your estimate is ready: job card ${J.number}`), { since });
  expect(mail.html).toContain('This is an automated message. Please do not reply to this email.');
  expect(mail.html).toContain('Parts &amp; Services');
  expect(mail.html).toContain('Sundry');

  // The printed customer copy (the PDF's layout) shows the three groups, Sundry
  // included, and never the internal line types. (The Organisation Copy, kept
  // by the workshop, still lists each line's type.)
  await open(page, `/print/job-cards/${J.id}/estimate?variant=client`);
  await expect(page.getByText('Customer Estimate').first()).toBeVisible();
  await expect(page.locator('body')).toContainText('Sundry');
  await expect(page.locator('body')).toContainText('Parts & Services');
  await expect(page.locator('body')).not.toContainText('External Part');

  await page.setViewportSize({ width: 390, height: 844 });
  await customerSignedIn(page, PORTAL_CUSTOMER);
  await expect(page.getByTestId('portal-heading')).toHaveText('CLIENT PORTAL');
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${J.id}`);
  const est = page.getByTestId('customer-estimate');
  await expect(est).toContainText('Parts & Services');
  await expect(est).toContainText('Labour');
  await expect(est).toContainText('Sundry');
  await expect(est).not.toContainText('Workshop job');
  await page.getByTestId('estimate-approve-pay').click();
  await expect(page.getByTestId('estimate-answer-done')).toBeVisible();
  const pay = page.getByTestId('estimate-pay-details');
  await expect(pay).toBeVisible();
  await expect(pay).toContainText(/\d{10}/);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over, 'the job page fits a phone').toBeLessThanOrEqual(1);
  await page.screenshot({ path: test.info().outputPath('phone-approve-and-pay.png'), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 800 });

  await as(page, SOLO_DESK);
  await open(page, J.url);
  await expect(page.getByTestId('customer-approval')).toContainText('Approved by the customer');
});

test('extra work found: a revision with the new line only; the MD approves, then the customer; approved lines never change', async ({ page, request }) => {
  test.skip(!J.id, 'needs the job above');
  // The deposit is paid and the work is under way (Stage 1 covers those screens).
  await db().jobCard.update({ where: { id: J.id }, data: { status: 'IN_PROGRESS' } });
  const before = await db().estimateLineItem.findMany({ where: { estimate: { jobCardId: J.id } }, select: { id: true, description: true, amount: true }, orderBy: { id: 'asc' } });

  await as(page, SOLO_DESK);
  await open(page, `${J.url}/revisions`);
  const start = page.getByTestId('revision-start');
  await start.locator('#revision-reason').fill('Front brake discs worn out');
  await start.getByRole('button', { name: 'Open a revision' }).click();
  await waitOutcome(page, /status=revision-started/);
  const add = page.getByTestId('revision-add-line');
  await add.locator('#rl-description').fill('Front brake discs (pair)');
  await add.locator('#rl-price').fill('30000');
  await add.getByRole('button', { name: 'Add', exact: true }).click();
  await waitOutcome(page, /status=line-added/);
  // The open revision (the same lines are listed again under "All versions").
  await expect(page.getByTestId('revision-open').getByTestId('revision-line')).toHaveCount(1);
  // Front Desk cannot approve it: it goes to the MD.
  await page.getByRole('button', { name: 'Send to the MD for approval' }).click();
  await waitOutcome(page, /status=submitted/);
  await expect(page.getByTestId('revision-status').first()).toContainText(/MD/);

  await as(page, SOLO_OWNER);
  await open(page, `${J.url}/revisions`);
  await page.locator('#rv-back').fill('Please confirm the disc measurements before approval.');
  await page.getByRole('button', { name: 'Send back' }).click();
  await waitOutcome(page, /status=sent-back/);
  await expect(page.getByTestId('revision-return-reason')).toContainText('Please confirm the disc measurements before approval.');

  await as(page, SOLO_DESK);
  await open(page, `${J.url}/revisions`);
  await expect(page.getByTestId('revision-return-reason')).toContainText('Please confirm the disc measurements before approval.');
  await page.getByRole('button', { name: 'Send to the MD for approval' }).click();
  await waitOutcome(page, /status=submitted/);
  // Sent again: the MD's reason no longer shows on the revision (it stays in the Job Card's history).
  await expect(page.getByTestId('revision-return-reason')).toHaveCount(0);
  const sentBack = await db().auditLog.findFirstOrThrow({ where: { entityType: 'JobCard', entityId: J.id, action: 'estimate.revision_sent_back' } });
  expect(JSON.stringify(sentBack.metadata)).toContain('Please confirm the disc measurements before approval.');

  await as(page, SOLO_OWNER);
  await open(page, `${J.url}/revisions`);
  await expect(page.getByTestId('revision-return-reason')).toHaveCount(0);
  await page.getByRole('button', { name: 'Approve the extra work' }).first().click();
  await waitOutcome(page, /status=md-approved/);
  await expect(page.getByTestId('revision-return-reason')).toHaveCount(0);

  await as(page, SOLO_DESK);
  await open(page, `${J.url}/revisions`);
  await page.getByTestId('revision-send').getByRole('button', { name: 'Send it to the customer' }).click();
  const whatsAppHref = await page.getByTestId('revision-whatsapp').getAttribute('href');
  expect(whatsAppHref).toMatch(/^https:\/\/wa\.me\/\d+\?text=/);
  const whatsAppText = new URL(whatsAppHref!).searchParams.get('text') ?? '';
  expect(whatsAppText).toContain(`for job card ${J.number}`);
  expect(whatsAppText).not.toContain(`(job card ${J.number})`);
  const mail = await latestMail(request, PORTAL_CUSTOMER.email, new RegExp(`^Extra work found on your vehicle: job card ${J.number}`), { since });
  expect(mail.html).toContain('Front brake discs (pair)');

  // The approved lines are untouched until the customer says yes.
  const mid = await db().estimateLineItem.findMany({ where: { estimate: { jobCardId: J.id } }, select: { id: true, description: true, amount: true }, orderBy: { id: 'asc' } });
  expect(mid.map((l) => [l.id, Number(l.amount)])).toEqual(before.map((l) => [l.id, Number(l.amount)]));

  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  await page.setViewportSize({ width: 390, height: 844 });
  await customerSignedIn(page, PORTAL_CUSTOMER);
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${J.id}`);
  const rev = page.getByTestId('portal-revision');
  await expect(rev.getByTestId('revision-item')).toHaveCount(1);
  await expect(rev.getByTestId('revision-item')).toContainText('Front brake discs (pair)');
  await expect(rev.getByTestId('revision-added')).toContainText('₦30,000.00');
  await page.screenshot({ path: test.info().outputPath('phone-extra-work.png'), fullPage: true });
  await rev.getByRole('button', { name: 'Approve the extra work' }).click();
  await expect(page.getByTestId('estimate-answer-done')).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });

  const after = await db().estimateLineItem.findMany({ where: { estimate: { jobCardId: J.id } }, select: { id: true, description: true, amount: true }, orderBy: { id: 'asc' } });
  // Every earlier line kept as it was; one new line added.
  for (const l of before) expect(String(after.find((a) => a.id === l.id)?.amount)).toBe(String(l.amount));
  expect(after.length).toBe(before.length + 1);
  expect(after.some((a) => a.description === 'Front brake discs (pair)')).toBe(true);
  // Every version is kept.
  expect(await db().estimateRevision.count({ where: { estimate: { jobCardId: J.id } } })).toBe(1);

  await as(page, SOLO_DESK);
  await open(page, `${J.url}/revisions`);
  await expect(page.getByTestId('revision-answer').first()).toContainText('Customer approved');
  expectNoUrlError(page);
});

test('the invoice is issued once; a part-payment gets a receipt; a credit note needs the MD; paid in full reads PAID with no bank details', async ({ page, request }) => {
  test.skip(!J.id, 'needs the job above');
  // The work is done and checked (Stage 3 covers the QC and the release).
  await db().jobCard.update({ where: { id: J.id }, data: { status: 'READY_FOR_COLLECTION' } });
  await as(page, SOLO_DESK);
  await open(page, J.url);
  await page.getByRole('button', { name: 'Issue invoice' }).click();
  await waitOutcome(page, /status=invoice-issued/);
  const inv = await db().invoice.findFirstOrThrow({ where: { jobCardId: J.id }, select: { id: true, invoiceNumber: true, total: true } });
  expect(await db().invoice.count({ where: { jobCardId: J.id } })).toBe(1);

  // A part-payment: a numbered receipt.
  await recordPayment(page, 20000, 'BANK_TRANSFER', 'Part-payment');
  const paid = await db().payment.findFirstOrThrow({ where: { jobCardId: J.id, notes: 'Part-payment' }, select: { id: true, receiptNumber: true } });
  expect(paid.receiptNumber).toMatch(/^RCT-\d{4}-\d{6}$/);

  // Front Desk asks for a credit note; only the MD approves it.
  await open(page, `${J.url}#invoice`);
  await page.getByTestId('credit-note-ask-open').click();
  const ask = page.getByTestId('credit-note-ask');
  await ask.locator('input[name="amount"]').fill('2500');
  await ask.locator('input[name="reason"]').fill('Consumables charged twice');
  await ask.getByRole('button', { name: 'Send to the MD' }).click();
  await waitOutcome(page, /status=credit-note-asked/);
  await expect(page.getByTestId('credit-note').first()).toContainText('Consumables charged twice');
  await expect(page.getByTestId('credit-note').first().getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);

  await as(page, SOLO_OWNER);
  await open(page, J.url);
  await page.getByTestId('credit-note').first().getByRole('button', { name: 'Approve', exact: true }).click();
  await waitOutcome(page, /status=credit-note-approved/);
  const cn = await db().creditNote.findFirstOrThrow({ where: { invoiceId: inv.id }, select: { creditNoteNumber: true, status: true } });
  expect(cn.status).toBe('APPROVED');
  expect(cn.creditNoteNumber).toMatch(/^CN-\d{4}-\d{6}$/);
  await expect(page.getByTestId('credit-notes-total')).toContainText('₦2,500.00');
  // The MD's own form never says "Send to the MD": it raises the credit note, which is then approved on its row.
  await page.getByTestId('credit-note-ask-open').click();
  await expect(page.getByTestId('credit-note-ask').getByRole('button', { name: 'Raise credit note' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send to the MD', exact: true })).toHaveCount(0);
  // The invoice itself never changes.
  expect((await db().invoice.findUniqueOrThrow({ where: { id: inv.id }, select: { total: true } })).total.toString()).toBe(inv.total.toString());

  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  await customerSignedIn(page, PORTAL_CUSTOMER);
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${J.id}`);
  const docs = page.getByTestId('visit-documents');
  await expect(docs).toContainText(`Invoice ${inv.invoiceNumber}`);
  await expect(docs).toContainText(`Receipt ${paid.receiptNumber}`);
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${J.id}/receipt/${paid.id}`);
  await expect(page.getByTestId('receipt-amount')).toHaveText('₦20,000.00');
  await expect(page.getByTestId('receipt-balance')).not.toHaveText('₦0.00');
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${J.id}/invoice`);
  await expect(page.locator('#customer-invoice')).toContainText(`Credit note ${cn.creditNoteNumber}`);
  await expect(page.locator('#customer-invoice')).toContainText('HOW TO PAY');
  await expect(page.getByTestId('invoice-paid')).toHaveCount(0);

  // The rest is paid: PAID, ₦0, no bank details.
  await as(page, SOLO_DESK);
  await open(page, J.url);
  await recordPayment(page, 'REMAINING', 'CASH');
  await customerSignedIn(page, PORTAL_CUSTOMER);
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${J.id}/invoice`);
  await expect(page.getByTestId('invoice-paid')).toHaveText('PAID');
  await expect(page.locator('#customer-invoice')).not.toContainText('HOW TO PAY');
  await expect(page.locator('#customer-invoice')).toContainText(/Balance due\s*₦0\.00/);
  await expect(page.getByTestId('invoice-warranty')).toHaveCount(0);

  // A receipt is the balance at the time it was given: the first one came before the credit note,
  // the last one after it, so only the last shows the credit note line, and ends at ₦0.00.
  const last = await db().payment.findFirstOrThrow({ where: { jobCardId: J.id }, orderBy: { recordedAt: 'desc' }, select: { id: true } });
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${J.id}/receipt/${last.id}`);
  await expect(page.getByTestId('receipt-credit-note')).toContainText(`Credit note ${cn.creditNoteNumber}`);
  await expect(page.getByTestId('receipt-balance')).toHaveText('₦0.00');
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${J.id}/receipt/${paid.id}`);
  await expect(page.getByTestId('receipt-credit-note')).toHaveCount(0);
  // The Payments card names the credit note on its own line.
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${J.id}`);
  await expect(page.getByTestId('payments-credit-note')).toContainText('₦2,500.00');
});

test('the workmanship warranty line is a setting, off by default; an invoice already issued keeps the wording it was issued with', async ({ page, request }) => {
  test.skip(!J.id, 'needs the invoice above');
  await as(page, SOLO_OWNER);
  await open(page, '/organisation');
  await expect(page.getByTestId('warranty-setting')).toHaveText('No');
  await open(page, '/organisation?editBilling=true');
  await page.locator('input[name="invoiceWarrantyOn"]').check();
  await page.locator('#invoiceWarrantyText').fill('Labour on this job is guaranteed for 60 days.');
  await page.getByRole('button', { name: 'Save Billing & Tax' }).click();
  await waitOutcome(page, /status=billing-updated/);
  await expect(page.getByTestId('warranty-setting')).toContainText('Labour on this job is guaranteed for 60 days.');

  // The invoice was issued with the line off: an issued invoice is locked, so it never gains the line.
  const issued = await db().invoice.findFirstOrThrow({ where: { jobCardId: J.id }, select: { id: true, invoiceNumber: true, warrantyText: true } });
  expect(issued.warrantyText).toBeNull();
  await open(page, `/print/invoices/${issued.id}`);
  await expect(page.getByText(issued.invoiceNumber).first()).toBeVisible();
  await expect(page.getByTestId('invoice-warranty')).toHaveCount(0);

  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  await customerSignedIn(page, PORTAL_CUSTOMER);
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${J.id}/invoice`);
  await expect(page.locator('#customer-invoice')).toBeVisible();
  await expect(page.getByTestId('invoice-warranty')).toHaveCount(0);
});

test('a fleet customer gets a proforma and approves on WhatsApp without paying; an individual has no proforma', async ({ page }) => {
  await as(page, SOLO_DESK);
  F.url = await openJob(page, FLEET.name, F.plate, 'Fleet service');
  await writeAndSend(page, [{ description: 'Fleet service labour', price: 35000, type: 'Labour' }]);
  // The proforma is drawn from the approved estimate: none until the customer approves.
  await expect(page.getByTestId('proforma-print')).toHaveCount(0);
  await page.goto(`/print/job-cards/${new URL(F.url, 'http://x').pathname.split('/').pop()}/estimate?variant=proforma`);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();

  await open(page, F.url);
  // The Front Desk records the customer's word through the one control (the owner's decision of 27 December).
  const panel = page.getByTestId('continue-without-customer');
  await panel.getByLabel(/Customer agreed by phone or in person/).check();
  await panel.getByLabel('Note (optional)').fill('Transport manager, on WhatsApp');
  await panel.getByRole('button', { name: 'Continue the job' }).click();
  await waitOutcome(page, /status=continued_agreed/);
  await expectStatus(page, 'In Progress');
  await expect(page.getByTestId('customer-approval')).toContainText('Customer agreed by phone or in person');
  await expect(page.getByTestId('customer-approval')).toContainText('Transport manager, on WhatsApp');

  const link = page.getByTestId('proforma-print');
  await expect(link).toBeVisible();
  const href = (await link.getAttribute('href'))!;
  await open(page, href);
  await expect(page.getByTestId('proforma-notice')).toContainText('Proforma: not a tax invoice');
  await expect(page.getByText('Approve and pay')).toHaveCount(0);

  // An individual's job has no proforma: "Page not found" (the pages stream behind
  // a loading screen, so the answer is in the page rather than a 404 status).
  await page.goto(`/print/job-cards/${J.id}/estimate?variant=proforma`);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await expect(page.getByTestId('proforma-notice')).toHaveCount(0);

  // Independent Stage 4 check: a fleet customer approved for 30-day credit gets an invoice due 30 days after issue.
  const fleetCustomer = await db().customer.findUniqueOrThrow({ where: { email: FLEET.email }, select: { id: true } });
  const md = await db().user.findUniqueOrThrow({ where: { email: SOLO_OWNER.email }, select: { id: true } });
  await db().customerCompany.update({ where: { customerId: fleetCustomer.id }, data: { paymentTermsDays: 30, creditLimit: 500000, creditApprovedById: md.id, creditApprovedAt: new Date() } });
  const fleetJobId = new URL(F.url, 'http://localhost').pathname.split('/').pop()!;
  await db().jobCard.update({ where: { id: fleetJobId }, data: { status: 'READY_FOR_COLLECTION' } });
  await as(page, SOLO_DESK);
  await open(page, F.url);
  await page.getByRole('button', { name: 'Issue invoice' }).click();
  await waitOutcome(page, /status=invoice-issued/);
  const fleetInvoice = await db().invoice.findUniqueOrThrow({ where: { jobCardId: fleetJobId }, select: { issuedAt: true, dueDate: true } });
  expect(fleetInvoice.dueDate, 'credit invoice has a due date').not.toBeNull();
  expect(Math.round((fleetInvoice.dueDate!.getTime() - fleetInvoice.issuedAt.getTime()) / 86_400_000), '30-day credit term').toBe(30);
});

test('one workshop: the MD keeps the bank details on Organisation → Workshop details; the Front Desk cannot open it', async ({ page }) => {
  test.skip(!J.branchId, 'needs the job above');
  await as(page, SOLO_OWNER);
  await open(page, '/organisation');
  // The test database holds other specs' branches too: this job's workshop is the one to edit.
  const edit = page.locator(`[data-testid="branch-bank-edit"][href="/organisation/workshop/${J.branchId}"]`);
  await expect(edit).toBeVisible();
  await expect(page.locator('[data-testid="branch-bank-edit"][href^="/branches/"]')).toHaveCount(0);
  await edit.click();
  await expect(page).toHaveURL(new RegExp(`/organisation/workshop/${J.branchId}`));
  const form = page.getByTestId('workshop-details-form');
  await expect(form).toBeVisible();
  await form.locator('input[name="bankName"]').fill(BANK.bankName);
  await form.locator('input[name="bankAccountName"]').fill(BANK.bankAccountName);
  await form.locator('input[name="bankAccountNumber"]').fill(BANK.bankAccountNumber);
  await page.getByRole('button', { name: 'Save Workshop Details' }).click();
  await waitOutcome(page, /status=workshop-updated/);
  await expect(page.getByText('Workshop details saved.')).toBeVisible();
  const b = await db().branch.findUniqueOrThrow({ where: { id: J.branchId }, select: { bankName: true, bankAccountNumber: true } });
  expect(b).toEqual({ bankName: BANK.bankName, bankAccountNumber: BANK.bankAccountNumber });
  // The Front Desk never had the settings areas (unless the MD grants them): no new way in.
  await db().user.update({ where: { email: SOLO_DESK.email }, data: { accessGrants: [] } });
  await as(page, SOLO_DESK);
  await page.goto(`/organisation/workshop/${J.branchId}`);
  await expect(page).toHaveURL(/access-denied/);
});

test('customers see Work in progress during quality check on phone, tablet and desktop; no QC-only notice or email leaks', async ({ page, request }) => {
  test.skip(!J.id, 'needs the job above');
  const job = await db().jobCard.findUniqueOrThrow({ where: { id: J.id }, select: { status: true, workStartedAt: true } });
  await db().jobCard.update({ where: { id: J.id }, data: { status: 'QUALITY_CHECK', workStartedAt: job.workStartedAt ?? new Date() } });
  try {
    await customerSignedIn(page, PORTAL_CUSTOMER);
    for (const viewport of [{ width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(viewport);
      await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${J.id}`);
      await expect(page.getByText('Work in progress', { exact: true }).first()).toBeVisible();
      await expect(page.getByText(/quality check|final check|road test/i)).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `no horizontal overflow at ${viewport.width}px`).toBeLessThanOrEqual(1);
    }
  } finally {
    await db().jobCard.update({ where: { id: J.id }, data: { status: job.status } });
  }
  expect(await countMail(request, PORTAL_CUSTOMER.email, /quality|final check|road test/i)).toBe(0);
  const latest = await latestMail(request, PORTAL_CUSTOMER.email, /./, { since });
  expect(latest.html).toContain('This is an automated message. Please do not reply to this email.');
});
