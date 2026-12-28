import { test, expect, type Page, type Request } from '@playwright/test';
import { CUSTOMER, PORTAL_CUSTOMER, SOLO_DESK, SOLO_OWNER, ORGANISATION_SLUG, who } from './people';
import { as, open, waitOutcome } from './helpers';
import { db, freshVehicle } from './db';
import { recordPayment } from './workflows';
import { WEB, customerSignedIn, websiteUp } from './customer';

/**
 * Phase 5, Part 2 (the owner's decision of 27 December): the direct invoice.
 *  - The MD and the Front Desk (by default; a role the MD switches on; never a technician) choose a customer and a
 *    vehicle, add the items and issue the invoice, phone first, without the job card steps.
 *  - The same invoice numbers, payments (part payments too), credit notes and refunds on the CLOSED job.
 *  - Due on the day of issue (not on credit); a fleet on credit gets its terms, and going over its limit is warned
 *    and recorded, never refused. An open job on the vehicle is linked and never changed. Two taps, one invoice.
 *  - Never a vehicle in the workshop: not in custody, not in the workshop lists.
 */

test.describe.configure({ mode: 'serial' });

const PHONE = { width: 390, height: 844 };
const S = { orgId: '', branchId: '', deskId: '', ownerId: '', rolesWas: [] as string[] };
const people = [SOLO_DESK.email, SOLO_OWNER.email];
const TECH = who('technician');
const RECEPTIONIST = who('receptionist');

test.beforeAll(async () => {
  const prisma = db();
  await prisma.user.updateMany({ where: { email: { in: people } }, data: { isActive: true } });
  const desk = await prisma.user.findUniqueOrThrow({ where: { email: SOLO_DESK.email }, select: { id: true, branchId: true } });
  S.deskId = desk.id;
  S.ownerId = (await prisma.user.findUniqueOrThrow({ where: { email: SOLO_OWNER.email }, select: { id: true } })).id;
  const org = await prisma.organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true, directInvoiceRoles: true } });
  S.orgId = org.id;
  S.rolesWas = org.directInvoiceRoles;
  S.branchId = desk.branchId ?? (await prisma.branch.findFirstOrThrow({ where: { businessUnit: { organisationId: org.id }, type: 'WORKSHOP' }, orderBy: { createdAt: 'asc' }, select: { id: true } })).id;
  await prisma.organisation.update({ where: { id: org.id }, data: { directInvoiceRoles: ['front-desk-admin'] } });
});
test.afterAll(async () => {
  await db().organisation.update({ where: { id: S.orgId }, data: { directInvoiceRoles: S.rolesWas } });
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: false } });
});

/** Choose the customer on the page (the same search as a Job Card) and wait for the vehicle list. */
async function chooseCustomer(page: Page, name: string, plate: string) {
  const form = page.getByTestId('direct-invoice-form');
  await form.getByPlaceholder('Search by name, email, or phone…').fill(name);
  await page.getByRole('option', { name: new RegExp(name) }).first().click();
  const vehicle = form.getByTestId('direct-vehicle');
  await expect(vehicle.locator('option', { hasText: plate })).toHaveCount(1);
  return vehicle;
}

async function fillLine(page: Page, n: number, kind: 'Part' | 'Labour' | 'External', description: string, price: string, quantity = '1') {
  const form = page.getByTestId('direct-invoice-form');
  if (kind !== 'Part') await form.getByLabel(`Item ${n}: kind`).selectOption({ label: kind });
  await form.getByLabel(`Item ${n}: description`).fill(description);
  if (quantity !== '1') await form.getByLabel(`Item ${n}: quantity`).fill(quantity);
  await form.getByLabel(`Item ${n}: unit price`).fill(price);
}

/** The Issue press, captured so that it can be sent again by someone else (a forged request). */
async function pressIssue(page: Page): Promise<Request> {
  const press = page.waitForRequest((q) => q.method() === 'POST' && Boolean(q.headers()['next-action']), { timeout: 60_000 });
  await page.getByTestId('direct-issue').click();
  return press;
}

