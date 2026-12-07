import { test, expect, type Page } from '@playwright/test';
import { as, open, latestMail, waitOutcome, expectNoUrlError, noSidewaysScroll } from './helpers';
import { db, freshVehicle, jobCardIdFromUrl } from './db';
import { PORTAL_CUSTOMER, OTHER_PORTAL_CUSTOMER, who } from './people';
import { WEB, customerSignedIn } from './customer';
import { openJobCard } from './workflows';

/**
 * Stage 2: the check-in Job Order, as Front Desk fills it in at the counter
 * on a phone or tablet: tap to answer (warning lights, fuel, the inventory
 * with "Mark all present" per section), guided photos (shrunk in the
 * browser, stored privately, with who took them and when), the customer's
 * signature on the screen, then the customer's copy by email and in their
 * portal, and the printable sheet. A technician reads it; another customer
 * cannot see its photos.
 *
 * Photos go to a local folder in the browser tests (PHOTO_STORAGE_DIR); in
 * production they go to the private Supabase Storage bucket.
 */
test.describe.configure({ mode: 'serial' });

const S = { url: '', id: '', plate: '', photoId: '' };
const DESK = who('receptionist');

/** A real JPEG, drawn in the page (so the browser can decode and shrink it like a phone photo). */
async function photo(page: Page, colour: string): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
  const b64 = await page.evaluate((c) => {
    const canvas = document.createElement('canvas');
    canvas.width = 2400;
    canvas.height = 1800;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = c;
    ctx.fillRect(0, 0, 2400, 1800);
    ctx.fillStyle = '#fff';
    ctx.fillRect(200, 200, 800, 400);
    return canvas.toDataURL('image/jpeg', 0.9).split(',')[1]!;
  }, colour);
  return { name: 'camera.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') };
}

/** Signs in the box with a few strokes of the mouse (a finger on a phone). */
async function sign(page: Page, name: string) {
  const pad = page.getByTestId(`signature-${name}`); // the canvas itself
  await pad.scrollIntoViewIfNeeded();
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + 20 + i * 18, box.y + box.height / 2 + (i % 2 ? -18 : 18), { steps: 3 });
  await page.mouse.up();
}

test.beforeAll(async () => {
  S.plate = (await freshVehicle('CHK', { customerEmail: PORTAL_CUSTOMER.email })).plate;
});

test('Front Desk opens a Job Card and is asked to fill in the check-in', async ({ page }) => {
  await as(page, DESK);
  S.url = await openJobCard(page, { plate: S.plate, customer: PORTAL_CUSTOMER.name, complaint: 'Engine light on and noise from the front' });
  S.id = await jobCardIdFromUrl(S.url);
  const card = page.getByTestId('check-in-card');
  await expect(card).toContainText('Not filled in yet');
  await card.getByTestId('check-in-open').click();
  await page.waitForURL(/\/check-in$/);
  await expect(page.getByTestId('check-in-state')).toHaveText('Not filled in yet');
  await expect(page.getByTestId('check-in-sign')).toContainText('Save the Job Order first');
});

test('every inventory item must be answered; a missing item needs a note', async ({ page }) => {
  await as(page, DESK);
  await open(page, `${S.url}/check-in`);
  const form = page.getByTestId('check-in-form');
  await form.getByRole('button', { name: 'Save the Job Order' }).click();
  await expect(form.getByText(/Choose Present, Missing or Damaged for Spare tyre/)).toBeVisible();

  for (const s of ['A', 'B', 'C', 'D']) await page.getByTestId(`inventory-${s}`).getByRole('button', { name: 'Mark all present' }).click();
  await expect(page.getByTestId('inventory-left')).toHaveText('All answered.');
  await page.getByTestId('item-a-jack').getByRole('radio', { name: 'Missing' }).click();
  await form.getByRole('button', { name: 'Save the Job Order' }).click();
  await expect(form.getByText(/Write a short note for Jack/)).toBeVisible();
});

