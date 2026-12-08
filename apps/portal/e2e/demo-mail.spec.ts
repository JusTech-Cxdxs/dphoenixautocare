import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { db } from './db';
import { countMail, uniq } from './helpers';
import { DEMO_E2E_PASSWORD, who } from './people';
import { WEB, portal, submitSignIn, afterSignIn, websiteUp } from './customer';
import { DEMO_CUSTOMERS } from '../lib/demo/people';
import { DEMO_ORG_SLUG } from '../lib/demo/organisation';
import { DEMO_ENABLED } from './edition';

/**
 * The demo never sends a real email (lib/mail/withhold-rule.ts). Nothing
 * reaches the mail catcher for an address on a reserved .example domain, nor
 * — with the demo loaded (E2E_DEMO=1) — for a demo customer, even one whose
 * address could be delivered: their password reset and their support
 * request on the Client Portal send nothing, and the request itself is kept.
 */
test.describe.configure({ mode: 'serial' });

const T = uniq().replace(/[^A-Z0-9]/g, '').slice(-6).toLowerCase();
const ANY = /./;

test.beforeAll(async ({ request }) => {
  const up = await websiteUp(request);
  if (process.env.CI) expect(up, `the website (customer portal) must be running at ${WEB}`).toBe(true);
  else test.skip(!up, `the website is not running at ${WEB}`);
});

async function askForReset(page: Page, email: string) {
  await page.goto(portal('/forgot-password'));
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Check your email' })).toBeVisible();
}

/** Nothing arrives for this address, however long the background sends take. */
async function nothingArrives(page: Page, request: APIRequestContext, to: string) {
  await page.waitForTimeout(6_000);
  expect(await countMail(request, to, ANY), `mail to ${to}`).toBe(0);
}

test('an address on a .example domain never gets mail: a password reset sends nothing', async ({ page, request }) => {
  const { hashPassword } = await import('better-auth/crypto');
  const org = (await db().user.findUniqueOrThrow({ where: { email: who('administrator').email }, select: { organisationId: true } })).organisationId!;
  const email = `reset-${T}@fleet.example`;
  const c = await db().customer.create({ data: { organisationId: org, fullName: `Example Customer ${T}`, phone: `0807${String(Date.now()).slice(-7)}`, email, isActive: true } });
  await db().customerAccount.create({ data: { customerId: c.id, accountId: c.id, providerId: 'credential', password: await hashPassword(`Example-${T}-Pw!`) } });
  await askForReset(page, email);
  await nothingArrives(page, request, email);
});

test.describe('with the demo loaded', () => {
  test.skip(!DEMO_ENABLED, 'The demo organisation is loaded only on request: run npm run demo:reset and set E2E_DEMO=1');

  const c = DEMO_CUSTOMERS[0]!;
  const deliverable = `demo-mail-${T}@e2e.test`;
  let id = '';

  test.beforeAll(async () => {
    const demo = await db().organisation.findUniqueOrThrow({ where: { slug: DEMO_ORG_SLUG }, select: { id: true } });
    const row = await db().customer.findFirstOrThrow({ where: { email: c.email, organisationId: demo.id }, select: { id: true } });
    id = row.id;
    // An address the mail catcher would take: only the demo rule stops it.
    await db().customer.update({ where: { id }, data: { email: deliverable } });
  });
  test.afterAll(async () => {
    if (id) await db().customer.update({ where: { id }, data: { email: c.email } });
  });

  test('a demo customer’s password reset sends nothing', async ({ page, request }) => {
    await askForReset(page, deliverable);
    await nothingArrives(page, request, deliverable);
  });

  test('a demo customer’s support request is kept, and no confirmation is emailed', async ({ page, request }) => {
    await page.goto(portal());
    await submitSignIn(page, deliverable, DEMO_E2E_PASSWORD);
    await afterSignIn(page);
    await page.goto(portal('/dashboard/support'));
    const form = page.getByTestId('new-support-request');
    // Folded away when the customer already has requests (the demo customers do).
    if (!(await form.isVisible())) await page.getByText('Write to us').click();
    await expect(form).toBeVisible();
    await form.locator('input[name="about"]').first().check();
    await form.getByLabel('In a few words').fill(`Demo mail check ${T}`);
    await form.getByLabel('Tell us more').fill('Checking that the demo never sends a real email.');
    await form.getByRole('button', { name: 'Send my request' }).click();
    await expect.poll(async () => db().supportTicket.count({ where: { customerId: id, subject: { contains: T } } }), { timeout: 20_000 }).toBe(1);
    await nothingArrives(page, request, deliverable);
  });
});
