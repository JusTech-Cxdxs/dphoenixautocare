import { test, expect } from '@playwright/test';
import { E2E_PASSWORD, who } from './people';
import { signIn, signOut, latestMail, linkIn } from './helpers';

/**
 * The whole onboarding journey, for real: an administrator adds a person →
 * the welcome email arrives (employee ID, role, access, rules, link) → the
 * new person sets a password from the link → signs in → sees their profile.
 */
test('add a staff member, welcome email, set password, first sign-in', async ({ page, request }) => {
  const email = `new.starter.${Date.now()}@e2e.test`;
  await signIn(page, who('administrator').email, E2E_PASSWORD);
  await page.goto('/users/new');
  const form = page.locator('#add-staff');
  await form.getByLabel('Full name').fill('Nkechi Newstarter');
  await form.getByLabel('Work email').fill(email);
  await form.getByRole('textbox', { name: 'First role' }).fill('Technician');
  await page.getByRole('option', { name: 'Technician' }).first().click();
  await form.getByRole('button', { name: 'Add and send the welcome email' }).click();

  await expect(page.getByRole('status').filter({ hasText: 'Staff member added' })).toBeVisible();
  const idText = (await page.getByRole('status').filter({ hasText: 'employee ID' }).textContent()) ?? '';
  const employeeId = /employee ID ([A-Z0-9]+(?:-[A-Z0-9]+)?-\d{4})/.exec(idText)?.[1];
  expect(employeeId, 'an employee ID was issued').toMatch(/^[A-Z0-9]+(-[A-Z0-9]+)?-\d{4}$/);
  await expect(page.getByRole('listitem', { name: 'Nkechi Newstarter' })).toContainText(employeeId!);

  const mail = await latestMail(request, email, /Welcome to .+: your staff account/);
  expect(mail.html).toContain(employeeId!);
  expect(mail.html).toContain('Technician');
  expect(mail.html).toContain('The rules');
  expect(mail.html).toContain('on work assigned to you');
  const link = linkIn(mail.html, /reset-password/);

  await signOut(page);
  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Set your password' })).toBeVisible();
  const pw = 'Starter-Pass-2026!';
  await page.getByLabel('New password').fill(pw);
  await page.getByLabel('Type it again').fill(pw);
  await page.getByRole('button', { name: 'Set password' }).click();
  await page.waitForURL(/\/login\?reset=done/);
  await signIn(page, email, pw);
  await page.goto('/profile');
  await expect(page.getByText(employeeId!).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'What I can do' })).toBeVisible();
});

test('a duplicate email is refused and what was typed stays', async ({ page }) => {
  await signIn(page, who('administrator').email, E2E_PASSWORD);
  await page.goto('/users/new');
  const form = page.locator('#add-staff');
  await form.getByLabel('Full name').fill('Duplicate Person');
  await form.getByLabel('Work email').fill(who('technician').email);
  await form.getByRole('button', { name: 'Add and send the welcome email' }).click();
  await expect(form.getByRole('alert')).toContainText('already has that email');
  await expect(form.getByLabel('Full name')).toHaveValue('Duplicate Person');
});

test('a staff record without a login: Not verified, no email, then an email added later sends the invite and setting the password makes them Verified', async ({ page, request }) => {
  const name = `Ola Nologin${Date.now().toString(36)}`;
  await signIn(page, who('administrator').email, E2E_PASSWORD);
  await page.goto('/users/new');
  const form = page.locator('#add-staff');
  await form.getByLabel('Full name').fill(name);
  await form.getByLabel('Job title').fill('Panel beater');
  await form.getByLabel('Phone', { exact: true }).fill('0803 000 0101');
  await form.getByLabel('Second phone').fill('0803 000 0102');
  await form.getByLabel('Address').fill('Workshop road, Abuja');
  // No email: a staff record only.
  await expect(form.getByRole('button', { name: 'Add staff record' })).toBeVisible();
  await form.getByRole('textbox', { name: 'First role' }).fill('Technician');
  await page.getByRole('option', { name: 'Technician' }).first().click();
  await form.getByRole('button', { name: 'Add staff record' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Staff record added' })).toBeVisible();
  const card = page.getByRole('listitem', { name });
  await expect(card.getByTestId('no-login')).toBeVisible();
  await expect(card.getByTestId('staff-verification')).toHaveText('Not verified');
  await expect(card).toContainText('Panel beater');

  // A login later: the welcome email goes to the address given then.
  const email = `later.${Date.now()}@e2e.test`;
  await card.getByText('More actions…').click();
  await card.getByLabel(`Email for ${name}'s login`).fill(email);
  await card.getByRole('button', { name: 'Give this person a login' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Login given' })).toBeVisible();
  const mail = await latestMail(request, email, /Welcome to .+: your staff account/);
  expect(mail.html).toContain('reset-password');
  // Invited, not yet proved: still Not verified.
  await page.goto(`/users?q=${encodeURIComponent(email)}`);
  await expect(page.getByRole('listitem', { name }).getByTestId('staff-verification')).toHaveText('Not verified');

  // They set their password from the link: Verified, same record (same name, same job title).
  await signOut(page);
  await page.goto(linkIn(mail.html, /reset-password/));
  const pw = 'Later-Pass-2026!';
  await page.getByLabel('New password').fill(pw);
  await page.getByLabel('Type it again').fill(pw);
  await page.getByRole('button', { name: 'Set password' }).click();
  await page.waitForURL(/\/login\?reset=done/);
  await signIn(page, who('administrator').email, E2E_PASSWORD);
  await page.goto(`/users?q=${encodeURIComponent(email)}`);
  const verified = page.getByRole('listitem', { name });
  await expect(verified.getByTestId('staff-verification')).toHaveText('Verified');
  await expect(verified).toContainText('Panel beater');
});

test('a technician cannot add staff, even by calling the page directly', async ({ page }) => {
  await signIn(page, who('technician').email, E2E_PASSWORD);
  await page.goto('/users');
  await expect(page).toHaveURL(/access-denied/);
});
