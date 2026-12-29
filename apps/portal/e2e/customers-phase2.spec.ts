import { execFileSync } from 'node:child_process';
import { test, expect, type Page, type Request } from '@playwright/test';
import { ORGANISATION_SLUG, P2_ADMIN, P2_MD, PORTAL_CUSTOMER, who } from './people';
import { customerSignedIn, portal, websiteUp } from './customer';
import { as, expectHealthy, latestMail, noSidewaysScroll, uniq } from './helpers';
import { db } from './db';
import { fillCustomer } from './customer-form';

/**
 * Phase 2: titles, Individual or Fleet first, email optional, private (VIP) customers,
 * vehicles without a plate (the workshop's own number) and the quick check-in.
 *
 * On a phone (390 x 844) first; the search runs on the desktop header.
 *
 * Two people of this spec's own (seeded switched off, switched on here): the MD (may find private
 * customers) and the Administrator (may see them once opened, may not search for them). The plain
 * Front Desk, a Technician and the Finance Officer must never see a private customer.
 */
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
test.describe.configure({ mode: 'serial' });

const TAG = uniq();
const people = [P2_MD.email, P2_ADMIN.email];

/** What the tests make, kept for the later steps. */
const S = {
  privateName: `Okonkwo Vip ${TAG}`,
  privatePhone: '0800 000 0731',
  privateIds: [] as string[],
  privateNumbers: [] as number[],
  privateJobId: '',
  privateVehicleId: '',
  walkInJobId: '',
  walkInNumber: '',
};

test.beforeAll(async () => {
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: true } });
});
test.afterAll(async () => {
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: false } });
});

/** The quick check-in form once the page holds still (a streamed page can briefly hold two copies). */
async function readyWalkIn(page: Page) {
  await page.goto('/workshop/walk-in');
  const form = page.getByTestId('walk-in-form');
  await expect(async () => {
    await expect(form).toHaveCount(1);
    await page.waitForTimeout(700);
    await expect(form).toHaveCount(1);
    await expect(form).toBeVisible();
  }).toPass({ timeout: 30_000 });
  return form;
}

async function readyForm(page: Page) {
  await page.goto('/crm?register=1');
  const form = page.locator('#register');
  // (a page that is still fading in can briefly hold the old and the new copy: wait until one copy holds still)
  await expect(async () => {
    await expect(form).toHaveCount(1);
    await page.waitForTimeout(700);
    await expect(form).toHaveCount(1);
    await expect(form).toBeVisible();
  }).toPass({ timeout: 30_000 });
  return form;
}

async function register(form: ReturnType<Page['locator']>) {
  await form.getByRole('button', { name: 'Register customer' }).click();
}

test('the MD sets the prefix of the workshop numbers (DPX) on the Organisation page', async ({ page }) => {
  await as(page, P2_MD);
  await page.goto('/organisation#vehicle-numbers');
  const prefix = page.getByTestId('vehicle-prefix');
  await expect(prefix).toBeEnabled();
  await prefix.fill('dpx');
  await page.getByRole('button', { name: 'Save', exact: true }).last().click();
  await page.waitForURL(/status=prefix-updated/);
  const org = await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { vehicleNumberPrefix: true } });
  expect(org.vehicleNumberPrefix).toBe('DPX');
  await noSidewaysScroll(page);
});

