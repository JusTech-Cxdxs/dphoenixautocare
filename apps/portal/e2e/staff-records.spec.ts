import { test, expect } from '@playwright/test';
import { CUSTOMER, SOLO_DESK, SOLO_OWNER } from './people';
import { as, open, latestMail, noSidewaysScroll, waitOutcome } from './helpers';
import { db, freshVehicle } from './db';
import { jcForm } from './workflows';

/**
 * Workshop → Staff records: the Front Desk adds a staff member with only a
 * name (Not verified: no login, no email), corrects their details, and later
 * adds an email, which sends the invitation. Users, roles, switching off and
 * deleting stay with the MD. A technician cannot open the page.
 */
test.describe.configure({ mode: 'serial' });

const tag = Date.now().toString(36);
const NAME = `Musa Record${tag}`;
const bosses = [SOLO_DESK.email, SOLO_OWNER.email];

test.beforeAll(async () => {
  await db().user.updateMany({ where: { email: { in: bosses } }, data: { isActive: true } });
});
test.afterAll(async () => {
  await db().user.updateMany({ where: { email: { in: bosses } }, data: { isActive: false } });
});

test('the Front Desk adds a staff record with a name and a role from the list: Not verified, no login, and offered as technician at once', async ({ page }) => {
  await as(page, SOLO_DESK);
  await open(page, '/workshop');
  await page.getByRole('link', { name: /Staff records/ }).click();
  await expect(page).toHaveURL(/\/workshop\/staff/);
  const form = page.getByTestId('add-staff-record');
  await form.getByLabel('Full name').fill(NAME);
  await form.getByLabel('Role', { exact: true }).selectOption({ label: 'Technician' });
  await form.getByLabel('Job title').fill('Auto electrician');
  await form.getByRole('button', { name: 'Add the staff record' }).click();
  await waitOutcome(page, /status=record_added/);
  const row = page.getByTestId('staff-record').filter({ hasText: NAME });
  await expect(row.getByTestId('staff-verification')).toHaveText('Not verified');
  await expect(row).toContainText('Auto electrician');
  await expect(row.getByTestId('staff-record-role-line')).toHaveText('Technician');
  const u = await db().user.findFirstOrThrow({ where: { fullName: NAME }, select: { hasLogin: true, email: true, accounts: { select: { id: true } }, roles: { select: { role: { select: { slug: true } } } } } });
  expect(u.hasLogin).toBe(false);
  expect(u.email).toMatch(/@no-login\.invalid$/);
  expect(u.accounts).toHaveLength(0);
  expect(u.roles.map((r) => r.role.slug)).toEqual(['technician']);
  // Chosen from the staff list when a job card is opened.
  const { plate } = await freshVehicle('REC');
  await page.goto('/workshop/job-cards');
  const jobForm = jcForm(page, 'Open Job Card');
  const reveal = page.getByRole('button', { name: 'Open a new Job Card' });
  if (await reveal.isVisible().catch(() => false)) {
    await expect(async () => {
      if (!(await jobForm.isVisible()) && (await reveal.isVisible())) await reveal.click();
      await expect(jobForm).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 30_000 });
  }
  await jobForm.getByPlaceholder('Search by name, email, or phone…').fill(CUSTOMER.name);
  await page.getByRole('option', { name: new RegExp(CUSTOMER.name) }).first().click();
  const vehicle = jobForm.locator('select[name="vehicleId"]');
  await expect(vehicle.locator('option', { hasText: plate })).toHaveCount(1);
  await vehicle.selectOption((await vehicle.locator('option', { hasText: plate }).first().getAttribute('value'))!);
  await expect(jobForm.locator('select[name="technicianId"] option', { hasText: NAME })).toHaveCount(1);
});

test('the Front Desk corrects the details; a blank name is refused and nothing is lost', async ({ page }) => {
  await as(page, SOLO_DESK);
  await open(page, `/workshop/staff?q=${encodeURIComponent(NAME)}`);
  const row = page.getByTestId('staff-record').filter({ hasText: NAME });
  await row.getByText('Change details or send an invitation').click();
  const details = row.getByTestId('staff-record-details');
  await details.getByLabel(`Phone of ${NAME}`, { exact: true }).fill('0803 000 0303');
  await details.getByLabel(`Address of ${NAME}`).fill('Workshop road, Abuja');
  await details.getByRole('button', { name: 'Save details' }).click();
  await waitOutcome(page, /status=record_saved/);
  await expect(page.getByTestId('staff-record').filter({ hasText: NAME })).toContainText('0803 000 0303');
  const p = await db().user.findFirstOrThrow({ where: { fullName: NAME }, select: { phone: true, employeeProfile: { select: { address: true, jobTitle: true } } } });
  expect(p.phone).toBe('0803 000 0303');
  expect(p.employeeProfile?.address).toBe('Workshop road, Abuja');
  expect(p.employeeProfile?.jobTitle).toBe('Auto electrician');
});

test('adding an email later sends the invitation; then the record is the MD\'s on Users', async ({ page, request }) => {
  await as(page, SOLO_DESK);
  await open(page, `/workshop/staff?q=${encodeURIComponent(NAME)}`);
  const row = page.getByTestId('staff-record').filter({ hasText: NAME });
  await row.getByText('Change details or send an invitation').click();
  const email = `record.${tag}@e2e.test`;
  await row.getByLabel(`Email for ${NAME}`).fill(email);
  await row.getByRole('button', { name: 'Send the invitation' }).click();
  await waitOutcome(page, /status=record_invite/);
  const mail = await latestMail(request, email);
  expect(mail.html).toContain('reset-password');
  const after = page.getByTestId('staff-record').filter({ hasText: NAME });
  await expect(after.getByTestId('staff-verification')).toHaveText('Not verified');
  await expect(after).toContainText('The MD changes their details on Users.');
  await expect(after.getByTestId('staff-record-details')).toHaveCount(0);
  const u = await db().user.findFirstOrThrow({ where: { fullName: NAME }, select: { hasLogin: true, email: true } });
  expect(u).toEqual({ hasLogin: true, email });
  expect(await db().auditLog.count({ where: { action: 'user.login_given', entityType: 'User', metadata: { path: ['email'], equals: email } } })).toBe(1);
});

test('a technician cannot open Staff records; on a phone the page fits', async ({ page }) => {
  await as(page, 'technician');
  await page.goto('/workshop/staff');
  await expect(page.getByRole('heading', { name: "You don't have access to this page" })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await as(page, SOLO_DESK);
  await open(page, '/workshop/staff');
  await noSidewaysScroll(page);
});