const directOf = (id: string) => db().jobCard.findUniqueOrThrow({
  where: { id },
  select: { status: true, directInvoice: true, closedAt: true, checkedOutAt: true, externalSource: true, invoice: { select: { id: true, invoiceNumber: true, total: true, dueDate: true, issuedAt: true } }, estimate: { select: { status: true, lineItems: { select: { description: true, amount: true } } } } },
});

let CAPTURED: Request | null = null;
let FIRST: { id: string; invoiceNumber: string } | null = null;

test('the Front Desk issues a direct invoice on a phone from the dashboard: five taps for two items, the invoice number first, due on the day', async ({ page }) => {
  const vehicle = await freshVehicle('DIA');
  await page.setViewportSize(PHONE);
  await as(page, SOLO_DESK);
  let taps = 0;
  await open(page, '/dashboard');
  await page.getByRole('link', { name: 'Direct invoice' }).first().click(); taps++;
  await page.waitForURL(/\/workshop\/invoices\/new/);
  await expect(page.getByRole('heading', { name: 'Direct invoice', level: 1 })).toBeVisible();
  const form = page.getByTestId('direct-invoice-form');
  await form.getByPlaceholder('Search by name, email, or phone…').fill(CUSTOMER.name);
  await page.getByRole('option', { name: new RegExp(CUSTOMER.name) }).first().click(); taps++;
  const pick = form.getByTestId('direct-vehicle');
  await expect(pick.locator('option', { hasText: vehicle.plate })).toHaveCount(1);
  await pick.selectOption((await pick.locator('option', { hasText: vehicle.plate }).getAttribute('value'))!); taps++;
  await fillLine(page, 1, 'Part', 'Wiper blades, pair', '8500', '2');
  await form.getByTestId('direct-add-line').click(); taps++;
  await fillLine(page, 2, 'Labour', 'Fitting', '3000');
  await expect(form.getByTestId('direct-total')).toHaveText(/₦20,000\.00|₦21,500\.00/);
  CAPTURED = await pressIssue(page); taps++;
  await waitOutcome(page, /\/workshop\/job-cards\/[^/?]+\?status=invoice-issued/);
  // Dashboard → Direct invoice → the customer → the vehicle → (another item) → Issue: typing aside.
  expect(taps, 'taps from the dashboard to an issued invoice, with a second item').toBe(5);
  const id = new URL(page.url()).pathname.split('/').pop()!;
  const j = await directOf(id);
  expect(j.directInvoice).toBe(true);
  expect(j.status).toBe('CLOSED');
  expect(j.externalSource).toBe('DIRECT_INVOICE');
  expect(j.invoice?.invoiceNumber).toMatch(/^INV-\d{4}-\d{6}$/);
  expect(j.estimate?.lineItems.map((l) => [l.description, Number(l.amount)]).sort()).toEqual([['Fitting', 3000], ['Wiper blades, pair', 17000]]);
  // Not on credit: due on the day of issue, so an unpaid one is on Owed with a date.
  expect(j.invoice?.dueDate?.toISOString()).toBe(j.invoice?.issuedAt.toISOString());
  FIRST = { id, invoiceNumber: j.invoice!.invoiceNumber };
  // The page: "Direct invoice", the invoice number first, no workshop steps.
  await expect(page.getByRole('heading', { level: 1 })).toContainText(j.invoice!.invoiceNumber);
  await expect(page.getByTestId('direct-invoice-label')).toBeVisible();
  await expect(page.locator('#status-panel')).toHaveCount(0);
  await expect(page.getByTestId('no-customer-approval')).toHaveCount(0);
  expect(await db().auditLog.count({ where: { entityId: id, action: { in: ['invoice.direct_issued', 'invoice.issued'] } } })).toBe(2);
  // Never a vehicle in the workshop.
  await open(page, '/workshop/custody');
  await expect(page.getByText(vehicle.plate)).toHaveCount(0);
  await open(page, '/workshop/job-cards?state=active');
  await expect(page.getByText(vehicle.plate)).toHaveCount(0);
  // The full Job Card list keeps it, marked as a direct invoice (that is where it is found again).
  const number = (await db().jobCard.findUniqueOrThrow({ where: { id }, select: { jobNumber: true } })).jobNumber;
  await open(page, `/workshop/job-cards?q=${encodeURIComponent(number)}`);
  await expect(page.getByTestId('direct-invoice-chip').locator('visible=true').first()).toBeVisible();
});