test('the form asks Individual or Fleet first; a fleet asks for the company and a contact person', async ({ page }) => {
  await as(page, 'receptionist');
  const form = await readyForm(page);
  // The first thing on the form, and Individual is chosen.
  await expect(form.getByTestId('customer-kind-individual')).toBeChecked();
  await expect(form.locator('input[name="title"]')).toBeVisible();
  await expect(form.locator('input[name="contactName"]')).toHaveCount(0);
  await form.getByTestId('customer-kind-fleet').check({ force: true });
  await expect(form.locator('input[name="contactTitle"]')).toBeVisible();
  await expect(form.locator('input[name="contactName"]')).toBeVisible();
  await expect(form.locator('input[name="title"]')).toHaveCount(0);
  // Titles are suggested and anything can be typed.
  const options = await page.locator('datalist option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  for (const t of ['Mr', 'Chief', 'Alhaji', 'Rev Fr', 'HRH']) expect(options, t).toContain(t);
  // The plain Front Desk has no private tick.
  await expect(form.getByTestId('private-customer')).toHaveCount(0);
  await noSidewaysScroll(page);
});

test('an individual with a title and no email: registered, no portal account, no email made up, greeted by title when there is one', async ({ page, request }) => {
  const name = `Chiedu Okafor${TAG}`;
  await as(page, 'receptionist');
  const form = await readyForm(page);
  await fillCustomer(form, { title: 'Chief', name, phone: '0800 000 0732' });
  await register(form);
  await page.waitForURL(/\/crm\/customers\/[^/?]+\?status=registered_no_portal/);
  await expect(page.getByRole('heading', { name: `Chief ${name}` })).toBeVisible();
  const c = await db().customer.findFirstOrThrow({ where: { fullName: name }, select: { id: true, title: true, email: true, isPrivate: true, accounts: { select: { id: true } } } });
  expect(c.title).toBe('Chief');
  expect(c.isPrivate).toBe(false);
  // Nothing made up: either no email at all or a recognisable "no email" marker, and never a portal account.
  expect(c.email, 'no email is made up').toBeNull();
  expect(c.accounts).toHaveLength(0);

  // With an email: the welcome email is addressed "Dear Chief …,".
  const email = `p2.titled.${TAG.toLowerCase()}@e2e.test`;
  const second = await readyForm(page);
  await fillCustomer(second, { title: 'Chief', name: `Adaeze Nwosu${TAG}`, email, phone: '0800 000 0733', address: '4 Marina Road, Lagos' });
  await register(second);
  await page.waitForURL(/\/crm\/customers\/[^/?]+\?status=registered/);
  const mail = await latestMail(request, email, /Welcome/);
  expect(mail.html, "the greeting uses the title and the surname").toContain(`Dear Chief Nwosu${TAG},`);
});

test('an untitled customer is greeted by the first name', async ({ page, request }) => {
  const email = `p2.plain.${TAG.toLowerCase()}@e2e.test`;
  await as(page, 'receptionist');
  const form = await readyForm(page);
  await fillCustomer(form, { name: `Tolani Adeyemi${TAG}`, email, phone: '0800 000 0734' });
  await register(form);
  await page.waitForURL(/\/crm\/customers\/[^/?]+\?status=registered/);
  const mail = await latestMail(request, email, /Welcome/);
  expect(mail.html).toContain('Hello Tolani');
  expect(mail.html).not.toContain('Dear ');
});

test('a fleet: company name, contact person with a title and a phone; no email needed', async ({ page }) => {
  const company = `Dangote Transport ${TAG}`;
  await as(page, 'receptionist');
  const form = await readyForm(page);
  await fillCustomer(form, { kind: 'fleet', name: company, contactTitle: 'Engr', contactName: 'Bayo Lawal', phone: '0800 000 0735' });
  await register(form);
  await page.waitForURL(/\/crm\/customers\/[^/?]+\?status=registered_no_portal/);
  await expect(page.getByRole('heading', { name: company })).toBeVisible();
  const c = await db().customer.findFirstOrThrow({ where: { fullName: company }, select: { customerType: true, contacts: { select: { title: true, name: true } } } });
  expect(c.customerType).toBe('ORGANIZATION');
  expect(c.contacts).toEqual([{ title: 'Engr', name: 'Bayo Lawal' }]);
});

test('the private tick is only for those who may see private customers; numbers run one after the other', async ({ page }) => {
  // The Administrator ticks it; the first and the second private customers are numbered one after the other.
  await as(page, P2_ADMIN);
  for (let i = 0; i < 2; i++) {
    const form = await readyForm(page);
    await expect(form.getByTestId('private-customer')).toBeVisible();
    const name = i === 0 ? S.privateName : `Adebayo Second ${TAG}`;
    await fillCustomer(form, { name, phone: i === 0 ? S.privatePhone : '0800 000 0736', address: '9 Glover Road, Ikoyi', isPrivate: true });
    await register(form);
    await page.waitForURL(/\/crm\/customers\/[^/?]+\?status=registered_no_portal/);
    S.privateIds.push(new URL(page.url()).pathname.split('/').pop()!);
    // The Administrator sees the real name on the page.
    await expect(page.getByRole('heading', { name })).toBeVisible();
  }
  const rows = await db().customer.findMany({ where: { id: { in: S.privateIds } }, select: { id: true, isPrivate: true, privateNumber: true, email: true } });
  expect(rows.every((r) => r.isPrivate)).toBe(true);
  S.privateNumbers = S.privateIds.map((id) => rows.find((r) => r.id === id)!.privateNumber!);
  expect(S.privateNumbers[1]).toBe(S.privateNumbers[0]! + 1);
  // The MD sees the tick too.
  await as(page, P2_MD);
  const form = await readyForm(page);
  await expect(form.getByTestId('private-customer')).toBeVisible();
});

test('quick check-in with no plate: the customer, the vehicle with a workshop number and the Job Card in one go', async ({ page }) => {
  await as(page, P2_ADMIN);
  await page.goto('/workshop/walk-in');
  const form = await readyWalkIn(page);
  // The private customer, a vehicle with no plate.
  await fillCustomer(form, { name: `Private Walkin ${TAG}`, phone: '0800 000 0737', isPrivate: true });
  await form.locator('input[name="make"]').fill('Toyota');
  await form.locator('input[name="model"]').fill('Hilux');
  await form.getByTestId('no-plate').check();
  await form.locator('input[name="complaints"]').first().fill('Engine will not start');
  await form.getByRole('button', { name: 'Check in and open the Job Card' }).click();
  await page.waitForURL(/\/workshop\/job-cards\/[^/?]+\?status=job_card_created/);
  S.privateJobId = new URL(page.url()).pathname.split('/').pop()!;
  const job = await db().jobCard.findUniqueOrThrow({ where: { id: S.privateJobId }, select: { customer: { select: { id: true, isPrivate: true, privateNumber: true } }, vehicle: { select: { id: true, plateNumber: true, workshopNumber: true, isPrivate: true } } } });
  expect(job.customer.isPrivate).toBe(true);
  expect(job.vehicle.plateNumber).toBeNull();
  expect(job.vehicle.workshopNumber, 'a private customer’s vehicle always has a workshop number').toMatch(/^DPX-V-\d{4}$/);
  expect(job.vehicle.isPrivate).toBe(true);
  S.privateVehicleId = job.vehicle.id;
  await expect(page.getByText(job.vehicle.workshopNumber!).first()).toBeVisible();

  // Not private: a second one gets the next number; the plate can be added later and the number stays.
  await page.goto('/workshop/walk-in');
  const second = await readyWalkIn(page);
  await fillCustomer(second, { name: `Ordinary Walkin ${TAG}`, phone: '0800 000 0738' });
  await second.locator('input[name="make"]').fill('Honda');
  await second.locator('input[name="model"]').fill('Accord');
  await second.getByTestId('no-plate').check();
  await second.locator('input[name="complaints"]').first().fill('Brakes squeal');
  await second.getByRole('button', { name: 'Check in and open the Job Card' }).click();
  await page.waitForURL(/\/workshop\/job-cards\/[^/?]+\?status=job_card_created/);
  S.walkInJobId = new URL(page.url()).pathname.split('/').pop()!;
  const ordinary = await db().jobCard.findUniqueOrThrow({ where: { id: S.walkInJobId }, select: { vehicle: { select: { workshopNumber: true, isPrivate: true } } } });
  S.walkInNumber = ordinary.vehicle.workshopNumber!;
  expect(S.walkInNumber).toMatch(/^DPX-V-\d{4}$/);
  expect(Number(S.walkInNumber.slice(-4))).toBe(Number(job.vehicle.workshopNumber!.slice(-4)) + 1);
  expect(ordinary.vehicle.isPrivate).toBe(false);
  await noSidewaysScroll(page);
});

test('quick check-in: if the Job Card step fails, the customer and the vehicle stay saved and the message says so', async ({ page }) => {
  await as(page, P2_ADMIN);
  const form = await readyWalkIn(page);
  const name = `Halfway Walkin ${TAG}`;
  await fillCustomer(form, { name, phone: '0800 000 0739' });
  await form.locator('input[name="make"]').fill('Kia');
  await form.locator('input[name="model"]').fill('Rio');
  await form.getByTestId('no-plate').check();
  // No complaint: the browser's own check is bypassed so that the server refuses the Job Card.
  await form.evaluate((f) => { (f as HTMLFormElement).noValidate = true; });
  await form.getByRole('button', { name: 'Check in and open the Job Card' }).click();
  await expect(page.getByTestId('walk-in-error')).toContainText('customer and the vehicle are saved');
  await expect(page.getByTestId('walk-in-customer-saved')).toBeVisible();
  await expect(page.getByTestId('walk-in-vehicle-saved')).toBeVisible();
  const customers = await db().customer.count({ where: { fullName: name } });
  expect(customers).toBe(1);
  // Pressing the button again with a complaint carries on and makes no second customer or vehicle.
  await form.locator('input[name="complaints"]').first().fill('Rattling noise');
  await form.getByRole('button', { name: 'Check in and open the Job Card' }).click();
  await page.waitForURL(/\/workshop\/job-cards\/[^/?]+\?status=job_card_created/);
  expect(await db().customer.count({ where: { fullName: name } })).toBe(1);
  const c = await db().customer.findFirstOrThrow({ where: { fullName: name }, select: { vehicles: { select: { id: true } } } });
  expect(c.vehicles).toHaveLength(1);
});

test('the quick check-in is refused to a technician and is not offered to them', async ({ page }) => {
  await as(page, 'technician');
  await page.goto('/dashboard');
  await expect(page.locator('a[href="/workshop/walk-in"]')).toHaveCount(0);
  await page.goto('/workshop/walk-in');
  // (a page still streaming in can briefly hold a hidden second copy)
  await expect(page.getByText(/You don.t have access to this page/).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByTestId('walk-in-form')).toHaveCount(0);
});

test('the quick check-in is on the Administrator’s dashboard and Workshop page', async ({ page }) => {
  await as(page, P2_ADMIN);
  await page.goto('/dashboard');
  await expect(page.locator('a[href="/workshop/walk-in"]').first()).toBeVisible();
  await page.goto('/workshop');
  await expect(page.locator('a[href="/workshop/walk-in"]').first()).toBeVisible();
});

test('a private customer leaks nowhere for people who may not see them: pages, lists, print page, search', async ({ page }) => {
  const label = `Private client P-${String(S.privateNumbers[0]).padStart(4, '0')}`;
  const privateVehicle = await db().customerVehicle.findUniqueOrThrow({ where: { id: S.privateVehicleId }, select: { workshopNumber: true, customer: { select: { fullName: true, phone: true, privateNumber: true } } } });
  const secret = [privateVehicle.customer.fullName, privateVehicle.customer.phone!.replace(/\s+/g, '')];
  const realName = privateVehicle.customer.fullName;
  expect(label).toContain('Private client P-');

  for (const role of ['receptionist', 'technician', 'finance-officer', 'workshop-manager']) {
    await as(page, role);
    for (const url of [`/workshop/job-cards/${S.privateJobId}`, `/print/job-cards/${S.privateJobId}`, '/workshop/job-cards', '/workshop/vehicles', '/crm', '/dashboard']) {
      const res = await page.goto(url);
      expect(res?.status() ?? 200, `${role} ${url}`).toBeLessThan(500);
      const text = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
      expect(text, `${role} must not see the real name on ${url}`).not.toContain(realName);
      for (const piece of secret) expect(text.replace(/\s+/g, ''), `${role} must not see ${piece} on ${url}`).not.toContain(piece.replace(/\s+/g, ''));
    }
  }

  // The plain Front Desk may open the job: it reads "Private client P-…" and the workshop number instead of the plate.
  await as(page, 'receptionist');
  await page.goto(`/workshop/job-cards/${S.privateJobId}`);
  await expect(page.getByText(/Private client P-\d{4}/).first()).toBeVisible();
  await expect(page.getByText(privateVehicle.workshopNumber!).first()).toBeVisible();
  await expectHealthy(page);
  // Pasting the customer's page: no real name there either.
  const crm = await page.goto(`/crm/customers/${S.privateIds[0]}`);
  expect(crm?.status() ?? 200).toBeLessThan(500);
  const crmText = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  expect(crmText).not.toContain(S.privateName);
  expect(crmText.replace(/\s+/g, '')).not.toContain(S.privatePhone.replace(/\s+/g, ''));
});

test.describe('search (desktop header)', () => {
  test.use({ viewport: { width: 1366, height: 860 }, isMobile: false, hasTouch: false });

  async function search(page: Page, q: string) {
    await page.goto('/dashboard');
    const box = page.getByRole('combobox', { name: 'Search everything' });
    await box.fill(q);
    const panel = box.locator('xpath=ancestor::div[2]');
    const answered = panel.getByRole('listbox', { name: 'Search results' }).or(panel.getByText(/^Nothing found for/)).or(panel.getByText(/Search isn’t available/));
    await expect(answered.first()).toBeVisible();
    await expect(panel.getByRole('status', { name: 'Searching' })).toHaveCount(0);
    return panel;
  }

  const found = (panel: ReturnType<Page['locator']>, text: string) => expect(panel.getByRole('listbox', { name: 'Search results' })).toContainText(text);
  const nothing = (panel: ReturnType<Page['locator']>) => expect(panel).toContainText('Nothing found');

  test('the Front Desk finds a customer by name and a vehicle by its workshop number; private ones only the MD', async ({ page }) => {
    const privateNumber = (await db().customerVehicle.findUniqueOrThrow({ where: { id: S.privateVehicleId }, select: { workshopNumber: true } })).workshopNumber!;
    await as(page, 'receptionist');
    let panel = await search(page, S.walkInNumber);
    await found(panel, S.walkInNumber);
    panel = await search(page, `Ordinary Walkin ${TAG}`);
    await found(panel, `Ordinary Walkin ${TAG}`);
    panel = await search(page, S.privateName);
    await nothing(panel);
    panel = await search(page, privateNumber);
    await nothing(panel); // a private customer's vehicle is not found by the Front Desk

    // The Administrator may see a private customer once opened, but may not find them by searching.
    await as(page, P2_ADMIN);
    panel = await search(page, S.privateName);
    await nothing(panel);

    // The MD finds them.
    await as(page, P2_MD);
    panel = await search(page, S.privateName);
    await found(panel, S.privateName);
    panel = await search(page, privateNumber);
    await found(panel, privateNumber);
  });
});

test('a vehicle with no plate can have its plate added later; the workshop number stays', async ({ page }) => {
  await as(page, P2_ADMIN);
  const v = await db().customerVehicle.findFirstOrThrow({ where: { workshopNumber: S.walkInNumber }, select: { id: true } });
  await page.goto(`/workshop/vehicles/${v.id}/edit?edit=true`);
  const plate = `PTA${TAG.slice(-4)}`.slice(0, 7);
  const first = page.getByRole('group', { name: /Plate number/ }).locator('input[type="text"]').first();
  await first.click();
  await page.keyboard.type(plate);
  await page.getByRole('button', { name: /Save/ }).first().click();
  await page.waitForURL((u) => !/edit=true/.test(u.search), { timeout: 30_000 }).catch(() => undefined);
  const after = await db().customerVehicle.findUniqueOrThrow({ where: { id: v.id }, select: { plateNumber: true, workshopNumber: true } });
  expect(after.workshopNumber).toBe(S.walkInNumber);
  expect(after.plateNumber, 'the plate was added').toBeTruthy();
});

test('a customer who is not found and a title typed by hand', async ({ page }) => {
  // Any text is a title; stored tidied, shown before the name.
  const name = `Ngozi Eze${TAG}`;
  await as(page, 'receptionist');
  const form = await readyForm(page);
  await fillCustomer(form, { title: 'Rev   Fr.', name, phone: '0800 000 0740' });
  await register(form);
  await page.waitForURL(/\/crm\/customers\/[^/?]+\?status=registered/);
  await expect(page.getByRole('heading', { name: `Rev Fr ${name}` })).toBeVisible();
  expect(who('receptionist').email).toBeTruthy();
});

/* ------------------------------------------------------------------------------------------------
 * Fixes after the independent test: returning customers at the walk-in screen, a taken plate, the
 * pickers and search for private customers, phone and plate typed another way, the portal for
 * a private customer, the workshop number in the Client Portal and on /v/, bulk documents.
 * ---------------------------------------------------------------------------------------------- */

const digits7 = String(Date.now()).slice(-7);
const R = {
  name: `Repeat Walkin ${TAG}`,
  spaced: `0805 ${digits7.slice(0, 3)} ${digits7.slice(3)}`,
  plain: `0805${digits7}`,
  intl: `+234 805 ${digits7.slice(0, 3)} ${digits7.slice(3)}`,
  plate: `RPT${digits7.slice(-3)}${TAG.replace(/[^A-Z]/g, 'X').slice(0, 2).padEnd(2, 'X')}`.slice(0, 8),
  customerId: '',
  vehicleId: '',
};

async function typePlate(form: ReturnType<Page['locator']>, page: Page, plate: string) {
  const first = form.getByRole('group', { name: /Plate number/ }).locator('input[type="text"]').first();
  await first.click();
  await page.keyboard.type(plate);
}
async function fillVehicle(form: ReturnType<Page['locator']>, make: string, model: string) {
  await form.locator('input[name="make"]').fill(make);
  await form.locator('input[name="model"]').fill(model);
}
/** A vehicle has one open Job Card at a time: the earlier visit is over. */
const endVisits = (vehicleId: string) => db().jobCard.updateMany({ where: { vehicleId }, data: { status: 'CANCELLED' } });
const checkIn = (form: ReturnType<Page['locator']>) => form.getByRole('button', { name: 'Check in and open the Job Card' });

test('walk-in: a first visit with a plated vehicle makes the customer, the vehicle and the Job Card', async ({ page }) => {
  await as(page, P2_ADMIN);
  const form = await readyWalkIn(page);
  await fillCustomer(form, { name: R.name, phone: R.spaced });
  await fillVehicle(form, 'Toyota', 'Corolla');
  await typePlate(form, page, R.plate);
  await form.locator('input[name="complaints"]').first().fill('Air conditioner warm');
  await checkIn(form).click();
  await page.waitForURL(/\/workshop\/job-cards\/[^/?]+\?status=job_card_created/);
  const c = await db().customer.findFirstOrThrow({ where: { fullName: R.name }, select: { id: true, vehicles: { select: { id: true, plateNumber: true, workshopNumber: true } } } });
  expect(c.vehicles).toHaveLength(1);
  expect(c.vehicles[0]!.plateNumber).toBeTruthy();
  expect(c.vehicles[0]!.workshopNumber, 'a plated vehicle has no workshop number').toBeNull();
  R.customerId = c.id;
  R.vehicleId = c.vehicles[0]!.id;
});

test('walk-in: the same person coming back is found by phone (any way it is written) and their vehicle is used: nothing new is made', async ({ page }) => {
  await as(page, P2_ADMIN);
  await endVisits(R.vehicleId);
  const form = await readyWalkIn(page);
  await form.getByTestId('walk-in-lookup-phone').fill(R.intl);
  const results = form.getByTestId('walk-in-lookup-results');
  await expect(results).toContainText(R.name);
  await expect(results).toContainText('Toyota Corolla');
  await results.getByTestId('walk-in-use-customer').first().click();
  await expect(form.getByTestId('walk-in-chosen')).toContainText(R.name);
  // Their one vehicle is already chosen; the form asks for the complaint only.
  await expect(form.getByTestId('walk-in-pick-vehicle')).toBeChecked();
  await expect(form.locator('input[name="make"]')).toHaveCount(0);
  await form.locator('input[name="complaints"]').first().fill('Squeaking belt');
  await checkIn(form).click();
  await page.waitForURL(/\/workshop\/job-cards\/[^/?]+\?status=job_card_created/);
  expect(await db().customer.count({ where: { fullName: R.name } }), 'no second customer').toBe(1);
  expect(await db().customerVehicle.count({ where: { customerId: R.customerId } }), 'no second vehicle').toBe(1);
  expect(await db().jobCard.count({ where: { customerId: R.customerId, vehicleId: R.vehicleId } })).toBe(2);
  // Typed another way round it is the same person; a number nobody has says so.
  const again = await readyWalkIn(page);
  await again.getByTestId('walk-in-lookup-phone').fill(R.plain);
  await expect(again.getByTestId('walk-in-lookup-results')).toContainText(R.name);
  await again.getByTestId('walk-in-lookup-phone').fill('0899 000 0000');
  await expect(again.getByTestId('walk-in-lookup-none')).toBeVisible();
});

test('walk-in: a plate that belongs to someone else is refused plainly, and nothing is saved', async ({ page }) => {
  const name = `Plate Thief ${TAG}`;
  await as(page, P2_ADMIN);
  const form = await readyWalkIn(page);
  await fillCustomer(form, { name, phone: '0800 000 0750' });
  await fillVehicle(form, 'Honda', 'Civic');
  await typePlate(form, page, R.plate);
  await form.locator('input[name="complaints"]').first().fill('Rough idle');
  await checkIn(form).click();
  await expect(page.getByTestId('walk-in-error')).toContainText('already registered');
  await expect(page.getByTestId('walk-in-error')).toContainText('Nothing has been saved');
  expect(await db().customer.count({ where: { fullName: name } }), 'no customer was made').toBe(0);
  // The same plate in another spacing and case is the same plate.
  await db().customerVehicle.update({ where: { id: R.vehicleId }, data: { plateNumber: R.plate.toLowerCase().replace(/^(...)(...)(.*)$/, '$1-$2-$3') } });
  await checkIn(form).click();
  await expect(page.getByTestId('walk-in-error')).toContainText('already registered');
  expect(await db().customer.count({ where: { fullName: name } })).toBe(0);
  await db().customerVehicle.update({ where: { id: R.vehicleId }, data: { plateNumber: R.plate } });
});

test('walk-in: a plate typed with spaces ("rpt 123 ab") fills the boxes without them and is refused as taken', async ({ page }) => {
  const name = `Spaced Plate ${TAG}`;
  await as(page, P2_ADMIN);
  const form = await readyWalkIn(page);
  await fillCustomer(form, { name, phone: '0800 000 0753' });
  await fillVehicle(form, 'Honda', 'Fit');
  const typed = `${R.plate.slice(0, 3)} ${R.plate.slice(3, 6)} ${R.plate.slice(6)}`.toLowerCase();
  const boxes = form.getByRole('group', { name: /Plate number/ }).locator('input[type="text"]');
  await boxes.first().click();
  await page.keyboard.type(typed);
  await page.keyboard.type('-');
  await expect(async () => {
    const values = await boxes.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    expect(values.join('')).toBe(R.plate);
  }).toPass({ timeout: 10_000 });
  await form.locator('input[name="complaints"]').first().fill('Rough idle');
  await checkIn(form).click();
  await expect(page.getByTestId('walk-in-error')).toContainText('already registered');
  expect(await db().customer.count({ where: { fullName: name } }), 'nothing was saved').toBe(0);
});

test('walk-in: a returning customer with a plated vehicle can check it in again by typing the plate: the vehicle is reused', async ({ page }) => {
  await as(page, P2_ADMIN);
  await endVisits(R.vehicleId);
  const form = await readyWalkIn(page);
  await form.getByTestId('walk-in-lookup-phone').fill(R.spaced);
  await form.getByTestId('walk-in-use-customer').first().click();
  await form.getByTestId('walk-in-new-vehicle').check();
  await fillVehicle(form, 'Toyota', 'Corolla');
  await typePlate(form, page, R.plate);
  await form.locator('input[name="complaints"]').first().fill('Wheel alignment');
  await checkIn(form).click();
  await page.waitForURL(/\/workshop\/job-cards\/[^/?]+\?status=job_card_created/);
  expect(await db().customerVehicle.count({ where: { customerId: R.customerId } }), 'the plate reused the vehicle').toBe(1);
  expect(await db().jobCard.count({ where: { customerId: R.customerId, vehicleId: R.vehicleId } })).toBe(3);
});

test('walk-in: a double tap on the button makes one customer and one Job Card', async ({ page }) => {
  const name = `Double Tap ${TAG}`;
  await as(page, P2_ADMIN);
  const form = await readyWalkIn(page);
  await fillCustomer(form, { name, phone: '0800 000 0751' });
  await fillVehicle(form, 'Kia', 'Rio');
  await form.getByTestId('no-plate').check();
  await form.locator('input[name="complaints"]').first().fill('Noise from the front');
  const button = checkIn(form);
  await expect(button).toBeEnabled();
  await button.evaluate((b) => { (b as HTMLButtonElement).click(); (b as HTMLButtonElement).click(); });
  await page.waitForURL(/\/workshop\/job-cards\/[^/?]+\?status=job_card_created/, { timeout: 60_000 });
  await page.waitForTimeout(1500);
  const c = await db().customer.findMany({ where: { fullName: name }, select: { id: true, vehicles: { select: { id: true } }, jobCards: { select: { id: true } } } });
  expect(c).toHaveLength(1);
  expect(c[0]!.vehicles).toHaveLength(1);
  expect(c[0]!.jobCards, 'one Job Card').toHaveLength(1);
});

test('a technician and a supervisor have no walk-in link anywhere; a pasted address is refused', async ({ page }) => {
  for (const role of ['technician', 'workshop-supervisor']) {
    await as(page, role);
    for (const url of ['/dashboard', '/workshop', '/workshop/job-cards']) {
      await page.goto(url);
      await expect(page.locator('a[href="/workshop/walk-in"]'), `${role} on ${url}`).toHaveCount(0);
    }
    await page.goto('/workshop/walk-in');
    // While the refused page moves to /access-denied, a hidden copy of the message can sit in the page for a moment
    // (never shown): read the visible one.
    await expect(page.getByText(/You don.t have access to this page/).filter({ visible: true }).first()).toBeVisible();
    await expect(page.getByTestId('walk-in-form')).toHaveCount(0);
  }
});

test('a customer with no email: "No email: no portal account" and no set-password button', async ({ page }) => {
  const c = await db().customer.findFirstOrThrow({ where: { fullName: { contains: 'Chiedu Okafor' + TAG } }, select: { id: true } });
  await as(page, 'receptionist');
  await page.goto(`/crm/customers/${c.id}`);
  await expect(page.getByTestId('portal-access')).toHaveText('No email: no portal account');
  await expect(page.getByRole('button', { name: 'Send set-password link' })).toHaveCount(0);
  await expect(page.getByText('Switch portal access')).toHaveCount(0);
});

test('marking a customer private does not touch their Client Portal; a private customer registered with an email gets a portal account', async ({ page, request }) => {
  const email = `p2.vip.${TAG.toLowerCase()}@e2e.test`;
  await as(page, P2_ADMIN);
  const form = await readyForm(page);
  await fillCustomer(form, { name: `Vip Portal ${TAG}`, phone: '0800 000 0752', email, address: '2 Bourdillon Road, Ikoyi', isPrivate: true });
  await register(form);
  await page.waitForURL(/\/crm\/customers\/[^/?]+\?status=registered/);
  const c = await db().customer.findFirstOrThrow({ where: { email }, select: { id: true, isPrivate: true, isActive: true, accounts: { select: { id: true } } } });
  expect(c.isPrivate).toBe(true);
  expect(c.isActive, 'private does not switch the portal off').toBe(true);
  expect(c.accounts.length, 'a private customer gets their portal account').toBeGreaterThan(0);
  const mail = await latestMail(request, email, /Welcome/);
  expect(mail.html).not.toContain('Private client');
  // An ordinary customer marked private afterwards keeps their access too.
  const plain = await db().customer.findFirstOrThrow({ where: { fullName: { contains: 'Tolani Adeyemi' + TAG } }, select: { id: true, isActive: true } });
  expect(plain.isActive).toBe(true);
  await page.goto(`/crm/customers/${plain.id}`);
  await page.getByTestId('private-panel').getByRole('button', { name: 'Make private' }).click();
  await expect(page.getByTestId('private-panel').getByRole('button', { name: 'Make ordinary again' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('They keep their Client Portal access')).toBeVisible();
  await expect(page.getByText('no Client Portal account and get no broadcasts')).toHaveCount(0);
  const after = await db().customer.findUniqueOrThrow({ where: { id: plain.id }, select: { isActive: true, isPrivate: true } });
  expect(after.isPrivate).toBe(true);
  expect(after.isActive, 'marking private leaves the Client Portal on').toBe(true);
  await page.getByTestId('private-panel').getByRole('button', { name: 'Make ordinary again' }).click();
  await expect(page.getByTestId('private-panel').getByRole('button', { name: 'Make private' })).toBeVisible({ timeout: 30_000 });
});

test('the Administrator does not find a private customer in the owner field of the vehicle form', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 860 });
  await as(page, P2_ADMIN);
  await page.goto('/workshop/vehicles');
  const box = page.locator('#register-vehicle').getByPlaceholder('Search by name, email, or phone…');
  await box.click();
  await box.fill('Okonkwo Vip');
  await expect(page.getByText(/No customer matches/).first()).toBeVisible();
  await expect(page.locator('button[role="option"]').filter({ hasText: S.privateName })).toHaveCount(0);
  await box.fill('');
  await page.waitForTimeout(800);
  await expect(page.locator('button[role="option"]').filter({ hasText: S.privateName })).toHaveCount(0);
  await expect(page.locator('button[role="option"]').filter({ hasText: S.privatePhone })).toHaveCount(0);
});

