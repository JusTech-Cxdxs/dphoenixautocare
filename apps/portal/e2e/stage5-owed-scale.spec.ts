import { test, expect } from '@playwright/test';
import { SOLO_OWNER, ORGANISATION_SLUG } from './people';
import { as, open } from './helpers';
import { db } from './db';
import { invoiceFigures, toKobo } from '@ejo/utils/billing';

/**
 * Stage 5 at scale: what is owed must cover every unpaid invoice, however
 * long the paid history. Thousands of older paid invoices are added first,
 * then new unpaid ones:
 *  - Owed and overdue shows every unpaid invoice in its totals, counts and
 *    search (it used to read only the oldest 3,000 invoices, all paid);
 *  - a fleet with more than 500 paid invoices is checked against its credit
 *    limit at release with everything it owes (it used to read only the
 *    oldest 500);
 *  - more than 200 reminders due on one day all go, each once (the run used
 *    to stop at 200 and drop the rest);
 *  - the database's pick of unpaid invoices agrees with invoiceMoney on part
 *    payments, credit notes and refunds.
 * Everything made here is removed afterwards.
 */
test.describe.configure({ mode: 'serial' });

const TAG = 'SCALE';
const PAID_HISTORY = 4_800; // with the unpaid ones and the e2e data, over 5,000 invoices in the organisation
const REMINDERS_DUE = 210;
const DAY = 86_400_000;
const CRON = { authorization: `Bearer ${process.env.CRON_SECRET ?? 'e2e-cron-secret'}` };
const FLEET = { name: 'E2E Scale Haulage Limited', email: 'fleet.scale@e2e.test' };
const PERSON = { name: 'Ezinne Scaleremind', email: 'scale.remind@e2e.test' };
const MIXED = { name: 'Uche Scalemixed', email: 'scale.mixed@e2e.test' };
const ids = { org: '', branch: '', md: '', fleet: '', person: '', mixed: '', vehicle: '', ready: '', newestUnpaid: '' };
const times: Record<string, number> = {};

async function cleanUp() {
  await db().jobCard.deleteMany({ where: { jobNumber: { startsWith: `JC-${TAG}-` } } });
}

type Bill = { tag: string; customerId: string; total: number; issuedAt: Date; dueDate: Date | null; paid?: number[]; refunds?: number[]; credits?: { amount: number; status: string }[]; status?: 'CHECKED_OUT' | 'CANCELLED' };

/** Job cards with their invoices, payments, refunds and credit notes, in bulk. */
async function bills(rows: Bill[]): Promise<string[]> {
  const jobs = rows.map((r) => ({ id: `jc${TAG.toLowerCase()}${r.tag}`, jobNumber: `JC-${TAG}-${r.tag}`, branchId: ids.branch, customerId: r.customerId, vehicleId: ids.vehicle, createdById: ids.md, status: r.status ?? 'CHECKED_OUT' as const }));
  for (let i = 0; i < jobs.length; i += 1000) await db().jobCard.createMany({ data: jobs.slice(i, i + 1000) });
  const invoices = rows.map((r, i) => ({
    id: `in${TAG.toLowerCase()}${r.tag}`, invoiceNumber: `INV-${TAG}-${r.tag}`, organisationId: ids.org, branchId: ids.branch, jobCardId: jobs[i]!.id, customerId: r.customerId,
    subtotal: r.total, lineDiscounts: 0, discountAmount: 0, vatRate: 0, vatAmount: 0, total: r.total, amountPaidAtIssue: 0, lines: [], issuedAt: r.issuedAt, dueDate: r.dueDate, issuedById: ids.md,
  }));
  for (let i = 0; i < invoices.length; i += 1000) await db().invoice.createMany({ data: invoices.slice(i, i + 1000) });
  const payments = rows.flatMap((r, i) => (r.paid ?? []).map((amount) => ({ jobCardId: jobs[i]!.id, amount, method: 'BANK_TRANSFER' as const, recordedById: ids.md, recordedAt: r.issuedAt })));
  for (let i = 0; i < payments.length; i += 1000) await db().payment.createMany({ data: payments.slice(i, i + 1000) });
  let n = 0;
  const refunds = rows.flatMap((r, i) => (r.refunds ?? []).map((amount) => ({ referenceNumber: `RF-${TAG}-${r.tag}-${n++}`, jobCardId: jobs[i]!.id, amount, method: 'BANK_TRANSFER' as const, paidToName: 'Customer', reason: 'Scale test', recordedById: ids.md })));
  if (refunds.length) await db().refund.createMany({ data: refunds });
  const credits = rows.flatMap((r, i) => (r.credits ?? []).map((c) => ({ invoiceId: invoices[i]!.id, amount: c.amount, reason: 'Scale test', status: c.status, requestedById: ids.md, decidedAt: c.status === 'APPROVED' ? new Date() : null })));
  if (credits.length) await db().creditNote.createMany({ data: credits });
  return invoices.map((i) => i.id);
}

