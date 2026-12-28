import { test, expect, type Locator, type Page } from '@playwright/test';
import { E2E_PASSWORD, PORTAL_CUSTOMER, who } from './people';
import { signIn, uniq } from './helpers';
import { db } from './db';
import { portal, websiteUp } from './customer';

/**
 * Typing before the page is live (Phase 4, round 6). On a slow phone a person can start typing in a form the server
 * has drawn before the page's own scripts have loaded. The page's script is held back here (the rest of the app loads
 * as usual, so the menu and the live counts above the page are running), the person types, and then the script is let
 * through. What they typed must still be there, and the parts that follow a field (the staff form's button follows
 * the work email; the WhatsApp tick follows the phone; the Client Portal sign-in keeps its fields in the page) must
 * agree with it, on screen and once saved.
 *
 * Before the fix: the live counts above the page changed while the page was not yet live, the browser threw that part
 * of the page away and drew it again, and the typed name was gone ("Please fill out this field", nothing saved). And a
 * work email typed early was kept in the box while the button still said "Add staff record".
 *
 * No retries and no fixed waits: each step waits for a named event (the page's script asked for, the counts asked for,
 * the field taken over by the page, the early typing handed over).
 */

test.describe.configure({ mode: 'serial' });

/** Holds back the scripts whose path matches until release(); counts how many were held. */
async function holdScripts(page: Page, path: RegExp) {
  let holding = true;
  const waiting: (() => void)[] = [];
  const seen: string[] = [];
  await page.route((u) => path.test(decodeURIComponent(u.pathname)), async (route) => {
    seen.push(decodeURIComponent(new URL(route.request().url()).pathname));
    if (holding) await new Promise<void>((go) => waiting.push(go));
    await route.continue();
  });
  return {
    seen,
    release: () => { holding = false; waiting.splice(0).forEach((go) => go()); },
  };
}

/** Whether the page has taken this field over (it marks the field with its own properties). */
const isLive = (field: Locator) => field.evaluate((el) => Object.keys(el).some((k) => k.startsWith('__reactProps$')));

/** After release: the field is taken over by the page, and the typing done before that has been handed over. */
async function untilLive(page: Page, field: Locator) {
  await expect.poll(() => isLive(field), { message: 'the page takes the field over', timeout: 30_000 }).toBe(true);
  await page.waitForFunction(() => {
    const left = (window as unknown as { __ejoEarlyTyping?: () => number }).__ejoEarlyTyping;
    return !left || left() === 0;
  }, undefined, { timeout: 30_000 });
}

