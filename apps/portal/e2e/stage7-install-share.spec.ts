import { test, expect, devices, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { CUSTOMER, E2E_PASSWORD, INSTALL_DESK, INSTALL_MD, ORGANISATION_NAME, PORTAL_CUSTOMER } from './people';
import { as, latestMail, noSidewaysScroll, open, signIn, signOut, waitOutcome } from './helpers';
import { db, freshVehicle } from './db';
import { WEB, customerSignedIn, websiteUp } from './customer';
import { jobCardInProgress } from './workflows';

/**
 * Stage 7: install as an app, and WhatsApp sharing.
 *  - Both apps' manifests and icons load ("<Brand> Staff", "<Brand> Client").
 *  - /install shows the steps for Android, iPhone and a computer.
 *  - The "Install the app" banner after sign-in, which can be dismissed.
 *  - The service worker keeps no page; sign-in, sign-out and downloads work under it.
 *  - "Send on WhatsApp": a phone shares the real PDF with the message and its
 *    secure link; a computer opens WhatsApp Web with the message and downloads the PDF.
 *  - The staff set-password link on WhatsApp: the same link as the email, offered
 *    to the Front Desk for their invitation and to the MD on Users; the invitation
 *    email carries "Install the app".
 */
const BRAND = ORGANISATION_NAME.trim().split(/\s+/)[0]!;
const STAFF_APP = `${BRAND} Staff`;
const CLIENT_APP = `${BRAND} Client`;
const PORTAL = process.env.E2E_BASE_URL ?? 'http://localhost:3001';

const PHONE = devices['Pixel 7'];
const IPHONE = devices['iPhone 14'];

async function phoneContext(browser: Browser, device: (typeof devices)[string], extra: Parameters<Browser['newContext']>[0] = {}): Promise<BrowserContext> {
  // The device's screen, touch and browser name, in this run's Chromium.
  const { defaultBrowserType: _ignored, ...use } = device as typeof device & { defaultBrowserType?: string };
  return browser.newContext({ ...use, baseURL: PORTAL, ...extra });
}

test.describe('the two apps install', () => {
  test('both manifests and every icon they name load, without signing in', async ({ request }) => {
    const staff = await request.get('/manifest.webmanifest');
    expect(staff.status()).toBe(200);
    const s = await staff.json() as { name: string; short_name: string; start_url: string; scope: string; display: string; icons: { src: string; sizes: string; purpose: string }[] };
    expect(s.name).toBe(STAFF_APP);
    expect(s.short_name).toBe(STAFF_APP);
    expect(s.start_url).toBe('/dashboard');
    expect(s.display).toBe('standalone');
    expect(s.icons.map((i) => i.purpose).sort()).toEqual(['any', 'any', 'maskable', 'maskable', 'monochrome']);
    for (const icon of [...s.icons.map((i) => i.src), '/icons/apple-touch-icon.png']) {
      const res = await request.get(icon);
      expect(res.status(), icon).toBe(200);
      expect(res.headers()['content-type'], icon).toBe('image/png');
    }
    // The service worker and the offline page are plain files (never the sign-in page in their place).
    const sw = await request.get('/sw.js', { maxRedirects: 0 });
    expect(sw.status()).toBe(200);
    expect(sw.headers()['cache-control']).toContain('no-cache');
    expect(await sw.text()).toContain("const OFFLINE_URL = '/offline.html';");
    const offline = await request.get('/offline.html', { maxRedirects: 0 });
    expect(offline.status()).toBe(200);
    expect(await offline.text()).toContain('No connection');

    if (!(await websiteUp(request))) return;
    const client = await request.get(`${WEB}/manifest.webmanifest`);
    expect(client.status()).toBe(200);
    const c = await client.json() as typeof s;
    expect(c.name).toBe(CLIENT_APP);
    expect(c.start_url).toBe('/customer-portal/dashboard');
    expect(c.scope).toBe('/customer-portal');
    for (const icon of c.icons.map((i) => i.src)) expect((await request.get(`${WEB}${icon}`)).status(), icon).toBe(200);
    expect((await request.get(`${WEB}/sw.js`)).status()).toBe(200);
    // The website's short address goes to the Client Portal's Install page.
    const short = await request.get(`${WEB}/install`, { maxRedirects: 0 });
    expect([307, 308]).toContain(short.status());
    expect(short.headers().location).toMatch(/\/customer-portal\/install$/);
  });

  for (const [label, device, os, expectations] of [
    ['Android phone (Chrome)', PHONE, 'android', [/Android \(Chrome\)/, /Tap “Install” below/]],
    ['iPhone (Safari)', IPHONE, 'ios', [/iPhone or iPad/, /Share button/, /“Add to Home Screen”/]],
    ['computer (Chrome)', devices['Desktop Chrome'], 'desktop', [/Computer \(Google Chrome\)/, /install icon at the right end of the address bar/]],
  ] as const) {
    test(`/install shows the steps for an ${label}`, async ({ browser, request }) => {
      const ctx = await phoneContext(browser, device);
      try {
        const page = await ctx.newPage();
        await open(page, '/install');
        await expect(page.getByRole('heading', { level: 1, name: 'Install the app' })).toBeVisible();
        const guide = page.getByTestId('install-guide');
        await expect(guide).toHaveAttribute('data-os', os);
        // textContent: the device label is shown in capitals by the style, not in the words.
        const steps = `${await page.getByTestId('install-device').textContent()} ${await page.getByTestId('install-steps').textContent()}`;
        for (const e of expectations) expect(steps).toMatch(e);
        await expect(page.getByRole('link', { name: 'Go to sign in' })).toBeVisible();
        // The other devices' steps are there too.
        await page.getByText('Steps for other devices').click();
        for (const k of ['android', 'ios', 'desktop']) await expect(page.getByTestId(`install-other-${k}`)).toBeVisible();
        await noSidewaysScroll(page);
        // The Client Portal's Install page, from the address in customer emails.
        if (await websiteUp(request)) {
          await page.goto(`${WEB}/install`);
          await expect(page).toHaveURL(/\/customer-portal\/install$/);
          await expect(page.getByTestId('install-guide')).toHaveAttribute('data-os', os);
          await expect(page.getByTestId('install-steps')).toContainText(CLIENT_APP);
          await noSidewaysScroll(page);
        }
      } finally {
        await ctx.close();
      }
    });
  }
});

test.describe('after sign-in', () => {
  test('the "Install the app" banner shows, can be dismissed, and stays dismissed', async ({ page }) => {
    await as(page, 'technician');
    await open(page, '/dashboard');
    const banner = page.getByTestId('install-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(`Install the ${STAFF_APP} app`);
    // Chrome may offer its own install window ("Install"); otherwise the steps ("How to install").
    await expect(banner.getByTestId('install-banner-install').or(banner.getByTestId('install-banner-how'))).toBeVisible();
    // Only on the first page: never over another page or a form.
    await open(page, '/notifications');
    await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();
    await expect(page.getByTestId('install-banner')).toHaveCount(0);
    await open(page, '/dashboard');
    await expect(banner).toBeVisible();
    await banner.getByTestId('install-banner-dismiss').click();
    await expect(banner).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();
    await expect(page.getByTestId('install-banner')).toHaveCount(0);
    // The account menu always has the Install page.
    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByTestId('menu-install').click();
    await expect(page).toHaveURL(/\/install$/);
    await expect(page.getByRole('link', { name: 'Open the app' })).toBeVisible();
  });

  test('on a phone the banner sits under the header and never makes the page scroll sideways; never in the installed app', async ({ browser }) => {
    const ctx = await phoneContext(browser, PHONE);
    try {
      const page = await ctx.newPage();
      await as(page, 'technician');
      await open(page, '/dashboard');
      await expect(page.getByTestId('install-banner')).toBeVisible();
      await noSidewaysScroll(page);
    } finally {
      await ctx.close();
    }
    // Opened from the home screen (the installed app): no banner.
    const installed = await phoneContext(browser, PHONE);
    try {
      await installed.addInitScript(() => { Object.defineProperty(window.navigator, 'standalone', { configurable: true, get: () => true }); });
      const page = await installed.newPage();
      await as(page, 'technician');
      await open(page, '/dashboard');
      await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();
      await expect(page.getByTestId('install-banner')).toHaveCount(0);
    } finally {
      await installed.close();
    }
  });

  test('the Client Portal shows its own banner after a customer signs in', async ({ page, request }) => {
    test.skip(!(await websiteUp(request)), 'the website is not running');
    await customerSignedIn(page, PORTAL_CUSTOMER);
    const banner = page.getByTestId('install-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(`Install the ${CLIENT_APP} app`);
    await banner.getByTestId('install-banner-dismiss').click();
    await expect(banner).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByTestId('install-banner')).toHaveCount(0);
  });

  test('the service worker keeps no page and no data; signing out and in again works under it', async ({ page }) => {
    await as(page, 'finance-officer');
    await open(page, '/dashboard');
    const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
    expect(scope).toBe(`${new URL(PORTAL).origin}/`);
    await open(page, '/workshop/job-cards');
    await open(page, '/dashboard');
    const kept = await page.evaluate(async () => {
      const urls: string[] = [];
      for (const name of await caches.keys()) for (const r of await (await caches.open(name)).keys()) urls.push(new URL(r.url).pathname);
      return urls;
    });
    for (const u of kept) expect(u, 'only the build\'s files, icons, the logo and the offline page').toMatch(/^\/(_next\/static\/|icons\/|images\/logo\/|offline\.html$)/);
    // Sign-in and sign-out (forms and server actions) pass straight through.
    await signOut(page);
    await signIn(page, 'finance@e2e.test', E2E_PASSWORD);
    await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();
  });
});

test.describe('Send on WhatsApp', () => {
  test.describe.configure({ mode: 'serial' });
  const S = { url: '', id: '' };

  test('a Job Card with a deposit receipt', async ({ page }) => {
    await db().customer.update({ where: { email: CUSTOMER.email }, data: { phone: '0803 123 4567' } });
    const v = await freshVehicle('S7W');
    const jc = await jobCardInProgress(page, { plate: v.plate, complaint: 'Service', lines: [{ type: 'LABOUR', description: 'Service labour', price: 20000 }] });
    Object.assign(S, jc);
    expect(await db().payment.count({ where: { jobCardId: S.id, receiptNumber: { not: null } } })).toBeGreaterThan(0);
    // The customer's receipt email carries "Install the app" (the Client Portal's Install page).
    const mail = await latestMail(page.request, CUSTOMER.email, /receipt|payment/i);
    expect(mail.html).toContain(`${WEB}/install`);
    expect(mail.html).toContain('Install the app');
  });

  test('on a phone: the share sheet gets the receipt PDF and the message with its secure link', async ({ browser }) => {
    test.skip(!S.id, 'needs the Job Card from the first step');
    const ctx = await phoneContext(browser, PHONE);
    try {
      // A stand-in for the phone's share sheet: it records what it was given.
      await ctx.addInitScript(() => {
        const w = window as unknown as { __shared?: unknown };
        Object.defineProperty(navigator, 'canShare', { configurable: true, value: (d: { files?: File[] }) => Boolean(d?.files?.length) });
        Object.defineProperty(navigator, 'share', { configurable: true, value: async (d: { files?: File[]; text?: string }) => { w.__shared = { files: (d.files ?? []).map((f) => ({ name: f.name, type: f.type, size: f.size })), text: d.text ?? '' }; } });
      });
      const page = await ctx.newPage();
      await as(page, 'finance-officer');
      await open(page, S.url);
      await page.getByTestId('receipt-whatsapp').first().click();
      const share = page.getByTestId('receipt-whatsapp-share-pdf').first();
      await expect(share).toHaveText('Share PDF on WhatsApp');
      await expect(page.getByTestId('receipt-whatsapp-share').first()).toHaveAttribute('data-device', 'mobile');
      // A phone gets no WhatsApp Web.
      await expect(page.getByTestId('receipt-whatsapp-web')).toHaveCount(0);
      await share.click();
      await expect(page.getByText('Choose WhatsApp, then the customer, and send.')).toBeVisible();
      const shared = await page.evaluate(() => (window as unknown as { __shared: { files: { name: string; type: string; size: number }[]; text: string } }).__shared);
      expect(shared.files).toHaveLength(1);
      expect(shared.files[0]!.type).toBe('application/pdf');
      expect(shared.files[0]!.size).toBeGreaterThan(1000);
      expect(shared.text).toMatch(/^Hello Ada,/);
      expect(shared.text).toMatch(/for job card JC-\d{4}-\d{6}/);
      expect(shared.text).toMatch(/₦[\d,]+\.\d{2}/);
      expect(shared.text).toMatch(/View or download your receipt \(PDF\): https?:\/\/\S+\/d\/[A-Za-z0-9_-]{43}/);
      // The WhatsApp app link and the download stay beside it.
      await expect(page.getByTestId('receipt-whatsapp-open').first()).toBeVisible();
      await expect(page.getByTestId('receipt-whatsapp-download').first()).toBeVisible();
      await noSidewaysScroll(page);
    } finally {
      await ctx.close();
    }
  });

  test('on a computer: WhatsApp Web opens with the message and the secure link, and the PDF downloads', async ({ page, context }) => {
    test.skip(!S.id, 'needs the Job Card from the first step');
    // WhatsApp Web itself is not visited by the test.
    await context.route('https://web.whatsapp.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>WhatsApp Web</title>' }));
    await as(page, 'finance-officer');
    await open(page, S.url);
    await page.getByTestId('receipt-whatsapp').first().click();
    const webLink = page.getByTestId('receipt-whatsapp-web').first();
    await expect(webLink).toHaveText('Send on WhatsApp Web');
    await expect(page.getByTestId('receipt-whatsapp-share-pdf')).toHaveCount(0);
    const href = (await webLink.getAttribute('href'))!;
    expect(href).toMatch(/^https:\/\/web\.whatsapp\.com\/send\?phone=2348031234567&text=/);
    const text = new URL(href).searchParams.get('text')!;
    expect(text).toMatch(/^Hello Ada,/);
    expect(text).toMatch(/job card JC-\d{4}-\d{6}/);
    expect(text).toMatch(/View or download your receipt \(PDF\): https?:\/\/\S+\/d\/[A-Za-z0-9_-]{43}/);
    // One press: WhatsApp Web in a new tab, and the PDF downloads.
    const [download, popup] = await Promise.all([page.waitForEvent('download'), context.waitForEvent('page'), webLink.click()]);
    expect(download.suggestedFilename()).toMatch(/\.pdf$/);
    expect(popup.url()).toMatch(/^https:\/\/web\.whatsapp\.com\/send\?/);
    await expect(page.getByText(/WhatsApp Web opened with the message and the secure link\. The PDF is downloading/)).toBeVisible();
    // The secure link opens the PDF without signing in.
    const link = text.match(/https?:\/\/\S+\/d\/[A-Za-z0-9_-]{43}/)![0];
    const anon = await page.request.get(new URL(link).pathname, { maxRedirects: 0 });
    expect(anon.headers()['content-type']).toContain('application/pdf');
    // The WhatsApp app link is still offered.
    expect(await page.getByTestId('receipt-whatsapp-open').first().getAttribute('href')).toMatch(/^https:\/\/wa\.me\/2348031234567\?text=/);
  });
});