test('the MD finds a private customer by P-number in the owner field of the vehicle form; the Administrator does not', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 860 });
  const number = `P-${String(S.privateNumbers[0]).padStart(4, '0')}`;
  for (const [person, finds] of [[P2_MD, true], [P2_ADMIN, false]] as const) {
    await as(page, person);
    await page.goto('/workshop/vehicles');
    const box = page.locator('#register-vehicle').getByPlaceholder('Search by name, email, or phone…');
    await box.click();
    await box.fill(number);
    if (finds) await expect(page.locator('button[role="option"]').filter({ hasText: S.privateName })).toHaveCount(1);
    else {
      await expect(page.getByText(/No customer matches/).first()).toBeVisible();
      await expect(page.locator('button[role="option"]').filter({ hasText: S.privateName })).toHaveCount(0);
    }
  }
});

test('a vehicle with no plate shows its workshop number in the Client Portal and on /v/<vin>', async ({ page, request }) => {
  const portalCustomer = await db().customer.findUniqueOrThrow({ where: { email: PORTAL_CUSTOMER.email }, select: { id: true } });
  const number = `DPX-V-9${digits7.slice(-3)}`;
  const vin = `P2V${digits7}${TAG.replace(/[^A-Z0-9]/g, 'X')}`.padEnd(17, 'X').slice(0, 17);
  const v = await db().customerVehicle.create({ data: { customerId: portalCustomer.id, make: 'Nissan', model: 'Navara', vehicleType: 'PASSENGER', workshopNumber: number, chassisNumber: vin } });
  if (await websiteUp(request)) {
    await customerSignedIn(page, PORTAL_CUSTOMER);
    await page.goto(portal(`/dashboard/vehicles/${v.id}`));
    await expect(page.getByText(number).first()).toBeVisible();
    expect(await page.locator('body').innerText()).not.toMatch(/Private client/);
  }
  await as(page, P2_ADMIN);
  await page.goto(`/v/${encodeURIComponent(vin)}`);
  await expectHealthy(page);
  await expect(page.getByText(number).first()).toBeVisible();
});

