import { test, expect, type Page } from '@playwright/test';
import { CUSTOMER, SOLO_DESK, SOLO_OWNER, ORGANISATION_SLUG } from './people';
import { as, open, waitOutcome, expectNoUrlError, underLauncher } from './helpers';
import { db, freshVehicle } from './db';
import { WEB } from './customer';
import { expectStatus, jcForm, recordPayment } from './workflows';

/**
 * Stage 3, one job from the examination to the release, by the two people
 * who run D'Phoenix: Front Desk examines (graded findings, one to the
 * estimate, one declined), records the repair and its old part, sends the
 * job to QC; the MD does QC from the queue (one Not OK blocks the release
 * until rechecked), Front Desk marks it ready and takes the payment, and the
 * MD alone releases it with the next service; the Authority to Release
 * prints; the customer leaves feedback. Phone width throughout the new pages.
 */
test.describe.configure({ mode: 'serial' });

const J = { url: '', id: '', plate: '', techId: '', number: '' };
const people = [SOLO_DESK.email, SOLO_OWNER.email];
const TECH_EMAIL = 'staff-e2e-solo-tech@no-login.invalid';

test.beforeAll(async () => {
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: true } });
  const org = await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true } });
  J.techId = (await db().user.upsert({
    where: { email: TECH_EMAIL },
    create: { email: TECH_EMAIL, fullName: 'Bayo Bench', organisationId: org.id, accountType: 'EMPLOYEE', hasLogin: false, emailVerified: false, isActive: true },
    update: { isActive: true },
    select: { id: true },
  })).id;
  // Part A: the technician picker offers people with the Technician role only (a staff record's role is chosen, never typed).
  const techRole = await db().role.findUniqueOrThrow({ where: { organisationId_slug: { organisationId: org.id, slug: 'technician' } }, select: { id: true } });
  await db().userRole.upsert({ where: { userId_roleId: { userId: J.techId, roleId: techRole.id } }, create: { userId: J.techId, roleId: techRole.id }, update: {} });
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { qcBy: 'MD', estimateNeedsMdApproval: false } });
});
test.afterAll(async () => {
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { qcBy: 'MD' } });
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: false } });
});

async function fitsPhone(page: Page, path: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, path);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over, `${path} fits a phone`).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1280, height: 800 });
}