async function customer(c: { name: string; email: string }, type: 'ORGANIZATION' | 'INDIVIDUAL'): Promise<string> {
  const row = await db().customer.upsert({ where: { email: c.email }, update: { customerType: type, isPrivate: false }, create: { organisationId: ids.org, customerType: type, fullName: c.name, email: c.email, phone: '08031230000' } });
  return row.id;
}

const figures = async (page: import('@playwright/test').Page) => {
  const f = page.getByTestId('owed-figures');
  return { owed: Number(await f.getAttribute('data-owed')), overdue: Number(await f.getAttribute('data-overdue')), invoices: Number(await f.getAttribute('data-invoices')) };
};

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await cleanUp();
  const org = await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true } });
  ids.org = org.id;
  ids.branch = (await db().branch.findFirstOrThrow({ where: { businessUnit: { organisationId: org.id }, isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true } })).id;
  await db().user.updateMany({ where: { email: SOLO_OWNER.email }, data: { isActive: true } });
  ids.md = (await db().user.findUniqueOrThrow({ where: { email: SOLO_OWNER.email }, select: { id: true } })).id;
  ids.fleet = await customer(FLEET, 'ORGANIZATION');
  await db().customerCompany.upsert({
    where: { customerId: ids.fleet },
    update: { paymentTermsDays: 30, creditLimit: 100_000, creditApprovedAt: new Date(), creditApprovedById: ids.md },
    create: { customerId: ids.fleet, companyName: FLEET.name, paymentTermsDays: 30, creditLimit: 100_000, creditApprovedAt: new Date(), creditApprovedById: ids.md },
  });
  ids.person = await customer(PERSON, 'INDIVIDUAL');
  ids.mixed = await customer(MIXED, 'INDIVIDUAL');
  ids.vehicle = (await db().customerVehicle.create({ data: { customerId: ids.fleet, make: 'Isuzu', model: 'NPR', year: 2020, vehicleType: 'PASSENGER', plateNumber: `SCL-${Date.now().toString(36).toUpperCase().slice(-5)}`, mileage: 90000 }, select: { id: true } })).id;

  const old = Date.now() - 700 * DAY;
  // The paid history: older than everything unpaid, so a cap on the oldest rows would see only these.
  await bills(Array.from({ length: PAID_HISTORY }, (_, i) => ({ tag: `P${i}`, customerId: ids.fleet, total: 25_000, issuedAt: new Date(old + i * 60_000), dueDate: new Date(old + i * 60_000 + 30 * DAY), paid: [25_000] })));
  // What the fleet owes now: three new invoices, ten days overdue.
  const owed = await bills([0, 1, 2].map((i) => ({ tag: `U${i}`, customerId: ids.fleet, total: 30_000, issuedAt: new Date(Date.now() - (40 - i) * DAY), dueDate: new Date(Date.now() - 10 * DAY) })));
  ids.newestUnpaid = owed[2]!;
  // More than 200 reminders due on one day: each due today.
  await bills(Array.from({ length: REMINDERS_DUE }, (_, i) => ({ tag: `R${i}`, customerId: ids.person, total: 1_000, issuedAt: new Date(Date.now() - 5 * DAY), dueDate: new Date(Date.now() - 60_000), paid: [250] })));
  // A job ready for collection for the fleet: ₦20,000 still to pay, the estimate approved, QC passed.
  const ready = await db().jobCard.create({ data: { jobNumber: `JC-${TAG}-READY`, branchId: ids.branch, customerId: ids.fleet, vehicleId: ids.vehicle, createdById: ids.md, status: 'READY_FOR_COLLECTION', completedAt: new Date() }, select: { id: true } });
  ids.ready = ready.id;
  await db().estimate.create({ data: { jobCardId: ready.id, createdById: ids.md, status: 'MANAGER_APPROVED', managerApprovedAt: new Date(), customerNotifiedAt: new Date(), customerApprovedAt: new Date(), customerApprovedVia: 'PHONE', vatRate: 0,
    lineItems: { create: [{ type: 'LABOUR', description: 'Gearbox overhaul', quantity: 1, unitPrice: 20_000, amount: 20_000, billTo: 'CUSTOMER', enteredById: ids.md }] } } });
  await db().jobCardQualityCheck.create({ data: { jobCardId: ready.id, checkedByName: SOLO_OWNER.name, submittedAt: new Date(), passedAt: new Date(), mileageOut: 90010 } });
});