test('a private customer’s estimate is left out of the bulk documents for people who may not find them', async ({ page }) => {
  const creator = await db().user.findUniqueOrThrow({ where: { email: who('finance-officer').email }, select: { id: true, branchId: true } });
  const branch = { id: creator.branchId! };
  const jobNumber = `JC-E2E-P2-${TAG}`;
  const privateCustomer = await db().customer.findFirstOrThrow({ where: { id: S.privateIds[0] }, select: { id: true } });
  const vehicle = await db().customerVehicle.create({ data: { customerId: privateCustomer.id, make: 'Lexus', model: 'LX570', vehicleType: 'PASSENGER', workshopNumber: `DPX-V-8${digits7.slice(-3)}`, isPrivate: true } });
  const job = await db().jobCard.create({ data: { jobNumber, branchId: branch.id, customerId: privateCustomer.id, vehicleId: vehicle.id, createdById: creator.id }, select: { id: true } });
  await db().estimate.create({ data: { jobCardId: job.id, status: 'MANAGER_APPROVED', createdById: creator.id, customerNotifiedAt: new Date(), customerNotifiedById: creator.id, lineItems: { create: [{ type: 'LABOUR', description: 'Diagnosis', quantity: 1, amount: 4000, enteredById: creator.id }] } } });
  // A control: an ordinary customer's estimate on the same day, which finance does get.
  const controlNumber = `JC-E2E-P2C-${TAG}`;
  const controlJob = await db().jobCard.create({ data: { jobNumber: controlNumber, branchId: branch.id, customerId: R.customerId, vehicleId: R.vehicleId, createdById: creator.id, status: 'CANCELLED' }, select: { id: true } });
  await db().estimate.create({ data: { jobCardId: controlJob.id, status: 'MANAGER_APPROVED', createdById: creator.id, customerNotifiedAt: new Date(), customerNotifiedById: creator.id, lineItems: { create: [{ type: 'LABOUR', description: 'Alignment', quantity: 1, amount: 3000, enteredById: creator.id }] } } });
  const today = new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);
  const url = (part: number) => `/data-exchange/documents/download?kind=JOB_ESTIMATE&branch=${branch.id}&from=${today}&to=${today}&part=${part}`;
  const listed = async (role: string | typeof P2_MD) => {
    await as(page, role);
    let all = '';
    for (let part = 1; part <= 60; part++) {
      const res = await page.request.get(url(part), { timeout: 60_000, maxRetries: 3 });
      expect(res.status(), `part ${part} of the bulk download`).toBeLessThan(500);
      if (res.status() !== 200) break;
      const { unzipSync, strFromU8 } = await import('fflate');
      const files = unzipSync(new Uint8Array(await res.body()));
      all += strFromU8(files['index.csv']!);
    }
    return all;
  };
  const forFinance = await listed('finance-officer');
  const forMd = await listed(P2_MD);
  expect(forMd, 'the MD may find them').toContain(jobNumber);
  expect(forFinance, 'finance does get an ordinary customer’s estimate of the day').toContain(controlNumber);
  expect(forFinance, 'a private customer’s estimate is not in the bulk download of someone who may not find them').not.toContain(jobNumber);
});

