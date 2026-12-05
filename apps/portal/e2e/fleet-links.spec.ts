import { test, expect, type Locator, type Page } from '@playwright/test';
import { ORGANISATION_SLUG } from './people';
import { as } from './helpers';
import { db } from './db';

/**
 * Fleet: every figure opens the list of exactly what it counts. On the Fleet
 * page and on one client company's page, each tile is tapped and the list
 * behind it is checked against the number on the tile: the rows for a count,
 * the total for money. Then a vehicle's own page, opened from the list.
 *
 * Other specs may add vehicles or payments while this runs, so each tile is
 * read and checked in one retried step (a change in between only means the
 * step runs again).
 */
test.describe.configure({ mode: 'serial' });
// Figures count up when they appear; with reduced motion they show their final value at once.
test.use({ reducedMotion: 'reduce' });

const stamp = Date.now().toString(36).toUpperCase().slice(-5);
const FLEET = { name: `Lagoon Haulage ${stamp}`, due: `LGD-${stamp}`, fresh: `LGF-${stamp}`, id: '', dueId: '' };
const DAY = 24 * 3600 * 1000;

test.beforeAll(async () => {
  const prisma = db();
  const org = await prisma.organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true } });
  const desk = await prisma.user.findUniqueOrThrow({ where: { email: 'frontdesk@e2e.test' }, select: { branchId: true } });
  const company = await prisma.customer.create({
    data: {
      organisationId: org.id, fullName: FLEET.name, email: `lagoon.${stamp.toLowerCase()}@fleet.e2e.test`, emailVerified: true, phone: '08030000789', customerType: 'ORGANIZATION',
      customerCompany: { create: { companyName: FLEET.name } },
    },
    select: { id: true },
  });
  FLEET.id = company.id;
  // One vehicle last serviced ten months ago (overdue on a six-month interval), one with no service yet.
  const due = await prisma.customerVehicle.create({ data: { customerId: company.id, make: 'Toyota', model: 'Hilux', year: 2019, vehicleType: 'COMMERCIAL', plateNumber: FLEET.due, mileage: 96400, serviceIntervalKm: 5000, serviceIntervalDays: 180 } });
  FLEET.dueId = due.id;
  await prisma.customerVehicle.create({ data: { customerId: company.id, make: 'Toyota', model: 'Hiace', year: 2022, vehicleType: 'COMMERCIAL', plateNumber: FLEET.fresh, mileage: 12000 } });
  const serviced = new Date(Date.now() - 300 * DAY);
  await prisma.historicalJob.create({
    data: {
      organisationId: org.id, branchId: desk.branchId, customerId: company.id, vehicleId: due.id, plateNumber: FLEET.due, kind: 'SERVICE', jobNumber: `LG-SVC-${stamp}`,
      openedAt: serviced, completedAt: serviced, mileage: 90000, description: 'Routine service', totalAmount: 120000, externalSource: 'E2E-FLEET',
    },
  });
  await prisma.historicalInvoice.create({
    data: { organisationId: org.id, branchId: desk.branchId, customerId: company.id, vehicleId: due.id, invoiceNumber: `LG-INV-${stamp}`, invoiceDate: serviced, amount: 120000, externalSource: 'E2E-FLEET' },
  });
});

/** The one copy of a part of the page that is on screen. */
const shown = (page: Page, id: string) => page.getByTestId(id).filter({ visible: true });

async function openPage(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
  await expect(shown(page, 'fleet-figures')).toHaveCount(1);
}

/** The tiles inside the figures: each is a link. */
const tilesOf = (page: Page) => shown(page, 'fleet-figures').locator('a');
/** A tile's label (its first line, as written: the screen shows it in capitals) and its number (its second line). */
const labelOf = async (tile: Locator) => ((await tile.locator('p').nth(0).textContent()) ?? '').trim();
const numberOf = async (tile: Locator) => Number((await tile.locator('p').nth(1).innerText()).replace(/[^\d]/g, ''));
const tileNamed = (page: Page, label: string) => tilesOf(page).filter({ has: page.getByText(label, { exact: true }) });

/**
 * Tap each tile of a page and check the list behind it. A count opens a list
 * with that many rows (and a count line that says so); a money figure opens
 * the jobs list, whose total is the figure. The Fleets tile opens the
 * companies on the same page.
 */
