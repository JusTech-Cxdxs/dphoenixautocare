import { execFileSync } from 'node:child_process';
import { test, expect, request as playwrightRequest, type Page } from '@playwright/test';
import { as, open, latestMail, noSidewaysScroll, expectNoUrlError, underLauncher } from './helpers';
import { db, freshVehicle, jobCardIdFromUrl } from './db';
import { ORGANISATION_SLUG, P3_ADMIN, P3_MD, PORTAL_CUSTOMER, who } from './people';
import { WEB, customerSignedIn } from './customer';
import { addLine, jobCardReadyForEstimate, managerApprovesEstimate, notifyCustomer, openJobCard, recordPayment, submitEstimate, supervisorApprovesEstimate } from './workflows';
import { documentLinkUrl, newDocumentToken } from '../lib/document-links-core';

/**
 * Phase 3: Terms and Conditions and the check-in tick boxes (Organisation →
 * Documents), on a phone first.
 *
 *  - The MD writes the Terms (version 1) and the tick boxes, one required
 *    (version 2); the Administrator reads them only; everyone else is refused.
 *  - The check-in is refused without the required tick and saved with it; the
 *    printed Job Order shows each tick with who and when, and the Terms of its
 *    version; the printout leaves out empty fields, lights that were off and
 *    items not marked.
 *  - The Save button sits in the page's flow, never over a field (390 × 844,
 *    360 × 740); photo captions wrap by word; tapping a photo opens the viewer,
 *    which swipes to the next one.
 *  - The customer ticks the box left in the Client Portal; a colleague's form
 *    opened before that cannot clear it. A private client's name never
 *    reaches a staff page through the ticks (raw HTML and page data).
 *  - Scrolled to the end, the assistant launcher covers no control.
 *  - The estimate email and the approval screen say "By approving you agree to
 *    our Terms and Conditions" with the Terms; the approval notes the version.
 *  - The invoice and receipt PDFs and the WhatsApp /d/ view print the Terms;
 *    after the MD saves version 3, the earlier invoice still prints version 2.
 *
 * The tick boxes are the organisation's own, so this spec leaves none behind:
 * the last step saves an empty version (no Terms, no boxes) for the other specs.
 */
test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

const DESK = who('receptionist');
const TERM_A = 'Storage is charged after 14 days.';
const TERM_A2 = 'Old parts are returned on request.';
const TERM_B = 'Pay in full before release.';
const NOTE_A = 'Prices hold for 7 days.';
const BOX_REQUIRED = 'Valuables have been removed from the vehicle';
const BOX_OPTIONAL = 'Old parts may be kept for 30 days';
const S = { v0: 0, jobUrl: '', jobId: '', estUrl: '', estId: '', paymentId: '', invoiceId: '' };
const V = (n: number) => S.v0 + n;

function pdfText(bytes: Buffer): string {
  return execFileSync('pdftotext', ['-layout', '-', '-'], { input: bytes, maxBuffer: 20 * 1024 * 1024 }).toString('utf8').replace(/\s+/g, ' ');
}
async function staffPdf(page: Page, kind: string, id: string): Promise<string> {
  const res = await page.request.get(`/api/documents/pdf?kind=${kind}&id=${id}`, { timeout: 60_000, maxRetries: 3 });
  expect(res.status(), `${kind} PDF`).toBe(200);
  return pdfText(await res.body());
}
async function orgId(): Promise<string> {
  return (await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true } })).id;
}

/** A real JPEG, drawn in the page (so the browser can decode and shrink it like a phone photo). */
async function photo(page: Page, colour: string): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
  const b64 = await page.evaluate((c) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 900;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = c;
    ctx.fillRect(0, 0, 1200, 900);
    return canvas.toDataURL('image/jpeg', 0.9).split(',')[1]!;
  }, colour);
  return { name: 'camera.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') };
}