test('Add a staff member: typed before the page is live, the name stays, the button follows the email, and that is what is saved', async ({ page }) => {
  const tag = uniq();
  const name = `Early Typist ${tag}`;
  const email = `early.typist.${tag.toLowerCase()}@e2e.test`;
  await signIn(page, who('administrator').email, E2E_PASSWORD);

  const held = await holdScripts(page, /\/_next\/static\/chunks\/app\/\(app\)\/users\/new\/page-/);
  const pulse = page.waitForResponse((r) => r.url().includes('/api/live/pulse'));
  await page.goto('/users/new', { waitUntil: 'commit' });
  const form = page.locator('#add-staff').filter({ visible: true });
  const nameField = form.getByLabel('Full name');
  const emailField = form.getByLabel('Work email');
  await expect(nameField).toBeVisible();
  expect(await isLive(nameField), 'the form is on screen but not live yet').toBe(false);

  await nameField.pressSequentially(name);
  await emailField.pressSequentially(email);
  await pulse; // the app around the page is live and has asked for news
  expect(held.seen.length, "the page's own script was held back").toBeGreaterThan(0);
  expect(await isLive(nameField), 'still not live while its script is held').toBe(false);

  held.release();
  await untilLive(page, nameField);
  await expect(nameField, 'the name typed early is still there').toHaveValue(name);
  await expect(emailField).toHaveValue(email);
  await expect(form.getByRole('button', { name: 'Add and send the welcome email' }), 'the button follows the email typed early').toBeVisible();
  await expect(form.getByText('They get a login and set their own password.')).toBeVisible();

  await form.getByRole('textbox', { name: 'First role' }).fill('Technician');
  await page.getByRole('option', { name: 'Technician' }).first().click();
  await form.getByRole('button', { name: 'Add and send the welcome email' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Staff member added' })).toBeVisible();
  const saved = await db().user.findUniqueOrThrow({ where: { email }, select: { fullName: true } });
  expect(saved.fullName, 'saved as typed').toBe(name);
});

test('Register a customer: typed before the page is live, the name and phone stay, the WhatsApp tick follows the phone, and that is what is saved', async ({ page }) => {
  const tag = uniq();
  const name = `Early Customer ${tag}`;
  const email = `early.customer.${tag.toLowerCase()}@e2e.test`;
  await signIn(page, who('receptionist').email, E2E_PASSWORD);

  const held = await holdScripts(page, /\/_next\/static\/chunks\/app\/\(app\)\/crm\/page-/);
  const pulse = page.waitForResponse((r) => r.url().includes('/api/live/pulse'));
  await page.goto('/crm?register=1', { waitUntil: 'commit' });
  const form = page.locator('#register').filter({ visible: true });
  const nameField = form.locator('input[name="fullName"]');
  await expect(nameField).toBeVisible();
  expect(await isLive(nameField), 'the form is on screen but not live yet').toBe(false);
  await expect(form.getByTestId('whatsapp-consent')).not.toBeChecked();

  await nameField.pressSequentially(name);
  await form.locator('input[name="phone"]').pressSequentially('0800 000 0791');
  await form.locator('input[name="email"]').pressSequentially(email);
  await pulse;
  expect(held.seen.length, "the page's own script was held back").toBeGreaterThan(0);
  expect(await isLive(nameField), 'still not live while its script is held').toBe(false);

  held.release();
  await untilLive(page, nameField);
  await expect(nameField, 'the name typed early is still there').toHaveValue(name);
  await expect(form.locator('input[name="phone"]')).toHaveValue('0800 000 0791');
  await expect(form.getByTestId('whatsapp-consent'), 'the WhatsApp tick follows the phone typed early').toBeChecked();

  await form.getByRole('button', { name: 'Register customer' }).click();
  await page.waitForURL(/\/crm\/customers\/[^/?]+\?status=registered/);
  const saved = await db().customer.findUniqueOrThrow({ where: { email }, select: { fullName: true, phone: true, whatsappOptIn: true } });
  expect(saved.fullName).toContain(`Customer ${tag}`);
  expect(saved.phone?.replace(/\D/g, '')).toBe('08000000791');
  expect(saved.whatsappOptIn, 'saved as shown').toBe(true);
});

test('Sign in: typed before the page is live, it signs in', async ({ page }) => {
  const held = await holdScripts(page, /\/_next\/static\/chunks\/app\/\(auth\)\/login\/page-/);
  const asked = page.waitForRequest((r) => decodeURIComponent(r.url()).includes('/app/(auth)/login/page-'));
  await page.goto('/login', { waitUntil: 'commit' });
  const emailField = page.getByLabel('Work email');
  await expect(emailField).toBeVisible();
  expect(await isLive(emailField), 'the form is on screen but not live yet').toBe(false);
  await emailField.pressSequentially(who('receptionist').email);
  await page.getByLabel('Password', { exact: true }).pressSequentially(E2E_PASSWORD);
  await asked;
  expect(held.seen.length, "the page's own script was held back").toBeGreaterThan(0);

  held.release();
  await untilLive(page, emailField);
  await expect(emailField).toHaveValue(who('receptionist').email);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/dashboard/);
});

test('Client Portal sign-in: typed before the page is live, the customer is signed in', async ({ page, request }) => {
  test.skip(!(await websiteUp(request)) && !process.env.CI, 'the Client Portal is not running here');
  const held = await holdScripts(page, /\/_next\/static\/chunks\/app\/customer-portal\/page-/);
  const asked = page.waitForRequest((r) => decodeURIComponent(r.url()).includes('/app/customer-portal/page-'));
  await page.goto(portal(), { waitUntil: 'commit' });
  const form = page.getByTestId('customer-sign-in-form').filter({ visible: true });
  const emailField = form.getByLabel('Email');
  await expect(emailField).toBeVisible();
  expect(await isLive(emailField), 'the form is on screen but not live yet').toBe(false);
  await emailField.pressSequentially(PORTAL_CUSTOMER.email);
  await form.getByLabel('Password', { exact: true }).pressSequentially(PORTAL_CUSTOMER.password);
  await asked;
  expect(held.seen.length, "the page's own script was held back").toBeGreaterThan(0);

  held.release();
  await untilLive(page, emailField);
  await expect(emailField).toHaveValue(PORTAL_CUSTOMER.email);
  await form.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/customer-portal\/dashboard/);
});

/**
 * Watches what the early-typing script does: every event the page is sent that the person did not make (the
 * script tells the page by sending such events), and whether its 100 ms check is running.
 */
async function watchTheScript(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __made: string[]; __checks: number; __checking: number };
    w.__made = []; w.__checks = 0; w.__checking = 0;
    for (const type of ['input', 'change', 'click']) {
      window.addEventListener(type, (e) => {
        const t = e.target as HTMLInputElement;
        if (!e.isTrusted && t && t.tagName) w.__made.push(`${type} ${t.name || t.id || t.tagName}`);
      }, true);
    }
    const set = window.setInterval.bind(window);
    const clear = window.clearInterval.bind(window);
    const ids = new Set<number>();
    window.setInterval = ((fn: TimerHandler, ms?: number, ...rest: unknown[]) => {
      const id = set(fn, ms, ...rest);
      if (typeof fn === 'function' && fn.name === 'tick') { ids.add(id); w.__checks++; w.__checking++; }
      return id;
    }) as typeof window.setInterval;
    window.clearInterval = ((id?: number) => {
      if (id !== undefined && ids.delete(id)) w.__checking--;
      clear(id);
    }) as typeof window.clearInterval;
  });
  return async () => page.evaluate(() => {
    const w = window as unknown as { __made: string[]; __checks: number; __checking: number; __ejoEarlyTyping?: () => number };
    return { made: [...w.__made], checks: w.__checks, checking: w.__checking, noted: w.__ejoEarlyTyping ? w.__ejoEarlyTyping() : -1 };
  });
}