test('the Job Order is answered by tapping and saved', async ({ page }) => {
  await as(page, DESK);
  await open(page, `${S.url}/check-in`);
  const form = page.getByTestId('check-in-form');
  await form.getByLabel('Address').fill('12 Admiralty Way, Lekki');
  await form.getByLabel('Phone (home)').fill('08030001111');
  await form.getByLabel('VIN').fill('jtdbr32e720123456');
  await form.getByLabel('Odometer (km)').fill('84,210');
  await form.getByLabel('Colour').fill('Silver');
  await form.getByLabel('Engine capacity').fill('2.4L');
  const lights = page.getByTestId('warning-lights');
  await lights.getByRole('button', { name: 'Check engine' }).click();
  await lights.getByRole('button', { name: 'Others' }).click();
  await form.getByLabel('Which other lights').fill('Tyre pressure');
  await expect(lights.getByRole('button', { name: 'Check engine' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('fuel-level').getByRole('radio', { name: '½' }).click();
  await form.getByLabel(/Service requested/).fill('Full service and check the brakes');
  for (const s of ['A', 'B', 'C', 'D']) await page.getByTestId(`inventory-${s}`).getByRole('button', { name: 'Mark all present' }).click();
  await page.getByTestId('item-a-jack').getByRole('radio', { name: 'Missing' }).click();
  await page.getByLabel('Note for Jack').fill('Not in the boot');
  await page.getByTestId('item-c-mirror-lhs').getByRole('radio', { name: 'Damaged' }).click();
  await page.getByLabel('Note for Side mirror (LHS)').fill('Cracked glass');
  await form.getByLabel(/Scratches, dents/).fill('Scratch on the rear bumper, left side');
  await form.getByRole('button', { name: 'Save the Job Order' }).click();
  await expect(form.getByText('Job Order saved.')).toBeVisible();

  const job = await db().jobCard.findUniqueOrThrow({ where: { id: S.id }, select: { mileageAtCheckIn: true, vehicle: { select: { chassisNumber: true, engineCapacity: true, colour: true } }, checkIn: { select: { fuelLevel: true, warningLights: true, warningOther: true } } } });
  expect(job.mileageAtCheckIn).toBe(84210);
  expect(job.vehicle).toMatchObject({ chassisNumber: 'JTDBR32E720123456', engineCapacity: '2.4L', colour: 'Silver' });
  expect(job.checkIn).toMatchObject({ fuelLevel: 'HALF', warningLights: ['check-engine'], warningOther: 'Tyre pressure' });
  const missing = await db().jobCardInventoryItem.findFirstOrThrow({ where: { jobCardId: S.id, code: 'a-jack' } });
  expect(missing).toMatchObject({ state: 'MISSING', note: 'Not in the boot' });
});

test('guided photos: taken, shrunk to 1600 px, with who took them, when and the stage', async ({ page }) => {
  await as(page, DESK);
  await open(page, `${S.url}/check-in`);
  const guided = page.getByTestId('guided-photos');
  await expect(guided.getByTestId('guided-front')).toHaveAttribute('data-done', 'no');
  await page.getByTestId('photo-input-front').setInputFiles(await photo(page, '#336699'));
  await expect(guided.getByTestId('guided-front')).toHaveAttribute('data-done', 'yes', { timeout: 30_000 });
  await page.getByTestId('photo-input-dashboard').setInputFiles(await photo(page, '#993333'));
  await expect(guided.getByTestId('guided-dashboard')).toHaveAttribute('data-done', 'yes', { timeout: 30_000 });
  // The damaged mirror's own photo, from its line in the inventory.
  await page.getByTestId('photo-input-c-mirror-lhs').setInputFiles(await photo(page, '#555555'));
  await expect(page.getByTestId('photo-button-c-mirror-lhs')).toContainText('(1)', { timeout: 30_000 });

  const photos = page.getByTestId('job-card-photos').getByTestId('photo');
  await expect(photos).toHaveCount(3);
  await expect(photos.first()).toContainText('Front');
  await expect(photos.first()).toContainText('At check-in');
  await expect(photos.first()).toContainText(`by ${DESK.name}`);

  const rows = await db().jobCardPhoto.findMany({ where: { jobCardId: S.id }, orderBy: { takenAt: 'asc' } });
  expect(rows.map((r) => r.slot)).toEqual(['front', 'dashboard', 'c-mirror-lhs']);
  expect(rows.every((r) => r.stage === 'CHECK_IN' && r.contentType === 'image/jpeg' && r.takenById)).toBe(true);
  expect(Math.max(rows[0]!.width!, rows[0]!.height!)).toBe(1600);
  S.photoId = rows[0]!.id;
  const img = await page.request.get(`/api/job-cards/${S.id}/photos/${S.photoId}`);
  expect(img.status()).toBe(200);
  expect(img.headers()['content-type']).toBe('image/jpeg');
});

test('the customer signs on the screen; the check-in is finished and their copy is sent', async ({ page, request }) => {
  const since = Date.now();
  await as(page, DESK);
  await open(page, `${S.url}/check-in`);
  const signForm = page.getByTestId('check-in-sign');
  await signForm.getByRole('button', { name: 'Finish the check-in' }).click();
  // Not signed: the browser keeps the form (the signature field is required) or the server sends it back.
  await expect(page).toHaveURL(/\/check-in/);
  await sign(page, 'customerSignature');
  await signForm.getByLabel('Service consultant', { exact: true }).selectOption({ label: DESK.name });
  await sign(page, 'consultantSignature');
  await signForm.getByRole('button', { name: 'Finish the check-in' }).click();
  await waitOutcome(page, /status=check-in-done-sent/);
  await expect(page.getByTestId('check-in-card')).toContainText('Signed by the customer');
  expectNoUrlError(page);

  const mail = await latestMail(request, PORTAL_CUSTOMER.email, /^Your check-in record: job card/, { since });
  expect(mail.html).toContain('Jack: missing (Not in the boot)');
  expect(mail.html).toContain('Side mirror (LHS): damaged (Cracked glass)');
  expect(mail.html).toContain('84,210 km');
  expect(mail.html).toMatch(/Photos taken[\s\S]{0,400}3/);
  const audit = await db().auditLog.findFirstOrThrow({ where: { entityId: S.id, action: 'job_card.check_in_signed' } });
  expect(JSON.stringify(audit.metadata)).toContain(DESK.name);

  // The check-in page now reads as a record, with both signatures.
  await open(page, `${S.url}/check-in`);
  await expect(page.getByTestId('check-in-summary')).toContainText('Not in the boot');
  await expect(page.getByRole('img', { name: 'Customer signature' })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Service consultant signature' })).toBeVisible();
  // The free one-tap WhatsApp: the customer's copy, written for the colleague to send from their own phone.
  const job = await db().jobCard.findUniqueOrThrow({ where: { id: S.id }, select: { jobNumber: true, customer: { select: { phone: true, altPhone: true } } } });
  const wa = page.getByTestId('check-in-whatsapp');
  if (job.customer.phone || job.customer.altPhone) {
    const href = (await wa.getAttribute('href')) ?? '';
    expect(href).toMatch(/^https:\/\/wa\.me\/\d+\?text=/);
    const text = decodeURIComponent(href.split('?text=')[1] ?? '');
    expect(text).toContain(`under Job Card ${job.jobNumber} is signed`);
    expect(text).toMatch(/Your copy is in your customer portal: https?:\/\/\S+/);
  } else {
    await expect(wa).toHaveCount(0);
  }
});

test('the printable check-in sheet has the signature lines and the inventory ticks', async ({ page }) => {
  await as(page, DESK);
  await page.addInitScript(() => { window.print = () => undefined; });
  const res = await page.goto(`/print/job-cards/${S.id}/check-in`);
  expect(res?.status()).toBe(200);
  await expect(page.getByText('Job Order: Vehicle Check-in')).toBeVisible();
  await expect(page.getByText('Customer signature', { exact: true })).toBeVisible();
  await expect(page.getByText('Service consultant signature', { exact: true })).toBeVisible();
  await expect(page.getByText('Scratch on the rear bumper, left side')).toBeVisible();
  await expect(page.getByText(/CHECK-IN PHOTOS \(3\)/)).toBeVisible();
});

test('a technician reads the check-in and its photos but cannot change it', async ({ page }) => {
  // The technician sees the job once it is theirs.
  await db().jobCard.update({ where: { id: S.id }, data: { assignedTechnicianId: (await db().user.findUniqueOrThrow({ where: { email: who('technician').email } })).id } });
  await as(page, 'technician');
  await open(page, `${S.url}/check-in`);
  await expect(page.getByTestId('check-in-summary')).toBeVisible();
  await expect(page.getByTestId('check-in-form')).toHaveCount(0);
  await expect(page.getByTestId('check-in-sign')).toHaveCount(0);
  await expect(page.getByTestId('job-card-photos').getByTestId('photo')).toHaveCount(3);
  // A signed check-in keeps its photos: no adding to it, by anyone.
  await expect(page.getByTestId('job-card-photo-input')).toHaveCount(0);
});

test('the customer sees the signed check-in and its photos in their portal; nobody else gets the photos', async ({ page, browser }) => {
  await customerSignedIn(page, PORTAL_CUSTOMER);
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${S.id}#check-in`);
  const record = page.getByTestId('customer-check-in');
  await expect(record).toContainText('Check-in record');
  await expect(record).toContainText('½');
  await expect(record).toContainText('Check engine, Tyre pressure');
  await expect(record).toContainText('Jack: missing (Not in the boot)');
  await expect(record.getByTestId('customer-check-in-photos').locator('img')).toHaveCount(3);
  const mine = await page.request.get(`${WEB}/api/customer/job-cards/${S.id}/photos/${S.photoId}`);
  expect(mine.status()).toBe(200);

  const other = await browser.newPage();
  await customerSignedIn(other, OTHER_PORTAL_CUSTOMER);
  expect((await other.request.get(`${WEB}/api/customer/job-cards/${S.id}/photos/${S.photoId}`)).status()).toBe(404);
  await other.close();
  const signedOut = await browser.newContext();
  expect((await signedOut.request.get(`${WEB}/api/customer/job-cards/${S.id}/photos/${S.photoId}`)).status()).toBe(404);
  await signedOut.close();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('the check-in fits the screen: no sideways scrolling, buttons big enough to tap', async ({ page }) => {
    await as(page, DESK);
    const plate = (await freshVehicle('CHP', { customerEmail: PORTAL_CUSTOMER.email })).plate;
    await page.setViewportSize({ width: 1366, height: 860 });
    const url = await openJobCard(page, { plate, customer: PORTAL_CUSTOMER.name });
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, `${url}/check-in`);
    await noSidewaysScroll(page);
    const button = page.getByTestId('inventory-A').getByRole('button', { name: 'Mark all present' });
    expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const radio = page.getByTestId('item-a-jack').getByRole('radio', { name: 'Present' });
    expect((await radio.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  });
});