test('Front Desk examines the vehicle: graded findings, one to the estimate, one declined', async ({ page }) => {
  J.plate = (await freshVehicle('QCR')).plate;
  await as(page, SOLO_DESK);
  await page.goto('/workshop/job-cards');
  const form = jcForm(page, 'Open Job Card');
  const reveal = page.getByRole('button', { name: 'Open a new Job Card' });
  if (await reveal.isVisible().catch(() => false)) await reveal.click();
  await form.getByPlaceholder('Search by name, email, or phone…').fill(CUSTOMER.name);
  await page.getByRole('option', { name: new RegExp(CUSTOMER.name) }).first().click();
  const vehicle = form.locator('select[name="vehicleId"]');
  await expect(vehicle.locator('option', { hasText: J.plate })).toHaveCount(1);
  await vehicle.selectOption((await vehicle.locator('option', { hasText: J.plate }).first().getAttribute('value'))!);
  await form.locator('select[name="technicianId"]').selectOption(J.techId);
  await form.locator('input[name="mileageAtCheckIn"]').fill('91000');
  await form.locator('input[name="complaints"]').first().fill('Brakes squeal');
  await form.getByRole('button', { name: 'Open Job Card' }).click();
  await waitOutcome(page, /\/workshop\/job-cards\/[^/?]+\?status=job_card_created/);
  J.url = new URL(page.url()).pathname;
  J.id = J.url.split('/').pop()!;
  J.number = (await db().jobCard.findUniqueOrThrow({ where: { id: J.id }, select: { jobNumber: true } })).jobNumber;

  await page.getByTestId('examination-open').click();
  await page.waitForURL(/\/examination/);
  // "Examined by" is a staff search (the person at the desk is the default).
  await expect(page.locator('#exam-by')).toHaveAttribute('data-search', 'person');
  await page.getByTestId('examined-by').getByRole('button', { name: 'Examination done' }).click();
  await waitOutcome(page, /status=examined/);

  const add = async (grade: 'RED' | 'AMBER' | 'GREEN', title: string, remark = '') => {
    const f = page.getByTestId('add-finding');
    await f.getByTestId(`grade-${grade}`).check({ force: true });
    await f.locator('#finding-title').fill(title);
    if (remark) await f.locator('#finding-remark').fill(remark);
    await f.getByRole('button', { name: 'Add the finding' }).click();
    await waitOutcome(page, /status=finding-added/);
    // The page has finished refreshing (the finding is listed, the form is empty) before the next one is typed.
    await expect(page.getByTestId('finding').filter({ hasText: title })).toBeVisible();
    await expect(f.locator('#finding-title')).toHaveValue('');
  };
  await add('RED', 'Front brake pads worn', '2 mm left');
  await add('AMBER', 'Wiper blades streaking');
  await add('GREEN', 'Tyres');
  const finding = (t: string) => page.getByTestId('finding').filter({ hasText: t });
  await expect(page.getByTestId('finding')).toHaveCount(3);
  // A Green finding (OK) has nothing to price.
  await expect(finding('Tyres').getByRole('button', { name: /Add to estimate/ })).toHaveCount(0);

  await finding('Front brake pads worn').getByRole('button', { name: 'Add to estimate: part' }).click();
  await waitOutcome(page, /status=finding-to-estimate/);
  const line = await db().estimateLineItem.findFirst({ where: { estimate: { jobCardId: J.id }, description: 'Front brake pads worn: 2 mm left' } });
  expect(line, 'the finding is an estimate line').toBeTruthy();

  await finding('Wiper blades streaking').getByRole('button', { name: 'Customer declined' }).dblclick();
  await waitOutcome(page, /status=finding-declined/);
  const declined = await db().jobCardFinding.findFirstOrThrow({ where: { jobCardId: J.id, title: 'Wiper blades streaking' } });
  expect(declined.decision).toBe('DECLINED');
  expect(await db().auditLog.count({ where: { entityType: 'JobCard', entityId: J.id, action: 'job_card.finding_declined', metadata: { path: ['findingId'], equals: declined.id } } })).toBe(1);
  expectNoUrlError(page);
  await fitsPhone(page, `${J.url}/examination`);
});

test('the work: repair recorded with its old part returned; work done goes to QC; Front Desk cannot do QC or release', async ({ page }) => {
  // The estimate was approved and the customer said yes (Stages 1 and 4 cover those screens).
  const now = new Date();
  const est = await db().estimate.findUniqueOrThrow({ where: { jobCardId: J.id }, select: { id: true } });
  await db().estimateLineItem.updateMany({ where: { estimateId: est.id }, data: { unitPrice: 15000, quantity: 1, amount: 15000 } });
  await db().estimate.update({ where: { id: est.id }, data: { status: 'MANAGER_APPROVED', managerApprovedAt: now, customerNotifiedAt: now, customerApprovedAt: now, customerApprovedVia: 'PHONE' } });
  await db().jobCard.update({ where: { id: J.id }, data: { status: 'IN_PROGRESS' } });

  await as(page, SOLO_DESK);
  await open(page, J.url);
  const add = page.getByTestId('add-repair');
  await add.locator('#repair-description').fill('Replaced front brake pads');
  await add.locator('#repair-old-part').fill('Old brake pads');
  await add.getByRole('button', { name: 'Add the repair' }).click();
  await waitOutcome(page, /status=repair-added/);
  const repair = page.getByTestId('repair').filter({ hasText: 'Replaced front brake pads' });
  await repair.locator('select[name="disposition"]').selectOption('RETURNED');
  await repair.getByRole('button', { name: 'Save', exact: true }).click();
  await waitOutcome(page, /status=old-part-saved/);
  await expect(page.getByTestId('repair').filter({ hasText: 'Replaced front brake pads' }).getByTestId('repair-old-part')).toContainText('Returned to the customer');

  await page.getByTestId('flow-send-to-qc').getByRole('button', { name: 'Work done: send to QC' }).click();
  await waitOutcome(page, /status=flow-qc-sent/);
  await expectStatus(page, 'Quality Check');
  await expect(page.getByTestId('qc-card')).toContainText('Waiting for QC by the MD');

  // QC is the MD's by the setting: Front Desk reads it, never fills it in. The release is never theirs.
  await open(page, `${J.url}/qc`);
  await expect(page.getByTestId('qc-read-only')).toBeVisible();
  await expect(page.getByTestId('qc-form')).toHaveCount(0);
  // Opened by its address, the release page is "You don't have access to this page" for Front Desk (shown in the page: job card pages stream).
  await page.goto(`${J.url}/release`);
  await expect(page.getByRole('heading', { name: "You don't have access to this page" })).toBeVisible();
  await expect(page.getByTestId('release-form')).toHaveCount(0);
});