/** Every field of the form, centred on the screen, is the element under its own centre (nothing floats over it). */
async function fieldsUncovered(page: Page, formTestId: string): Promise<string[]> {
  return page.evaluate((id) => {
    const form = document.querySelector(`[data-testid="${id}"]`);
    if (!form) return ['no form'];
    const fields = [...form.querySelectorAll<HTMLElement>('input:not([type=hidden]), textarea, select')];
    const covered: string[] = [];
    for (const el of fields) {
      const box = el.getBoundingClientRect();
      if (box.width < 2 || box.height < 2 || getComputedStyle(el).visibility === 'hidden') continue;
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!hit || !(hit === el || el.contains(hit) || (hit.contains(el) && hit.tagName === 'LABEL'))) {
        covered.push(`${el.getAttribute('aria-label') || el.getAttribute('name') || el.id || el.tagName} under ${hit?.tagName}.${(hit as HTMLElement | null)?.className ?? ''}`.slice(0, 160));
      }
    }
    return covered;
  }, formTestId);
}

test.beforeAll(async () => {
  await db().user.updateMany({ where: { email: { in: [P3_MD.email, P3_ADMIN.email] } }, data: { isActive: true } });
  S.v0 = (await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { documentSettingsVersion: true } })).documentSettingsVersion;
});

test.afterAll(async () => {
  await db().user.updateMany({ where: { email: { in: [P3_MD.email, P3_ADMIN.email] } }, data: { isActive: false } });
  // Leave the organisation with no Terms and no tick boxes (a new, empty version), as the other specs expect.
  const id = await orgId();
  const md = await db().user.findUniqueOrThrow({ where: { email: P3_MD.email }, select: { id: true, fullName: true } });
  await db().$transaction(async (tx) => {
    const org = await tx.organisation.update({ where: { id }, data: { documentTerms: [], documentNotes: [], documentTagline: null, documentClosing: null, checkInChecklist: [], documentSettingsVersion: { increment: 1 } }, select: { documentSettingsVersion: true } });
    await tx.documentSettingsVersion.create({ data: { organisationId: id, version: org.documentSettingsVersion, terms: [], notes: [], checklist: [], changed: 'Cleared after the browser tests', savedById: md.id, savedByName: md.fullName } });
  });
});

test('the MD writes the Terms (a new version) and the tick boxes with one required (the next version), on a phone', async ({ page }) => {
  await as(page, P3_MD);
  await open(page, '/organisation/documents');
  await noSidewaysScroll(page);
  const terms = page.getByTestId('document-terms-form');
  await terms.getByLabel('Point 1', { exact: true }).fill(TERM_A);
  await terms.getByRole('button', { name: '+ Add point' }).click();
  await terms.getByLabel('Point 2', { exact: true }).fill(TERM_A2);
  await terms.getByLabel('Note 1', { exact: true }).fill(NOTE_A);
  await terms.getByLabel('Closing message').fill('Thank you for choosing us.');
  await terms.getByTestId('save-document-terms').click();
  await expect(page.getByTestId('document-settings-saved')).toContainText(`Saved as version ${V(1)}.`);
  expectNoUrlError(page);

  const boxes = page.getByTestId('checklist-form');
  await boxes.getByLabel('Tick box 1', { exact: true }).fill(BOX_REQUIRED);
  await boxes.getByLabel('Tick box 1 is required').check();
  await boxes.getByRole('button', { name: '+ Add tick box' }).click();
  await boxes.getByLabel('Tick box 2', { exact: true }).fill(BOX_OPTIONAL);
  await boxes.getByTestId('save-checklist').click();
  await expect(page.getByTestId('document-settings-saved')).toContainText(`Saved as version ${V(2)}.`);
  await expect(page.getByTestId('document-settings-version')).toContainText(`version ${V(2)}`);
  const history = page.getByTestId('document-settings-history');
  await expect(history.getByTestId(`history-version-${V(2)}`)).toContainText('Check-in tick boxes');
  await expect(history.getByTestId(`history-version-${V(1)}`)).toContainText('Terms and Conditions');
  await expect(history.getByTestId(`history-version-${V(2)}`)).toContainText(P3_MD.name);

  const saved = await db().documentSettingsVersion.findFirstOrThrow({ where: { organisationId: await orgId(), version: V(2) } });
  expect(saved.terms).toEqual([TERM_A, TERM_A2]);
  expect(saved.checklist).toEqual([{ text: BOX_REQUIRED, required: true }, { text: BOX_OPTIONAL, required: false }]);
});

