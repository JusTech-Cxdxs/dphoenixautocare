import { test, expect, type Page } from '@playwright/test';
import { db } from './db';
import { gotoSettled, signIn } from './helpers';
import { MASTER } from './people';
import { DEMO_ORG_SLUG } from '../lib/demo/organisation';

/**
 * The clean start: once the owner deletes DEMO_STAFF_PASSWORD (or sets
 * DEMO_LOAD=off), no demo ever exists again. The test portal runs exactly
 * like that — no DEMO_STAFF_PASSWORD in its environment — so here, through
 * the running app:
 *  1. the platform account's demo console says the demo is switched off, and
 *     its make / mark / load buttons are refused on the server;
 *  2. the morning job (the one that adds the demo's day) adds nothing, even
 *     with an organisation marked as a demo.
 * The whole clean start on a reset copy: e2e/clean-start.spec.ts.
 */
test.describe.configure({ mode: 'serial' });

const tag = Date.now().toString(36);
const MARKED = { slug: `switch-off-e2e-${tag}`, name: 'Switched Off Motors' };
const CRON = { authorization: `Bearer ${process.env.CRON_SECRET ?? ''}` };
const consoleCard = (page: Page) => page.getByTestId('demo-console');
const S = { orgId: '', since: new Date() };

test.beforeAll(async () => {
  // An organisation marked as a demo, with a "loaded" marker: the pulse would try to add its day if it were switched on.
  const org = await db().organisation.create({ data: { name: MARKED.name, slug: MARKED.slug, isDemo: true }, select: { id: true } });
  S.orgId = org.id;
  await db().demoRecord.create({ data: { organisationId: org.id, model: 'JobCard', recordId: `switch-off-${tag}` } });
  S.since = new Date();
});

test.afterAll(async () => {
  if (!S.orgId) return;
  await db().demoRecord.deleteMany({ where: { organisationId: S.orgId } });
  await db().organisation.update({ where: { id: S.orgId }, data: { isDemo: false, isActive: false } });
});

test('the demo console says the demo is switched off; making, marking and loading a demo are refused on the server', async ({ page }) => {
  expect(process.env.DEMO_STAFF_PASSWORD ?? '', 'the test portal runs without DEMO_STAFF_PASSWORD').toBe('');
  const demoBefore = await db().organisation.count({ where: { slug: DEMO_ORG_SLUG } });
  await signIn(page, MASTER.email, MASTER.password);
  await gotoSettled(page, '/it');
  await expect(consoleCard(page)).toBeVisible();
  await expect(consoleCard(page).getByTestId('demo-switched-off')).toContainText('DEMO_STAFF_PASSWORD is not set');
  // The card's own description matches the switch: no daily working day is promised.
  await expect(consoleCard(page)).not.toContainText('a new working day added each day');
  await expect(consoleCard(page)).toContainText('while the demo is switched off, nothing is loaded and no working day is added');

  // Make the demo organisation (when there is none yet): refused, nothing made.
  if (!demoBefore) {
    await consoleCard(page).getByLabel('Confirm making the demo organisation').fill(DEMO_ORG_SLUG);
    await consoleCard(page).getByRole('button', { name: 'Make the demo organisation' }).click();
    await expect(consoleCard(page).getByRole('alert')).toContainText('the demo is never made, loaded or refreshed');
    expect(await db().organisation.count({ where: { slug: DEMO_ORG_SLUG } })).toBe(0);
  }

  // Mark another organisation as the demo: refused, it stays as it was.
  const row = consoleCard(page).locator('li[data-org="other-org-e2e"]');
  await row.getByRole('textbox').fill('other-org-e2e');
  await row.getByRole('button', { name: 'Make it the demo' }).click();
  await expect(consoleCard(page).getByRole('alert')).toContainText('DEMO_STAFF_PASSWORD is not set');
  expect((await db().organisation.findUniqueOrThrow({ where: { slug: 'other-org-e2e' }, select: { isDemo: true } })).isDemo).toBe(false);

  // Load / refresh an organisation already marked as a demo: refused, nothing loaded.
  await gotoSettled(page, '/it');
  const marked = consoleCard(page).locator(`li[data-org="${MARKED.slug}"]`);
  await expect(marked).toContainText('Demo');
  await marked.getByRole('textbox').fill('refresh the demo');
  await marked.getByRole('button', { name: 'Load / refresh the demo now' }).click();
  await expect(consoleCard(page).getByRole('alert')).toContainText('DEMO_STAFF_PASSWORD is not set');
  expect(await db().demoRecord.count({ where: { organisationId: S.orgId } })).toBe(1);
  expect(await db().customer.count({ where: { organisationId: S.orgId } })).toBe(0);
  expect(await db().auditLog.count({ where: { action: { in: ['demo.organisation_created', 'demo.organisation_marked', 'demo.refreshed'] }, createdAt: { gte: S.since } } })).toBe(0);
});

test('the morning job adds no demo day while the demo is switched off', async ({ request }) => {
  const res = await request.get('/api/cron/pricing-alerts', { headers: CRON });
  expect(res.status()).toBe(200);
  // No pulse ran: no day marker, no demo records, no "demo-pulse" job run.
  expect(await db().demoRecord.count({ where: { organisationId: S.orgId } })).toBe(1);
  expect(await db().demoRecord.count({ where: { model: 'DemoPulse', createdAt: { gte: S.since } } })).toBe(0);
  expect(await db().auditLog.count({ where: { action: 'system.job_run', entityId: 'demo-pulse', createdAt: { gte: S.since } } })).toBe(0);
});