test('the MD does QC from the queue: a Not OK blocks the release until it is rechecked OK', async ({ page }) => {
  await as(page, SOLO_OWNER);
  await open(page, '/workshop/qc');
  const row = page.getByTestId('qc-queue-row').filter({ hasText: J.number });
  await expect(row).toBeVisible();
  await row.getByRole('link', { name: 'Do the QC' }).click();
  await page.waitForURL(/\/qc$/);
  // On a phone, scrolled to the end, the floating assistant launcher lies over no control.
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await open(page, `${J.url}/qc`);
    expect(await underLauncher(page), `QC ${width}`).toEqual([]);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, `${J.url}/qc`);
  const form = page.getByTestId('qc-form');
  // "QC by" is a name search over the staff records.
  await expect(form.locator('#qc-by')).toHaveAttribute('data-search', 'person');
  for (const s of ['1', '2', '3', '4', '5']) await form.getByTestId(`qc-all-ok-${s}`).click();
  const tyres = form.getByTestId('qc-item-q2-tyres');
  await tyres.getByRole('button', { name: 'Not OK', exact: true }).click();
  await form.locator('#qc-note-q2-tyres').fill('Front left tyre low');
  await form.getByTestId('qc-final-f-work-matches').getByRole('button', { name: 'Yes', exact: true }).click();
  await form.getByTestId('qc-final-f-complaint-resolved').getByRole('button', { name: 'Yes', exact: true }).click();
  await form.getByTestId('qc-final-f-old-parts-returned').getByRole('button', { name: 'Yes', exact: true }).click();
  await form.locator('#qc-mileage-out').fill('91006');
  const asCheckIn = form.getByTestId('qc-inventory-as-check-in');
  if (await asCheckIn.count()) await asCheckIn.click();
  await form.getByRole('group', { name: 'New damage' }).getByRole('button', { name: 'No', exact: true }).click();
  // The road test is not answered yet: the Not OK still saves (the check is incomplete, so it cannot pass).
  await form.getByRole('button', { name: 'Save the QC' }).click();
  await expect(page.getByText(/1 item Not OK: fix and recheck before release/)).toBeVisible();
  const partial = await db().jobCardQualityCheck.findUniqueOrThrow({ where: { jobCardId: J.id } });
  expect(partial.passedAt).toBeNull();
  expect((partial.answers as Record<string, { answer: string }>)['q2-tyres']?.answer).toBe('NOT_OK');
  // "Not performed" is a statement, so it needs a real reason: a few letters are refused.
  await form.getByRole('button', { name: 'Not performed', exact: true }).click();
  await form.locator('#qc-road-test-reason').fill('No time');
  await form.getByRole('button', { name: 'Save the QC' }).click();
  await expect(page.getByText(/Give a real reason why the road test was not performed/)).toBeVisible();
  // It was performed after all: the distance is the road test's record.
  await form.getByRole('button', { name: 'Yes, performed', exact: true }).click();
  await form.locator('#qc-road-test').fill('6');
  await form.getByRole('button', { name: 'Save the QC' }).click();
  await expect(page.getByText(/1 item Not OK: fix and recheck before release/)).toBeVisible();

  await open(page, `${J.url}/release`);
  await expect(page.getByTestId('release-blocked')).toContainText('1 item Not OK');
  await expect(page.getByTestId('release-form')).toHaveCount(0);

  // Fixed: rechecked OK.
  await open(page, `${J.url}/qc`);
  await page.getByTestId('qc-item-q2-tyres').getByRole('button', { name: 'OK', exact: true }).click();
  await page.getByRole('button', { name: 'Save the QC' }).click();
  await expect(page.getByText('QC passed. The job can be marked ready for collection.')).toBeVisible();
  const q = await db().jobCardQualityCheck.findUniqueOrThrow({ where: { jobCardId: J.id } });
  expect(q.passedAt).toBeTruthy();
  expect(q.rechecks).toBe(1);
  expect(q.checkedByName).toBe(SOLO_OWNER.name);
  await fitsPhone(page, `${J.url}/qc`);
});

