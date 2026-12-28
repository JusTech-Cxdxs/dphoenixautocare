import { test, expect } from '@playwright/test';
import { CUSTOMER, SOLO_DESK, SOLO_OWNER, ORGANISATION_SLUG } from './people';
import { as, open, expectNoUrlError, waitOutcome } from './helpers';
import { db, freshVehicle, jobCardIdFromUrl } from './db';
import { expectStatus, jcForm, passQc, recordPayment, releaseVehicle, statusPanel, suggestion } from './workflows';
import { INVENTORY_ENABLED } from './edition';

/**
 * The two-person workshop: one Front Desk person, who is also the
 * administrator, runs a whole job alone, from check-in to check-out. Nothing
 * waits for another role; a step that normally would is skipped with a short
 * reason, kept in the job's history. With "The MD approves every estimate"
 * switched on, the estimate waits for the Owner / MD instead.
 *
 * The two people are seeded switched off (so the other specs' counts of who
 * is told and who may approve stay as they were), and are switched on here.
 */
test.describe.configure({ mode: 'serial' });
test.skip(INVENTORY_ENABLED, 'The one-screen estimate entry is used when the Store is switched off.');

const S = { plate: '', url: '', id: '', techId: '', depositWas: true };
/** A technician with a staff record only (no login): Not verified, chosen from the staff list. */
const TECH_NAME = 'Bayo Bench';
const people = [SOLO_DESK.email, SOLO_OWNER.email];
const setRules = (data: { estimateNeedsMdApproval?: boolean; frontDeskSeesMoney?: boolean }) => db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data });

test.beforeAll(async () => {
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: true } });
  const org = await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true } });
  const email = `staff-e2e-solo-tech@no-login.invalid`;
  S.techId = (await db().user.upsert({
    where: { email },
    create: { email, fullName: TECH_NAME, organisationId: org.id, accountType: 'EMPLOYEE', hasLogin: false, emailVerified: false, isActive: true },
    update: { fullName: TECH_NAME, isActive: true, hasLogin: false, emailVerified: false },
    select: { id: true },
  })).id;
  // Part A: the technician picker offers people with the Technician role only (a staff record's role is chosen, never typed).
  const techRole = await db().role.findUniqueOrThrow({ where: { organisationId_slug: { organisationId: org.id, slug: 'technician' } }, select: { id: true } });
  await db().userRole.upsert({ where: { userId_roleId: { userId: S.techId, roleId: techRole.id } }, create: { userId: S.techId, roleId: techRole.id }, update: {} });
  await setRules({ estimateNeedsMdApproval: false, frontDeskSeesMoney: true });
  // The deposit before work stays off at this workshop (the owner's decision): the customer's word starts the work.
  S.depositWas = (await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { depositRequired: true } })).depositRequired;
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { depositRequired: false } });
});
test.afterAll(async () => {
  await setRules({ estimateNeedsMdApproval: false, frontDeskSeesMoney: true });
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { depositRequired: S.depositWas } });
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: false } });
});

/** The Front Desk opens a job that waits for nobody; returns its path. */
async function openAlone(page: import('@playwright/test').Page, plate: string, complaint: string): Promise<string> {
  await page.goto('/workshop/job-cards');
  const form = jcForm(page, 'Open Job Card');
  const reveal = page.getByRole('button', { name: 'Open a new Job Card' });
  if (await reveal.isVisible().catch(() => false)) {
    await expect(async () => {
      if (!(await form.isVisible()) && (await reveal.isVisible())) await reveal.click();
      await expect(form).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 30_000 });
  }
  await form.getByPlaceholder('Search by name, email, or phone…').fill(CUSTOMER.name);
  await page.getByRole('option', { name: new RegExp(CUSTOMER.name) }).first().click();
  const vehicle = form.locator('select[name="vehicleId"]');
  await expect(vehicle.locator('option', { hasText: plate })).toHaveCount(1);
  await vehicle.selectOption((await vehicle.locator('option', { hasText: plate }).first().getAttribute('value'))!);
  // No supervisor to choose: the person at the desk supervises the job. The technician is picked from the staff list, never typed.
  await expect(form.locator('select[name="supervisorId"]')).toHaveCount(0);
  await expect(form.getByText('You supervise this job: nothing waits for a supervisor.')).toBeVisible();
  await expect(form.locator('input[name="technicianName"]')).toHaveCount(0);
  await form.locator('select[name="technicianId"]').selectOption(S.techId);
  await form.locator('input[name="mileageAtCheckIn"]').fill('88450');
  await form.locator('input[name="complaints"]').first().fill(complaint);
  await form.getByRole('button', { name: 'Open Job Card' }).click();
  await waitOutcome(page, /\/workshop\/job-cards\/[^/?]+\?status=job_card_created/);
  return new URL(page.url()).pathname;
}