test('payments, a part payment, a full credit note and a refund all work on the CLOSED direct invoice', async ({ page }) => {
  expect(FIRST).not.toBeNull();
  const url = `/workshop/job-cards/${FIRST!.id}`;
  const total = Number((await directOf(FIRST!.id)).invoice!.total);
  await as(page, SOLO_DESK);
  await open(page, url);
  await recordPayment(page, 5000, 'BANK_TRANSFER', 'Part payment by transfer');
  await expect.poll(() => db().payment.count({ where: { jobCardId: FIRST!.id } }), { timeout: 15_000 }).toBe(1);
  await open(page, url);
  await recordPayment(page, 'REMAINING', 'CASH');
  await expect.poll(async () => (await db().payment.findMany({ where: { jobCardId: FIRST!.id }, select: { amount: true } })).reduce((s, p) => s + Number(p.amount), 0), { timeout: 15_000 }).toBe(total);
  // A mistake: a full credit note (the Front Desk asks, the MD approves), then the money goes back.
  await open(page, `${url}#invoice`);
  await page.getByTestId('credit-note-ask-open').click();
  const ask = page.getByTestId('credit-note-ask');
  await ask.locator('input[name="amount"]').fill(String(total));
  await ask.locator('input[name="reason"]').fill('Issued to the wrong customer');
  await ask.getByRole('button', { name: 'Send to the MD' }).click();
  await waitOutcome(page, /status=credit-note-asked/);
  await as(page, SOLO_OWNER);
  await open(page, url);
  await page.getByTestId('credit-note').first().getByRole('button', { name: 'Approve', exact: true }).click();
  await waitOutcome(page, /status=credit-note-approved/);
  expect((await db().creditNote.findFirstOrThrow({ where: { invoiceId: (await directOf(FIRST!.id)).invoice!.id }, select: { status: true, amount: true } })).status).toBe('APPROVED');
  await open(page, url);
  const panel = page.locator('#refunds');
  await expect(panel).toBeVisible();
  await panel.getByLabel('Amount refunded (₦)').fill(String(total));
  await panel.getByLabel('Paid by').selectOption('BANK_TRANSFER');
  await panel.getByLabel('Received by (full name)').fill(CUSTOMER.name);
  await panel.getByLabel('Reason').fill('Invoice credited in full');
  await panel.getByRole('button', { name: 'Record refund' }).click();
  await waitOutcome(page, /status=refund_recorded/);
  expect(await db().refund.count({ where: { jobCardId: FIRST!.id } })).toBe(1);
  // Still CLOSED, still no vehicle in the workshop.
  const j = await directOf(FIRST!.id);
  expect(j.status).toBe('CLOSED');
  expect(j.checkedOutAt).toBeNull();
});

