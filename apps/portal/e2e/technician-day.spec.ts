import { test, expect } from '@playwright/test';
import { as, expectHealthy, menuLinks, open } from './helpers';
import { deadLinks, expectRefusal, pageText, portalLinks, PHONE, PRICE_TEXT, scopePeopleOff, scopePeopleOn, seedScopeJob, type ScopeJob } from './scope';
import { inEdition } from './edition';

/**
 * A technician's day, signed in as a technician: "My jobs" is the whole workshop menu; the job assigned to them opens with no
 * prices, totals, payments or customer phone; the customer and vehicle lists, refunds, custody, service tracker, CRM, fleet,
 * check-in and release refuse them in plain words; the printed release has no money (the tester's finding); the hub offers no
 * card that leads to a refusal; and a scanned /v/<vin> link opens the vehicle on their own job and never crashes on another.
 */
test.describe.configure({ mode: 'serial' });

let mine: ScopeJob;
let other: ScopeJob;

test.beforeAll(scopePeopleOn);
test.afterAll(scopePeopleOff);

test('Front Desk opens two jobs, one assigned to the technician', async ({ page }) => {
  mine = await seedScopeJob(page, 'TDM', { assignTo: 'technician' });
  other = await seedScopeJob(page, 'TDO', { assignTo: null });
});

test('the menu says "My jobs" and offers no customer, vehicle, refund, custody, tracker, CRM or fleet page', async ({ page }) => {
  await as(page, 'technician');
  await open(page, '/dashboard');
  await expectHealthy(page);
  const links = (await menuLinks(page).allInnerTexts()).map((t) => t.trim()).filter(Boolean);
  expect(links.join(' | ')).toMatch(/My jobs/);
  for (const bad of [/^Customers$/, /^Vehicles$/, /Refunds/, /Custody/, /Service Tracker/i, /^CRM$/, /Fleet/, /Customer care/i]) {
    expect(links.filter((l) => bad.test(l)), `menu ${bad}`).toEqual([]);
  }
  const hrefs = await menuLinks(page).evaluateAll((els) => els.map((e) => (e as HTMLAnchorElement).getAttribute('href') ?? ''));
  for (const h of hrefs) expect(h, 'a menu link to a page the technician cannot open').not.toMatch(/^\/(workshop\/(customers|vehicles|refunds|custody|service-tracker|vehicle-service-custody)|crm|fleet)/);
});

test('the Workshop hub offers only cards that open; no dead "Vehicles In Custody"', async ({ page }) => {
  await as(page, 'technician');
  await open(page, '/workshop');
  await expectHealthy(page);
  await expect(page.getByText('Vehicles In Custody')).toHaveCount(0);
  const hrefs = await page.locator('main a[href^="/"]').evaluateAll((els) => [...new Set(els.map((e) => (e as HTMLAnchorElement).getAttribute('href') ?? ''))]);
  expect(hrefs.length).toBeGreaterThan(0);
  const dead: string[] = [];
  for (const h of hrefs.filter((x) => !x.startsWith('/workshop/job-cards/'))) {
    const res = await page.request.get(h);
    if (res.status() >= 400 || /\/access-denied/.test(res.url()) || (await res.text()).includes('/access-denied')) dead.push(`${h} -> ${res.status()}`);
  }
  expect(dead, `cards that lead to a refusal: ${dead.join(', ')}`).toEqual([]);
});

test('their job opens with no money and no customer phone; the other job does not exist for them', async ({ page }) => {
  await as(page, 'technician');
  await open(page, mine.url);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(mine.number);
  const text = await pageText(page);
  expect(text).not.toMatch(PRICE_TEXT);
  expect(text).not.toContain(PHONE);
  expect(text).not.toMatch(/\b(Total|Balance|Deposit|VAT|Discount)\b[^.]{0,40}₦/);
  await open(page, other.url);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  expect(await pageText(page)).not.toContain(other.number);
});

for (const role of ['technician', 'workshop-supervisor'] as const) {
  test(`${role}: every link on their own job card opens (no "See the check-in", no dead print)`, async ({ page }) => {
    test.setTimeout(180_000);
    await as(page, role);
    await open(page, mine.url);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(mine.number);
    await expect(page.getByTestId('check-in-card')).toHaveCount(0);
    const links = await portalLinks(page);
    expect(links.length).toBeGreaterThan(0);
    const dead = await deadLinks(page, links);
    expect(dead, `links on the job card that lead to a refusal: ${dead.join(', ')}`).toEqual([]);
  });
}

test('the pages that are not theirs refuse in plain words', async ({ page }) => {
  test.setTimeout(240_000);
  await as(page, 'technician');
  const urls = ['/workshop/customers', '/workshop/vehicles', '/workshop/refunds', '/workshop/custody', '/workshop/vehicle-service-custody', '/workshop/service-tracker', '/crm', '/fleet',
    `${mine.url}/check-in`, `${mine.url}/release`, `${mine.url}/revisions`, '/users', '/settings'].filter(inEdition);
  for (const u of urls) await expectRefusal(page, u);
});

test('the printed release and estimate show no money to a technician', async ({ page }) => {
  await as(page, 'technician');
  for (const path of [`/print/job-cards/${mine.id}/release`, `/print/job-cards/${mine.id}/estimate`, `/print/job-cards/${mine.id}`]) {
    await open(page, path);
    const text = await pageText(page);
    expect(text, path).not.toMatch(PRICE_TEXT);
    expect(text, path).not.toContain(PHONE);
  }
  await expectRefusal(page, `/print/job-cards/${mine.id}/release`);
  // The PDF behind "Share on WhatsApp" is a money document too.
  const pdf = await page.request.get(`/api/documents/pdf?kind=ESTIMATE&id=${mine.id}`);
  expect(pdf.status()).toBe(403);
});

test('search finds their job and vehicle, never the other', async ({ page }) => {
  await as(page, 'technician');
  const search = (q: string) => page.evaluate(async (s) => { const r = await fetch(`/api/search?q=${encodeURIComponent(s)}`); return `${r.status} ${await r.text()}`; }, q);
  await open(page, '/dashboard');
  for (const q of [other.number, other.plate, other.vin]) {
    const hits = await search(q);
    expect(hits).toMatch(/^200 /);
    expect(hits, q).not.toContain(other.number);
    expect(hits, q).not.toContain(other.plate);
  }
  expect(await search(mine.number)).toContain(mine.number);
  expect(await search(mine.plate)).toContain(mine.plate);
  // No customer, no money documents.
  const money = await search(PHONE);
  expect(money).not.toContain('08000000001');
});

test('/v/<vin> opens their own vehicle, and never crashes on another', async ({ page }) => {
  await as(page, 'technician');
  await open(page, `/v/${mine.vin}`);
  await expect(page).toHaveURL(new RegExp(`/vehicles/${mine.vin}`));
  await expectHealthy(page);
  await expect(page.getByText(mine.plate).first()).toBeVisible();
  await open(page, `/v/${other.vin}`);
  await expectHealthy(page);
  await expect(page.getByRole('heading', { name: /Page not found|You don't have access to this page/ }).first()).toBeVisible();
  expect(await pageText(page)).not.toContain(other.plate);
  await open(page, '/v/NOT-A-REAL-VIN');
  await expectHealthy(page);
});