test('the Administrator reads Organisation → Documents but has nothing to change; everyone else is refused', async ({ page }) => {
  await as(page, P3_ADMIN);
  await open(page, '/organisation/documents');
  await expect(page.getByTestId('document-settings-read-only')).toBeVisible();
  await expect(page.getByTestId('read-terms')).toContainText(TERM_A);
  await expect(page.getByTestId('read-checklist')).toContainText(BOX_REQUIRED);
  await expect(page.getByTestId('document-terms-form')).toHaveCount(0);
  await expect(page.getByTestId('checklist-form')).toHaveCount(0);
  await expect(page.getByTestId('save-document-terms')).toHaveCount(0);
  // The organisation profile itself stays the MD's.
  await open(page, '/organisation');
  await expect(page.getByRole('heading', { name: "You don't have access to this page" })).toBeVisible();

  for (const role of ['receptionist', 'technician', 'workshop-manager', 'finance-officer', 'administrator']) {
    await as(page, role);
    await open(page, '/organisation/documents');
    await expect(page.getByRole('heading', { name: "You don't have access to this page" }), role).toBeVisible();
    await expect(page.getByTestId('read-terms'), role).toHaveCount(0);
    await expect(page.getByTestId('document-terms-form'), role).toHaveCount(0);
  }
});

test('the check-in is refused without the required tick, then saved with it; the Save button covers no field', async ({ page }) => {
  const plate = (await freshVehicle('P3C', { customerEmail: PORTAL_CUSTOMER.email })).plate;
  await as(page, DESK);
  await page.setViewportSize({ width: 1366, height: 860 });
  S.jobUrl = await openJobCard(page, { plate, customer: PORTAL_CUSTOMER.name, complaint: 'Noise from the front' });
  S.jobId = await jobCardIdFromUrl(S.jobUrl);
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, `${S.jobUrl}/check-in`);
  await noSidewaysScroll(page);
  const form = page.getByTestId('check-in-form');
  const ticks = page.getByTestId('check-in-ticks');
  await expect(ticks).toContainText(BOX_REQUIRED);
  await expect(ticks).toContainText(BOX_OPTIONAL);
  for (const s of ['A', 'B', 'C', 'D']) await page.getByTestId(`inventory-${s}`).getByRole('button', { name: 'Mark all present' }).click();
  await page.getByTestId('warning-lights').getByRole('button', { name: 'Check engine' }).click();
  await form.getByLabel('Odometer (km)').fill('51,300');

  await form.getByRole('button', { name: 'Save the Job Order' }).click();
  await expect(form.getByText(`Tick “${BOX_REQUIRED}” with the customer before saving the check-in.`)).toBeVisible();
  expect(await db().jobCardCheckIn.count({ where: { jobCardId: S.jobId } }), 'nothing saved').toBe(0);
  expect(await db().jobCardCheckInTick.count({ where: { jobCardId: S.jobId } })).toBe(0);

  await ticks.getByTestId('tick-0').locator('input[type=checkbox]').check();
  await form.getByRole('button', { name: 'Save the Job Order' }).click();
  await expect(form.getByText('Job Order saved.')).toBeVisible();
  const rows = await db().jobCardCheckInTick.findMany({ where: { jobCardId: S.jobId }, orderBy: { position: 'asc' } });
  expect(rows.map((r) => ({ text: r.text, required: r.required, version: r.version, by: r.tickedByName, ticked: Boolean(r.tickedAt) }))).toEqual([
    { text: BOX_REQUIRED, required: true, version: V(2), by: DESK.name, ticked: true },
    { text: BOX_OPTIONAL, required: false, version: V(2), by: null, ticked: false },
  ]);
  expect((await db().jobCardCheckIn.findUniqueOrThrow({ where: { jobCardId: S.jobId } })).termsVersion).toBe(V(2));

  // The Save button is part of the page, not floating over it, at both phone sizes.
  for (const size of [{ width: 390, height: 844 }, { width: 360, height: 740 }]) {
    await page.setViewportSize(size);
    await open(page, `${S.jobUrl}/check-in`);
    const bar = page.getByTestId('check-in-save-bar');
    await expect(bar).toBeVisible();
    expect(await bar.evaluate((el) => { for (let e: Element | null = el; e; e = e.parentElement) { const p = getComputedStyle(e).position; if (p === 'fixed' || p === 'sticky') return p; } return 'static'; })).toBe('static');
    expect(await fieldsUncovered(page, 'check-in-form'), `${size.width}×${size.height}`).toEqual([]);
    // Nothing of the form lies under the bar either.
    const overlap = await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="check-in-save-bar"]')!.getBoundingClientRect();
      const y = window.scrollY;
      return [...document.querySelectorAll<HTMLElement>('[data-testid="check-in-form"] input:not([type=hidden]), [data-testid="check-in-form"] textarea, [data-testid="check-in-form"] select')]
        .map((el) => el.getBoundingClientRect()).filter((r) => r.width > 1 && r.height > 1)
        .filter((r) => r.top + y < bar.bottom + y && r.bottom + y > bar.top + y && r.left < bar.right && r.right > bar.left).length;
    });
    expect(overlap, 'fields under the Save button').toBe(0);
    // Scrolled to the end, the floating assistant launcher lies over no control (here and on the walk-in).
    expect(await underLauncher(page), `check-in ${size.width}`).toEqual([]);
    await open(page, '/workshop/walk-in');
    expect(await underLauncher(page), `walk-in ${size.width}`).toEqual([]);
  }
});