test('Front Desk marks it ready and takes the payment; the release waits for the MD', async ({ page }) => {
  await as(page, SOLO_DESK);
  await open(page, J.url);
  await page.getByTestId('flow-ready').getByRole('button', { name: 'QC passed: ready for collection' }).click();
  await waitOutcome(page, /status=flow-ready/);
  await expectStatus(page, 'Ready for Collection');
  await expect(page.getByTestId('flow-release-waiting')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Release the vehicle' })).toHaveCount(0);
  await recordPayment(page, 'FULL', 'CASH', 'Paid at collection');
  await expect(page.getByText('Paid in full — nothing further to record.')).toBeVisible();
});

test('the MD releases with the next service; who and when are kept; the Authority to Release prints', async ({ page }) => {
  await as(page, SOLO_OWNER);
  await open(page, J.url);
  await page.getByTestId('flow-release').click();
  await page.waitForURL(/\/release$/);
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await open(page, `${J.url}/release`);
    expect(await underLauncher(page), `release ${width}`).toEqual([]);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, `${J.url}/release`);
  await expect(page.getByTestId('release-statement')).toHaveText('I confirm that this vehicle is in good condition and I further certify this vehicle fit to be released to the customer (Owner).');
  const form = page.getByTestId('release-form');
  await form.getByLabel('Name of the person collecting the vehicle').fill('Ada Driver');
  await form.locator('#release-next-km').fill('101000');
  await form.getByRole('button', { name: 'Release the vehicle' }).click();
  await waitOutcome(page, /status=released/);
  await expectStatus(page, 'Checked Out');
  const rel = await db().jobCardRelease.findUniqueOrThrow({ where: { jobCardId: J.id } });
  expect(rel.releasedByName).toBe(SOLO_OWNER.name);
  expect(rel.collectedByName).toBe('Ada Driver');
  expect(rel.nextServiceKm).toBe(101000);
  expect(rel.feedbackDueAt!.getTime() - rel.releasedAt.getTime()).toBe(24 * 3600_000);
  // The free one-tap WhatsApp: the MD can ask for feedback from their own phone (when the customer has a phone).
  const cust = await db().jobCard.findUniqueOrThrow({ where: { id: J.id }, select: { customer: { select: { phone: true, altPhone: true } } } });
  // On the release page, which now shows who released it and when.
  await open(page, `${J.url}/release`);
  await expect(page.getByTestId('release-done')).toContainText(`By ${SOLO_OWNER.name}`);
  const ask = page.getByTestId('release-feedback-whatsapp');
  if (cust.customer.phone || cust.customer.altPhone) {
    const text = decodeURIComponent(((await ask.getAttribute('href')) ?? '').split('?text=')[1] ?? '');
    expect(text).toContain(`/feedback/${rel.feedbackToken}`);
    expect(text).toContain(`How did we do on job card ${J.number}?`);
  } else {
    await expect(ask).toHaveCount(0);
  }

  const res = await page.goto(`/print/job-cards/${J.id}/release`);
  expect(res?.status()).toBeLessThan(400);
  await expect(page.getByText('Authority to Release Vehicle').first()).toBeVisible();
  await expect(page.getByTestId('release-statement')).toBeVisible();
  for (const who of ['Technician signature', 'QC signature', 'Workshop manager signature', 'Customer signature']) await expect(page.getByText(who)).toBeVisible();
  // The Job Card printout is signed by the person who released the vehicle.
  await page.goto(`/print/job-cards/${J.id}`);
  // The first visit shows the splash for a moment: wait for the page under it.
  await expect(page.getByText('Released By (Workshop)', { exact: true })).toBeVisible();
  expect((await page.locator('body').innerText()).replace(/\s+/g, ' ')).toContain(`Released By (Workshop) ${SOLO_OWNER.name}`);
  await fitsPhone(page, `${J.url}/release`);
});

