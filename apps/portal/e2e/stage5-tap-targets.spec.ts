import { test, expect, type Page } from '@playwright/test';
import { SOLO_OWNER, ORGANISATION_SLUG } from './people';
import { as, open } from './helpers';
import { db, freshVehicle } from './db';

/**
 * Stage 5: on a phone, every link and button this branch added or changed on
 * the fleet, customer, billing and rework screens is at least 44 px tall (a
 * thumb, not a fingertip). Links inside a sentence are text, not targets, and
 * are left out. Fixtures: one company with a credit row and a finished job,
 * and a rework of it, written to the throwaway test database.
 */
test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 390, height: 844 } });

const T = Date.now().toString(36).toUpperCase();
const S = { companyId: '', reworkUrl: '' };

test.beforeAll(async () => {
  const prisma = db();
  await prisma.user.updateMany({ where: { email: SOLO_OWNER.email }, data: { isActive: true } });
  const md = await prisma.user.findUniqueOrThrow({ where: { email: SOLO_OWNER.email }, select: { id: true, branchId: true } });
  const orgId = (await prisma.organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true } })).id;
  const branchId = md.branchId ?? (await prisma.branch.findFirstOrThrow({ where: { businessUnit: { organisationId: orgId }, type: 'WORKSHOP' }, orderBy: { createdAt: 'asc' }, select: { id: true } })).id;
  const company = `E2E Tap ${T} Limited`;
  const c = await prisma.customer.create({ data: { organisationId: orgId, customerType: 'ORGANIZATION', fullName: company, email: `tap-${T.toLowerCase()}@e2e.test`, phone: `0803${String(Date.now()).slice(-7)}`, address: '2 Marina, Lagos' } });
  await prisma.customerCompany.create({ data: { customerId: c.id, companyName: company, paymentTermsDays: 30, creditLimit: 500000, creditApprovedAt: new Date(), creditApprovedById: md.id } });
  S.companyId = c.id;
  const v = await freshVehicle('TAP', { customerEmail: c.email! });
  const now = new Date();
  const original = await prisma.jobCard.create({
    data: {
      jobNumber: `JC-E2E-TAP-O-${T}`, branchId, customerId: c.id, vehicleId: v.id, createdById: md.id, status: 'CHECKED_OUT', completedAt: new Date(Date.now() - 86_400_000), checkedOutAt: new Date(Date.now() - 86_400_000),
      complaints: { create: [{ sequenceNumber: 1, description: 'Brake noise' }] },
      estimate: { create: { createdById: md.id, status: 'MANAGER_APPROVED', managerApprovedAt: now, managerApprovedById: md.id, customerNotifiedAt: now, customerApprovedAt: now, customerApprovedVia: 'PHONE', customerApprovedTotal: 20000, lineItems: { create: [{ type: 'LABOUR', description: 'Brake service', quantity: 1, unitPrice: 20000, amount: 20000, enteredById: md.id }] } } },
    },
    select: { id: true },
  });
  const rework = await prisma.jobCard.create({
    data: {
      jobNumber: `JC-E2E-TAP-R-${T}`, branchId, customerId: c.id, vehicleId: v.id, createdById: md.id, status: 'AWAITING_CUSTOMER_APPROVAL', reworkOfId: original.id,
      complaints: { create: [{ sequenceNumber: 1, description: 'Brake noise again' }] },
      estimate: { create: { createdById: md.id, status: 'MANAGER_APPROVED', managerApprovedAt: now, managerApprovedById: md.id, customerNotifiedAt: now, lineItems: { create: [{ type: 'LABOUR', description: 'Refit brake pads', quantity: 1, unitPrice: 8000, amount: 8000, enteredById: md.id }, { type: 'LABOUR', description: 'Pad clips', quantity: 1, unitPrice: 1500, amount: 1500, enteredById: md.id }] } } },
    },
    select: { id: true },
  });
  S.reworkUrl = `/workshop/job-cards/${rework.id}`;
});
test.afterAll(async () => {
  await db().user.updateMany({ where: { email: SOLO_OWNER.email }, data: { isActive: false } });
});

/** The links and buttons in the page's main area shorter than 44 px, leaving out links inside a sentence. */
async function smallTargets(page: Page, within: string): Promise<string[]> {
  return page.locator(within).first().evaluate((root) => {
    const out: string[] = [];
    for (const el of Array.from(root.querySelectorAll<HTMLElement>('a[href], button, summary, select'))) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue; // not shown
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      // A link inside running text (a sentence) is text, not a target (WCAG 2.5.8's inline exception).
      if (el.tagName === 'A' && el.closest('p, li > span, td > span') && style.display === 'inline') continue;
      if (r.height < 43.5) out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 60)}" ${Math.round(r.width)}×${Math.round(r.height)}`);
    }
    return out;
  });
}

test('the fleet list, a fleet, the customer page, and a rework with its billing are thumb-sized on a phone', async ({ page }) => {
  test.setTimeout(180_000);
  await as(page, SOLO_OWNER);
  const found: string[] = [];
  const check = async (url: string, within = 'main') => {
    await open(page, url);
    for (const d of await page.locator('main details').all()) if (!(await d.getAttribute('open'))) await d.locator('summary').first().click().catch(() => undefined);
    if (!(await page.locator(within).count())) { found.push(`${url}: ${within} is not on the page`); return; }
    for (const s of await smallTargets(page, within)) found.push(`${url} ${within}: ${s}`);
  };
  await check('/fleet');
  await check(`/fleet/${S.companyId}`);
  await check(`/crm/customers/${S.companyId}`);
  // The job card's own controls are older: its rework and Who pays panels, which this branch changed.
  await check(S.reworkUrl, '#rework');
  await check(S.reworkUrl, '#who-pays');
  expect(found, found.join('\n')).toEqual([]);
});