test.afterAll(async () => {
  test.setTimeout(120_000);
  await cleanUp();
  await db().customerVehicle.deleteMany({ where: { customerId: ids.fleet } });
  await db().user.updateMany({ where: { email: SOLO_OWNER.email }, data: { isActive: false } });
  console.log(`[stage5-owed-scale] times (ms): ${JSON.stringify(times)}`);
});

test('Owed and overdue counts every unpaid invoice, however many paid ones come before it', async ({ page }) => {
  test.setTimeout(240_000);
  expect(await db().invoice.count({ where: { organisationId: ids.org } })).toBeGreaterThanOrEqual(5_000);
  await as(page, SOLO_OWNER);
  // The whole organisation, against every invoice read the same way as invoiceMoney.
  let t0 = Date.now();
  await open(page, '/workshop/owed');
  times.owedAll = Date.now() - t0;
  const all = await db().invoice.findMany({
    where: { organisationId: ids.org, jobCard: { status: { not: 'CANCELLED' } } },
    select: { total: true, creditNotes: { where: { status: 'APPROVED' }, select: { amount: true } }, jobCard: { select: { payments: { select: { amount: true } }, refunds: { select: { amount: true } } } } },
  });
  // The MD finds private customers too, so they count.
  const unpaid = all.map((i) => invoiceFigures({ total: i.total, creditNotes: i.creditNotes, payments: i.jobCard.payments, refunds: i.jobCard.refunds })).filter((f) => f.balance > 0);
  const whole = await figures(page);
  expect(whole.invoices).toBe(unpaid.length);
  expect(toKobo(whole.owed)).toBe(unpaid.reduce((s, f) => s + toKobo(f.balance), 0));

  // The fleet: three invoices, ₦90,000, all overdue.
  t0 = Date.now();
  await open(page, `/workshop/owed?customer=${ids.fleet}`);
  times.owedOneFleet = Date.now() - t0;
  expect(await figures(page)).toEqual({ owed: 90_000, overdue: 90_000, invoices: 3 });
  await expect(page.getByTestId('owed-invoice')).toHaveCount(3);
  // The search finds the newest unpaid invoice by its number.
  await open(page, `/workshop/owed?view=invoice&q=${encodeURIComponent(`INV-${TAG}-U2`)}`);
  await expect(page.locator(`[data-testid="owed-invoice"][data-invoice="INV-${TAG}-U2"]`)).toHaveCount(1);
  // The customer page reads the same.
  await open(page, `/crm/customers/${ids.fleet}`);
  await expect(page.getByText('3 invoices past the due date.')).toBeVisible();
});

test('a fleet with a long paid history is checked against its credit limit at release with everything it owes', async ({ page }) => {
  test.setTimeout(180_000);
  expect(await db().invoice.count({ where: { customerId: ids.fleet } })).toBeGreaterThan(500);
  await as(page, SOLO_OWNER);
  // ₦90,000 owed + ₦20,000 on this job = ₦110,000, over the ₦100,000 limit: not on credit, only the MD's tick lets it go.
  const t0 = Date.now();
  await open(page, `/workshop/job-cards/${ids.ready}/release`);
  times.releaseCheck = Date.now() - t0;
  await expect(page.getByTestId('release-summary')).toContainText('over its credit limit');
  await expect(page.getByTestId('release-over-limit')).toBeVisible();
  // Within a higher limit it leaves on credit.
  await db().customerCompany.update({ where: { customerId: ids.fleet }, data: { creditLimit: 200_000 } });
  await open(page, `/workshop/job-cards/${ids.ready}/release`);
  await expect(page.getByTestId('release-summary')).toContainText(`on credit to ${FLEET.name}`);
  await expect(page.getByTestId('release-over-limit')).toHaveCount(0);
  await db().customerCompany.update({ where: { customerId: ids.fleet }, data: { creditLimit: 100_000 } });
});

