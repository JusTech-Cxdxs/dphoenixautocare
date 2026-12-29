import { test, expect, type Page } from '@playwright/test';
import { SOLO_OWNER, ORGANISATION_SLUG } from './people';
import { as, open } from './helpers';
import { db, freshVehicle } from './db';

/**
 * Stage 5: a company's credit limit holds when two of its vehicles are released at the same moment. Two ₦60,000
 * jobs, a ₦100,000 limit, no invoice issued yet: the two releases are sent together, and exactly one goes; the
 * other is refused over the limit (the MD can still tick it through, one at a time). When both invoices were
 * already issued at completion, both are refused, as before.
 *
 * Fixtures (the company, its jobs ready for collection with QC passed) are written to the throwaway test
 * database; the releases go through the MD's own release form, captured and sent twice at once.
 */
test.describe.configure({ mode: 'serial' });

const T = Date.now().toString(36).toUpperCase();
const S = { orgId: '', branchId: '', mdId: '' };

test.beforeAll(async () => {
  const prisma = db();
  await prisma.user.updateMany({ where: { email: SOLO_OWNER.email }, data: { isActive: true } });
  const md = await prisma.user.findUniqueOrThrow({ where: { email: SOLO_OWNER.email }, select: { id: true, branchId: true } });
  S.mdId = md.id;
  S.orgId = (await prisma.organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true } })).id;
  S.branchId = md.branchId ?? (await prisma.branch.findFirstOrThrow({ where: { businessUnit: { organisationId: S.orgId }, type: 'WORKSHOP' }, orderBy: { createdAt: 'asc' }, select: { id: true } })).id;
});
test.afterAll(async () => {
  await db().user.updateMany({ where: { email: SOLO_OWNER.email }, data: { isActive: false } });
});

/** A company on credit (30 days, ₦100,000) with two ₦60,000 jobs ready for collection, QC passed. */
async function companyWithTwoJobs(tag: string): Promise<{ customerId: string; jobs: string[] }> {
  const prisma = db();
  const name = `E2E Race ${tag} ${T} Limited`;
  const c = await prisma.customer.create({ data: { organisationId: S.orgId, customerType: 'ORGANIZATION', fullName: name, email: `race-${tag.toLowerCase()}-${T.toLowerCase()}@e2e.test`, phone: `0803${String(Date.now()).slice(-7)}`, address: '3 Marina, Lagos' } });
  await prisma.customerCompany.create({ data: { customerId: c.id, companyName: name, paymentTermsDays: 30, creditLimit: 100000, creditApprovedAt: new Date(), creditApprovedById: S.mdId } });
  const now = new Date();
  const jobs: string[] = [];
  for (const n of [1, 2]) {
    const v = await freshVehicle(`R${tag}${n}`, { customerEmail: c.email! });
    const jc = await prisma.jobCard.create({
      data: {
        jobNumber: `JC-E2E-RACE-${tag}${n}-${T}`, branchId: S.branchId, customerId: c.id, vehicleId: v.id, createdById: S.mdId, status: 'READY_FOR_COLLECTION', workStartedAt: now, completedAt: now,
        complaints: { create: [{ sequenceNumber: 1, description: 'Fleet service' }] },
        estimate: { create: { createdById: S.mdId, status: 'MANAGER_APPROVED', managerApprovedAt: now, managerApprovedById: S.mdId, customerNotifiedAt: now, customerApprovedAt: now, customerApprovedVia: 'PHONE', customerApprovedTotal: 60000, vatRate: 0, lineItems: { create: [{ type: 'LABOUR', description: 'Fleet service', quantity: 1, unitPrice: 60000, amount: 60000, enteredById: S.mdId }] } } },
        qualityCheck: { create: { checkedByName: SOLO_OWNER.name, submittedAt: now, passedAt: now, mileageOut: 72010 } },
      },
      select: { id: true },
    });
    jobs.push(jc.id);
  }
  return { customerId: c.id, jobs };
}

type Captured = { url: string; action: string; contentType: string; body: Buffer };

