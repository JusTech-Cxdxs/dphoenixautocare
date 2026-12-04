import { test, expect, type Page } from '@playwright/test';
import { NOTICE_DESK, who } from './people';
import { db } from './db';
import { as, open, eventually, bellText, countMail, latestMail, uniq, visitHealthy, waitOutcome } from './helpers';
import { publishBroadcast } from './workflows';

/**
 * Broadcasts reach exactly the people they are for: one to everyone, one
 * only to Workshop Managers (also emailed). Messages to staff are sent by the
 * MD or the Administrator only. People mark them read; the
 * analytics count the reads. A broadcast meant for others is never shown.
 */
test.describe.configure({ mode: 'serial' });

const tag = uniq();
const S = { all: `Fire drill at 2 pm ${tag}`, role: `Managers: budget review ${tag}`, allUrl: '', roleUrl: '' };

const publish = publishBroadcast;

test.beforeAll(async () => {
  await db().user.updateMany({ where: { email: NOTICE_DESK.email }, data: { isActive: true } });
});
test.afterAll(async () => {
  await db().user.updateMany({ where: { email: NOTICE_DESK.email }, data: { isActive: false } });
});

test('the Administrator publishes one broadcast to everyone and one to Workshop Managers', async ({ page, request }) => {
  await as(page, NOTICE_DESK);
  S.allUrl = await publish(page, { category: /Security alert/, title: S.all, message: 'Assemble at the car park.', audience: 'ALL', email: false });
  S.roleUrl = await publish(page, { category: /Important/, title: S.role, message: 'Bring the Q3 workshop figures.', audience: 'ROLE', role: 'Manager', email: true });
  const mail = await latestMail(request, who('workshop-manager').email, new RegExp(tag));
  expect(mail.html).toContain('Bring the Q3 workshop figures.');
  // Not emailed to someone it is not for.
  expect(await countMail(request, who('technician').email, new RegExp(tag))).toBe(0);
});

test('a technician sees the one for everyone — never the managers’ one', async ({ page }) => {
  await as(page, 'technician');
  await eventually(page, async () => expect(await bellText(page)).toContain(S.all));
  expect(await bellText(page)).not.toContain(S.role);
  await page.goto('/notifications?tab=broadcasts');
  await expect(page.getByRole('heading', { name: S.all })).toBeVisible();
  await expect(page.getByRole('heading', { name: S.role })).toHaveCount(0);
});

test('a Workshop Manager sees both and marks one read', async ({ page }) => {
  await as(page, 'workshop-manager');
  await open(page, '/notifications?tab=broadcasts');
  await eventually(page, async () => {
    await expect(page.getByRole('heading', { name: S.all })).toBeVisible({ timeout: 5_000 });
    await expect(page.getByRole('heading', { name: S.role })).toBeVisible({ timeout: 5_000 });
  });
  const cardOf = (title: string) => page.locator('div[id]').filter({ has: page.getByRole('heading', { name: title }) }).first();
  // The button flips at once; the read is saved in the background — wait for that before reloading.
  const saved = page.waitForResponse((r) => r.request().method() === 'POST' && Boolean(r.request().headers()['next-action']));
  await cardOf(S.role).getByRole('button', { name: 'Mark read' }).click();
  await expect(cardOf(S.role).getByRole('button', { name: 'Mark unread' })).toBeVisible();
  await saved;
  await page.reload();
  await expect(cardOf(S.role).getByRole('button', { name: 'Mark unread' })).toBeVisible();
  // The bell follows (its summary is cached briefly on the server).
  await eventually(page, async () => expect(await bellText(page)).not.toContain(S.role), 75_000);
});

test('the reads are counted; broadcast analytics open', async ({ page }) => {
  await as(page, NOTICE_DESK);
  await page.goto(S.roleUrl);
  await expect(page.locator('main')).toContainText(/Read by\s*1 person/);
  await visitHealthy(page, '/notifications/broadcasts/analytics');
  await expect(page.getByRole('heading', { name: 'Broadcast analytics' })).toBeVisible();
  await visitHealthy(page, '/notifications/broadcasts?tab=all');
  await expect(page.getByText(S.role).first()).toBeVisible();
});

test('a broadcast meant for managers stays hidden from a technician everywhere', async ({ page }) => {
  await as(page, 'technician');
  await page.goto('/notifications/broadcasts?tab=all');
  await expect(page.getByText(S.role)).toHaveCount(0);
  await page.goto(S.roleUrl);
  await expect(page.getByText('Bring the Q3 workshop figures.')).toHaveCount(0);
});

test('"Message all staff" by email: the Administrator has it; a broadcaster does not', async ({ page, request }) => {
  const title = `Payroll on Friday ${tag}`;
  await as(page, NOTICE_DESK);
  await open(page, '/notifications/broadcasts');
  await page.getByRole('link', { name: 'Message all staff' }).click();
  await page.waitForURL(/for=staff/);
  const form = page.locator('form').filter({ has: page.getByRole('button', { name: 'Publish broadcast' }) });
  await form.locator('input[name="title"]').fill(title);
  await form.locator('textarea[name="message"]').fill('Salaries are paid on Friday.');
  await expect(form.locator('select[name="audience"]')).toHaveValue('ALL');
  await expect(form.locator('select[name="sendEmail"]')).toHaveValue('yes');
  await form.locator('select[name="when"]').selectOption('NOW');
  await form.locator('select[name="duration"]').selectOption('h4');
  await form.getByRole('button', { name: 'Publish broadcast' }).click();
  await waitOutcome(page, /\/notifications\/broadcasts\/[^/?]+\?status=created/);
  const mail = await latestMail(request, who('technician').email, new RegExp(tag));
  expect(mail.html).toContain('Salaries are paid on Friday.');

  await as(page, 'broadcaster');
  await open(page, '/notifications/broadcasts');
  await expect(page.getByRole('link', { name: 'Message all staff' })).toHaveCount(0);
});