test('photo captions wrap by word on a small phone; tapping a photo opens the viewer, which swipes to the next', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await as(page, DESK);
  await open(page, `${S.jobUrl}/check-in`);
  await page.getByTestId('photo-input-front').setInputFiles(await photo(page, '#336699'));
  await expect(page.getByTestId('guided-front')).toHaveAttribute('data-done', 'yes', { timeout: 30_000 });
  await page.getByTestId('photo-input-dashboard').setInputFiles(await photo(page, '#993333'));
  await expect(page.getByTestId('guided-dashboard')).toHaveAttribute('data-done', 'yes', { timeout: 30_000 });
  const photos = page.getByTestId('job-card-photos').getByTestId('photo');
  await expect(photos).toHaveCount(2);

  // Each caption is wide enough to read; its name sits on one or two lines, never one letter per line.
  const captions = await page.getByTestId('photo-caption').evaluateAll((els) => els.map((el) => ({
    width: el.getBoundingClientRect().width,
    nameLines: el.querySelector('span')!.getClientRects().length,
    text: el.textContent ?? '',
  })));
  expect(captions).toHaveLength(2);
  for (const c of captions) {
    expect(c.width, c.text).toBeGreaterThan(100);
    expect(c.nameLines, c.text).toBeLessThanOrEqual(2);
  }

  await photos.first().getByTestId('photo-open').click();
  const viewer = page.getByTestId('photo-viewer');
  await expect(viewer).toBeVisible();
  await expect(page.getByTestId('photo-viewer-count')).toHaveText('1 of 2');
  const box = (await viewer.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(359);
  // A swipe to the left: the next photo.
  await viewer.evaluate((el) => {
    const t = (x: number) => new Touch({ identifier: 1, target: el, clientX: x, clientY: 300 });
    el.dispatchEvent(new TouchEvent('touchstart', { touches: [t(300)], changedTouches: [t(300)], bubbles: true }));
    el.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [t(80)], bubbles: true }));
  });
  await expect(page.getByTestId('photo-viewer-count')).toHaveText('2 of 2');
  await page.getByRole('button', { name: 'Previous photo' }).click();
  await expect(page.getByTestId('photo-viewer-count')).toHaveText('1 of 2');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('photo-viewer-count')).toHaveText('2 of 2');
  await expect(page.getByTestId('photo-viewer-caption')).toContainText('Dashboard');
  await viewer.getByRole('button', { name: 'Close' }).click();
  await expect(viewer).toHaveCount(0);
});