/** The MD's release form for a job, filled and sent, but stopped on its way out: kept so it can be sent later. */
async function captureRelease(page: Page, jobId: string): Promise<Captured> {
  const url = `/workshop/job-cards/${jobId}/release`;
  await open(page, url);
  let got: Captured | null = null;
  await page.route('**/*', async (route) => {
    const r = route.request();
    if (r.method() === 'POST' && r.headers()['next-action']) {
      got = { url, action: r.headers()['next-action']!, contentType: r.headers()['content-type']!, body: r.postDataBuffer()! };
      await route.abort();
      return;
    }
    await route.continue();
  });
  const form = page.getByTestId('release-form');
  await form.getByLabel('Name of the person collecting the vehicle').fill('Fleet Driver');
  await form.getByRole('button', { name: 'Release the vehicle' }).click();
  await expect.poll(() => got !== null, { timeout: 30_000 }).toBe(true);
  await page.unroute('**/*');
  return got!;
}

async function send(page: Page, c: Captured): Promise<string> {
  const res = await page.request.post(c.url, {
    headers: { 'next-action': c.action, 'content-type': c.contentType, accept: 'text/x-component', connection: 'close' },
    data: c.body, maxRedirects: 0, timeout: 120_000,
  });
  expect(res.status(), 'no server error').toBeLessThan(500);
  return decodeURIComponent(res.headers()['x-action-redirect'] ?? res.headers()['location'] ?? '');
}

test('two ₦60,000 releases at once against a ₦100,000 limit, no invoices yet: exactly one goes, the other is refused', async ({ page }) => {
  test.setTimeout(240_000);
  const { customerId, jobs } = await companyWithTwoJobs('A');
  await as(page, SOLO_OWNER);
  const a = await captureRelease(page, jobs[0]!);
  const b = await captureRelease(page, jobs[1]!);
  expect(await db().jobCardRelease.count({ where: { jobCardId: { in: jobs } } }), 'nothing released while capturing').toBe(0);

  const [ra, rb] = await Promise.all([send(page, a), send(page, b)]);
  const released = await db().jobCardRelease.findMany({ where: { jobCardId: { in: jobs } }, select: { jobCardId: true, paymentRule: true } });
  expect(released, `exactly one release: ${ra} | ${rb}`).toHaveLength(1);
  expect(released[0]!.paymentRule).toBe('CREDIT');
  const refused = released[0]!.jobCardId === jobs[0] ? rb : ra;
  expect(refused, 'the other is refused over the limit, in plain words').toContain('over its credit limit');
  const left = jobs.find((j) => j !== released[0]!.jobCardId)!;
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: left }, select: { status: true } })).status, 'the other vehicle stays').toBe('READY_FOR_COLLECTION');
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: released[0]!.jobCardId }, select: { status: true } })).status).toBe('CHECKED_OUT');
  // Each finished job has its invoice (the invoice comes first, as at completion: a debt for work done), but only one
  // vehicle left on credit; the other stays until the company pays or the MD lets it go over the limit.
  const owed = await db().invoice.findMany({ where: { customerId }, select: { jobCardId: true, total: true } });
  expect(owed.map((i) => i.jobCardId).sort()).toEqual([...jobs].sort());
  expect(owed.reduce((s, i) => s + Number(i.total), 0)).toBe(120000);
  expect(await db().jobCardRelease.count({ where: { jobCardId: left } }), 'the second vehicle never left').toBe(0);
});

test('both invoices already issued at completion (₦120,000 owed against ₦100,000): both releases are refused', async ({ page }) => {
  test.setTimeout(240_000);
  const { customerId, jobs } = await companyWithTwoJobs('B');
  // Issued at completion, as the workshop does: ₦60,000 each, due in 30 days.
  for (const [i, id] of jobs.entries()) {
    await db().invoice.create({ data: { invoiceNumber: `INV-E2E-RACE-B${i}-${T}`, organisationId: S.orgId, branchId: S.branchId, jobCardId: id, customerId, subtotal: 60000, lineDiscounts: 0, discountAmount: 0, vatRate: 0, vatAmount: 0, total: 60000, amountPaidAtIssue: 0, lines: [], issuedAt: new Date(), dueDate: new Date(Date.now() + 30 * 86_400_000), issuedById: S.mdId } });
  }
  await as(page, SOLO_OWNER);
  const a = await captureRelease(page, jobs[0]!);
  const b = await captureRelease(page, jobs[1]!).catch(() => null);
  // With ₦120,000 owed the page may already refuse the second form; sent anyway, both are refused.
  const results = await Promise.all([send(page, a), ...(b ? [send(page, b)] : [])]);
  for (const r of results) expect(r).toContain('over its credit limit');
  expect(await db().jobCardRelease.count({ where: { jobCardId: { in: jobs } } })).toBe(0);
});