test('a technician never issues one, on screen or by a forged request; a receptionist only once the MD switches it on', async ({ page }) => {
  expect(CAPTURED).not.toBeNull();
  const before = await db().invoice.count();
  // The technician: no shortcut, the page refused, the forged press refused.
  await as(page, TECH);
  await open(page, '/dashboard');
  await expect(page.getByRole('link', { name: 'Direct invoice' })).toHaveCount(0);
  await open(page, '/workshop/invoices/new');
  await expect(page.getByRole('heading', { name: /You don.t have access to this page/ })).toBeVisible();
  const forge = async () => {
    // The same press with a new page token (so it is not a repeat of the Front Desk's).
    const body = CAPTURED!.postDataBuffer()!.toString('utf8').replace(/"token":"[^"]+"/, `"token":"forged-${Date.now().toString(36)}-abcdefgh"`);
    const res = await page.request.post('/workshop/invoices/new', { headers: { 'next-action': CAPTURED!.headers()['next-action']!, 'content-type': CAPTURED!.headers()['content-type']!, accept: 'text/x-component' }, data: body, maxRedirects: 0, timeout: 60_000 });
    return res;
  };
  await forge();
  expect(await db().invoice.count(), 'nothing issued').toBe(before);
  // The receptionist: off by default.
  await as(page, RECEPTIONIST);
  await open(page, '/workshop/invoices/new');
  await expect(page.getByRole('heading', { name: /You don.t have access to this page/ })).toBeVisible();
  await forge();
  expect(await db().invoice.count()).toBe(before);
  // The MD switches it on for the receptionist (recorded); a technician's role is never in the list.
  await as(page, SOLO_OWNER);
  await open(page, '/roles#direct-invoice');
  const list = page.getByTestId('direct-invoice-roles');
  await expect(list.locator('[data-role="technician"]')).toHaveCount(0);
  await list.locator('[data-role="receptionist"]').getByRole('button', { name: /Switch on/ }).click();
  await waitOutcome(page, /status=direct-on/);
  expect((await db().organisation.findUniqueOrThrow({ where: { id: S.orgId }, select: { directInvoiceRoles: true } })).directInvoiceRoles).toContain('receptionist');
  await as(page, RECEPTIONIST);
  await open(page, '/workshop/invoices/new');
  await expect(page.getByTestId('direct-invoice-form')).toBeVisible();
  // Even listed, a technician is refused.
  await db().organisation.update({ where: { id: S.orgId }, data: { directInvoiceRoles: ['front-desk-admin', 'technician'] } });
  await as(page, TECH);
  await forge();
  expect(await db().invoice.count()).toBe(before);
  await db().organisation.update({ where: { id: S.orgId }, data: { directInvoiceRoles: ['front-desk-admin'] } });
});

test('an open job on the vehicle is linked and left as it is; two taps make one invoice; ₦0 asks first', async ({ page }) => {
  const vehicle = await freshVehicle('DIO');
  const customer = await db().customer.findUniqueOrThrow({ where: { email: CUSTOMER.email }, select: { id: true } });
  const open1 = await db().jobCard.create({ data: { jobNumber: `JC-E2E-DI-OPEN-${Date.now().toString(36).toUpperCase()}`, branchId: S.branchId, customerId: customer.id, vehicleId: vehicle.id, createdById: S.deskId, status: 'IN_PROGRESS', workStartedAt: new Date() }, select: { id: true, jobNumber: true, updatedAt: true } });
  await as(page, SOLO_OWNER);
  await open(page, '/workshop/invoices/new');
  await chooseCustomer(page, CUSTOMER.name, vehicle.plate).then(async (pick) => pick.selectOption((await pick.locator('option', { hasText: vehicle.plate }).getAttribute('value'))!));
  const note = page.getByTestId('direct-open-job');
  await expect(note).toContainText(open1.jobNumber);
  await expect(note.getByRole('link', { name: open1.jobNumber })).toHaveAttribute('href', `/workshop/job-cards/${open1.id}`);
  // ₦0: asked once, then issued.
  await fillLine(page, 1, 'Labour', 'Courtesy check', '0');
  await page.getByTestId('direct-issue').click();
  await expect(page.getByTestId('direct-confirm-zero')).toBeVisible();
  await expect(page.getByTestId('direct-issue')).toBeDisabled();
  // Back to a real price; two taps on Issue.
  await fillLine(page, 1, 'Labour', 'Diagnostic scan', '7500');
  const before = await db().jobCard.count({ where: { vehicleId: vehicle.id, directInvoice: true } });
  await page.getByTestId('direct-issue').dblclick();
  await waitOutcome(page, /status=invoice-issued/);
  await expect.poll(() => db().jobCard.count({ where: { vehicleId: vehicle.id, directInvoice: true } }), { timeout: 10_000 }).toBe(before + 1);
  expect(await db().invoice.count({ where: { jobCard: { vehicleId: vehicle.id, directInvoice: true } } })).toBe(1);
  const still = await db().jobCard.findUniqueOrThrow({ where: { id: open1.id }, select: { status: true, closedAt: true, checkedOutAt: true, invoice: { select: { id: true } } } });
  expect(still.status, 'the open job is not changed').toBe('IN_PROGRESS');
  expect(still.closedAt).toBeNull();
  expect(still.invoice).toBeNull();
});