/** The text of a PDF (poppler's pdftotext, on the machine and on the CI runners). */
function pdfText(bytes: Buffer): string {
  return execFileSync('pdftotext', ['-layout', '-', '-'], { input: bytes, maxBuffer: 20 * 1024 * 1024 }).toString('utf8');
}
const N1 = { jobId: '', invoiceId: '', paymentId: '', email: `n1.vip.${TAG.toLowerCase()}@e2e.test`, plate: `N1P${digits7.slice(-4)}ZZ`, workshopNumber: `DPX-V-7${digits7.slice(-3)}`, address: `77 Kingsway Road ${TAG}` };

test('set up: a private customer with an approved estimate, an invoice and a receipt', async () => {
  const finance = await db().user.findUniqueOrThrow({ where: { email: who('finance-officer').email }, select: { id: true, branchId: true } });
  const branch = await db().branch.findUniqueOrThrow({ where: { id: finance.branchId! }, select: { id: true, businessUnit: { select: { organisationId: true } } } });
  const customerId = S.privateIds[0]!;
  await db().customer.update({ where: { id: customerId }, data: { email: N1.email, address: N1.address } });
  const vehicle = await db().customerVehicle.create({ data: { customerId, make: 'Range Rover', model: 'Vogue', vehicleType: 'PASSENGER', plateNumber: N1.plate, workshopNumber: N1.workshopNumber, isPrivate: true } });
  const job = await db().jobCard.create({ data: { jobNumber: `JC-E2E-N1-${TAG}`, branchId: branch.id, customerId, vehicleId: vehicle.id, createdById: finance.id, status: 'CHECKED_OUT', checkedOutAt: new Date() }, select: { id: true } });
  await db().estimate.create({ data: { jobCardId: job.id, status: 'MANAGER_APPROVED', createdById: finance.id, customerNotifiedAt: new Date(), customerNotifiedById: finance.id, lineItems: { create: [{ type: 'LABOUR', description: 'Diagnosis', quantity: 1, amount: 4000, enteredById: finance.id }] } } });
  const invoice = await db().invoice.create({ data: { invoiceNumber: `INV-E2E-N1-${TAG}`, organisationId: branch.businessUnit.organisationId, branchId: branch.id, jobCardId: job.id, customerId, subtotal: 4000, lineDiscounts: 0, discountAmount: 0, vatRate: 0, vatAmount: 0, total: 4000, amountPaidAtIssue: 0, issuedById: finance.id, lines: [{ description: 'Diagnosis', type: 'LABOUR', quantity: 1, unitOfMeasure: null, unitPrice: 4000, lineDiscount: 0, amount: 4000 }] }, select: { id: true } });
  const payment = await db().payment.create({ data: { jobCardId: job.id, amount: 4000, method: 'BANK_TRANSFER', recordedById: finance.id, receiptNumber: `RCT-E2E-N1-${TAG}` }, select: { id: true } });
  Object.assign(N1, { jobId: job.id, invoiceId: invoice.id, paymentId: payment.id });
});

