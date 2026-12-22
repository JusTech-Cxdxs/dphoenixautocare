import { expect, type Page } from '@playwright/test';
import { SCOPE_ADMIN, SCOPE_MD, who } from './people';
import { as, open } from './helpers';
import { db, freshVehicle, jobCardIdFromUrl } from './db';
import { jobNumber, openJobCard } from './workflows';

/** What the role-scope specs share: one job on a fresh vehicle, with a price on its estimate and the customer's phone on file. */
export const PRICE = 987654;
/** How the price reads on the screen (1 000s separated); the spec looks for the digits only. */
export const PRICE_TEXT = /987,?654/;
export const PHONE = '08000000001';
const PEOPLE_SCOPE = [SCOPE_MD.email, SCOPE_ADMIN.email];

export type ScopeJob = { url: string; id: string; number: string; plate: string; vin: string; customerId: string };

/** Switch the MD and Administrator of these specs on (they are seeded off). */
export async function scopePeopleOn(): Promise<void> {
  await db().user.updateMany({ where: { email: { in: PEOPLE_SCOPE } }, data: { isActive: true, accessGrants: [] } });
}
export async function scopePeopleOff(): Promise<void> {
  await db().user.updateMany({ where: { email: { in: PEOPLE_SCOPE } }, data: { isActive: false, accessGrants: [] } });
}

/**
 * The Front Desk opens a job; then the database gets what a screen would take long to get to: the vehicle's VIN, the technician
 * (`assignTo`, or nobody), and an estimate line with a price.
 */
export async function seedScopeJob(page: Page, tag: string, opts: { assignTo?: 'technician' | null } = {}): Promise<ScopeJob> {
  await as(page, 'receptionist');
  const { id: vehicleId, plate } = await freshVehicle(tag);
  const vin = `E2E${tag.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3)}${Date.now().toString().slice(-11)}`;
  await db().customerVehicle.update({ where: { id: vehicleId }, data: { chassisNumber: vin } });
  const url = await openJobCard(page, { plate, complaint: 'Engine light on' });
  const id = await jobCardIdFromUrl(url);
  const number = await jobNumber(page);
  if (opts.assignTo === 'technician') {
    const tech = await db().user.findUniqueOrThrow({ where: { email: who('technician').email }, select: { id: true } });
    await db().jobCard.update({ where: { id }, data: { assignedTechnicianId: tech.id, technicianAcceptanceStatus: 'PENDING' } });
  }
  const sup = await db().user.findUniqueOrThrow({ where: { email: who('workshop-supervisor').email }, select: { id: true } });
  // Approved by the supervisor, so the job card shows its estimate.
  await db().jobCard.update({ where: { id }, data: { approvalStatus: 'APPROVED', approvedById: sup.id } });
  // Approved by the Manager (the printed estimate and the PDF exist only from then on).
  const now = new Date();
  const approved = { status: 'MANAGER_APPROVED' as const, submittedAt: now, approvedAt: now, approvedById: sup.id, managerApprovedAt: now, managerApprovedById: sup.id };
  const estimate = await db().estimate.upsert({ where: { jobCardId: id }, update: approved, create: { jobCardId: id, createdById: sup.id, ...approved } });
  await db().estimateLineItem.create({ data: { estimateId: estimate.id, type: 'LABOUR', description: `E2E scope labour ${tag}`, quantity: 1, unitPrice: PRICE, amount: PRICE, enteredById: sup.id } });
  const job = await db().jobCard.findUniqueOrThrow({ where: { id }, select: { customerId: true } });
  return { url, id, number, plate, vin, customerId: job.customerId };
}

export const refusal = (page: Page) => page.getByRole('heading', { name: "You don't have access to this page" });

/** The page ends on the refusal (a client redirect lands first, so wait for it). */
export async function expectRefusal(page: Page, url: string): Promise<void> {
  await open(page, url);
  await expect(refusal(page).first(), `${url} should refuse`).toBeVisible({ timeout: 20_000 });
}

/** Everything the page says, as one string (visible text only). */
export async function pageText(page: Page): Promise<string> {
  return (await page.locator('body').innerText()).replace(/\s+/g, ' ');
}

/**
 * Every link on the page that goes into the portal or a print, as an address. Links that only change the view of this page
 * (the same path with a query or a #anchor) are left out: they cannot refuse.
 */
export async function portalLinks(page: Page): Promise<string[]> {
  const here = new URL(page.url()).pathname;
  const hrefs = await page.locator('a[href^="/"]').evaluateAll((els) => els.map((e) => (e as HTMLAnchorElement).getAttribute('href') ?? ''));
  return [...new Set(hrefs)].filter((h) => !h.startsWith('/api/') && new URL(h, 'http://x').pathname !== here && !h.startsWith('/_next'));
}

/** The links that lead to a refusal or an error: what a person must never be offered. */
export async function deadLinks(page: Page, hrefs: string[]): Promise<string[]> {
  const dead: string[] = [];
  for (const h of hrefs) {
    const res = await page.request.get(h);
    const body = res.status() < 400 ? await res.text() : '';
    if (res.status() >= 400 || /\/access-denied/.test(res.url()) || body.includes('/access-denied') || /Page not found/.test(body.slice(0, 200_000))) dead.push(`${h} -> ${res.status()}`);
  }
  return dead;
}