test('a day later the customer rates the visit from 1 to 5 stars; the MD sees it', async ({ page }) => {
  const rel = await db().jobCardRelease.findUniqueOrThrow({ where: { jobCardId: J.id }, select: { feedbackToken: true } });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${WEB}/feedback/${rel.feedbackToken}`);
  await expect(page.getByTestId('feedback-page')).toContainText(J.number);
  await page.getByTestId('feedback-star-4').click();
  await page.getByLabel(/Anything you would like to tell us/).fill('Quick and clear.');
  await page.getByRole('button', { name: 'Send my feedback' }).click();
  await expect(page.getByTestId('feedback-result')).toContainText('Thank you');
  const after = await db().jobCardRelease.findUniqueOrThrow({ where: { jobCardId: J.id } });
  expect(after.feedbackRating).toBe(4);
  expect(after.feedbackComment).toBe('Quick and clear.');

  await page.setViewportSize({ width: 1280, height: 800 });
  await as(page, SOLO_OWNER);
  await open(page, `${J.url}/release`);
  await expect(page.getByTestId('release-feedback')).toContainText('Quick and clear.');
  // Answered: no more asking.
  await expect(page.getByTestId('release-feedback-whatsapp')).toHaveCount(0);
});

test('the declined finding is shown again at the vehicle’s next visit', async ({ page }) => {
  test.skip(!J.plate, 'needs the released job');
  await as(page, SOLO_DESK);
  await page.goto('/workshop/job-cards');
  const form = jcForm(page, 'Open Job Card');
  const reveal = page.getByRole('button', { name: 'Open a new Job Card' });
  if (await reveal.isVisible().catch(() => false)) await reveal.click();
  await form.getByPlaceholder('Search by name, email, or phone…').fill(CUSTOMER.name);
  await page.getByRole('option', { name: new RegExp(CUSTOMER.name) }).first().click();
  const vehicle = form.locator('select[name="vehicleId"]');
  await vehicle.selectOption((await vehicle.locator('option', { hasText: J.plate }).first().getAttribute('value'))!);
  await form.locator('select[name="technicianId"]').selectOption(J.techId);
  await form.locator('input[name="mileageAtCheckIn"]').fill('93000');
  await form.locator('input[name="complaints"]').first().fill('Routine check');
  await form.getByRole('button', { name: 'Open Job Card' }).click();
  await waitOutcome(page, /\/workshop\/job-cards\/[^/?]+\?status=job_card_created/);
  await expect(page.getByTestId('declined-earlier-note')).toContainText('1 declined at an earlier visit');
  await page.getByTestId('examination-open').click();
  await expect(page.getByTestId('declined-earlier')).toContainText('Wiper blades streaking');
});
