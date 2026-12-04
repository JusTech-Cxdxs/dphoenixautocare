import { test, expect, type Page } from '@playwright/test';
import { ORGANISATION_SLUG, who } from './people';
import { as, latestMail } from './helpers';
import { db } from './db';

/**
 * Fleet: a client company with its vehicles in one view. The list, one
 * fleet's figures and vehicles, the report for a chosen period (PDF and
 * Excel, and by email), and the service reminder to the fleet contact.
 */
test.describe.configure({ mode: 'serial' });

const stamp = Date.now().toString(36).toUpperCase().slice(-5);
const FLEET = {
  name: `Harbour Logistics ${stamp}`,
  email: `harbour.${stamp.toLowerCase()}@fleet.e2e.test`,
  contact: { name: 'Transport Lead', email: `transport.${stamp.toLowerCase()}@fleet.e2e.test`, phone: '08030000456', role: 'Fleet Manager' },
  due: `HLD-${stamp}`,
  fresh: `HLF-${stamp}`,
  id: '',
};
const DAY = 24 * 3600 * 1000;

test.beforeAll(async () => {
  const prisma = db();
  const org = await prisma.organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true } });
  const desk = await prisma.user.findUniqueOrThrow({ where: { email: who('receptionist').email }, select: { branchId: true } });
  const company = await prisma.customer.create({
    data: {
      organisationId: org.id, fullName: FLEET.name, email: FLEET.email, emailVerified: true, phone: '08030000123', customerType: 'ORGANIZATION',
      customerCompany: { create: { companyName: FLEET.name } },
      contacts: { create: [{ name: 'Accounts Officer', email: `accounts.${stamp.toLowerCase()}@fleet.e2e.test`, role: 'Accounts' }, FLEET.contact] },
    },
    select: { id: true },
  });
  FLEET.id = company.id;
  // One vehicle last serviced ten months ago (overdue on a six-month interval), one with no service yet.
  const due = await prisma.customerVehicle.create({ data: { customerId: company.id, make: 'Toyota', model: 'Hilux', year: 2019, vehicleType: 'COMMERCIAL', plateNumber: FLEET.due, mileage: 96400, serviceIntervalKm: 5000, serviceIntervalDays: 180 } });
  await prisma.customerVehicle.create({ data: { customerId: company.id, make: 'Toyota', model: 'Hiace', year: 2022, vehicleType: 'COMMERCIAL', plateNumber: FLEET.fresh, mileage: 12000 } });
  const serviced = new Date(Date.now() - 300 * DAY);
  await prisma.historicalJob.create({
    data: {
      organisationId: org.id, branchId: desk.branchId, customerId: company.id, vehicleId: due.id, plateNumber: FLEET.due, kind: 'SERVICE', jobNumber: `HL-SVC-${stamp}`,
      openedAt: serviced, completedAt: serviced, mileage: 90000, description: 'Routine service', totalAmount: 120000, externalSource: 'E2E-FLEET',
    },
  });
  await prisma.historicalInvoice.create({
    data: { organisationId: org.id, branchId: desk.branchId, customerId: company.id, vehicleId: due.id, invoiceNumber: `HL-INV-${stamp}`, invoiceDate: serviced, amount: 120000, externalSource: 'E2E-FLEET' },
  });
});

/**
 * Open a Fleet page and wait until it has settled. While the page streams in,
 * a hidden copy of it can sit beside the shown one for a moment, so the test
 * reads only what is on screen.
 */
async function openFleet(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
  await expect(shown(page, path === '/fleet' ? 'fleet-list' : 'fleet-figures')).toHaveCount(1);
}

/** The one copy of a part of the page that is on screen. */
const shown = (page: Page, id: string) => page.getByTestId(id).filter({ visible: true });

test('Fleet is on the menu; the list shows each client company with what needs attention', async ({ page }) => {
  await as(page, 'receptionist');
  await openFleet(page, '/fleet');
  await expect(page.getByRole('heading', { name: 'Fleet', level: 1 })).toBeVisible();
  await expect(page.locator('a[href="/fleet"]').first()).toBeAttached();
  const card = shown(page, 'fleet-card').filter({ hasText: FLEET.name });
  await expect(card).toBeVisible();
  await expect(card).toContainText('2 vehicles');
  await expect(card).toContainText('Contact: Transport Lead (Fleet Manager)');
  await expect(card).toContainText('1 overdue');
  await card.click();
  await expect(page).toHaveURL(new RegExp(`/fleet/${FLEET.id}$`));
});

test('one fleet: the figures, and each vehicle with mileage, last service, next service due and spend', async ({ page }) => {
  await as(page, 'receptionist');
  await openFleet(page, `/fleet/${FLEET.id}`);
  await expect(page.getByRole('heading', { name: FLEET.name, level: 1 })).toBeVisible();
  const figures = shown(page, 'fleet-figures');
  await expect(figures).toContainText('Vehicles');
  await expect(figures).toContainText('Overdue for service');
  await expect(figures).toContainText('In the workshop now');
  await expect(figures).toContainText('Spend this year');
  // The overdue vehicle comes first, with its last service and what is due next.
  const row = shown(page, 'fleet-vehicle-table').locator('tbody tr').first();
  await expect(row).toContainText(FLEET.due);
  await expect(row).toContainText('2019 Toyota Hilux');
  await expect(row).toContainText('96,400 km');
  await expect(row).toContainText('at 90,000 km');
  await expect(row).toContainText('95,000 km');
  await expect(row).toContainText(/Overdue by \d+ days/);
  await expect(row).toContainText('₦120,000');
  const second = shown(page, 'fleet-vehicle-table').locator('tbody tr').nth(1);
  await expect(second).toContainText(FLEET.fresh);
  await expect(second).toContainText('None on record');
  // The job from the earlier system is in the history.
  await expect(shown(page, 'fleet-history')).toContainText(`HL-SVC-${stamp}`);
});