test('more than 200 reminders due on one day: every one goes, each once, over as many runs as it takes', async ({ request }) => {
  test.setTimeout(600_000);
  const due = { invoice: { customerId: ids.person }, channel: 'EMAIL', sentById: null };
  for (let run = 0; run < 6; run++) {
    const res = await request.get('/api/cron/pricing-alerts', { headers: CRON, timeout: 180_000 });
    expect(res.status()).toBe(200);
    if ((await db().invoiceReminder.count({ where: due })) >= REMINDERS_DUE) break;
  }
  const sent = await db().invoiceReminder.findMany({ where: due, select: { invoiceId: true, stage: true } });
  expect(sent.length).toBe(REMINDERS_DUE);
  expect(new Set(sent.map((s) => s.invoiceId)).size).toBe(REMINDERS_DUE);
  expect(sent.every((s) => s.stage === 'DUE')).toBe(true);
  // A further run sends nothing more.
  await request.get('/api/cron/pricing-alerts', { headers: CRON, timeout: 180_000 });
  expect(await db().invoiceReminder.count({ where: due })).toBe(REMINDERS_DUE);
});

test('the database picks the same unpaid invoices as invoiceMoney: part payments, credit notes and refunds', async ({ page }) => {
  test.setTimeout(120_000);
  const now = Date.now();
  const at = (i: number) => new Date(now - (20 - i) * DAY);
  const cases: Bill[] = [
    { tag: 'M0', customerId: ids.mixed, total: 10_000, issuedAt: at(0), dueDate: at(10), paid: [3_333.33, 3_333.33] }, // part paid: ₦3,333.34
    { tag: 'M1', customerId: ids.mixed, total: 10_000, issuedAt: at(1), dueDate: at(11), paid: [9_999.99] }, // one kobo left
    { tag: 'M2', customerId: ids.mixed, total: 10_000, issuedAt: at(2), dueDate: at(12), paid: [10_000] }, // paid
    { tag: 'M3', customerId: ids.mixed, total: 10_000, issuedAt: at(3), dueDate: at(13), paid: [10_000], refunds: [2_000] }, // refunded: ₦2,000 owed again
    { tag: 'M4', customerId: ids.mixed, total: 10_000, issuedAt: at(4), dueDate: at(14), paid: [10_000], refunds: [2_000], credits: [{ amount: 2_000, status: 'APPROVED' }] }, // a refund matched by a credit note: nothing owed
    { tag: 'M5', customerId: ids.mixed, total: 10_000, issuedAt: at(5), dueDate: at(15), paid: [5_000], credits: [{ amount: 3_000, status: 'APPROVED' }, { amount: 2_000, status: 'REQUESTED' }] }, // ₦2,000 (a requested note does not count)
    { tag: 'M6', customerId: ids.mixed, total: 10_000, issuedAt: at(6), dueDate: at(16), credits: [{ amount: 12_000, status: 'APPROVED' }] }, // credited over the total: nothing owed
    { tag: 'M7', customerId: ids.mixed, total: 10_000, issuedAt: at(7), dueDate: at(17), paid: [1_000], refunds: [4_000] }, // refunds over payments: the whole ₦10,000
    { tag: 'M8', customerId: ids.mixed, total: 10_000, issuedAt: at(8), dueDate: at(18), status: 'CANCELLED' }, // cancelled: never owed
  ];
  await bills(cases);
  const expected = cases.filter((c) => c.status !== 'CANCELLED').map((c) => ({
    number: `INV-${TAG}-${c.tag}`,
    balance: invoiceFigures({ total: c.total, creditNotes: (c.credits ?? []).filter((x) => x.status === 'APPROVED'), payments: (c.paid ?? []).map((amount) => ({ amount })), refunds: (c.refunds ?? []).map((amount) => ({ amount })) }).balance,
  })).filter((e) => e.balance > 0);
  expect(expected.map((e) => e.number)).toEqual(['INV-SCALE-M0', 'INV-SCALE-M1', 'INV-SCALE-M3', 'INV-SCALE-M5', 'INV-SCALE-M7']);
  await as(page, SOLO_OWNER);
  await open(page, `/workshop/owed?view=invoice&customer=${ids.mixed}`);
  const shown = await page.locator('[data-testid="owed-invoice"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-invoice')));
  expect([...shown].sort()).toEqual(expected.map((e) => e.number).sort());
  const f = await figures(page);
  expect(f.invoices).toBe(expected.length);
  expect(toKobo(f.owed)).toBe(expected.reduce((s, e) => s + toKobo(e.balance), 0));
});