async function checkEveryTile(page: Page, path: string) {
  await openPage(page, path);
  const tiles = tilesOf(page);
  const n = await tiles.count();
  expect(n, `${path} has its figures`).toBeGreaterThan(3);
  const labels: string[] = [];
  for (let i = 0; i < n; i++) labels.push(await labelOf(tiles.nth(i)));

  for (const label of labels) {
    await test.step(`${path}: “${label}” opens its list`, async () => {
      await expect(async () => {
        await openPage(page, path);
        const tile = tileNamed(page, label);
        await expect(tile).toHaveCount(1);
        const href = (await tile.getAttribute('href')) ?? '';
        expect(href, `“${label}” is a link`).not.toBe('');
        const value = await numberOf(tile);
        await tile.click();

        if (href.startsWith('#')) {
          // The Fleets figure: the client companies listed below it.
          await expect(shown(page, 'fleet-card')).toHaveCount(value);
          return;
        }
        await expect(page).toHaveURL(/\/fleet\/(vehicles|jobs)\?/);
        await expect(shown(page, 'fleet-list-count')).toHaveCount(1);
        const url = new URL(page.url());
        if (path !== '/fleet') expect(url.searchParams.get('company'), 'a company’s figure opens that company’s list').toBe(path.split('/').pop());
        const money = url.pathname === '/fleet/jobs' && url.searchParams.get('show') !== 'open';
        const rows = await shown(page, 'fleet-list-row').count();
        const counted = Number((await shown(page, 'fleet-list-count').innerText()).replace(/[^\d]/g, ''));
        expect(counted, 'the count line agrees with the rows').toBe(rows);
        if (money) {
          const total = Number(await shown(page, 'fleet-list-total').getAttribute('data-amount'));
          // The tile shows whole naira.
          expect(Math.abs(Math.round(total) - value), `“${label}”: the list adds up to the figure`).toBeLessThanOrEqual(1);
        } else {
          expect(rows, `“${label}”: one row per vehicle or job counted`).toBe(value);
        }
      }).toPass({ timeout: 90_000, intervals: [1_000, 3_000, 5_000] });
    });
  }
}

test('on the Fleet page every figure opens the list of exactly what it counts', async ({ page }) => {
  await as(page, 'receptionist');
  await checkEveryTile(page, '/fleet');
});

test('on a client company page every figure opens that company’s list', async ({ page }) => {
  await as(page, 'receptionist');
  await checkEveryTile(page, `/fleet/${FLEET.id}`);
  // This company's own numbers: two vehicles, one overdue.
  await openPage(page, `/fleet/${FLEET.id}`);
  expect(await numberOf(tileNamed(page, 'Vehicles'))).toBe(2);
  expect(await numberOf(tileNamed(page, 'Overdue for service'))).toBe(1);
  await tileNamed(page, 'Overdue for service').click();
  await expect(shown(page, 'fleet-list-row')).toHaveCount(1);
  await expect(shown(page, 'fleet-list-row').first()).toContainText(FLEET.due);
});

test('a vehicle’s own page: figures, service history, documents and “Open a job card”', async ({ page }) => {
  await as(page, 'receptionist');
  await page.goto(`/fleet/vehicles?show=all&company=${FLEET.id}&q=${encodeURIComponent(FLEET.due)}`);
  await expect(shown(page, 'fleet-list-count')).toHaveText('1 vehicle');
  // (The page refreshes itself now and then, which can cut a navigation short: tap again if so.)
  await expect(async () => {
    if (/\/fleet\/vehicles\?/.test(page.url())) await shown(page, 'fleet-list-row').getByRole('link', { name: FLEET.due, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/fleet/vehicles/${FLEET.dueId}$`), { timeout: 10_000 });
  }).toPass({ timeout: 45_000 });
  await expect(page.getByRole('heading', { name: FLEET.due, level: 1 })).toBeVisible();
  await expect(page.getByTestId('fleet-vehicle-company')).toHaveAttribute('href', `/fleet/${FLEET.id}`);
  const figures = page.getByTestId('fleet-vehicle-figures');
  await expect(figures).toContainText('96,400 km');
  await expect(figures).toContainText('95,000 km');
  await expect(page.getByTestId('fleet-vehicle-history')).toContainText(`LG-SVC-${stamp}`);
  const openJob = page.getByTestId('fleet-vehicle-open-job');
  await expect(openJob).toHaveText(/Open a job card/);
  const href = (await openJob.getAttribute('href'))!;
  const target = new URL(href, 'http://x');
  expect(target.pathname).toBe('/workshop/job-cards');
  expect(target.searchParams.get('prefill')).toBe('1');
  expect(target.searchParams.get('customerId')).toBe(FLEET.id);
  expect(target.searchParams.get('vehicleId')).toBe(FLEET.dueId);
  expect(target.searchParams.get('mileage')).toBe('96400');
  await expect(page.getByRole('link', { name: 'Edit vehicle' })).toHaveAttribute('href', `/workshop/vehicles/${FLEET.dueId}/edit`);
  // On a phone the list is cards and nothing scrolls sideways.
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto(`/fleet/vehicles?show=all&company=${FLEET.id}`);
  await expect(shown(page, 'fleet-list-row')).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});