test('the PDF of a private customer’s invoice, estimate and receipt: colleagues who may not see them get "Private client P-…"; the MD gets the real details', async ({ page }) => {
  const docs: [string, string][] = [['INVOICE', N1.invoiceId], ['ESTIMATE', N1.jobId], ['RECEIPT', N1.paymentId]];
  const fetchPdf = async (kind: string, id: string) => {
    const res = await page.request.get(`/api/documents/pdf?kind=${kind}&id=${id}`, { timeout: 60_000, maxRetries: 3 });
    return { status: res.status(), body: res.status() === 200 ? await res.body() : Buffer.alloc(0) };
  };
  const phoneDigits = S.privatePhone.replace(/\D/g, '');
  const real = [S.privateName, S.privateName.split(' ')[0]!, N1.email, N1.plate, N1.address];
  for (const role of ['receptionist', 'finance-officer', 'workshop-manager', 'customer-care']) {
    await as(page, role);
    let opened = 0;
    for (const [kind, id] of docs) {
      const { status, body } = await fetchPdf(kind, id);
      if (status !== 200) { expect([401, 403, 404], `${role} ${kind}`).toContain(status); continue; }
      opened += 1;
      const text = pdfText(body);
      const flat = text.replace(/\s+/g, ' ');
      for (const secret of real) expect(flat, `${role}: ${kind} must not carry ${secret}`).not.toContain(secret);
      expect(text.replace(/\D/g, ''), `${role}: ${kind} must not carry the phone`).not.toContain(phoneDigits);
      expect(flat, `${role}: ${kind} says "Private client P-"`).toContain('Private client P-');
      expect(flat, `${role}: ${kind} names the vehicle by the workshop number`).toContain(N1.workshopNumber);
    }
    if (role === 'receptionist' || role === 'finance-officer') expect(opened, `${role} can open the three PDFs`).toBe(3);
  }
  // The MD and the Administrator may see private customers: the real name.
  for (const person of [P2_MD, P2_ADMIN]) {
    await as(page, person);
    for (const [kind, id] of docs) {
      const { status, body } = await fetchPdf(kind, id);
      expect(status, `${person.email} ${kind}`).toBe(200);
      expect(pdfText(body).replace(/\s+/g, ' '), `${person.email} ${kind}`).toContain(S.privateName);
    }
  }
});