test('the printed Job Order: the ticks with who and when, the Terms of its version; no empty fields, no lights that were off, no unmarked items', async ({ page }) => {
  await as(page, DESK);
  await page.addInitScript(() => { window.print = () => undefined; });
  const res = await page.goto(`/print/job-cards/${S.jobId}/check-in`);
  expect(res?.status()).toBe(200);
  const ticks = page.getByTestId('print-ticks');
  await expect(ticks).toContainText(BOX_REQUIRED);
  await expect(ticks).toContainText(`Ticked by ${DESK.name}`);
  await expect(ticks).toContainText('Not ticked');
  const terms = page.getByTestId('document-terms');
  await expect(terms).toHaveAttribute('data-terms-version', String(V(2)));
  await expect(terms).toContainText(`TERMS AND CONDITIONS (VERSION ${V(2)})`);
  await expect(terms).toContainText(TERM_A);
  await expect(terms).toContainText(NOTE_A);

  const fields = page.getByTestId('print-fields');
  await expect(fields).toContainText('CUSTOMER');
  await expect(fields).toContainText('51,300');
  await expect(fields).not.toContainText('VIN');
  await expect(fields).not.toContainText('ENGINE CAPACITY');
  const lights = page.getByTestId('print-lights');
  await expect(lights).toContainText('Check engine');
  for (const off of ['ABS', 'Airbag', 'Oil pressure', 'Others']) await expect(lights).not.toContainText(off);
  await expect(page.getByTestId('print-inventory')).not.toContainText('Other');
  // No fuel level was recorded: no fuel boxes (the blank paper form keeps them).
  await expect(page.getByTestId('print-fuel')).toHaveCount(0);
  // One letterhead block, not repeated.
  await expect(page.getByTestId('letterhead-block')).toHaveCount(1);
  await expect(page.getByTestId('letterhead-block')).toContainText('REGISTERED BUSINESS');
});