test.describe('the set-password link on WhatsApp', () => {
  test.describe.configure({ mode: 'serial' });
  const tag = Date.now().toString(36);
  const NAME = `Bayo Invite${tag}`;
  const EMAIL = `invite.${tag}@e2e.test`;
  const S = { link: '' };

  test.beforeAll(async () => {
    await db().user.updateMany({ where: { email: { in: [INSTALL_MD.email, INSTALL_DESK.email] } }, data: { isActive: true } });
  });
  test.afterAll(async () => {
    await db().user.updateMany({ where: { email: { in: [INSTALL_MD.email, INSTALL_DESK.email] } }, data: { isActive: false } });
  });

  const linkIn = (s: string) => s.match(/https?:\/\/[^\s"<>]+\/reset-password\/[A-Za-z0-9_-]+\?callbackURL=%2Freset-password/)?.[0] ?? '';

  test('the Front Desk invites a staff member; the invitation email carries "Install the app"', async ({ page }) => {
    await as(page, INSTALL_DESK);
    await open(page, '/workshop/staff');
    const form = page.getByTestId('add-staff-record');
    await form.getByLabel('Full name').fill(NAME);
    await form.getByLabel('Phone', { exact: true }).fill('0803 000 0707');
    await form.getByLabel(/^Email/).fill(EMAIL);
    await form.getByRole('button', { name: 'Add the staff record' }).click();
    await waitOutcome(page, /status=record_/);
    const mail = await latestMail(page.request, EMAIL);
    S.link = linkIn(mail.html.replace(/&amp;/g, '&'));
    expect(S.link, 'the email carries the set-password link').toBeTruthy();
    expect(mail.html).toContain(`${PORTAL}/install`);
    expect(mail.html).toContain('Install the app');
  });

  test('the Front Desk sends the same link on WhatsApp; Verified staff get no such option', async ({ page }) => {
    test.skip(!S.link, 'needs the invitation from the first step');
    await as(page, INSTALL_DESK);
    await open(page, `/workshop/staff?q=${encodeURIComponent(NAME)}`);
    const row = page.getByTestId('staff-record').filter({ hasText: NAME });
    await expect(row.getByTestId('staff-verification')).toHaveText('Not verified');
    await row.getByTestId('staff-link-whatsapp').click();
    const open1 = row.getByTestId('staff-link-whatsapp-open');
    await expect(open1).toBeVisible();
    const href = (await open1.getAttribute('href'))!;
    expect(href).toMatch(/^https:\/\/wa\.me\/2348030000707\?text=/);
    const text = new URL(href).searchParams.get('text')!;
    expect(text).toMatch(new RegExp(`^Hello Bayo,\\nYou have been invited to ${STAFF_APP}`));
    expect(linkIn(text)).toBe(S.link);
    expect(text).toContain('The link works once, until ');
    expect(text).toContain(`${PORTAL}/install`);
    // On a computer, WhatsApp Web too, with the same words.
    expect(new URL((await row.getByTestId('staff-link-whatsapp-web').getAttribute('href'))!).searchParams.get('text')).toBe(text);
    // Still the one link: nothing new was made or emailed.
    const u = await db().user.findFirstOrThrow({ where: { email: EMAIL }, select: { id: true } });
    expect(await db().verification.count({ where: { value: u.id, identifier: { startsWith: 'reset-password:' } } })).toBe(1);
    expect(await db().auditLog.count({ where: { entityId: u.id, action: 'user.set_password_whatsapp' } })).toBe(1);
    // A Verified colleague's card has no set-password option for the Front Desk.
    await open(page, '/workshop/staff?q=Technician');
    const verified = page.getByTestId('staff-record').filter({ has: page.getByTestId('staff-verification').getByText('Verified', { exact: true }) });
    await expect(verified.first()).toBeVisible();
    await expect(verified.getByTestId('staff-link-whatsapp')).toHaveCount(0);
  });

  test('the MD sends it from Users beside "Send the welcome email again"; the link opens the set-password page', async ({ page }) => {
    test.skip(!S.link, 'needs the invitation from the first step');
    await as(page, INSTALL_MD);
    await open(page, `/users?q=${encodeURIComponent(NAME)}`);
    await page.getByText('More actions…').first().click();
    const ways = page.getByTestId('set-password-ways').first();
    await expect(ways.getByRole('button', { name: 'Send the welcome email again' })).toBeVisible();
    await ways.getByTestId('staff-link-whatsapp').click();
    const href = (await ways.getByTestId('staff-link-whatsapp-open').getAttribute('href'))!;
    expect(linkIn(new URL(href).searchParams.get('text')!)).toBe(S.link);
    // A technician has neither page.
    await as(page, 'technician');
    await page.goto('/workshop/staff');
    await expect(page.getByRole('heading', { name: "You don't have access to this page" })).toBeVisible();
    // The link from WhatsApp opens the page to choose a password.
    // (A fresh tab, signed out, as when the link is tapped in WhatsApp.)
    await page.context().clearCookies();
    const tab = await page.context().newPage();
    await page.close();
    await tab.goto(S.link.replace(/^https?:\/\/[^/]+/, ''));
    await expect(tab).toHaveURL(/\/reset-password/);
    await expect(tab.getByLabel(/password/i).first()).toBeVisible();
  });
});