test('a fleet on credit: its terms set the due date; over its limit is warned, ticked, issued and recorded', async ({ page }) => {
  const prisma = db();
  const T = Date.now().toString(36).toUpperCase();
  const name = `Direct Fleet ${T}`;
  const c = await prisma.customer.create({ data: { organisationId: S.orgId, customerType: 'ORGANIZATION', fullName: name, email: `direct-fleet-${T.toLowerCase()}@e2e.test`, phone: `0803${String(Date.now()).slice(-7)}`, address: '3 Marina, Lagos' } });
  await prisma.customerCompany.create({ data: { customerId: c.id, companyName: name, paymentTermsDays: 30, creditLimit: 50000, creditApprovedAt: new Date(), creditApprovedById: S.ownerId } });
  const v = await prisma.customerVehicle.create({ data: { customerId: c.id, make: 'Isuzu', model: 'NPR', year: 2020, vehicleType: 'COMMERCIAL', plateNumber: `DFL-${T.slice(-5)}`, mileage: 90000 } });
  await as(page, SOLO_DESK);
  await open(page, '/workshop/invoices/new');
  await chooseCustomer(page, name, v.plateNumber!);
  await fillLine(page, 1, 'Part', 'Brake drums, rear', '30000', '2');
  await page.getByTestId('direct-issue').click();
  const warn = page.getByTestId('direct-confirm-over-limit');
  await expect(warn).toContainText('over its credit limit of ₦50,000.00');
  await warn.getByLabel('Issue it over the credit limit').check();
  await page.getByTestId('direct-issue').click();
  await waitOutcome(page, /status=invoice-issued/);
  const id = new URL(page.url()).pathname.split('/').pop()!;
  const inv = (await directOf(id)).invoice!;
  expect(Math.round((+inv.dueDate! - +inv.issuedAt) / 86_400_000), 'due on its 30-day terms').toBe(30);
  expect(await prisma.auditLog.count({ where: { entityId: c.id, action: 'credit.direct_invoice_over_limit' } })).toBe(1);
});

test('the Client Portal shows it as an invoice, not a visit: its number, its items and total, the vehicle not with us', async ({ page, request }) => {
  test.skip(!(await websiteUp(request)), 'the client portal (apps/website) is not running');
  const vehicle = await freshVehicle('DIP', { customerEmail: PORTAL_CUSTOMER.email });
  await as(page, SOLO_DESK);
  await open(page, '/workshop/invoices/new');
  const pick = await chooseCustomer(page, PORTAL_CUSTOMER.name, vehicle.plate);
  await pick.selectOption((await pick.locator('option', { hasText: vehicle.plate }).getAttribute('value'))!);
  await fillLine(page, 1, 'Part', 'Floor mats, set', '12000');
  await page.getByTestId('direct-issue').click();
  await waitOutcome(page, /status=invoice-issued/);
  const id = new URL(page.url()).pathname.split('/').pop()!;
  const number = (await directOf(id)).invoice!.invoiceNumber;
  await customerSignedIn(page, PORTAL_CUSTOMER);
  await page.goto(`${WEB}/customer-portal/dashboard/services`);
  const card = page.getByTestId(`service-card-${number}`);
  await expect(card).toContainText('Direct invoice');
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${id}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(number);
  await expect(page.getByText('Floor mats, set').first()).toBeVisible();
  await expect(page.getByText('Your vehicle arrived at the workshop.')).toHaveCount(0);
  await page.goto(`${WEB}/customer-portal/dashboard/vehicles`);
  const mine = page.getByRole('link').filter({ hasText: vehicle.plate });
  await expect(mine).toContainText('With you');
  await expect(mine.locator('dt', { hasText: 'Visits' }).locator('xpath=following-sibling::dd')).toHaveText('0');
});
