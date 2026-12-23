import { test, expect } from '@playwright/test';
import { as, expectHealthy, open } from './helpers';
import { pageText, PHONE, PRICE_TEXT, scopePeopleOff, scopePeopleOn, seedScopeJob, type ScopeJob } from './scope';

/**
 * A link pasted by the wrong person. The Front Desk opens a job and its pages are written down; each role that should not have
 * them then pastes every address. The answer is always the refusal (or "Page not found" for a job that is not on their list),
 * never a crash, and never any of the job's number, plate, price or the customer's phone.
 */
test.describe.configure({ mode: 'serial' });

let job: ScopeJob;
test.beforeAll(scopePeopleOn);
test.afterAll(scopePeopleOff);

test('the Front Desk opens a job', async ({ page }) => {
  job = await seedScopeJob(page, 'WRR', { assignTo: null });
  await open(page, job.url);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(job.number);
});

const addresses = () => [
  job.url, `${job.url}/check-in`, `${job.url}/release`, `${job.url}/revisions`, `${job.url}/examination`,
  `/print/job-cards/${job.id}`, `/print/job-cards/${job.id}/estimate`, `/print/job-cards/${job.id}/release`,
  `/vehicles/${job.vin}`, `/v/${job.vin}`, `/crm/customers/${job.customerId}`,
  // Phase 5: what customers owe (the MD's alone).
  '/workshop/owed', `/workshop/owed?customer=${job.customerId}&view=invoices`,
  // Stage 6: a job's purchases and costs, its reconciliation and profit, the MD's reports.
  `${job.url}/purchases`, `${job.url}/reconciliation`, '/workshop/profit', '/workshop/purchase-requests',
];

/** People who have no way to this job: a technician who is not on it, and a department head (no jobs at all). */
const OUTSIDERS = [
  { role: 'technician', label: 'a technician not on the job' },
  { role: 'department-head', label: 'a department head' },
] as const;

for (const o of OUTSIDERS) {
  test(`${o.label} pastes every address`, async ({ page }) => {
    test.setTimeout(300_000);
    await as(page, o.role);
    for (const u of addresses()) {
      await open(page, u);
      await expectHealthy(page, u);
      const refused = page.getByRole('heading', { name: /You don't have access to this page|Page not found/ });
      await expect(refused.first(), `${o.role} ${u}`).toBeVisible({ timeout: 20_000 });
      const text = await pageText(page);
      for (const secret of [job.number, job.plate, PHONE]) expect(text, `${o.role} ${u} shows ${secret}`).not.toContain(secret);
      expect(text, `${o.role} ${u} shows a price`).not.toMatch(PRICE_TEXT);
    }
  });
}

test('Accounts pastes the pages that are not Accounts\'', async ({ page }) => {
  await as(page, 'finance-officer');
  for (const u of [`${job.url}/check-in`, `${job.url}/release`, `${job.url}/examination`, `/vehicles/${job.vin}`, `/crm/customers/${job.customerId}`, '/workshop/customers', '/workshop/vehicles', '/workshop/owed', '/workshop/profit', `${job.url}/reconciliation`]) {
    await open(page, u);
    await expectHealthy(page, u);
    await expect(page.getByRole('heading', { name: "You don't have access to this page" }), `finance ${u}`).toBeVisible({ timeout: 20_000 });
  }
  // What is Accounts': the job and its money.
  await open(page, job.url);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(job.number);
});

test('a customer-care person has no way into the money of a job they did not open', async ({ page }) => {
  await as(page, 'customer-care');
  for (const u of [`${job.url}/release`, `${job.url}/check-in`, `/print/job-cards/${job.id}/release`]) {
    await open(page, u);
    await expectHealthy(page, u);
    await expect(page.getByRole('heading', { name: /You don't have access to this page|Page not found/ }).first(), u).toBeVisible({ timeout: 20_000 });
  }
});