test('on a phone the vehicles are cards and nothing scrolls sideways', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await as(page, 'receptionist');
  await openFleet(page, `/fleet/${FLEET.id}`);
  const cards = shown(page, 'fleet-vehicle-cards');
  await expect(cards).toBeVisible();
  await expect(cards).toContainText(FLEET.due);
  await expect(shown(page, 'fleet-vehicle-table')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await openFleet(page, '/fleet');
  await expect(shown(page, 'fleet-list')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test('the fleet report for a chosen period: a PDF and an Excel file, and both by email to the fleet contact', async ({ page, request }) => {
  await as(page, 'receptionist');
  await openFleet(page, `/fleet/${FLEET.id}`);
  const panel = shown(page, 'fleet-report');
  await panel.getByLabel('Period').selectOption('last-12-months');

  const excel = await page.request.get((await panel.getByTestId('fleet-report-excel').getAttribute('href'))!);
  expect(excel.status()).toBe(200);
  expect(excel.headers()['content-type']).toContain('spreadsheetml');
  expect(excel.headers()['content-disposition']).toMatch(/attachment; filename="Fleet-report-Harbour-Logistics-.*\.xlsx"/);
  expect((await excel.body()).subarray(0, 2).toString('latin1')).toBe('PK');

  const pdfLink = panel.getByTestId('fleet-report-download');
  await expect(pdfLink).toHaveText('Download PDF');
  const pdf = await page.request.get((await pdfLink.getAttribute('href'))!);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()['content-type']).toBe('application/pdf');
  expect((await pdf.body()).subarray(0, 4).toString('latin1')).toBe('%PDF');

  // Chosen dates: both are sent with the request.
  await panel.getByLabel('Period').selectOption('custom');
  await expect(panel.getByLabel('From')).toBeVisible();
  await expect(panel.getByTestId('fleet-report-excel')).toHaveAttribute('href', /preset=custom&from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}&format=xlsx/);
  await panel.getByLabel('Period').selectOption('last-12-months');

  const since = Date.now();
  await panel.getByTestId('fleet-report-email').click();
  await expect(panel.getByRole('status')).toContainText(`emailed to Transport Lead (${FLEET.contact.email}), as PDF and Excel`);
  const mail = await latestMail(request, FLEET.contact.email, /^Fleet report: Harbour Logistics/, { since });
  expect(mail.html).toContain('Transport Lead');
  const sent = await db().auditLog.findFirst({ where: { action: 'fleet.report_sent', entityId: FLEET.id }, orderBy: { createdAt: 'desc' } });
  expect(sent).not.toBeNull();

  // Someone not signed in gets nothing: they are sent to sign in, and no file comes back.
  const anon = await request.get(`/api/fleet/${FLEET.id}/report?format=pdf`, { maxRedirects: 0 });
  expect([401, 302, 307]).toContain(anon.status());
  if (anon.status() !== 401) expect(anon.headers()['location']).toMatch(/\/login\?redirect=/);
  expect(anon.headers()['content-type'] ?? '').not.toContain('application/pdf');
});

test('the service reminder: one message to the fleet contact, by email and ready for WhatsApp, recorded on the vehicle', async ({ page, request }) => {
  await as(page, 'receptionist');
  await openFleet(page, `/fleet/${FLEET.id}`);
  const panel = shown(page, 'fleet-reminder');
  const since = Date.now();
  await panel.getByRole('button', { name: 'Send service reminder (1 vehicle)' }).click();
  await expect(panel.getByRole('status')).toContainText('Reminder about 1 vehicle emailed to Transport Lead');
  const wa = panel.getByTestId('fleet-reminder-whatsapp');
  await expect(wa).toHaveAttribute('href', /^https:\/\/wa\.me\/2348030000456\?text=/);
  const text = decodeURIComponent((await wa.getAttribute('href'))!.split('?text=')[1]!);
  expect(text).toContain('Hello Transport Lead,');
  expect(text).toContain(`${FLEET.due} (2019 Toyota Hilux): overdue by`);
  expect(text).not.toContain(FLEET.fresh);

  const mail = await latestMail(request, FLEET.contact.email, /^1 vehicle due for service: Harbour Logistics/, { since });
  expect(mail.html).toContain(FLEET.due);

  const vehicle = await db().customerVehicle.findFirstOrThrow({ where: { plateNumber: FLEET.due }, select: { id: true } });
  expect(await db().serviceReminderLog.count({ where: { vehicleId: vehicle.id, trigger: 'FLEET' } })).toBe(1);
  expect(await db().auditLog.count({ where: { action: 'fleet.service_reminder_sent', entityId: FLEET.id } })).toBe(1);
});

test('someone who does not see customers cannot open Fleet or its files', async ({ page }) => {
  await as(page, 'technician');
  await page.goto('/fleet');
  await expect(page.getByTestId('fleet-list')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Fleet', level: 1 })).toHaveCount(0);
  const res = await page.request.get(`/api/fleet/${FLEET.id}/report?format=pdf`);
  expect(res.status()).toBe(403);
});
