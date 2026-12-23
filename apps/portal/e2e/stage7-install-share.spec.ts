import { test, expect, devices, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { CUSTOMER, E2E_PASSWORD, INSTALL_DESK, INSTALL_MD, ORGANISATION_NAME, PORTAL_CUSTOMER, SUPERMANAGER } from './people';
import { as, latestMail, noSidewaysScroll, open, signIn, signOut, waitOutcome } from './helpers';
import { db, freshVehicle } from './db';
import { WEB, customerSignedIn, websiteUp } from './customer';
import { addLine, expectStatus, jobCardReadyForEstimate, jobNumber, managerApprovesEstimate, nextStep, notifyCustomer, passQc, recordPayment, submitEstimate, supervisorApprovesEstimate } from './workflows';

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

/** A 390 px phone (iPhone-sized screen) that can share files: the widest set of WhatsApp buttons. */
async function narrowPhone(browser: Browser): Promise<BrowserContext> {
  const ctx = await phoneContext(browser, PHONE, { viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: (d: { files?: File[] }) => Boolean(d?.files?.length) });
    Object.defineProperty(navigator, 'share', { configurable: true, value: async () => undefined });
  });
  return ctx;
}

/**
 * Nothing wider than the screen: the main area (which hides what overflows,
 * so the document alone would not show it) and the page. Every link or
 * button in `inside` lies fully on the screen.
 */
async function fitsTheScreen(page: Page, inside: string[] = []) {
  const m = await page.evaluate(() => {
    const main = document.getElementById('main');
    return { main: main?.scrollWidth ?? 0, mainBox: main?.clientWidth ?? 0, doc: document.scrollingElement!.scrollWidth, width: window.innerWidth };
  });
  expect(m.main, `the main area is ${m.main} px wide inside ${m.mainBox} px`).toBeLessThanOrEqual(m.mainBox + 1);
  expect(m.doc, `the page is ${m.doc} px wide on a ${m.width} px screen`).toBeLessThanOrEqual(m.width + 1);
  for (const id of inside) {
    const el = page.getByTestId(id).first();
    await el.scrollIntoViewIfNeeded();
    const box = (await el.boundingBox())!;
    expect(box, `${id} is shown`).toBeTruthy();
    expect(box.x, `${id} starts on the screen`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `${id} ends on the screen`).toBeLessThanOrEqual(m.width + 1);
  }
}