test('Nobody types before the page is live: the early-typing script does nothing at all', async ({ page }) => {
  const seen = await watchTheScript(page);
  await page.goto('/login');
  const emailField = page.getByLabel('Work email');
  await expect.poll(() => isLive(emailField), { timeout: 30_000 }).toBe(true);
  await emailField.pressSequentially(who('receptionist').email);
  await page.getByLabel('Password', { exact: true }).pressSequentially(E2E_PASSWORD);
  expect(await seen(), 'sign-in: no check started, nothing noted, no event sent').toEqual({ made: [], checks: 0, checking: 0, noted: 0 });
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/dashboard/);

  await page.goto('/crm?register=1');
  const form = page.locator('#register').filter({ visible: true });
  const nameField = form.locator('input[name="fullName"]');
  await expect.poll(() => isLive(nameField), { timeout: 30_000 }).toBe(true);
  await nameField.pressSequentially(`Late Customer ${uniq()}`);
  await form.locator('input[name="phone"]').pressSequentially('0800 000 0793');
  await expect(form.getByTestId('whatsapp-consent'), 'the page itself follows the phone').toBeChecked();
  await form.getByTestId('whatsapp-consent').uncheck();
  expect(await seen(), 'no check started, nothing noted, no event sent').toEqual({ made: [], checks: 0, checking: 0, noted: 0 });
});

test('Once the early typing is handed over, the script does nothing more', async ({ page }) => {
  const tag = uniq();
  await signIn(page, who('receptionist').email, E2E_PASSWORD);
  const seen = await watchTheScript(page);
  const held = await holdScripts(page, /\/_next\/static\/chunks\/app\/\(app\)\/crm\/page-/);
  const pulse = page.waitForResponse((r) => r.url().includes('/api/live/pulse'));
  await page.goto('/crm?register=1', { waitUntil: 'commit' });
  const form = page.locator('#register').filter({ visible: true });
  const nameField = form.locator('input[name="fullName"]');
  await expect(nameField).toBeVisible();
  expect(await isLive(nameField), 'the form is on screen but not live yet').toBe(false);
  await nameField.pressSequentially(`Settled Customer ${tag}`);
  await form.locator('input[name="phone"]').pressSequentially('0800 000 0794');
  await pulse;
  held.release();
  await untilLive(page, nameField);
  await expect(form.getByTestId('whatsapp-consent'), 'the tick follows the phone typed early').toBeChecked();

  const handedOver = await seen();
  expect(handedOver.checks, 'one check, started by the early typing').toBe(1);
  expect(handedOver.checking, 'and stopped once it was handed over').toBe(0);
  expect(handedOver.noted).toBe(0);

  // The page is live and settled: typing, ticking and choosing now is the page's alone.
  await nameField.press('End');
  await nameField.pressSequentially(' Jr');
  await form.locator('input[name="email"]').pressSequentially(`settled.${tag.toLowerCase()}@e2e.test`);
  await form.getByTestId('whatsapp-consent').uncheck();
  await form.locator('input[name="phone"]').fill('0800 000 0795');
  expect(await seen(), 'nothing more after it let go').toEqual(handedOver);
  await expect(nameField).toHaveValue(`Settled Customer ${tag} Jr`);
});

test('Sign in: a password the browser fills in before the page is live signs in, and the script keeps no copy of it', async ({ page }) => {
  const seen = await watchTheScript(page);
  const logged: string[] = [];
  page.on('console', (m) => logged.push(m.text()));
  const held = await holdScripts(page, /\/_next\/static\/chunks\/app\/\(auth\)\/login\/page-/);
  const asked = page.waitForRequest((r) => decodeURIComponent(r.url()).includes('/app/(auth)/login/page-'));
  await page.goto('/login', { waitUntil: 'commit' });
  const emailField = page.getByLabel('Work email');
  const passwordField = page.getByLabel('Password', { exact: true });
  await expect(emailField).toBeVisible();
  expect(await isLive(emailField), 'the form is on screen but not live yet').toBe(false);
  // As a browser's own autofill does: both boxes filled at once, each with an input and a change event.
  await page.evaluate(([email, password]) => {
    for (const [sel, value] of [['#email', email], ['#password', password]] as const) {
      const el = document.querySelector<HTMLInputElement>(sel)!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }, [who('receptionist').email, E2E_PASSWORD]);
  await asked;
  held.release();
  await untilLive(page, emailField);
  await expect(emailField).toHaveValue(who('receptionist').email);
  await expect(passwordField).toHaveValue(E2E_PASSWORD);
  expect((await seen()).checking, 'the script let go').toBe(0);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/dashboard/);
  expect(logged.filter((l) => l.includes(E2E_PASSWORD)), 'the password is never logged').toEqual([]);
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  expect(stored.includes(E2E_PASSWORD), 'nor kept in the browser').toBe(false);
});
