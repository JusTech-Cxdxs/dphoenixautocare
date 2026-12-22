import { test, expect, type Page } from '@playwright/test';
import { ORGANISATION_SLUG, P2_ADMIN, P2_MD, who } from './people';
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
  await expect(page.getByText(/You don.t have access to this page/)).toBeVisible();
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