test('the customer ticks the box left open in the Client Portal; a colleague\'s form opened before that does not clear it', async ({ page, browser }) => {
  // A colleague opens the check-in before the customer ticks.
  const deskContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const desk = await deskContext.newPage();
  await as(desk, DESK);
  await open(desk, `${S.jobUrl}/check-in`);
  await expect(desk.getByTestId('tick-1').locator('input[type=checkbox]')).not.toBeChecked();

  await customerSignedIn(page, PORTAL_CUSTOMER);
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${S.jobId}`);
  const ticks = page.getByTestId('portal-ticks');
  await expect(ticks.getByTestId('portal-tick-0')).toContainText('Ticked at the workshop');
  await expect(ticks.getByTestId('portal-tick-0')).not.toContainText(DESK.name);
  await ticks.getByTestId('portal-tick-1').getByRole('button', { name: 'Tick: I agree' }).click();
  await expect(ticks.getByTestId('portal-tick-1')).toContainText('Ticked by you');
  const row = await db().jobCardCheckInTick.findUniqueOrThrow({ where: { jobCardId_position: { jobCardId: S.jobId, position: 1 } } });
  expect(row.tickedByCustomer).toBe(true);
  expect(row.tickedAt).not.toBeNull();
  expect(row.text).toBe(BOX_OPTIONAL);

  // The colleague's form, opened before the tick, is saved: the customer's tick stays, and the colleague's own.
  const deskForm = desk.getByTestId('check-in-form');
  await deskForm.getByRole('button', { name: 'Save the Job Order' }).click();
  await expect(deskForm.getByText('Job Order saved.')).toBeVisible();
  const kept = await db().jobCardCheckInTick.findMany({ where: { jobCardId: S.jobId }, orderBy: { position: 'asc' }, select: { tickedAt: true, tickedByCustomer: true } });
  expect(kept.map((t) => ({ ticked: Boolean(t.tickedAt), byCustomer: t.tickedByCustomer }))).toEqual([{ ticked: true, byCustomer: false }, { ticked: true, byCustomer: true }]);
  // Opened again, the box shows the customer's tick, which a colleague cannot untick.
  await open(desk, `${S.jobUrl}/check-in`);
  const box = desk.getByTestId('tick-1');
  await expect(box.locator('input[type=checkbox]')).toBeChecked();
  await expect(box.locator('input[type=checkbox]')).toBeDisabled();
  await expect(box).toContainText('Ticked by the customer in their portal.');
  await deskContext.close();
});

test('a private client\'s name reaches no staff page through the ticks: the raw HTML and the page data, for the Front Desk, the Manager and Finance', async ({ page }) => {
  // The portal customer, made private for this test (numbered as the app numbers one), then put back as they were.
  const c = await db().customer.findUniqueOrThrow({ where: { email: PORTAL_CUSTOMER.email }, select: { id: true, organisationId: true, isPrivate: true, privateNumber: true } });
  const n = c.privateNumber ?? Number((await db().$queryRaw<{ seq: number }[]>`UPDATE "organisations" SET "privateClientSeq" = "privateClientSeq" + 1 WHERE "id" = ${c.organisationId} RETURNING "privateClientSeq" AS seq`)[0]!.seq);
  await db().customer.update({ where: { id: c.id }, data: { isPrivate: true, privateNumber: n } });
  const named = new RegExp(`tickedByName\\\\?"\\s*:\\s*\\\\?"${PORTAL_CUSTOMER.name}`);
  try {
    const pages = [`${S.jobUrl}/check-in`, S.jobUrl, `/print/job-cards/${S.jobId}/check-in`];
    for (const role of ['receptionist', 'workshop-manager', 'finance-officer']) {
      await as(page, role);
      for (const url of pages) {
        for (const headers of [{}, { RSC: '1' }] as Record<string, string>[]) {
          const body = await (await page.request.get(url, { headers, timeout: 60_000, maxRetries: 3 })).text();
          const where = `${role} ${url} ${headers.RSC ? 'page data' : 'HTML'}`;
          expect(body.includes(PORTAL_CUSTOMER.name), where).toBe(false);
          expect(body.includes(PORTAL_CUSTOMER.email), where).toBe(false);
        }
      }
    }
    // The Front Desk's check-in has the customer's tick, with no name.
    await as(page, DESK);
    const data = await (await page.request.get(`${S.jobUrl}/check-in`, { headers: { RSC: '1' }, timeout: 60_000, maxRetries: 3 })).text();
    expect(data).toMatch(/"tickedByCustomer":true,"tickedByName":null/);
    // The MD may see the client; the tick still carries no name.
    await as(page, P3_MD);
    for (const url of pages) {
      for (const headers of [{}, { RSC: '1' }] as Record<string, string>[]) expect((await (await page.request.get(url, { headers, timeout: 60_000, maxRetries: 3 })).text()), `MD ${url}`).not.toMatch(named);
    }
  } finally {
    await db().customer.update({ where: { id: c.id }, data: { isPrivate: c.isPrivate, privateNumber: c.privateNumber } });
  }
});

test('the estimate email and the approval screen carry "By approving you agree…" and the Terms; the approval notes the version', async ({ page, request }) => {
  await page.setViewportSize({ width: 1366, height: 860 });
  const plate = (await freshVehicle('P3E', { customerEmail: PORTAL_CUSTOMER.email })).plate;
  S.estUrl = await jobCardReadyForEstimate(page, { plate, customer: PORTAL_CUSTOMER.name, complaint: 'Brakes squeal' });
  S.estId = await jobCardIdFromUrl(S.estUrl);
  await as(page, 'workshop-supervisor');
  await open(page, S.estUrl);
  await addLine(page, { type: 'LABOUR', description: 'Brake service labour', price: 15000 });
  await submitEstimate(page);
  await supervisorApprovesEstimate(page);
  await as(page, 'workshop-manager');
  await open(page, S.estUrl);
  await managerApprovesEstimate(page);
  const since = Date.now();
  await as(page, 'receptionist');
  await open(page, S.estUrl);
  await notifyCustomer(page);
  expect((await db().estimate.findUniqueOrThrow({ where: { jobCardId: S.estId }, select: { termsVersion: true } })).termsVersion).toBe(V(2));

  const mail = await latestMail(request, PORTAL_CUSTOMER.email, /^Your estimate is ready/, { since });
  const text = mail.html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
  expect(text).toContain('By approving you agree to our Terms and Conditions.');
  expect(text).toContain(`Terms and Conditions (version ${V(2)})`);
  expect(text).toContain(TERM_A);
  expect(text).toContain(NOTE_A);

  await page.setViewportSize({ width: 390, height: 844 });
  await customerSignedIn(page, PORTAL_CUSTOMER);
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${S.estId}`);
  const answer = page.getByTestId('estimate-answer').filter({ visible: true });
  const shown = answer.getByTestId('customer-terms');
  await expect(shown.getByTestId('terms-agree-line')).toHaveText('By approving you agree to our Terms and Conditions.');
  await expect(shown).toContainText(TERM_A);
  await expect(shown).toHaveAttribute('data-terms-version', String(V(2)));
  await answer.getByRole('button', { name: 'Approve the estimate' }).click();
  await expect(page.getByTestId('estimate-answer-done')).toBeVisible();
  const est = await db().estimate.findUniqueOrThrow({ where: { jobCardId: S.estId }, select: { customerApprovedAt: true, customerApprovedVia: true, customerApprovedTermsVersion: true } });
  expect(est.customerApprovedAt).not.toBeNull();
  expect(est.customerApprovedVia).toBe('PORTAL');
  expect(est.customerApprovedTermsVersion).toBe(V(2));
});

