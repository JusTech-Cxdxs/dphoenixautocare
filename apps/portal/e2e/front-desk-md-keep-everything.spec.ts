import { test, expect } from '@playwright/test';
import { E2E_PASSWORD, SCOPE_ADMIN, SCOPE_MD } from './people';
import { expectHealthy, menuLinks, open, signIn } from './helpers';
import { expectRefusal, pageText, PHONE, PRICE_TEXT, scopePeopleOff, scopePeopleOn, seedScopeJob, type ScopeJob } from './scope';
import { inEdition } from './edition';

/**
 * Taking work away from the technician must not take anything from the MD or the Administrator (front-desk-admin): both still open
 * every page the daily work needs, see prices, totals, payments and the customer's contact details, search finds customers,
 * vehicles and money documents. Release stays the MD's alone, and the Administrator never gets Users, Roles, the Recycle bin or
 * Data Exchange. (Profit stays out of the Administrator's sight; the prices on the job are theirs.)
 */
test.describe.configure({ mode: 'serial' });

let job: ScopeJob;
test.beforeAll(scopePeopleOn);
test.afterAll(scopePeopleOff);

const DAILY = ['/workshop', '/workshop/job-cards', '/workshop/vehicle-service', '/workshop/customers', '/workshop/vehicles', '/workshop/custody', '/workshop/vehicle-service-custody',
  '/workshop/service-tracker', '/workshop/refunds', '/workshop/staff', '/workshop/qc', '/crm', '/fleet', '/schedule', '/notifications/broadcasts'].filter(inEdition);

test('a job with a price and a customer phone exists', async ({ page }) => {
  job = await seedScopeJob(page, 'FDK', { assignTo: 'technician' });
});

for (const who of [{ label: 'MD', p: SCOPE_MD, release: true }, { label: 'Administrator', p: SCOPE_ADMIN, release: false }]) {
  test(`${who.label}: every daily page opens, the job shows prices and contact, search finds customers and vehicles`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.context().clearCookies();
    await signIn(page, who.p.email, E2E_PASSWORD);
    for (const u of DAILY) {
      await open(page, u);
      await expectHealthy(page, u);
      await expect(page.getByRole('heading', { name: "You don't have access to this page" }), `${who.label} ${u}`).toHaveCount(0);
    }
    const links = (await menuLinks(page).allInnerTexts()).join(' | ');
    expect(links).toMatch(/Workshop/);
    expect(links).not.toMatch(/My jobs/);

    await open(page, job.url);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(job.number);
    const text = await pageText(page);
    expect(text).toMatch(PRICE_TEXT);
    expect(text).toContain(PHONE);

    for (const path of [`/print/job-cards/${job.id}/estimate`]) {
      await open(page, path);
      expect(await pageText(page), path).toMatch(PRICE_TEXT);
    }

    await open(page, '/dashboard');
    const search = (q: string) => page.evaluate(async (s) => { const r = await fetch(`/api/search?q=${encodeURIComponent(s)}`); return `${r.status} ${await r.text()}`; }, q);
    expect(await search(job.number)).toContain(job.number);
    expect(await search(job.plate)).toContain(job.plate);
    expect(await search(job.vin)).toContain(job.vin);

    // /v/<vin> opens the vehicle.
    await open(page, `/v/${job.vin}`);
    await expect(page).toHaveURL(new RegExp(`/vehicles/${job.vin}`));
    await expectHealthy(page);

    // Release: the MD's alone.
    if (who.release) {
      await open(page, `${job.url}/release`);
      await expect(page.getByRole('heading', { name: "You don't have access to this page" })).toHaveCount(0);
    } else {
      await expectRefusal(page, `${job.url}/release`);
      for (const u of ['/users', '/roles', '/recycle-bin', '/data-exchange'].filter(inEdition)) await expectRefusal(page, u);
    }
  });
}
