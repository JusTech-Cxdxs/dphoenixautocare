import { test, expect } from '@playwright/test';
import { who } from './people';
import { as, open } from './helpers';
import { db, freshVehicle, jobCardIdFromUrl } from './db';
import { openJobCard, jobNumber } from './workflows';

/**
 * A technician sees and opens only the jobs assigned to them (D'Phoenix):
 * not in the Job Card list, not in the search, not by typing the address,
 * not the printout. The job assigned to them opens as before.
 */
test.describe.configure({ mode: 'serial' });

const MINE = { url: '', id: '', number: '', plate: '', vin: '' };
const OTHER = { url: '', id: '', number: '', plate: '', vin: '' };

test('Front Desk opens two jobs; only one is assigned to the technician', async ({ page }) => {
  await as(page, 'receptionist');
  for (const [j, tag] of [[MINE, 'TMJ'], [OTHER, 'TOJ']] as const) {
    const { id: vehicleId, plate } = await freshVehicle(tag);
    j.plate = plate;
    j.vin = `E2E${tag === 'TMJ' ? 'MNJ' : 'XTJ'}${Date.now().toString().slice(-11)}`;
    await db().customerVehicle.update({ where: { id: vehicleId }, data: { chassisNumber: j.vin } });
    j.url = await openJobCard(page, { plate, complaint: 'Engine light on' });
    j.id = await jobCardIdFromUrl(j.url);
    j.number = await jobNumber(page);
  }
  const tech = await db().user.findUniqueOrThrow({ where: { email: who('technician').email }, select: { id: true } });
  await db().jobCard.update({ where: { id: MINE.id }, data: { assignedTechnicianId: tech.id, technicianAcceptanceStatus: 'PENDING' } });
  await db().jobCard.update({ where: { id: OTHER.id }, data: { assignedTechnicianId: null, technicianAcceptanceStatus: null } });
});

test('the technician sees only the job assigned to them, and cannot open the other one', async ({ page }) => {
  await as(page, 'technician');

  // The Job Card list: theirs only.
  await open(page, '/workshop/job-cards');
  await expect(page.getByText(MINE.number).first()).toBeVisible();
  await expect(page.getByText(OTHER.number)).toHaveCount(0);

  // The job assigned to them opens.
  await open(page, MINE.url);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(MINE.number);

  // The other job: as if it did not exist, by its address and its steps.
  for (const path of [OTHER.url, `${OTHER.url}/examination`]) {
    await open(page, path);
    await expect(page.getByRole('heading', { name: 'Page not found' }), path).toBeVisible();
    await expect(page.getByText(OTHER.number)).toHaveCount(0);
  }
  // Check-in and the quality check are not the technician's: refused in plain words, on any job.
  for (const path of [`${OTHER.url}/check-in`, `${MINE.url}/check-in`, `${OTHER.url}/qc`]) {
    await open(page, path);
    await expect(page.getByRole('heading', { name: "You don't have access to this page" }), path).toBeVisible();
    await expect(page.getByText(OTHER.number)).toHaveCount(0);
  }

  // The search finds their job, never the other one.
  const search = (q: string) => page.evaluate(async (s) => { const r = await fetch(`/api/search?q=${encodeURIComponent(s)}`); return `${r.status} ${await r.text()}`; }, q);
  const hits = await search(OTHER.number);
  expect(hits).toMatch(/^200 /);
  expect(hits).not.toContain(OTHER.number);
  expect(await search(MINE.number)).toContain(MINE.number);

  // Vehicles: no list for them (the vehicle list is not theirs); the search and the vehicle's own page show only the vehicle on their job.
  await open(page, '/workshop/vehicles');
  await expect(page.getByRole('heading', { name: "You don't have access to this page" })).toBeVisible();
  const plateHits = await search(OTHER.plate);
  expect(plateHits).toMatch(/^200 /);
  expect(plateHits).not.toContain(OTHER.plate);
  expect(await search(MINE.plate)).toContain(MINE.plate);
  await open(page, `/vehicles/${OTHER.vin}`);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await expect(page.getByText(OTHER.plate)).toHaveCount(0);
  await open(page, `/vehicles/${MINE.vin}`);
  await expect(page.getByText(MINE.plate).first()).toBeVisible();
});

test('once the other job is assigned to them, it opens', async ({ page }) => {
  const tech = await db().user.findUniqueOrThrow({ where: { email: who('technician').email }, select: { id: true } });
  await db().jobCard.update({ where: { id: OTHER.id }, data: { assignedTechnicianId: tech.id, technicianAcceptanceStatus: 'PENDING' } });
  await as(page, 'technician');
  await open(page, OTHER.url);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(OTHER.number);
});
