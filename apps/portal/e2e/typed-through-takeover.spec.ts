import { test, expect, type CDPSession, type Locator, type Page } from '@playwright/test';
import { E2E_PASSWORD, P4_ADMIN, PORTAL_CUSTOMER, who } from './people';
import { signIn, uniq } from './helpers';
import { db } from './db';
import { portal, websiteUp } from './customer';

/**
 * Typing right through the moment the page goes live (Phase 4, round 8). Nothing is held back here: the connection
 * is slow (a phone on a weak network), the person starts typing as soon as the form is on screen and keeps typing
 * steadily, without a pause, across several fields, until well after the page has taken the form over. Every letter
 * must be on screen and in the saved record, in order.
 *
 * Before the fix: the early-typing script stopped following a field the moment the page took it over and then told
 * the page the value from just before; the letters typed in between were removed ("Early messa…ody", "Earlylaint
 * text"), and the garbled text was saved without a warning. And telling the make after the model had been typed made
 * the page empty the model ("Accord" saved as "d").
 *
 * No retries and no fixed waits: the test types in short bursts and checks after each burst whether the page has
 * taken the field over; it proves that it started before and went on after that moment.
 */

test.describe.configure({ mode: 'serial' });

// The Administrator (Front Desk) checks the walk-in in; switched on for this file only, like the other Phase 4 tests.
test.beforeAll(async () => { await db().user.updateMany({ where: { email: P4_ADMIN.email }, data: { isActive: true } }); });
test.afterAll(async () => { await db().user.updateMany({ where: { email: P4_ADMIN.email }, data: { isActive: false } }); });

/** A phone on a weak network: every request is slow and the processor is slower, so the page goes live while the person is typing. */
async function slowNetwork(page: Page): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  // As on a first visit: the page's scripts come over the slow network too, not from the cache of the sign-in.
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: 120 * 1024, uploadThroughput: 60 * 1024 });
  // A phone's processor: taking the page over takes a while, as it does on the phones the workshop uses.
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  return cdp;
}

const isLive = (field: Locator) => field.evaluate((el) => Object.keys(el).some((k) => k.startsWith('__reactProps$')));

/** Where two texts first differ, for a message that shows the lost letters. */
function firstDifference(want: string, got: string): string {
  let i = 0;
  while (i < want.length && want[i] === got[i]) i++;
  return i === want.length && got.length === want.length ? 'same' : `differs at letter ${i + 1}: typed "${want.slice(Math.max(0, i - 8), i + 8)}", got "${got.slice(Math.max(0, i - 8), i + 8)}"`;
}

/** Asserts the field holds exactly what was typed, letter by letter. */
async function sameLetters(field: Locator, want: string, what: string) {
  const got = await field.inputValue();
  expect(firstDifference(want, got), `${what}: every letter typed is on screen`).toBe('same');
}

/**
 * Types steadily into the fields in order, in bursts of a few letters, with no pause between fields. The last field
 * gets more letters until the page has taken over `watch` and kept it for a while (the early-typing script tells the
 * page 200 to 400 ms after the takeover). Returns what was typed per field, and proof that the typing went through
 * the takeover.
 */
async function typeThroughTakeover(page: Page, watch: Locator, fields: { field: Locator; text: string }[], more: string) {
  const typed: string[] = fields.map(() => '');
  const wasLiveAtStart = await isLive(watch);
  let liveAt = -1;
  let burstsAfterLive = 0;
  const burst = async (k: number, s: string) => {
    await fields[k]!.field.pressSequentially(s, { delay: 35 });
    typed[k] += s;
    const live = await isLive(watch);
    if (live && liveAt < 0) liveAt = Date.now();
    if (liveAt >= 0) burstsAfterLive++;
  };
  for (let k = 0; k < fields.length; k++) {
    for (let i = 0; i < fields[k]!.text.length; i += 4) await burst(k, fields[k]!.text.slice(i, i + 4));
  }
  const last = fields.length - 1;
  for (let n = 0; (liveAt < 0 || Date.now() - liveAt < 1500 || burstsAfterLive < 6) && n < 400; n++) await burst(last, more.slice((n * 4) % more.length, ((n * 4) % more.length) + 4));
  expect(wasLiveAtStart, 'the typing started before the page was live').toBe(false);
  expect(liveAt, 'the page went live while the person was typing').toBeGreaterThan(0);
  return typed;
}

test('Check-in: typing right through the moment the page goes live, every letter is kept on screen and saved', async ({ page }) => {
  test.setTimeout(240_000);
  const tag = uniq();
  await signIn(page, P4_ADMIN.email, E2E_PASSWORD);
  await slowNetwork(page);
  await page.goto('/workshop/walk-in', { waitUntil: 'commit' });
  const form = page.getByTestId('walk-in-form').filter({ visible: true });
  const name = form.locator('input[name=fullName]');
  const phone = form.locator('input[name=phone]');
  const make = form.locator('input[name=make]');
  const model = form.locator('input[name=model]');
  const complaint = form.locator('input[name=complaints]').first();
  await expect(name).toBeVisible({ timeout: 90_000 });

  const typed = await typeThroughTakeover(page, name, [
    { field: name, text: `Through Walkin ${tag}` },
    { field: phone, text: '0803' + String(Date.now()).slice(-7) },
    { field: make, text: 'Honda' },
    { field: model, text: 'Accord' },
    { field: complaint, text: 'Brakes squeal when cold ' },
  ], 'and the steering pulls left at speed ');

  await sameLetters(name, typed[0]!, 'name');
  await sameLetters(make, typed[2]!, 'make');
  await sameLetters(model, typed[3]!, 'model (the page empties it when the make changes)');
  await sameLetters(complaint, typed[4]!, 'complaint');
  expect((await phone.inputValue()).replace(/\D/g, '')).toBe(typed[1]!);

  await form.getByTestId('customer-kind-individual').check({ force: true });
  await form.locator('input[aria-label^="Plate number"]').first().click();
  await page.keyboard.type('T' + String(Date.now()).slice(-5) + 'AB');
  const ticks = form.locator('[data-testid="check-in-ticks"] input[type=checkbox]');
  for (let i = 0; i < (await ticks.count()); i++) await ticks.nth(i).check();
  await form.getByRole('button', { name: 'Check in and open the Job Card' }).click();
  await page.waitForURL(/\/workshop\/job-cards\/[^/?]+\?status=/, { timeout: 120_000 });

  const job = await db().jobCard.findFirstOrThrow({
    where: { customer: { fullName: typed[0] } },
    select: { vehicle: { select: { make: true, model: true } }, complaints: { select: { description: true } } },
  });
  expect(job.vehicle.make, 'make saved as typed').toBe(typed[2]!);
  expect(job.vehicle.model, 'model saved as typed').toBe(typed[3]!);
  const saved = job.complaints.map((c) => c.description).join(' | ');
  expect(firstDifference(typed[4]!.trim(), saved.trim()), 'complaint saved letter by letter').toBe('same');
});