/** Type one line into the estimate and save it. */
async function writeEstimate(page: import('@playwright/test').Page, lines: { description: string; quantity: number; price: number; labour?: boolean }[]) {
  const editor = page.getByTestId('estimate-editor');
  await expect(editor).toBeVisible();
  for (const [i, l] of lines.entries()) {
    const n = i + 1;
    if (i > 0) await editor.getByRole('button', { name: '+ Add a line' }).click();
    await editor.getByLabel(`Line ${n} description`).fill(l.description);
    await editor.getByLabel(`Line ${n} quantity`).fill(String(l.quantity));
    await editor.getByLabel(`Line ${n} unit price`).fill(String(l.price));
    if (l.labour) await editor.getByLabel(`Line ${n} type`).selectOption('Labour');
  }
  await editor.getByRole('button', { name: 'Save estimate' }).click();
  await expect(editor.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();
}

test('the Front Desk opens a job: approved at once, the technician chosen from the staff list and accepted for them in one tap', async ({ page }) => {
  S.plate = (await freshVehicle('SOLO')).plate;
  await as(page, SOLO_DESK);
  S.url = await openAlone(page, S.plate, 'Brakes squeal when stopping');
  S.id = await jobCardIdFromUrl(S.url);
  const job = await db().jobCard.findUniqueOrThrow({ where: { id: S.id }, select: { approvalStatus: true, technicianAcceptanceStatus: true, assignedTechnicianId: true, technicianName: true, mileageAtCheckIn: true, supervisor: { select: { email: true } } } });
  expect(job.approvalStatus).toBe('APPROVED');
  expect(job.assignedTechnicianId).toBe(S.techId);
  expect(job.technicianAcceptanceStatus).toBe('PENDING');
  expect(job.technicianName).toBe(TECH_NAME);
  expect(job.mileageAtCheckIn).toBe(88450);
  expect(job.supervisor?.email).toBe(SOLO_DESK.email);
  // Nothing to approve; one Technician line, in the main area and the sidebar.
  await expect(page.locator('#review-approval')).toHaveCount(0);
  await expect(page.getByText('Awaiting Supervisor Approval')).toHaveCount(0);
  await expect(page.getByTestId('technician-main')).toContainText(`${TECH_NAME}, waiting to accept`);
  await expect(page.getByTestId('technician-line')).toContainText(`${TECH_NAME}, waiting to accept`);
  // No repeated assign / respond panels.
  await expect(page.getByRole('heading', { name: 'Assign technician' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Respond to this assignment' })).toHaveCount(0);
  // The Front Desk accepts for the technician (no login) in one tap: no "changed just now" error.
  await page.getByTestId('technician-answer').getByRole('button', { name: 'Accept for Bayo' }).click();
  await waitOutcome(page, /status=technician-accepted/);
  expectNoUrlError(page);
  await expect(page.getByText('This assignment changed just now')).toHaveCount(0);
  await expect(page.getByTestId('technician-line')).toContainText(`${TECH_NAME}, accepted`);
  await expect(page.getByTestId('technician-answer')).toHaveCount(0);
  const trail = page.getByRole('heading', { name: 'Audit trail' }).locator('..');
  await expect(trail.getByText('Accepted by Dupe for Bayo').first()).toBeVisible();
  // Not verified: nothing was emailed to them (they have no address to send to).
  expect(await db().jobCard.count({ where: { id: S.id, technicianAcceptanceStatus: 'ACCEPTED' } })).toBe(1);
  await expect(page.getByTestId('estimate-editor')).toBeVisible();
  expect(await db().auditLog.count({ where: { entityId: S.id, action: 'job_card.run_alone' } })).toBe(1);
});

test('writes the estimate, approves it and tells the customer, all in one sitting', async ({ page }) => {
  await as(page, SOLO_DESK);
  await open(page, S.url);
  await writeEstimate(page, [
    { description: 'Front brake pads (set)', quantity: 1, price: 45000 },
    { description: 'Fit pads and bleed the brakes', quantity: 1, price: 20000, labour: true },
    { description: 'Brake fluid DOT4 (litres)', quantity: 4.5, price: 3500 },
  ]);
  // A quantity to two decimal places: 4.5 × ₦3,500 = ₦15,750, on the line and in the total.
  const editor = page.getByTestId('estimate-editor');
  await expect(editor.getByLabel('Line 3 quantity')).toHaveAttribute('inputmode', 'decimal');
  await expect(editor.getByTestId('estimate-row').nth(2)).toContainText('₦15,750.00');
  await expect(page.getByTestId('estimate-total')).toContainText('₦80,750.00');
  const fluid = await db().estimateLineItem.findFirstOrThrow({ where: { estimate: { jobCardId: S.id }, description: 'Brake fluid DOT4 (litres)' }, select: { quantity: true, exactQuantity: true, amount: true } });
  expect([Number(fluid.exactQuantity), fluid.quantity, Number(fluid.amount)]).toEqual([4.5, 5, 15750]);
  // After saving, the screen shows the quantity as typed.
  await page.reload();
  // (While the page streams in, a hidden copy can sit beside the shown one: read the one on screen.)
  await expect(page.getByTestId('estimate-editor').getByLabel('Line 3 quantity').filter({ visible: true })).toHaveValue('4.5');
  // One button, not three: no supervisor step, no Manager step.
  await expect(page.getByRole('button', { name: 'Submit for validation' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Approve as Manager' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Approve estimate', exact: true }).click();
  await waitOutcome(page, /status=estimate-approved-alone/);
  const est = await db().estimate.findUniqueOrThrow({ where: { jobCardId: S.id }, select: { status: true, managerApprovedBy: { select: { email: true } } } });
  expect(est.status).toBe('MANAGER_APPROVED');
  expect(est.managerApprovedBy?.email).toBe(SOLO_DESK.email);
  expect(await db().auditLog.count({ where: { entityId: S.id, action: 'estimate.approved_alone' } })).toBe(1);
  // One step: the email goes with the PDF attached, and WhatsApp is offered at once.
  await page.getByRole('button', { name: 'Send estimate', exact: true }).click();
  await expect(page.getByTestId('estimate-sent')).toContainText('Emailed to the customer with the estimate PDF attached.');
  await expect(page.getByText(/^Customer notified on /)).toBeVisible();
  await expectStatus(page, 'Awaiting Customer Approval');
  // A computer: WhatsApp Web (or the WhatsApp app) with the message and a link to the PDF, and the download; no share sheet.
  await expect(page.getByTestId('send-estimate-share-pdf')).toHaveCount(0);
  await expect(page.getByTestId('send-estimate-web')).toHaveAttribute('href', /^https:\/\/web\.whatsapp\.com\/send\?phone=\d+&text=/);
  const href = (await page.getByTestId('send-estimate-open').getAttribute('href')) ?? '';
  expect(href).toMatch(/^https:\/\/wa\.me\/\d+\?text=/);
  const text = decodeURIComponent(href.split('?text=')[1] ?? '');
  expect(text).toMatch(/https?:\/\/\S+\/d\/[A-Za-z0-9_-]{43}/);
  expect(text).toContain('Approve or decline it here: ');
  // The WhatsApp message did not replace the emailed approval link: one live link, the one both carry.
  const est2 = await db().estimate.findUniqueOrThrow({ where: { jobCardId: S.id }, select: { id: true } });
  expect(await db().estimateApprovalLink.count({ where: { estimateId: est2.id, revokedAt: null, usedAt: null } })).toBe(1);
  const pdf = await page.request.get((await page.getByTestId('send-estimate-download').getAttribute('href'))!);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()['content-type']).toBe('application/pdf');
  expect((await pdf.body()).subarray(0, 4).toString()).toBe('%PDF');
});

test('on a phone that can share files, "Share PDF on WhatsApp" hands over the real PDF and the message', async ({ page }) => {
  // A stand-in for the phone's share sheet: it records what it was given.
  await page.addInitScript(() => {
    const w = window as unknown as { __shared?: unknown };
    // A phone (Stage 7: a computer gets WhatsApp Web instead of the share sheet).
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36' });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: (d: { files?: File[] }) => Boolean(d?.files?.length) });
    Object.defineProperty(navigator, 'share', { configurable: true, value: async (d: { files?: File[]; text?: string }) => { w.__shared = { files: (d.files ?? []).map((f) => ({ name: f.name, type: f.type, size: f.size })), text: d.text ?? '' }; } });
  });
  await as(page, SOLO_DESK);
  await open(page, S.url);
  await page.getByTestId('estimate-whatsapp').click();
  const share = page.getByTestId('estimate-whatsapp-share-pdf');
  await expect(share).toHaveText('Share PDF on WhatsApp');
  await expect(share).toBeEnabled();
  await share.click();
  await expect(page.getByText('Choose WhatsApp, then the customer, and send.')).toBeVisible();
  const shared = await page.evaluate(() => (window as unknown as { __shared: { files: { name: string; type: string; size: number }[]; text: string } }).__shared);
  expect(shared.files).toHaveLength(1);
  expect(shared.files[0]!.name).toMatch(/^Estimate-.+\.pdf$/);
  expect(shared.files[0]!.type).toBe('application/pdf');
  expect(shared.files[0]!.size).toBeGreaterThan(1000);
  expect(shared.text).toContain('Approve or decline it here: ');
  // The link and the download stay beside it.
  await expect(page.getByTestId('estimate-whatsapp-open')).toBeVisible();
  await expect(page.getByTestId('estimate-whatsapp-download')).toBeVisible();
});

test('the wait for the customer\'s answer: the status form no longer skips it; "Continue without the customer" does, and the history says how', async ({ page }) => {
  await as(page, SOLO_DESK);
  await open(page, S.url);
  // The status form offers no step past the customer's answer (the owner's decision: one control for it).
  const move = page.getByRole('link', { name: 'Move to another step, or skip one' });
  if (await move.count()) {
    await move.click();
    await page.waitForURL(/editStatus=true/);
    const form = statusPanel(page).locator('form').filter({ has: page.getByLabel('New status') });
    if (await form.count()) await expect(form.getByLabel('New status').locator('option[value="IN_PROGRESS"]')).toHaveCount(0);
    await open(page, S.url);
  }
  // The one control: the customer agreed on the phone, with a note (the next tests take this job to its release).
  const panel = page.getByTestId('continue-without-customer');
  await expect(panel).toBeVisible();
  await panel.getByLabel(/Customer agreed by phone or in person/).check();
  await panel.getByLabel('Note (optional)').fill('Customer said yes on the phone; deposit to follow');
  await panel.getByRole('button', { name: 'Continue the job' }).click();
  await waitOutcome(page, /status=continued_agreed_started/);
  await expectStatus(page, 'In Progress');
  expectNoUrlError(page);
  const row = await db().auditLog.findFirst({ where: { entityId: S.id, action: 'job_card.continued_without_customer' }, select: { metadata: true } });
  expect(JSON.stringify(row?.metadata)).toContain('Customer said yes on the phone; deposit to follow');
  const est = await db().estimate.findFirst({ where: { jobCardId: S.id }, select: { customerApprovedVia: true, customerApprovedTotal: true } });
  expect(est?.customerApprovedVia, 'a staff-recorded approval').toBe('IN_PERSON');
  expect(est?.customerApprovedTotal, 'with the total shown kept').not.toBeNull();
  await expect(page.getByText(/Customer agreed by phone or in person, recorded by/)).toBeVisible();
  // And the history on the page says so.
  await open(page, S.url);
  const trail = page.getByRole('heading', { name: 'Audit trail' }).locator('..');
  const showAll = trail.getByRole('button', { name: /^Show all/ });
  if (await showAll.count()) await showAll.click();
  await expect(trail.getByText(/Customer agreed by phone or in person — Customer said yes on the phone; deposit to follow/).first()).toBeVisible();
});

test('work done goes to QC by the MD; Front Desk marks it ready and takes the payment; only the MD releases', async ({ page }) => {
  await as(page, SOLO_DESK);
  await open(page, S.url);
  // Every forward step is on the Job timeline, once: the Status panel repeats none of them.
  await expect(statusPanel(page).getByTestId('status-next-in-timeline')).toBeVisible();
  await expect(statusPanel(page).getByRole('button', { name: /Work done|Passed quality check|Ready for Collection|Check out vehicle/ })).toHaveCount(0);
  // Ready needs QC passed first: the one step now is "send to QC".
  await expect(page.getByTestId('flow-ready')).toHaveCount(0);
  await page.getByTestId('flow-send-to-qc').getByRole('button', { name: 'Work done: send to QC' }).click();
  await waitOutcome(page, /status=flow-qc-sent/);
  await expectStatus(page, 'Quality Check');
  await expect(page.getByTestId('flow-qc-waiting')).toContainText('Waiting for QC by the MD');

  // QC is the MD's (the default setting): the MD finds it in the QC queue and passes it.
  await as(page, SOLO_OWNER);
  await open(page, '/workshop/qc');
  await expect(page.getByTestId('qc-queue-row').filter({ hasText: S.plate })).toBeVisible();
  await passQc(page, S.id);

  // Front Desk: ready for collection and the payment, but never the release.
  await as(page, SOLO_DESK);
  await open(page, S.url);
  await page.getByTestId('flow-ready').getByRole('button', { name: 'QC passed: ready for collection' }).click();
  await waitOutcome(page, /status=flow-ready/);
  await expectStatus(page, 'Ready for Collection');
  await recordPayment(page, 'FULL', 'CASH', 'Paid at collection');
  await expect(page.getByText('Paid in full — nothing further to record.')).toBeVisible();
  await expect(page.getByTestId('flow-release')).toHaveCount(0);
  await expect(page.getByTestId('flow-release-waiting')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Release the vehicle' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Request close' })).toHaveCount(0);
  // Front Desk never sees the release page: opened by its address, it is "You don't have access to this page" (the job card
  // pages stream behind a loading screen, so the answer is shown in the page rather than as a 404 status).
  await page.goto(`/workshop/job-cards/${S.id}/release`);
  await expect(page.getByRole('heading', { name: "You don't have access to this page" })).toBeVisible();
  await expect(page.getByTestId('release-form')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Release the vehicle' })).toHaveCount(0);

  // The MD releases: who and when are recorded.
  await as(page, SOLO_OWNER);
  await open(page, S.url);
  await expect(page.getByTestId('flow-release')).toBeVisible();
  await releaseVehicle(page, S.id, 'Ada Driver');
  await expect(statusPanel(page).locator('span').first()).toHaveText('Checked Out', { timeout: 30_000 });
  const rel = await db().jobCardRelease.findUniqueOrThrow({ where: { jobCardId: S.id }, select: { releasedByName: true, collectedByName: true, feedbackToken: true } });
  expect(rel.releasedByName).toBe(SOLO_OWNER.name);
  expect(rel.collectedByName).toBe('Ada Driver');
  expect(rel.feedbackToken).toBeTruthy();
  expect(await db().jobCard.count({ where: { id: S.id, status: 'CHECKED_OUT' } })).toBe(1);
});

test('"The MD approves every estimate": the Front Desk sends it to the MD and cannot approve it; the MD gives the final word', async ({ page }) => {
  await setRules({ estimateNeedsMdApproval: true });
  const plate = (await freshVehicle('SOLM')).plate;
  await as(page, SOLO_DESK);
  const url = await openAlone(page, plate, 'Service due');
  const id = await jobCardIdFromUrl(url);
  await writeEstimate(page, [{ description: 'Engine oil 5W-30 (5 litres)', quantity: 1, price: 38000 }]);
  await page.getByRole('button', { name: 'Send to the MD for approval' }).click();
  await waitOutcome(page, /status=estimate-with-md/);
  await expect(page.getByTestId('estimate-with-md')).toBeVisible();
  expect((await db().estimate.findUniqueOrThrow({ where: { jobCardId: id }, select: { status: true } })).status).toBe('APPROVED');
  // No way round it from the Front Desk's page.
  await expect(page.getByRole('button', { name: 'Approve estimate', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Approve as Manager' })).toHaveCount(0);

  await as(page, SOLO_OWNER);
  await open(page, url);
  await page.getByRole('button', { name: 'Approve estimate', exact: true }).click();
  await waitOutcome(page, /status=estimate-approved-alone/);
  const est = await db().estimate.findUniqueOrThrow({ where: { jobCardId: id }, select: { status: true, managerApprovedBy: { select: { email: true } } } });
  expect(est.status).toBe('MANAGER_APPROVED');
  expect(est.managerApprovedBy?.email).toBe(SOLO_OWNER.email);
  await setRules({ estimateNeedsMdApproval: false });
});

test('the Owner / MD sets how the workshop runs; the Front Desk cannot open the settings; with money totals off the Front Desk gets no money report', async ({ page }) => {
  await as(page, SOLO_OWNER);
  await page.goto('/organisation');
  const rules = page.locator('#how-the-workshop-runs');
  // A page that is still streaming in can briefly hold the old and the new copy: wait until one copy holds still.
  await expect(async () => {
    await expect(rules).toHaveCount(1);
    await page.waitForTimeout(700);
    await expect(rules).toHaveCount(1);
  }).toPass({ timeout: 30_000 });
  await expect(rules.getByLabel('The MD approves every estimate')).not.toBeChecked();
  await expect(rules.getByLabel('Front Desk sees money totals')).toBeChecked();
  // A click made while the page is still starting up can be lost (the box springs back): untick until it stays unticked.
  const money = rules.getByLabel('Front Desk sees money totals');
  await expect(async () => {
    if (await money.isChecked()) await money.uncheck({ timeout: 5_000 });
    await expect(money).not.toBeChecked({ timeout: 2_000 });
  }).toPass({ timeout: 45_000 });
  await rules.getByRole('button', { name: 'Save' }).click();
  await waitOutcome(page, /status=rules-updated/);
  expect((await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { frontDeskSeesMoney: true } })).frontDeskSeesMoney).toBe(false);

  await as(page, SOLO_DESK);
  // System settings and Business Analytics are the MD's (unless the MD grants them).
  await page.goto('/organisation');
  await page.waitForURL(/\/access-denied/);
  await page.goto('/analytics');
  await page.waitForURL(/\/access-denied/);
  // Money totals off: the fleet report (spend and amounts owed) is refused.
  const fleet = await db().customer.findFirst({ where: { customerType: 'ORGANIZATION', vehicles: { some: {} } }, select: { id: true } });
  if (fleet) expect((await page.request.get(`/api/fleet/${fleet.id}/report?format=pdf`)).status()).toBe(403);
  // The daily work is untouched: job cards still open.
  await page.goto('/workshop/job-cards');
  await expect(page.getByRole('heading', { name: 'Job Cards', level: 1 })).toBeVisible();
  await setRules({ frontDeskSeesMoney: true });
});

test('other roles are switched off until switched on; a role people hold cannot be switched off', async ({ page }) => {
  // One role nobody holds, switched off for this check and put back after.
  const org = await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true, extraRoles: true } });
  await db().organisation.update({ where: { id: org.id }, data: { extraRoles: org.extraRoles.filter((s) => s !== 'calendar-user') } });
  const holders = await db().userRole.findMany({ where: { role: { organisationId: org.id, slug: 'calendar-user' } }, select: { userId: true } });
  await db().user.updateMany({ where: { id: { in: holders.map((h) => h.userId) } }, data: { isActive: false } });
  try {
    await as(page, SOLO_OWNER);
    await page.goto('/roles');
    const other = page.locator('#other-roles');
    const row = other.getByRole('listitem').filter({ hasText: 'Calendar User' });
    await expect(row.getByText('Switched off')).toBeVisible();
    // Not offered when adding a person.
    await page.goto('/users/new');
    const firstRole = page.getByRole('textbox', { name: 'First role' });
    // Typing while the page is still starting up shows no suggestions: type again until the list answers.
    await expect(async () => {
      await firstRole.fill('');
      await firstRole.fill('Front Desk');
      await expect(suggestion(page, 'Front Desk (Admin)')).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 30_000 });
    await firstRole.fill('Calendar');
    await expect(suggestion(page, 'Calendar User')).toHaveCount(0);
    await open(page, '/roles');
    // A click made while the page is still starting up can be lost: click again until the switch answers.
    const switchOn = page.locator('#other-roles').getByRole('button', { name: 'Switch on Calendar User' });
    await expect(async () => {
      if (!/status=role-on/.test(page.url())) await switchOn.click({ timeout: 5_000 });
      await page.waitForURL(/status=(role-on|role-off)|error=/, { timeout: 10_000 });
    }).toPass({ timeout: 45_000 });
    await waitOutcome(page, /status=role-on/);
    expect((await db().organisation.findUniqueOrThrow({ where: { id: org.id }, select: { extraRoles: true } })).extraRoles).toContain('calendar-user');
    // A role with people in it stays on.
    await page.locator('#other-roles').getByRole('button', { name: 'Switch off Technician' }).click();
    await expect(page.getByText(/still (has|have) this role/)).toBeVisible();
  } finally {
    await db().user.updateMany({ where: { id: { in: holders.map((h) => h.userId) } }, data: { isActive: true } });
    await db().organisation.update({ where: { id: org.id }, data: { extraRoles: org.extraRoles } });
  }
});

test('the Type dropdown: Part, Labour and External save and show again, with subtotals by type above the VAT', async ({ page }) => {
  const { plate } = await freshVehicle('TYPE');
  await as(page, SOLO_DESK);
  const url = await openAlone(page, plate, 'Head gasket leaking');
  const id = await jobCardIdFromUrl(url);
  const editor = page.getByTestId('estimate-editor');
  await expect(editor).toBeVisible();
  // Part is the default, and the three kinds are the choices.
  const first = editor.getByLabel('Line 1 type');
  await expect(first).toHaveValue('EXTERNAL_PART');
  await expect(first.locator('option')).toHaveText(['Part', 'Labour', 'External']);
  const lines = [
    { description: 'Head gasket set', quantity: 1, price: 52000, type: 'Part' },
    { description: 'Remove and refit the cylinder head', quantity: 6, price: 7500, type: 'Labour' },
    { description: 'Skim the cylinder head (machine shop)', quantity: 1, price: 18000, type: 'External' },
  ];
  for (const [i, l] of lines.entries()) {
    const n = i + 1;
    if (i > 0) await editor.getByRole('button', { name: '+ Add a line' }).click();
    await editor.getByLabel(`Line ${n} description`).fill(l.description);
    await editor.getByLabel(`Line ${n} quantity`).fill(String(l.quantity));
    await editor.getByLabel(`Line ${n} unit price`).fill(String(l.price));
    await editor.getByLabel(`Line ${n} type`).selectOption(l.type);
  }
  // Keyboard: Tab reaches the dropdown, arrow keys change it, Enter moves on to the next line.
  await editor.getByLabel('Line 2 description').focus();
  await page.keyboard.press('Tab');
  await expect(editor.getByLabel('Line 2 type')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(editor.getByLabel('Line 2 type')).toHaveValue('EXTERNAL_JOB');
  await page.keyboard.press('ArrowUp');
  await expect(editor.getByLabel('Line 2 type')).toHaveValue('LABOUR');
  await page.keyboard.press('Enter');
  await expect(editor.getByLabel('Line 3 description')).toBeFocused();
  // Subtotals by type: Parts 52,000; Labour 6 × 7,500 = 45,000; External 18,000.
  await expect(editor.getByTestId('estimate-subtotal-parts')).toContainText('₦52,000.00');
  await expect(editor.getByTestId('estimate-subtotal-labour')).toContainText('₦45,000.00');
  await expect(editor.getByTestId('estimate-subtotal-external')).toContainText('₦18,000.00');
  await editor.getByRole('button', { name: 'Save estimate' }).click();
  await expect(editor.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();
  const saved = await db().estimateLineItem.findMany({ where: { estimate: { jobCardId: id } }, select: { description: true, type: true } });
  expect(Object.fromEntries(saved.map((l) => [l.description, l.type]))).toEqual({ 'Head gasket set': 'EXTERNAL_PART', 'Remove and refit the cylinder head': 'LABOUR', 'Skim the cylinder head (machine shop)': 'EXTERNAL_JOB' });
  // Shown again after a reload, each with its own type.
  await open(page, url);
  for (const [i, v] of ['EXTERNAL_PART', 'LABOUR', 'EXTERNAL_JOB'].entries()) await expect(page.getByTestId('estimate-editor').getByLabel(`Line ${i + 1} type`)).toHaveValue(v);
  await expect(page.getByTestId('estimate-subtotal-external')).toContainText('₦18,000.00');
  // The PDF (made once the estimate is approved) carries the Type column and the same subtotals.
  await db().estimate.update({ where: { jobCardId: id }, data: { status: 'MANAGER_APPROVED' } });
  const pdf = await page.request.get(`/api/documents/pdf?kind=ESTIMATE&id=${id}`);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()['content-type']).toBe('application/pdf');
  expect((await pdf.body()).subarray(0, 4).toString()).toBe('%PDF');
});

/**
 * Sections on the estimate. Assumes, like the tests above, the Store switched
 * off (the one-screen estimate) and the Front Desk running the job alone; the
 * second estimate's suggestion assumes this organisation has fewer than 300
 * descriptions used more often than this one among its newest 3,000 lines.
 */
test('sections: a heading with its lines and subtotal, a unit picked from the suggestions, kept after a reload; a line written before is offered on the next estimate', async ({ page }) => {
  const { plate } = await freshVehicle('SEC');
  await as(page, SOLO_DESK);
  const url = await openAlone(page, plate, 'Brakes grinding');
  const id = await jobCardIdFromUrl(url);
  const editor = page.getByTestId('estimate-editor');
  await expect(editor).toBeVisible();
  // Descriptions of this run only, so nothing written by an earlier run fills them in.
  const check = `Road test and diagnosis ${plate}`;
  const pads = `Front brake pads ${plate}`;
  const fit = `Fit the pads and bleed the brakes ${plate}`;

  // A line before any heading stays outside the sections.
  await editor.getByLabel('Line 1 description').fill(check);
  await editor.getByLabel('Line 1 unit price').fill('5000');
  // One tap: a heading, with a fresh line under it; the cursor goes to the heading.
  await editor.getByRole('button', { name: '+ Add section' }).click();
  const heading = editor.getByLabel('Section 1 heading');
  await expect(heading).toBeFocused();
  await expect(heading).toHaveAttribute('list', 'estimate-section-suggestions');
  await expect(page.locator('#estimate-section-suggestions > option[value="Brakes"]')).toHaveCount(1);
  await heading.fill('Brakes');
  await expect(editor.getByTestId('estimate-row')).toHaveCount(2);
  await editor.getByLabel('Line 2 description').fill(pads);
  await editor.getByLabel('Line 2 quantity').fill('2');
  // The unit is on the line itself (not behind More), with suggestions.
  const unit = editor.getByLabel('Line 2 unit', { exact: true });
  await expect(unit).toBeVisible();
  await expect(unit).toHaveAttribute('list', 'estimate-unit-suggestions');
  await expect(page.locator('#estimate-unit-suggestions > option[value="set"]')).toHaveCount(1);
  await unit.fill('set');
  await editor.getByLabel('Line 2 unit price').fill('22500');
  await editor.getByRole('button', { name: '+ Add a line' }).click();
  await editor.getByLabel('Line 3 description').fill(fit);
  await editor.getByLabel('Line 3 type').selectOption('Labour');
  await editor.getByLabel('Line 3 unit', { exact: true }).fill('job');
  await editor.getByLabel('Line 3 unit price').fill('15000');
  // The section's subtotal: 2 × 22,500 + 15,000 (the line above the heading is not in it).
  const brakes = editor.getByTestId('estimate-section');
  await expect(brakes).toHaveCount(1);
  await expect(brakes.getByTestId('estimate-section-subtotal')).toHaveText('₦60,000.00');
  // The subtotals by type are still there.
  await expect(editor.getByTestId('estimate-subtotal-labour')).toContainText('₦15,000.00');
  await editor.getByRole('button', { name: 'Save estimate' }).click();
  await expect(editor.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();
  const saved = await db().estimateLineItem.findMany({ where: { estimate: { jobCardId: id } }, orderBy: { position: 'asc' }, select: { description: true, section: true, position: true, unitOfMeasure: true } });
  expect(saved.map((l) => [l.description, l.section, l.position, l.unitOfMeasure])).toEqual([[check, null, 0, null], [pads, 'Brakes', 1, 'set'], [fit, 'Brakes', 2, 'job']]);

  // After a reload: the heading, its lines in order, the unit and the subtotal are as they were.
  await page.reload();
  // (While the page streams in, the form first arrives hidden: read the one on screen.)
  const again = page.getByTestId('estimate-editor').filter({ visible: true });
  await expect(again.getByLabel('Section 1 heading')).toHaveValue('Brakes');
  for (const [i, d] of [check, pads, fit].entries()) await expect(again.getByLabel(`Line ${i + 1} description`)).toHaveValue(d);
  await expect(again.getByLabel('Line 2 unit', { exact: true })).toHaveValue('set');
  await expect(again.getByTestId('estimate-section-subtotal')).toHaveText('₦60,000.00');

  // Once approved, the Job Card's lines (and the PDF) show the heading with its subtotal.
  await db().estimate.update({ where: { jobCardId: id }, data: { status: 'MANAGER_APPROVED' } });
  await open(page, url);
  await expect(page.getByTestId('estimate-section-heading')).toHaveText('Brakes');
  await expect(page.getByTestId('estimate-section-subtotal-row')).toContainText('₦60,000.00');
  const pdf = await page.request.get(`/api/documents/pdf?kind=ESTIMATE&id=${id}`);
  expect(pdf.status()).toBe(200);
  expect((await pdf.body()).subarray(0, 4).toString()).toBe('%PDF');

  // A new estimate offers the lines written here, and choosing one brings its type, unit and price.
  const next = await freshVehicle('SEC');
  await openAlone(page, next.plate, 'Brake pads again');
  const fresh = page.getByTestId('estimate-editor');
  await expect(fresh).toBeVisible();
  await expect(page.locator(`#estimate-line-suggestions > option[value="${pads}"]`)).toHaveCount(1);
  await fresh.getByLabel('Line 1 description').fill(pads);
  await expect(fresh.getByLabel('Line 1 type')).toHaveValue('EXTERNAL_PART');
  await expect(fresh.getByLabel('Line 1 unit', { exact: true })).toHaveValue('set');
  await expect(fresh.getByLabel('Line 1 unit price')).toHaveValue('22500');
  // A labour line written before comes back as Labour.
  await fresh.getByRole('button', { name: '+ Add a line' }).click();
  await fresh.getByLabel('Line 2 description').fill(fit);
  await expect(fresh.getByLabel('Line 2 type')).toHaveValue('LABOUR');
  await expect(fresh.getByLabel('Line 2 unit price')).toHaveValue('15000');
  // No heading on this one: it looks as estimates always have.
  await expect(fresh.getByTestId('estimate-section')).toHaveCount(0);
});
