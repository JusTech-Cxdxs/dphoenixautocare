import { test, expect } from '@playwright/test';
import { SOLO_DESK } from './people';
import { as, open, waitOutcome } from './helpers';
import { db, freshVehicle } from './db';

/**
 * A vehicle's colour: optional when registering and editing (like the engine
 * number), typed freely or picked from suggestions — the colours already
 * recorded in the organisation, then the common ones — and saved tidied.
 */
test.describe.configure({ mode: 'serial' });

// The Front Desk (Admin) of the one-person workshop: switched on for these tests only.
test.beforeAll(async () => {
  await db().user.updateMany({ where: { email: SOLO_DESK.email }, data: { isActive: true } });
});
test.afterAll(async () => {
  await db().user.updateMany({ where: { email: SOLO_DESK.email }, data: { isActive: false } });
});

test('registering a vehicle offers an optional colour with suggestions', async ({ page }) => {
  await as(page, SOLO_DESK);
  await open(page, '/workshop/vehicles');
  const colour = page.getByLabel('Colour (optional)');
  await expect(colour).toBeVisible();
  await expect(colour).not.toHaveAttribute('required', /.*/);
  // In the Make → Model → Engine block, right under Engine, before Year.
  const [engine, col, year] = await Promise.all([page.getByLabel('Engine', { exact: true }).boundingBox(), colour.boundingBox(), page.getByLabel('Year').boundingBox()]);
  expect(engine!.y).toBeLessThan(col!.y);
  expect(col!.y).toBeLessThan(year!.y);
  const options = await page.locator('#workshop-vehicles-colour-suggestions option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  for (const c of ['White', 'Black', 'Silver', 'Grey']) expect(options, c).toContain(c);
});

test('the colour is saved tidied, shown on the vehicle, and suggested next time', async ({ page }) => {
  const v = await freshVehicle('CLR');
  // Editing needs every required field, the chassis/VIN included (17 characters).
  const vin = `CLR${Date.now().toString(36).toUpperCase()}`.padEnd(17, '7').slice(0, 17);
  await db().customerVehicle.update({ where: { id: v.id }, data: { chassisNumber: vin } });
  await as(page, SOLO_DESK);
  await open(page, `/workshop/vehicles/${v.id}/edit?edit=true`);
  const colour = page.getByLabel('Colour (optional)');
  await expect(colour).toHaveValue('');
  await colour.fill('  pearl   WHITE ');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await waitOutcome(page, /status=vehicle_updated/);
  expect((await db().customerVehicle.findUniqueOrThrow({ where: { id: v.id }, select: { colour: true } })).colour).toBe('Pearl white');
  await expect(page.getByTestId('vehicle-colour')).toContainText('Pearl white');
  // Recorded colours are suggested on the register form.
  await open(page, '/workshop/vehicles');
  const options = await page.locator('#workshop-vehicles-colour-suggestions option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  expect(options[0]).toBe('Pearl white');
  // Blank on editing: no colour recorded (it stays optional).
  await open(page, `/workshop/vehicles/${v.id}/edit?edit=true`);
  await expect(page.getByLabel('Colour (optional)')).toHaveValue('Pearl white');
  await page.getByLabel('Colour (optional)').fill('');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await waitOutcome(page, /status=vehicle_updated/);
  expect((await db().customerVehicle.findUniqueOrThrow({ where: { id: v.id }, select: { colour: true } })).colour).toBeNull();
});