test('Register a customer: typing right through the moment the page goes live, every letter is kept on screen and saved', async ({ page }) => {
  test.setTimeout(240_000);
  const tag = uniq();
  await signIn(page, who('receptionist').email, E2E_PASSWORD);
  await slowNetwork(page);
  await page.goto('/crm?register=1', { waitUntil: 'commit' });
  const form = page.locator('#register').filter({ visible: true });
  const name = form.locator('input[name="fullName"]');
  const phone = form.locator('input[name="phone"]');
  const email = form.locator('input[name="email"]');
  await expect(name).toBeVisible({ timeout: 90_000 });

  const local = `through.${tag.toLowerCase()}.`;
  const typed = await typeThroughTakeover(page, name, [
    { field: name, text: `Through Customer ${tag}` },
    { field: phone, text: '0800 000 0792' },
    { field: email, text: local },
  ], 'abcdefghijklmnopqrstuvwxyz');
  await email.pressSequentially('@e2e.test', { delay: 35 });
  const address = typed[2] + '@e2e.test';

  await sameLetters(name, typed[0]!, 'name');
  await sameLetters(phone, typed[1]!, 'phone');
  await sameLetters(email, address, 'email');
  await expect(form.getByTestId('whatsapp-consent'), 'the WhatsApp tick follows the phone').toBeChecked();

  await form.getByRole('button', { name: 'Register customer' }).click();
  await page.waitForURL(/\/crm\/customers\/[^/?]+\?status=registered/, { timeout: 120_000 });
  const saved = await db().customer.findUniqueOrThrow({ where: { email: address }, select: { fullName: true, phone: true } });
  expect(firstDifference(typed[0]!, saved.fullName), 'name saved letter by letter').toBe('same');
  expect(saved.phone?.replace(/\D/g, '')).toBe('08000000792');
});

test('Client Portal support request: typing right through the moment the page goes live, every letter is kept on screen and saved', async ({ page, request }) => {
  test.skip(!(await websiteUp(request)) && !process.env.CI, 'the Client Portal is not running here');
  test.setTimeout(240_000);
  const tag = uniq();
  const me = await db().customer.findFirstOrThrow({ where: { email: PORTAL_CUSTOMER.email }, select: { id: true } });
  // Earlier runs of this test only: the portal allows 5 requests a day.
  await db().supportTicket.deleteMany({ where: { customerId: me.id, subject: { startsWith: 'Through subject' } } });

  await page.goto(portal(), { waitUntil: 'commit' });
  const signInForm = page.getByTestId('customer-sign-in-form').filter({ visible: true });
  await signInForm.getByLabel('Email').fill(PORTAL_CUSTOMER.email);
  await signInForm.getByLabel('Password', { exact: true }).fill(PORTAL_CUSTOMER.password);
  await signInForm.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/customer-portal\/dashboard/);

  await slowNetwork(page);
  await page.goto(portal('/dashboard/support'), { waitUntil: 'commit' });
  const subject = page.locator('#req-subject');
  const body = page.locator('#req-body');
  // Wait until the form is on screen: while the page streams in, its part sits in a hidden holder first, and keys
  // sent to a box there land nowhere (a person cannot type into it either).
  const opener = page.locator('details').filter({ has: subject }).locator('summary');
  await opener.waitFor({ state: 'visible', timeout: 90_000 });
  if (!(await subject.isVisible())) await opener.click();
  await subject.waitFor({ state: 'visible', timeout: 30_000 });

  const typed = await typeThroughTakeover(page, subject, [
    { field: subject, text: `Through subject ${tag}` },
    { field: body, text: 'Early message body typed while the page goes live ' },
  ], 'and still typing after it is live ');

  await sameLetters(subject, typed[0]!, 'subject');
  await sameLetters(body, typed[1]!, 'Tell us more');
  await page.locator('input[name=about][value=question]').check({ force: true });
  await page.getByTestId('new-support-request').getByRole('button', { name: 'Send my request' }).click();
  await expect.poll(() => db().supportTicket.findFirst({ where: { customerId: me.id, subject: typed[0] }, select: { summary: true } }), { timeout: 60_000 }).not.toBeNull();
  const saved = await db().supportTicket.findFirstOrThrow({ where: { customerId: me.id, subject: typed[0] }, select: { summary: true } });
  const savedBody = saved.summary.slice(saved.summary.indexOf(': ') + 2);
  expect(firstDifference(typed[1]!.trim(), savedBody.trim()), 'Tell us more saved letter by letter').toBe('same');
});