test('N3: the "Send on WhatsApp" action is refused for a private customer’s invoice and receipt to anyone who may not see them, with no link made; the MD and the Administrator get the message', async ({ page }) => {
  test.setTimeout(240_000);
  // Nothing is ever sent to WhatsApp from here: the action only drafts a wa.me address, and the address is never opened.
  await page.route(/https:\/\/(wa\.me|api\.whatsapp\.com|web\.whatsapp\.com)\//, (route) => route.abort());
  // A mobile number WhatsApp can take (the test numbers 0800… cannot); put back at the end.
  const mobile = `0803${digits7.slice(-7)}`;
  await db().customer.update({ where: { id: S.privateIds[0]! }, data: { phone: mobile } });
  try {
  // The action's address belongs to this build: take it from the MD's own button press, then post the same action as each person.
  await as(page, P2_MD);
  await page.goto(`/workshop/job-cards/${N1.jobId}`);
  // A tap that lands before the page is live sends nothing: tap again until the action goes out.
  let sample: Request | undefined;
  await expect(async () => {
    const press = page.waitForRequest((r) => r.method() === 'POST' && Boolean(r.headers()['next-action']) && (r.postData() ?? '').includes(N1.invoiceId), { timeout: 10_000 });
    await page.getByTestId('invoice-whatsapp').click();
    sample = await press;
  }).toPass({ timeout: 60_000 });
  if (!sample) throw new Error('the WhatsApp action never went out');
  const actionId = sample.headers()['next-action']!;
  const phoneDigits = mobile.slice(1);
  const links = () => db().documentLink.count({ where: { recordId: { in: [N1.invoiceId, N1.paymentId] } } });
  const post = async (kind: 'INVOICE' | 'RECEIPT', id: string) => {
    const res = await page.request.post(`/workshop/job-cards/${N1.jobId}`, {
      headers: { 'next-action': actionId, 'content-type': 'text/plain;charset=UTF-8', accept: 'text/x-component' },
      data: JSON.stringify([{ kind, id }]),
      timeout: 60_000,
    });
    return { status: res.status(), text: await res.text() };
  };
  const target: ['INVOICE' | 'RECEIPT', string][] = [['INVOICE', N1.invoiceId], ['RECEIPT', N1.paymentId]];
  // The ones who may not see a private client: refused in plain words, nothing made, nothing leaked.
  for (const role of ['finance-officer', 'workshop-manager']) {
    await as(page, role);
    for (const [kind, id] of target) {
      const before = await links();
      const { text } = await post(kind, id);
      expect(text, `${role} ${kind}: refused`).toContain('"ok":false');
      // The manager is refused a receipt by role (only Finance records payments); everyone else by the private-client rule.
      if (!(role === 'workshop-manager' && kind === 'RECEIPT')) {
        expect(text, `${role} ${kind}: refused as a private client`).toContain('private client');
        expect(text, `${role} ${kind}: says who sends`).toContain('MD or the Administrator');
      }
      expect(text, `${role} ${kind}: no wa.me address`).not.toContain('wa.me');
      expect(text, `${role} ${kind}: no document link`).not.toContain('/d/');
      expect(text.replace(/\D/g, ''), `${role} ${kind}: no phone`).not.toContain(phoneDigits);
      expect(text, `${role} ${kind}: no real name`).not.toContain(S.privateName.split(' ').slice(-1)[0]!);
      expect(await links(), `${role} ${kind}: no link row was made`).toBe(before);
    }
  }
  // The MD gets the drafted message (an address; nothing is sent).
  await as(page, P2_MD);
  for (const [kind, id] of target) {
    const before = await links();
    const { text } = await post(kind, id);
    expect(text, `MD ${kind}`).toContain('"ok":true');
    expect(text, `MD ${kind}`).toContain('wa.me');
    expect(await links(), `MD ${kind}: one link made`).toBe(before + 1);
  }
  // The Administrator is not stopped by the private-client rule (whatever else the role allows for sending invoices is unchanged).
  await as(page, P2_ADMIN);
  for (const [kind, id] of target) {
    const { text } = await post(kind, id);
    expect(text, `Administrator ${kind}: not refused for being private`).not.toContain('This is a private client');
  }
  } finally {
    await db().customer.update({ where: { id: S.privateIds[0]! }, data: { phone: S.privatePhone } });
  }
});

test('the printed Job Card and estimate fit a phone screen (no sideways scrolling); paper is unchanged', async ({ page }) => {
  await as(page, P2_MD);
  // The job made for the private customer's documents has several lines; a seeded job with long item names is added too.
  const mine = await db().jobCard.findUniqueOrThrow({ where: { id: N1.jobId }, select: { branchId: true } });
  const other = await db().jobCard.findFirst({ where: { branchId: mine.branchId, status: 'CHECKED_OUT', checkedOutAt: { not: null }, estimate: { status: 'MANAGER_APPROVED', lineItems: { some: {} } }, NOT: { id: N1.jobId } }, orderBy: { createdAt: 'desc' }, select: { id: true } });
  for (const id of [N1.jobId, other?.id].filter(Boolean) as string[]) {
    for (const path of [`/print/job-cards/${id}`, `/print/job-cards/${id}/estimate`]) {
      await page.goto(path);
      await expect(page.locator('.ejo-print-doc'), path).toBeVisible();
      const wide = await page.evaluate(() => {
        const w = 390;
        const doc = document.documentElement;
        const over = Array.from(document.querySelectorAll('.ejo-print-doc *')).filter((el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.right > w + 1; }).map((el) => el.tagName);
        return { scrollWidth: doc.scrollWidth, over };
      });
      expect(wide.scrollWidth, `${path}: page width`).toBeLessThanOrEqual(390);
      expect(wide.over, `${path}: nothing runs off the right edge`).toEqual([]);
    }
  }
});

test.describe('search: a phone or a plate typed another way; the MD finds a private customer by P-number (desktop)', () => {
  test.use({ viewport: { width: 1366, height: 860 }, isMobile: false, hasTouch: false });

  async function search(page: Page, q: string) {
    await page.goto('/dashboard');
    const box = page.getByRole('combobox', { name: 'Search everything' });
    await box.fill(q);
    const panel = box.locator('xpath=ancestor::div[2]');
    const answered = panel.getByRole('listbox', { name: 'Search results' }).or(panel.getByText(/^Nothing found for/)).or(panel.getByText(/Search isn’t available/));
    await expect(answered.first()).toBeVisible();
    await expect(panel.getByRole('status', { name: 'Searching' })).toHaveCount(0);
    return panel;
  }

  test('"0805…", "+234 805…" and the last digits find the customer; the plate without its spaces finds the vehicle', async ({ page }) => {
    await as(page, 'receptionist');
    for (const q of [R.plain, R.intl.replace(/\s/g, ''), `805${digits7}`, digits7.slice(-6)]) {
      const panel = await search(page, q);
      await expect(panel.getByRole('listbox', { name: 'Search results' }), q).toContainText(R.name);
    }
    // The plate as the database holds it, typed without separators and in lower case.
    await db().customerVehicle.update({ where: { id: R.vehicleId }, data: { plateNumber: `${R.plate.slice(0, 3)} ${R.plate.slice(3, 6)} ${R.plate.slice(6)}`.trim() } });
    for (const q of [R.plate, R.plate.toLowerCase(), `${R.plate.slice(0, 3)}-${R.plate.slice(3, 6)}-${R.plate.slice(6)}`]) {
      const panel = await search(page, q);
      await expect(panel.getByRole('listbox', { name: 'Search results' }), q).toContainText(R.plate.slice(0, 3));
    }
    // A workshop number typed without its hyphens finds the vehicle, like a plate.
    const bare = S.walkInNumber.replace(/-/g, '').toLowerCase();
    const walkInVehicle = await db().customerVehicle.findFirstOrThrow({ where: { workshopNumber: S.walkInNumber }, select: { plateNumber: true } });
    await expect((await search(page, bare)).getByRole('listbox', { name: 'Search results' }), bare).toContainText(walkInVehicle.plateNumber ?? S.walkInNumber);
    // A VIN finds the vehicle for the Front Desk too (the private-customer guard must not break the VIN lookup).
    const vin = `RPV${digits7}${TAG.replace(/[^A-Z0-9]/g, 'X')}`.padEnd(17, 'X').slice(0, 17);
    await db().customerVehicle.update({ where: { id: R.vehicleId }, data: { chassisNumber: vin } });
    const byVin = await search(page, vin);
    await expect(byVin.getByRole('listbox', { name: 'Search results' })).toContainText(`VIN ${vin}`);
    // The Customers list finds them the same way.
    await page.goto(`/crm?q=${encodeURIComponent(R.plain)}`);
    await expect(page.getByText(R.name).first()).toBeVisible();
  });

  test('only the MD finds a private customer by P-0001; the Administrator and the Front Desk find nothing', async ({ page }) => {
    const number = `P-${String(S.privateNumbers[0]).padStart(4, '0')}`;
    await as(page, P2_MD);
    let panel = await search(page, number);
    await expect(panel.getByRole('listbox', { name: 'Search results' })).toContainText(S.privateName);
    for (const who of [P2_ADMIN, 'receptionist']) {
      await as(page, who);
      panel = await search(page, number);
      await expect(panel).toContainText('Nothing found');
    }
  });
});