/** Opens a document's WhatsApp choices on a 390 px phone and checks they fit (the Download PDF too). */
async function whatsAppFitsAPhone(browser: Browser, person: Parameters<typeof as>[1], url: string, testId: string) {
  const ctx = await narrowPhone(browser);
  try {
    const page = await ctx.newPage();
    await as(page, person);
    await open(page, url);
    await page.getByTestId(testId).first().click();
    await expect(page.getByTestId(`${testId}-share-pdf`).first()).toHaveText('Share PDF on WhatsApp');
    await expect(page.getByTestId(`${testId}-download`).first()).toBeVisible();
    // The note names the phone's buttons, never WhatsApp Web.
    const note = page.getByTestId(`${testId}-note`).first();
    await expect(note).toContainText('“Share PDF on WhatsApp” sends the PDF itself');
    await expect(note).not.toContainText('WhatsApp Web');
    await fitsTheScreen(page, [`${testId}-share-pdf`, `${testId}-open`, `${testId}-download`]);
  } finally {
    await ctx.close();
  }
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
    ['Android phone (Chrome)', PHONE, 'android', [/Android \(Chrome\)/, /menu \(⋮\)|Tap “Install” below/]],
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
        // "Install below" only when the browser offered its install window (the button is there).
        if (await page.getByTestId('install-now').count()) expect(steps).toMatch(/“Install” below/);
        else expect(steps).not.toMatch(/below/);
        // Notifications are not set up in this run: not a word about them.
        await expect(page.getByTestId('push-panel')).toHaveCount(0);
        expect(await page.getByTestId('install-guide').innerText()).not.toMatch(/16\.4|[Nn]otifications/);
        // Where the app opens from on this device.
        await expect(page.getByText(os === 'desktop' ? /it opens from your desktop or taskbar like any other app/ : /it opens from your home screen like any other app/)).toBeVisible();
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

test('/install in the installed app says it is already installed', async ({ browser }) => {
  const ctx = await phoneContext(browser, IPHONE);
  try {
    await ctx.addInitScript(() => { Object.defineProperty(window.navigator, 'standalone', { configurable: true, get: () => true }); });
    const page = await ctx.newPage();
    await open(page, '/install');
    await expect(page.getByTestId('install-done')).toHaveText(`${STAFF_APP} is already installed on this device: you are using it now.`);
    await expect(page.getByTestId('install-steps')).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});

test.describe('after sign-in', () => {
  test('the "Install the app" banner shows, can be dismissed, and stays dismissed', async ({ page }) => {
    await as(page, 'technician');
    await open(page, '/dashboard');
    const banner = page.getByTestId('install-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(`Install the ${STAFF_APP} app`);
    // On a computer: the desktop or taskbar, not the home screen.
    await expect(banner).toContainText('it opens from your desktop or taskbar like any other app');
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
      await expect(page.getByTestId('install-banner')).toContainText('it opens from your home screen like any other app');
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
    // The Install page, signed in: inside the portal (account menu and menu), not the sign-in frame.
    await page.getByRole('button', { name: 'Your account' }).click();
    await page.getByTestId('menu-install').click();
    await expect(page).toHaveURL(/\/customer-portal\/install$/);
    await expect(page.getByTestId('install-in-portal')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Install the app' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Your account' })).toBeVisible();
    await expect(page.getByText('Back to website')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Open the app' })).toBeVisible();
  });

  test('on a phone, the Client Portal\'s Install page keeps the bottom bar when signed in', async ({ browser, request }) => {
    test.skip(!(await websiteUp(request)), 'the website is not running');
    const ctx = await phoneContext(browser, PHONE);
    try {
      const page = await ctx.newPage();
      await customerSignedIn(page, PORTAL_CUSTOMER);
      await page.goto(`${WEB}/customer-portal/install`);
      await expect(page.getByTestId('install-in-portal')).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Quick links' })).toBeVisible();
      await expect(page.getByTestId('install-guide')).toHaveAttribute('data-os', 'android');
      await noSidewaysScroll(page);
    } finally {
      await ctx.close();
    }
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

  test('a Job Card with a deposit receipt; the estimate on WhatsApp fits a 390 px phone', async ({ page, browser }) => {
    await db().customer.update({ where: { email: CUSTOMER.email }, data: { phone: '0803 123 4567' } });
    const v = await freshVehicle('S7W');
    // The estimate, approved and sent to the customer (lib e2e/workflows jobCardInProgress, step by step).
    const url = await jobCardReadyForEstimate(page, { plate: v.plate, complaint: 'Service' });
    await as(page, 'workshop-supervisor');
    await open(page, url);
    await addLine(page, { type: 'LABOUR', description: 'Service labour', price: 20000 });
    await submitEstimate(page);
    await supervisorApprovesEstimate(page);
    await as(page, 'workshop-manager');
    await open(page, url);
    await managerApprovesEstimate(page);
    await as(page, 'receptionist');
    await open(page, url);
    await notifyCustomer(page);
    const number = await jobNumber(page);
    // Awaiting the customer's answer: the estimate's WhatsApp choices on a phone.
    await whatsAppFitsAPhone(browser, 'receptionist', url, 'estimate-whatsapp');
    await as(page, 'finance-officer');
    await open(page, url);
    await recordPayment(page, 'DEPOSIT');
    await expectStatus(page, 'In Progress');
    Object.assign(S, { url, id: url.split('/').pop()!, number });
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
      // The note names this phone's buttons only.
      await expect(page.getByTestId('receipt-whatsapp-note').first()).toContainText('“Share PDF on WhatsApp” sends the PDF itself with the message; “Open WhatsApp” sends the message with a link to the PDF.');
      await expect(page.getByTestId('receipt-whatsapp-note').first()).not.toContainText('WhatsApp Web');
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
    // The note describes the computer's buttons: WhatsApp Web first, never the phone's share sheet.
    const note = page.getByTestId('receipt-whatsapp-note').first();
    await expect(note).toContainText('“Send on WhatsApp Web” opens WhatsApp Web with the message and its link to the PDF, and downloads the PDF');
    await expect(note).not.toContainText(/Share PDF|On a phone/);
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

test.describe('Send on WhatsApp on a 390 px phone', () => {
  test.describe.configure({ mode: 'serial' });
  const J = { url: '', id: '' };

  test('the receipt: its words above at full width, the choices below, Download PDF on the screen', async ({ browser, page }) => {
    // Its own Job Card, so this group runs alone too.
    await db().customer.update({ where: { email: CUSTOMER.email }, data: { phone: '0803 123 4567' } });
    const v = await freshVehicle('S7P');
    const url = await jobCardReadyForEstimate(page, { plate: v.plate, complaint: 'Service' });
    await as(page, 'workshop-supervisor');
    await open(page, url);
    await addLine(page, { type: 'LABOUR', description: 'Service labour', price: 15000 });
    await submitEstimate(page);
    await supervisorApprovesEstimate(page);
    await as(page, 'workshop-manager');
    await open(page, url);
    await managerApprovesEstimate(page);
    await as(page, 'receptionist');
    await open(page, url);
    await notifyCustomer(page);
    await as(page, 'finance-officer');
    await open(page, url);
    await recordPayment(page, 'DEPOSIT');
    Object.assign(J, { url, id: url.split('/').pop()! });

    await whatsAppFitsAPhone(browser, 'finance-officer', url, 'receipt-whatsapp');
    // The receipt's words keep their width (never one letter a line).
    const ctx = await narrowPhone(browser);
    try {
      const phone = await ctx.newPage();
      await as(phone, 'finance-officer');
      await open(phone, url);
      await phone.getByTestId('receipt-whatsapp').first().click();
      await expect(phone.getByTestId('receipt-whatsapp-download').first()).toBeVisible();
      const words = phone.getByTestId('payment-row').first().locator(':scope > div').first();
      expect((await words.boundingBox())!.width).toBeGreaterThan(250);
      expect((await phone.getByTestId('payment-row').first().boundingBox())!.height).toBeLessThan(400);
    } finally {
      await ctx.close();
    }
  });

  test('the invoice', async ({ browser, page }) => {
    test.skip(!J.id, 'needs the Job Card from the first step');
    await as(page, 'technician');
    await open(page, J.url);
    await nextStep(page, 'Work done — send to quality check', 'Quality Check');
    await as(page, SUPERMANAGER);
    await passQc(page, J.id);
    await open(page, J.url);
    await nextStep(page, 'Passed quality check — mark Completed', 'Completed');
    expect(await db().invoice.count({ where: { jobCardId: J.id } })).toBe(1);
    await whatsAppFitsAPhone(browser, 'finance-officer', J.url, 'invoice-whatsapp');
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
    // The employee ID: the organisation's code once (DPA-0002), never doubled (DPA-DPA-0002).
    const added = await db().user.findFirstOrThrow({ where: { email: EMAIL }, select: { employeeId: true } });
    expect(added.employeeId).toMatch(/^[A-Z0-9]+(-[A-Z0-9]+)?-\d{4}$/);
    expect(added.employeeId).not.toMatch(/^([A-Z0-9]+)-\1-/);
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
    // The note describes the computer's buttons (WhatsApp Web first), not "Press Open WhatsApp".
    const note = row.getByTestId('staff-link-whatsapp-note');
    await expect(note).toContainText('The message is ready, with the same set-password link as the email: nothing has been sent yet. “Send on WhatsApp Web” opens WhatsApp Web with the message; “Open WhatsApp” sends the same message from the WhatsApp app instead.');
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

  test('on a 390 px phone the Front Desk\'s WhatsApp choice fits, and its note names the phone\'s button', async ({ browser }) => {
    test.skip(!S.link, 'needs the invitation from the first step');
    const ctx = await narrowPhone(browser);
    try {
      const page = await ctx.newPage();
      await as(page, INSTALL_DESK);
      await open(page, `/workshop/staff?q=${encodeURIComponent(NAME)}`);
      const row = page.getByTestId('staff-record').filter({ hasText: NAME });
      await row.getByTestId('staff-link-whatsapp').click();
      await expect(row.getByTestId('staff-link-whatsapp-open')).toBeVisible();
      await expect(row.getByTestId('staff-link-whatsapp-web')).toHaveCount(0);
      await expect(row.getByTestId('staff-link-whatsapp-note')).toContainText('“Open WhatsApp” opens WhatsApp with the message: check it and send.');
      await expect(row.getByTestId('staff-link-whatsapp-note')).not.toContainText('WhatsApp Web');
      await fitsTheScreen(page, ['staff-link-whatsapp-open']);
    } finally {
      await ctx.close();
    }
  });

  test('Users and Roles refuse the Front Desk and a technician cleanly: the access-denied page, and no error in the browser', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    for (const person of [INSTALL_DESK, 'technician'] as const) {
      await as(page, person);
      for (const url of ['/users', '/roles']) {
        await page.goto(url);
        await expect(page).toHaveURL(/\/access-denied\?area=/);
        await expect(page.getByRole('heading', { name: "You don't have access to this page" })).toBeVisible();
        await page.waitForTimeout(1500);
      }
    }
    expect(errors, 'no React error (#310) in the browser').toEqual([]);
  });

  test('each new page and action, by role: the MD; the Administrator; the Manager; Accounts; a technician; the receptionist', async ({ page }) => {
    test.setTimeout(240_000);
    // The Install page and the banner are for everyone; the set-password link on WhatsApp is the MD's on Users
    // and the Front Desk's on Staff records; nobody else gets either page.
    const opens: Record<string, { users: boolean; records: boolean }> = {
      owner: { users: true, records: true },
      'front-desk-admin': { users: false, records: true },
      'workshop-manager': { users: false, records: false },
      'finance-officer': { users: false, records: false },
      technician: { users: false, records: false },
      receptionist: { users: false, records: false },
    };
    const REFUSED = page.getByRole('heading', { name: "You don't have access to this page" });
    for (const [role, may] of Object.entries(opens)) {
      await as(page, role === 'owner' ? INSTALL_MD : role === 'front-desk-admin' ? INSTALL_DESK : role);
      await open(page, '/install');
      await expect(page.getByTestId('install-guide'), role).toBeVisible();
      await open(page, '/dashboard');
      await expect(page.getByTestId('install-banner'), role).toBeVisible();
      for (const [url, allowed] of [['/users', may.users], ['/workshop/staff', may.records]] as const) {
        await page.goto(url);
        if (allowed) {
          await expect(page.getByRole('button', { name: 'Account menu' }), `${role} opens ${url}`).toBeVisible();
          await expect(REFUSED, `${role} opens ${url}`).toHaveCount(0);
        } else {
          await expect(REFUSED, `${role} is refused ${url}`).toBeVisible();
          await expect(page.getByTestId('staff-link-whatsapp'), role).toHaveCount(0);
        }
      }
    }
  });

  test('the staff "forgot password" email is in the organisation\'s name and carries "Install the app"', async ({ page, request }) => {
    await page.goto('/forgot-password');
    await page.getByLabel('Work email').fill(INSTALL_DESK.email);
    const since = Date.now();
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await expect(page.getByText('If an account exists')).toBeVisible();
    const mail = await latestMail(request, INSTALL_DESK.email, /Reset your .+ staff password/, { since });
    expect(mail.subject).toBe(`Reset your ${ORGANISATION_NAME} staff password`);
    expect(mail.html).toContain(`${PORTAL}/install`);
    expect(mail.html).toContain('Install the app');
    expect(mail.html.replace(/<[^>]+>/g, ' ')).not.toMatch(/EJO 100 (password|account)/);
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
    await expect(ways.getByTestId('staff-link-whatsapp-note')).toContainText('“Send on WhatsApp Web” opens WhatsApp Web');
    // On a 390 px phone, the MD's choice on Users fits too.
    const ctx = await narrowPhone(page.context().browser()!);
    try {
      const phone = await ctx.newPage();
      await as(phone, INSTALL_MD);
      await open(phone, `/users?q=${encodeURIComponent(NAME)}`);
      await phone.getByText('More actions…').first().click();
      const phoneWays = phone.getByTestId('set-password-ways').first();
      await phoneWays.getByTestId('staff-link-whatsapp').click();
      await expect(phoneWays.getByTestId('staff-link-whatsapp-open')).toBeVisible();
      await expect(phoneWays.getByTestId('staff-link-whatsapp-note')).not.toContainText('WhatsApp Web');
      await fitsTheScreen(phone, ['staff-link-whatsapp-open']);
    } finally {
      await ctx.close();
    }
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