test('the receipt and the invoice: PDFs, the printed copies, the client portal and the WhatsApp /d/ view print the Terms', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1366, height: 860 });
  await as(page, 'finance-officer');
  await open(page, S.estUrl);
  // The estimate's PDF (as attached to its email) prints the Terms it was sent with.
  const estimatePdf = await staffPdf(page, 'ESTIMATE', S.estId);
  expect(estimatePdf).toContain('By approving you agree to our Terms and Conditions.');
  expect(estimatePdf).toContain(`TERMS AND CONDITIONS (VERSION ${V(2)})`);
  await recordPayment(page, 'DEPOSIT');
  const payment = await db().payment.findFirstOrThrow({ where: { jobCardId: S.estId }, orderBy: { recordedAt: 'desc' }, select: { id: true, termsVersion: true } });
  S.paymentId = payment.id;
  expect(payment.termsVersion).toBe(V(2));
  const receipt = await staffPdf(page, 'RECEIPT', S.paymentId);
  expect(receipt).toContain(`TERMS AND CONDITIONS (VERSION ${V(2)})`);
  expect(receipt).toContain(TERM_A2);

  // The work is finished (the steps in between are other specs'): Finance issues the invoice.
  await db().jobCard.update({ where: { id: S.estId }, data: { status: 'COMPLETED', completedAt: new Date() } });
  await open(page, S.estUrl);
  await page.getByRole('button', { name: 'Issue invoice' }).filter({ visible: true }).click();
  await expect.poll(async () => (await db().invoice.findUnique({ where: { jobCardId: S.estId }, select: { id: true } }))?.id ?? '', { timeout: 30_000 }).not.toBe('');
  const invoice = await db().invoice.findUniqueOrThrow({ where: { jobCardId: S.estId }, select: { id: true, termsVersion: true, organisationId: true } });
  S.invoiceId = invoice.id;
  expect(invoice.termsVersion).toBe(V(2));
  const pdf = await staffPdf(page, 'INVOICE', S.invoiceId);
  expect(pdf).toContain('By approving you agree to our Terms and Conditions.');
  expect(pdf).toContain(`TERMS AND CONDITIONS (VERSION ${V(2)})`);
  expect(pdf).toContain(TERM_A);
  // The customer's groups only: never the workshop's own kinds of line.
  for (const internal of ['STORE_PART', 'INTERNAL_JOB', 'Internal job', 'Store part']) expect(pdf).not.toContain(internal);

  await page.addInitScript(() => { window.print = () => undefined; });
  await page.goto(`/print/invoices/${S.invoiceId}`);
  await expect(page.getByTestId('document-terms')).toHaveAttribute('data-terms-version', String(V(2)));
  await page.goto(`/print/receipts/${S.paymentId}`);
  await expect(page.getByTestId('document-terms')).toHaveAttribute('data-terms-version', String(V(2)));

  // The WhatsApp link opens the customer's copy, with the Terms.
  const finance = await db().user.findUniqueOrThrow({ where: { email: who('finance-officer').email }, select: { id: true } });
  const anon = await playwrightRequest.newContext({ baseURL });
  try {
    for (const [kind, recordId] of [['INVOICE', S.invoiceId], ['RECEIPT', S.paymentId]] as const) {
      const { token, tokenHash } = newDocumentToken();
      await db().documentLink.create({ data: { organisationId: invoice.organisationId, kind, recordId, tokenHash, expiresAt: new Date(Date.now() + 86_400_000), createdById: finance.id } });
      const res = await anon.get(new URL(documentLinkUrl(baseURL ?? '', token)).pathname, { maxRedirects: 0 });
      expect(res.status(), kind).toBe(200);
      expect(pdfText(await res.body()), kind).toContain(`TERMS AND CONDITIONS (VERSION ${V(2)})`);
    }
  } finally {
    await anon.dispose();
  }

  await customerSignedIn(page, PORTAL_CUSTOMER);
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${S.estId}/invoice`);
  await expect(page.locator('#customer-invoice').getByTestId('customer-terms')).toHaveAttribute('data-terms-version', String(V(2)));
  await page.goto(`${WEB}/customer-portal/dashboard/services/jc/${S.estId}/receipt/${S.paymentId}`);
  await expect(page.getByTestId('customer-receipt').getByTestId('customer-terms')).toContainText(TERM_A);
});

test('the MD saves the Terms as version 3; the earlier invoice still prints version 2', async ({ page }) => {
  await as(page, P3_MD);
  await open(page, '/organisation/documents');
  const terms = page.getByTestId('document-terms-form');
  await terms.getByLabel('Point 1', { exact: true }).fill(TERM_B);
  await terms.getByTestId('save-document-terms').click();
  await expect(page.getByTestId('document-settings-saved')).toContainText(`Saved as version ${V(3)}.`);
  await expect(page.getByTestId('document-settings-history').getByTestId(`history-version-${V(3)}`)).toBeVisible();

  await as(page, 'finance-officer');
  const pdf = await staffPdf(page, 'INVOICE', S.invoiceId);
  expect(pdf).toContain(`TERMS AND CONDITIONS (VERSION ${V(2)})`);
  expect(pdf).toContain(TERM_A);
  expect(pdf).not.toContain(TERM_B);
  expect(pdf).not.toContain(`(VERSION ${V(3)})`);
  // The Job Order too keeps its own version.
  await page.addInitScript(() => { window.print = () => undefined; });
  await as(page, DESK);
  await page.goto(`/print/job-cards/${S.jobId}/check-in`);
  await expect(page.getByTestId('document-terms')).toHaveAttribute('data-terms-version', String(V(2)));
  await expect(page.getByTestId('document-terms')).not.toContainText(TERM_B);

  // The Job Card printout, once the MD has released the vehicle: the Terms of the invoice's version on both
  // copies, signed by the person who released it, and no empty fields.
  const md = await db().user.findUniqueOrThrow({ where: { email: P3_MD.email }, select: { id: true } });
  await db().jobCard.update({ where: { id: S.estId }, data: { status: 'CHECKED_OUT', checkedOutAt: new Date(), collectedByName: 'Ada Collector' } });
  await db().jobCardRelease.create({ data: { jobCardId: S.estId, releasedById: md.id, releasedByName: P3_MD.name, collectedByName: 'Ada Collector' } });
  await as(page, P3_MD);
  for (const variant of ['', '?variant=client']) {
    await page.goto(`/print/job-cards/${S.estId}${variant}`);
    const terms = page.getByTestId('document-terms');
    await expect(terms, variant).toHaveAttribute('data-terms-version', String(V(2)));
    await expect(terms).toContainText(TERM_A);
    // The first visit shows the splash for a moment: wait for the page under it.
    await expect(page.getByText('Released By (Workshop)', { exact: true })).toBeVisible();
    const text = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    expect(text).toContain(`Released By (Workshop) ${P3_MD.name}`);
    expect(text).not.toMatch(/TECHNICIAN IN CHARGE —|collected by —|by —/);
    // The workshop's own kinds of line, on its own copy only.
    if (variant) expect(text).not.toMatch(/External Part|External Job/);
  }
});
