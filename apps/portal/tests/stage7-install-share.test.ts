/**
 * Stage 7: both apps install (D'Phoenix Staff, D'Phoenix Client), the
 * Install pages give the right steps for each device, the banner after
 * sign-in, the service worker that never keeps a page or data, free push
 * notifications that stay off until the VAPID keys are set, "Send on
 * WhatsApp" by device, and the staff set-password link on WhatsApp.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { createDecipheriv, createECDH, createHmac, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { appNames, brandWord, cleanPushSubscription, detectDevice, installBanner, installSteps, isPushEndpoint, opensFrom, pushSupport, INSTALL_BANNER_KEY } from '@ejo/utils/pwa';
import { encryptPushPayload, pushPayload, sendWebPush, vapidAuthorization, vapidConfig } from '@ejo/utils/web-push';
import { linkWays, waysNote, whatsAppWays, whatsAppWebUrl, WHATSAPP_WEB_NOTE } from '../lib/share-pdf';
import { customerPush, pathOnSite, staffPush } from '../lib/push-messages';
import { estimateMessage, invoiceMessage, receiptMessage } from '../lib/whatsapp-messages';
import { staffSetPasswordMessage } from '../lib/staff-whatsapp';
import { installAppLink, renderEmailLayout } from '../lib/email-templates/layout';
import { renderStaffAccessEmail } from '../lib/email-templates/staff-access';
import { renderCustomerWelcomeEmail } from '../lib/email-templates/customer-welcome';
import { renderPasswordResetEmail } from '../lib/email-templates/password-reset';
import { earlierPrefixes, formatEmployeeId, uniqueBranchPrefixes } from '../lib/employee-id';
import { DATA_INVENTORY } from '../lib/governance/data-inventory';

const root = join(__dirname, '..', '..');
const repo = join(root, '..', '..');
const src = (p: string) => readFileSync(join(root, p), 'utf8');
const web = (p: string) => readFileSync(join(repo, 'apps', 'website', p), 'utf8');
const between = (s: string, from: string, to: string) => { const a = s.indexOf(from); assert.ok(a >= 0, `${from} exists`); const b = s.indexOf(to, a + from.length); return s.slice(a, b < 0 ? undefined : b); };

const UA = {
  androidChrome: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
  androidSamsung: 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/24.0 Chrome/117.0.0.0 Mobile Safari/537.36',
  iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  iphoneOld: 'Mozilla/5.0 (iPhone; CPU iPhone OS 15_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/124.0.6367.88 Mobile/15E148 Safari/604.1',
  iphoneWhatsApp: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 WhatsApp/24.8.78',
  ipadAsMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
  windowsChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  windowsEdge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.2478.80',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
  linuxFirefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0',
};

// ── 1. The two apps: names, manifests, icons ─────────────────────────

test('the two apps are named from the organisation: "D\'Phoenix Staff" and "D\'Phoenix Client"', () => {
  assert.deepEqual(appNames("D'Phoenix Autocare"), { staff: "D'Phoenix Staff", client: "D'Phoenix Client" });
  assert.equal(brandWord('  Demo Autocare '), 'Demo');
  assert.equal(brandWord(''), 'EJO');
  // Each manifest uses its own name, start page and scope.
  const staff = src('app/manifest.ts');
  assert.match(staff, /const name = appNames\(portalConfig\.organisationName\)\.staff;/);
  assert.match(staff, /start_url: '\/dashboard'/);
  assert.match(staff, /scope: '\/'/);
  const client = web('app/manifest.ts');
  assert.match(client, /appNames\(siteConfig\.organisationName\)\.client/);
  assert.match(client, /start_url: '\/customer-portal\/dashboard'/);
  assert.match(client, /scope: '\/customer-portal'/);
  // The home-screen names on iPhone are the same.
  assert.match(src('app/layout.tsx'), /appleWebApp: \{ capable: true, title: appNames\(portalConfig\.organisationName\)\.staff/);
  assert.match(web('app/layout.tsx'), /appleWebApp: \{ capable: true, title: appNames\(siteConfig\.organisationName\)\.client/);
});

function pngSize(path: string): [number, number] {
  const b = readFileSync(path);
  assert.equal(b.subarray(1, 4).toString('latin1'), 'PNG', `${path} is a PNG`);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

test('every icon the manifests name exists in both apps, at its stated size', () => {
  for (const [app, manifest] of [['portal', src('app/manifest.ts')], ['website', web('app/manifest.ts')]] as const) {
    const icons = [...manifest.matchAll(/src: '(\/icons\/[^']+)', sizes: '(\d+)x(\d+)', type: 'image\/png', purpose: '(\w+)'/g)];
    assert.ok(icons.length >= 5, `${app}: the icons are listed`);
    assert.deepEqual([...new Set(icons.map((i) => i[4]))].sort(), ['any', 'maskable', 'monochrome']);
    for (const i of icons) {
      const file = join(repo, 'apps', app, 'public', i[1]!);
      assert.ok(existsSync(file), `${app}${i[1]} exists`);
      assert.deepEqual(pngSize(file), [Number(i[2]), Number(i[3])], `${app}${i[1]} is ${i[2]}x${i[3]}`);
    }
    assert.deepEqual(pngSize(join(repo, 'apps', app, 'public', 'icons', 'apple-touch-icon.png')), [180, 180]);
  }
});

// ── 2. The Install page: the steps for each device ───────────────────

test('Android, iPhone and iPad, and computers are told apart (an iPad says it is a Mac)', () => {
  assert.deepEqual(detectDevice(UA.androidChrome), { os: 'android', browser: 'chrome', mobile: true, iosVersion: null, inApp: false });
  assert.equal(detectDevice(UA.androidSamsung).browser, 'samsung');
  const iphone = detectDevice(UA.iphoneSafari);
  assert.equal(iphone.os, 'ios');
  assert.equal(iphone.browser, 'safari');
  assert.equal(iphone.iosVersion, 17.4);
  assert.equal(detectDevice(UA.iphoneChrome).browser, 'chrome');
  assert.equal(detectDevice(UA.iphoneWhatsApp).inApp, true);
  // An iPad on iPadOS 13+ sends a Mac user agent: its touch screen gives it away.
  assert.equal(detectDevice(UA.ipadAsMac, { maxTouchPoints: 5 }).os, 'ios');
  assert.equal(detectDevice(UA.ipadAsMac, { maxTouchPoints: 0 }).os, 'desktop');
  assert.deepEqual([detectDevice(UA.windowsChrome).os, detectDevice(UA.windowsChrome).browser, detectDevice(UA.windowsChrome).mobile], ['desktop', 'chrome', false]);
  assert.equal(detectDevice(UA.windowsEdge).browser, 'edge');
  assert.equal(detectDevice('').os, 'desktop');
});

test('the steps: Android Chrome "Install"; iPhone Safari Share → Add to Home Screen; computers the install icon', () => {
  const app = "D'Phoenix Staff";
  // Chrome offered its install window: the page shows "Install", and the steps say to tap it.
  const android = installSteps(detectDevice(UA.androidChrome), app, { offered: true });
  assert.equal(android.device, 'Android (Chrome)');
  assert.equal(android.canPrompt, true);
  assert.match(android.steps.join(' '), /Tap “Install” below/);
  // Not offered (already installed, or Chrome has not offered it): the menu, never "below".
  const androidMenu = installSteps(detectDevice(UA.androidChrome), app);
  assert.doesNotMatch(androidMenu.steps.join(' '), /below/);
  assert.match(androidMenu.steps[0]!, /menu \(⋮\)/);
  assert.match(androidMenu.steps[1]!, /“Install app” \(or “Add to Home screen”\)/);
  assert.match(androidMenu.note!, /may already be installed/);

  const iphone = installSteps(detectDevice(UA.iphoneSafari), app);
  assert.equal(iphone.device, 'iPhone or iPad (Safari)');
  assert.equal(iphone.canPrompt, false, 'iPhone has no install window: the steps only');
  assert.match(iphone.steps[0]!, /Share button/);
  assert.match(iphone.steps[1]!, /“Add to Home Screen”/);
  assert.match(iphone.steps[2]!, /Tap “Add”\. The D'Phoenix Staff icon appears on your home screen/);
  assert.equal(iphone.note, null, 'nothing about notifications while they are not set up');
  assert.match(installSteps(detectDevice(UA.iphoneSafari), app, { push: true }).note!, /iOS 16\.4 or later/);
  assert.equal(installSteps(detectDevice(UA.iphoneChrome), app).note, null);
  assert.match(installSteps(detectDevice(UA.iphoneChrome), app).steps.join(' '), /Add to Home Screen/);

  const desktop = installSteps(detectDevice(UA.windowsChrome), app);
  assert.equal(desktop.device, 'Computer (Google Chrome)');
  assert.equal(desktop.canPrompt, true);
  assert.match(desktop.steps[0]!, /^Click the install icon at the right end of the address bar/);
  assert.doesNotMatch(desktop.steps.join(' '), /below/);
  assert.match(desktop.steps[1]!, /menu \(⋮\), then “Install D'Phoenix Staff…”/);
  assert.match(desktop.note!, /may already be installed/);
  assert.match(installSteps(detectDevice(UA.windowsChrome), app, { offered: true }).steps[0]!, /^Click “Install” below/);
  assert.match(installSteps(detectDevice(UA.windowsEdge), app).steps[1]!, /menu \(…\), then Apps → “Install D'Phoenix Staff”/);
  assert.equal(installSteps(detectDevice(UA.windowsEdge), app).device, 'Computer (Microsoft Edge)');
  assert.match(installSteps(detectDevice(UA.macSafari), app).steps[0]!, /File → “Add to Dock”/);
  assert.match(installSteps(detectDevice(UA.linuxFirefox), app).steps[0]!, /Open this page in Google Chrome or Microsoft Edge/);
  // Inside WhatsApp's own browser: open it in Safari first.
  assert.match(installSteps(detectDevice(UA.iphoneWhatsApp), app).steps.join(' '), /Open in Safari/);
});

test('the Install pages: open to everyone, the steps for this device first, then the other devices', () => {
  const page = src('app/install/page.tsx');
  assert.match(page, /\(await headers\(\)\)\.get\('user-agent'\)/);
  assert.match(page, /<InstallGuidePanel/);
  assert.match(page, /openLabel=\{signedIn \? 'Open the app' : 'Go to sign in'\}/);
  assert.match(src('middleware.ts'), /const ALWAYS_PUBLIC = \[[^\]]*'\/install'\]/);
  const client = web('app/customer-portal/install/page.tsx');
  assert.match(client, /appNames\(siteConfig\.organisationName\)\.client/);
  assert.match(client, /<InstallGuidePanel/);
  // The website's short address /install goes there; the middleware only guards the dashboard.
  assert.match(web('next.config.ts'), /source: '\/install', destination: '\/customer-portal\/install', permanent: false/);
  assert.match(web('middleware.ts'), /if \(pathname === '\/customer-portal\/dashboard' \|\| pathname\.startsWith\('\/customer-portal\/dashboard\/'\)\)/);
  // The panel: this device first, the browser's own Install button where it is offered, and the others.
  const panel = src('components/install/AppInstall.tsx');
  assert.match(panel, /data-testid="install-device">On this device: \{guide\.device\}/);
  assert.match(panel, /guide\.canPrompt && canInstall \?/);
  for (const k of ['android', 'ios', 'desktop']) assert.ok(panel.includes(`key: '${k}'`), k);
  // In both menus.
  assert.match(src('components/Topbar.tsx'), /href="\/install"[^\n]*data-testid="menu-install"/);
  assert.match(web('components/customer/PortalShell.tsx'), /href="\/customer-portal\/install" data-testid="menu-install"/);
});

test('the banner: after sign-in on the first page only, gone for good once dismissed, never in the installed app or on the Install page', () => {
  const home = '/dashboard';
  assert.equal(installBanner({ standalone: false, dismissed: false, path: '/dashboard', home }), true);
  assert.equal(installBanner({ standalone: false, dismissed: false, path: '/dashboard/', home }), true);
  assert.equal(installBanner({ standalone: false, dismissed: false, path: '/customer-portal/dashboard', home: '/customer-portal/dashboard' }), true);
  assert.equal(installBanner({ standalone: false, dismissed: false, path: '/users/new', home }), false, 'never over a form');
  assert.equal(installBanner({ standalone: false, dismissed: false, path: '/workshop/job-cards', home }), false);
  assert.equal(installBanner({ standalone: true, dismissed: false, path: '/dashboard', home }), false, 'already installed');
  assert.equal(installBanner({ standalone: false, dismissed: true, path: '/dashboard', home }), false, 'Not now is remembered');
  assert.equal(installBanner({ standalone: false, dismissed: false, path: '/install', home }), false);
  assert.equal(installBanner({ standalone: false, dismissed: false, path: '/customer-portal/install', home: '/customer-portal/dashboard' }), false);
  assert.equal(installBanner({ standalone: false, dismissed: false, path: '/dashboard', home, inApp: true }), false, 'WhatsApp\'s browser cannot install');
  assert.equal(INSTALL_BANNER_KEY, 'ejo-install-banner-dismissed');
  const panel = src('components/install/AppInstall.tsx');
  const banner = between(panel, 'export function InstallBanner(', '\nfunction StepList');
  assert.match(banner, /remember\(mode === 'install' \? INSTALL_BANNER_KEY : PUSH_PROMPT_KEY\)/);
  assert.match(banner, /data-testid="install-banner-dismiss">Not now</);
  // A slim strip in the page flow, under the header: never fixed over the page on a phone.
  assert.doesNotMatch(banner, /\bfixed\b|\babsolute\b/);
  // Shown after sign-in in both apps (not while working for a colleague).
  assert.match(src('app/(app)/layout.tsx'), /installBanner=\{assist \? null : <InstallBanner appName=\{appNames\(/);
  assert.match(web('app/customer-portal/dashboard/layout.tsx'), /installBanner=\{<InstallBanner appName=\{appNames\(siteConfig\.organisationName\)\.client\}/);
});

test('the two copies of the shared files are identical', () => {
  for (const f of ['components/install/AppInstall.tsx', 'public/sw.js', 'public/offline.html', 'lib/email-templates/layout.ts']) {
    assert.equal(web(f), src(f), `${f}: the website's copy is the staff portal's`);
  }
  const offline = src('public/offline.html');
  assert.doesNotMatch(offline, /<script/i, 'the offline page runs nothing');
  assert.match(offline, /No connection/);
});

// ── 3. The service worker: never a page, never data ───────────────────

type Handler = (event: Record<string, unknown>) => void;
function loadWorker(o: { network?: (req: Request) => Promise<Response> } = {}) {
  const handlers: Record<string, Handler> = {};
  const stores = new Map<string, Map<string, Response>>();
  const puts: string[] = [];
  const fetched: string[] = [];
  const shown: { title: string; options: { data: { url: string } } }[] = [];
  const opened: string[] = [];
  const keyOf = (r: Request | string) => (typeof r === 'string' ? new URL(r, 'https://portal.example.com').href : r.url);
  const caches = {
    open: async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const m = stores.get(name)!;
      return {
        match: async (r: Request | string) => m.get(keyOf(r))?.clone(),
        put: async (r: Request | string, res: Response) => { puts.push(keyOf(r)); m.set(keyOf(r), res); },
        add: async (r: Request | string) => { m.set(keyOf(r), new Response('<p>No connection</p>', { headers: { 'Content-Type': 'text/html' } })); },
        keys: async () => [...m.keys()].map((k) => new Request(k)),
        delete: async (r: Request | string) => m.delete(keyOf(r)),
      };
    },
    match: async (r: Request | string) => { for (const m of stores.values()) { const hit = m.get(keyOf(r)); if (hit) return hit.clone(); } return undefined; },
    keys: async () => [...stores.keys()],
    delete: async (n: string) => stores.delete(n),
  };
  const self = {
    location: new URL('https://portal.example.com/sw.js?home=%2Fdashboard&api=%2Fapi%2Fpush'),
    addEventListener: (type: string, fn: Handler) => { handlers[type] = fn; },
    skipWaiting: async () => undefined,
    registration: { navigationPreload: null, showNotification: async (title: string, options: { data: { url: string } }) => { shown.push({ title, options }); }, pushManager: {} },
    clients: { claim: async () => undefined, matchAll: async () => [], openWindow: async (u: string) => { opened.push(u); } },
  };
  const network = o.network ?? (async (req: Request) => new Response(`body of ${new URL(req.url).pathname}`, { headers: { 'Content-Type': 'text/plain' } }));
  const fetchFn = async (req: Request | string) => { const r = typeof req === 'string' ? new Request(new URL(req, self.location.origin)) : req; fetched.push(r.url); const res = await network(r); Object.defineProperty(res, 'type', { value: 'basic' }); return res; };
  // A browser resolves '/offline.html' against the worker's own address.
  class SiteRequest extends Request { constructor(input: string | Request, init?: RequestInit) { super(typeof input === 'string' ? new URL(input, self.location.origin) : input, init); } }
  vm.runInNewContext(src('public/sw.js'), { self, caches, fetch: fetchFn, URL, Request: SiteRequest, Response, Promise, console });
  /** Sends one fetch to the worker: what it answered with (undefined: it let the browser handle it). */
  const request = async (url: string, init: { method?: string; mode?: 'navigate' | 'cors' | 'no-cors' | 'same-origin' } = {}) => {
    const req = new Request(url, { method: init.method ?? 'GET', ...(init.method && init.method !== 'GET' ? { body: 'x' } : {}) });
    Object.defineProperty(req, 'mode', { value: init.mode ?? 'no-cors' });
    let answer: Promise<Response> | undefined;
    handlers.fetch!({ request: req, preloadResponse: Promise.resolve(undefined), respondWith: (p: Promise<Response>) => { answer = p; } });
    return answer ? await answer : undefined;
  };
  const waitUntil = async (type: string, event: Record<string, unknown>) => { let p: Promise<unknown> = Promise.resolve(); handlers[type]!({ ...event, waitUntil: (x: Promise<unknown>) => { p = x; } }); await p; };
  return { handlers, request, waitUntil, puts, fetched, shown, opened, stores };
}

test('the service worker never touches sign-in, server actions, forms, /api/, document links or other sites', async () => {
  const w = loadWorker();
  await w.waitUntil('install', {});
  assert.equal(await w.request('https://portal.example.com/login', { method: 'POST', mode: 'navigate' }), undefined, 'a form post or server action');
  assert.equal(await w.request('https://portal.example.com/workshop/job-cards/1', { method: 'POST' }), undefined);
  for (const path of ['/api/auth/sign-in/email', '/api/auth/get-session', '/api/documents/pdf?kind=INVOICE&id=1&download=1', '/api/push', '/d/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ', '/_next/data/build/dashboard.json', '/sw.js', '/manifest.webmanifest']) {
    assert.equal(await w.request(`https://portal.example.com${path}`), undefined, path);
    assert.equal(await w.request(`https://portal.example.com${path}`, { mode: 'navigate' }), undefined, `${path} (opened)`);
  }
  assert.equal(await w.request('https://fonts.example.net/font.woff2'), undefined, 'another site');
  // The app's own data requests while moving between pages (React Server Components): untouched.
  assert.equal(await w.request('https://portal.example.com/dashboard?_rsc=abc'), undefined);
  assert.deepEqual(w.puts.filter((p) => !p.endsWith('/offline.html')), [], 'nothing was kept');
});

test('pages always come from the server and are never kept; with no connection, the offline page', async () => {
  const w = loadWorker();
  await w.waitUntil('install', {});
  const page = await w.request('https://portal.example.com/dashboard', { mode: 'navigate' });
  assert.equal(await page!.text(), 'body of /dashboard');
  await w.request('https://portal.example.com/customer-portal/dashboard/payments', { mode: 'navigate' });
  assert.ok(!w.puts.some((p) => /dashboard/.test(p)), 'no page is ever kept');
  const offline = loadWorker({ network: async () => { throw new TypeError('Failed to fetch'); } });
  await offline.waitUntil('install', {});
  const shown = await offline.request('https://portal.example.com/workshop/job-cards', { mode: 'navigate' });
  assert.match(await shown!.text(), /No connection/);
});

test('only the build\'s files, the icons, the logo and the offline page are kept, and never a private answer', async () => {
  const w = loadWorker({ network: async (req) => new Response('x', { headers: { 'Cache-Control': new URL(req.url).pathname.includes('private') ? 'private, no-store' : 'public, max-age=31536000, immutable' } }) });
  await w.request('https://portal.example.com/_next/static/chunks/main-abc123.js');
  await w.request('https://portal.example.com/icons/icon-192.png');
  await w.request('https://portal.example.com/images/logo/logo.png');
  await w.request('https://portal.example.com/_next/static/private/x.js');
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(w.puts.sort(), ['https://portal.example.com/_next/static/chunks/main-abc123.js', 'https://portal.example.com/icons/icon-192.png', 'https://portal.example.com/images/logo/logo.png']);
  // A build file is then answered from the device.
  const before = w.fetched.length;
  await w.request('https://portal.example.com/_next/static/chunks/main-abc123.js');
  assert.equal(w.fetched.length, before);
  // Everything else is the browser's: e.g. a photo, a CSV export.
  assert.equal(await w.request('https://portal.example.com/uploads/photo.jpg'), undefined);
});

test('a notification opens only a page of this app', async () => {
  const w = loadWorker();
  await w.waitUntil('push', { data: { json: () => ({ title: 'Your invoice is ready', body: 'Invoice INV-1', url: '/customer-portal/dashboard/payments' }), text: () => '' } });
  assert.equal(w.shown[0]!.title, 'Your invoice is ready');
  assert.equal(w.shown[0]!.options.data.url, 'https://portal.example.com/customer-portal/dashboard/payments');
  await w.waitUntil('push', { data: { json: () => ({ title: 'x', url: 'https://evil.example.net/phish' }), text: () => '' } });
  assert.equal(w.shown[1]!.options.data.url, 'https://portal.example.com/dashboard', 'another site: the app\'s first page instead');
  await w.waitUntil('notificationclick', { notification: { close: () => undefined, data: { url: 'https://evil.example.net/x' } } });
  assert.deepEqual(w.opened, ['https://portal.example.com/dashboard']);
});

test('the service worker is registered in production only, the website\'s for the Client Portal only, and sw.js is never cached', () => {
  const panel = src('components/install/AppInstall.tsx');
  assert.match(panel, /if \(process\.env\.NODE_ENV !== 'production' \|\| !\('serviceWorker' in navigator\)\) return;/);
  assert.match(src('app/layout.tsx'), /<ServiceWorkerRegister home="\/dashboard" api="\/api\/push" \/>/);
  assert.match(web('app/customer-portal/layout.tsx'), /<ServiceWorkerRegister home="\/customer-portal\/dashboard" api="\/api\/customer\/push" scope="\/customer-portal" \/>/);
  for (const config of [src('next.config.ts'), web('next.config.ts')]) assert.match(config, /source: '\/sw\.js', headers: \[\{ key: 'Cache-Control', value: 'no-cache, max-age=0' \}\]/);
  // The offline page is a plain file the staff middleware lets through (never the sign-in page in its place).
  assert.match(src('middleware.ts'), /\(STATIC_FILE\.test\(pathname\) \|\| pathname === OFFLINE_PAGE\)/);
  // Signing out forgets this device's notifications first (a shared phone).
  assert.match(src('components/Topbar.tsx'), /await forgetThisDevice\('\/api\/push'\);[\s\S]{0,400}authClient\.signOut/);
  assert.match(web('components/customer/PortalShell.tsx'), /await forgetThisDevice\('\/api\/customer\/push'\);\s*try \{ await customerAuthClient\.signOut\(\)/);
});

// ── 4. Push notifications: free, and off until the keys are set ───────

function keyPair() {
  const k = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' }) as { x: string; y: string; d: string };
  return { k, env: { VAPID_PUBLIC_KEY: Buffer.concat([Buffer.from([4]), Buffer.from(k.x, 'base64url'), Buffer.from(k.y, 'base64url')]).toString('base64url'), VAPID_PRIVATE_KEY: k.d } };
}

test('without the VAPID keys (or with a broken pair) push is simply off', () => {
  assert.equal(vapidConfig({}), null);
  assert.equal(vapidConfig({ VAPID_PUBLIC_KEY: 'abc', VAPID_PRIVATE_KEY: '' }), null);
  const { env } = keyPair();
  assert.equal(vapidConfig({ VAPID_PUBLIC_KEY: env.VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY: keyPair().env.VAPID_PRIVATE_KEY }), null, 'a private key from another pair');
  assert.equal(vapidConfig({ VAPID_PUBLIC_KEY: 'not-a-key', VAPID_PRIVATE_KEY: 'not-a-key' }), null);
  const cfg = vapidConfig(env, 'https://portal.example.com')!;
  assert.equal(cfg.subject, 'https://portal.example.com');
  assert.equal(vapidConfig({ ...env, VAPID_SUBJECT: 'mailto:it@example.com' })!.subject, 'mailto:it@example.com');
  // The code paths: nothing is sent, nothing is offered, nothing errors.
  const push = src('lib/push.ts');
  assert.match(between(push, 'export async function pushToStaff(', '\n}\n'), /const cfg = pushConfig\(\);\s*if \(!cfg\) return 0;/);
  assert.match(between(push, 'export async function pushToCustomer(', '\n}\n'), /if \(!cfg \|\| !o\.customerId\) return 0;/);
  assert.match(push, /return vapidConfig\(process\.env, portalBaseUrl\(\)\);/);
  assert.match(src('app/api/push/route.ts'), /if \(!pushConfigured\(\)\) return answer\(\{ error: 'Notifications are not set up\.' \}, 404\);/);
  assert.match(web('app/api/customer/push/route.ts'), /if \(!pushConfig\(\)\) return answer\(\{ error: 'Notifications are not set up\.' \}, 404\);/);
  assert.equal(pushSupport(detectDevice(UA.androidChrome), { configured: false, standalone: true, hasPush: true }), 'off');
  assert.match(src('components/install/AppInstall.tsx'), /if \(support === null \|\| support === 'off'\) return null;/);
  // No key in code: the env names only.
  for (const f of ['../../.env.example']) {
    const env2 = src(f);
    for (const name of ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT']) assert.match(env2, new RegExp(`^# ${name}="`, 'm'), name);
  }
});

test('iPhone notifications: iOS 16.4 or later, from the installed app', () => {
  assert.equal(pushSupport(detectDevice(UA.iphoneSafari), { configured: true, standalone: false, hasPush: false }), 'install-first');
  assert.equal(pushSupport(detectDevice(UA.iphoneSafari), { configured: true, standalone: true, hasPush: true }), 'ready');
  assert.equal(pushSupport(detectDevice(UA.iphoneOld), { configured: true, standalone: true, hasPush: false }), 'update-ios');
  assert.equal(pushSupport(detectDevice(UA.windowsChrome), { configured: true, standalone: false, hasPush: true }), 'ready');
  assert.equal(pushSupport(detectDevice(UA.linuxFirefox), { configured: true, standalone: false, hasPush: false }), 'unsupported');
});

test('the message is encrypted as RFC 8291 says (its own worked example), and signed as RFC 8292 says', () => {
  // RFC 8291, Appendix A.
  const body = encryptPushPayload(Buffer.from('When I grow up, I want to be a watermelon'), { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' }, { salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'), serverPrivateKey: Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url') });
  assert.equal(body.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
  // A browser's side: it reads back what was sent.
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const auth = Buffer.from('0123456789abcdef');
  const sealed = encryptPushPayload(Buffer.from('{"title":"Hello"}'), { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') });
  const salt = sealed.subarray(0, 16);
  const as = sealed.subarray(21, 21 + sealed[20]!);
  const ct = sealed.subarray(21 + sealed[20]!);
  const h = (k: Buffer, d: Buffer) => createHmac('sha256', k).update(d).digest();
  const hk = (s: Buffer, i: Buffer, info: Buffer, l: number) => h(h(s, i), Buffer.concat([info, Buffer.from([1])])).subarray(0, l);
  const ikm = hk(auth, ua.computeSecret(as), Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), as]), 32);
  const d = createDecipheriv('aes-128-gcm', hk(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hk(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12));
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(plain.subarray(0, plain.length - 1).toString(), '{"title":"Hello"}');
  // VAPID: an ES256 token for the push service's origin, checked with the public key.
  const { k, env } = keyPair();
  const cfg = vapidConfig(env, 'https://portal.example.com')!;
  const header = vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', cfg, Date.UTC(2026, 11, 7));
  const [, token, pub] = /^vapid t=([^,]+), k=(.+)$/.exec(header)!;
  assert.equal(pub, env.VAPID_PUBLIC_KEY);
  const [hh, cc, ss] = token!.split('.');
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: k.x, y: k.y }, format: 'jwk' });
  assert.equal(verify('sha256', Buffer.from(`${hh}.${cc}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(ss!, 'base64url')), true);
  const claims = JSON.parse(Buffer.from(cc!, 'base64url').toString()) as { aud: string; sub: string; exp: number };
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.sub, 'https://portal.example.com');
  assert.ok(claims.exp * 1000 - Date.UTC(2026, 11, 7) <= 24 * 3600_000);
});

test('sending: a device the push service no longer knows is "gone"; a failure never throws', async () => {
  const { env } = keyPair();
  const cfg = vapidConfig(env)!;
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p256dh: ua.getPublicKey().toString('base64url'), auth: Buffer.from('0123456789abcdef').toString('base64url') };
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const ok = await sendWebPush(sub, { title: 't', body: 'b', url: '/' }, cfg, { fetchImpl: (async (url: string, init: { headers: Record<string, string> }) => { seen.push({ url, headers: init.headers }); return new Response(null, { status: 201 }); }) as unknown as typeof fetch });
  assert.deepEqual(ok, { ok: true, status: 201, gone: false });
  assert.equal(seen[0]!.headers['Content-Encoding'], 'aes128gcm');
  assert.match(seen[0]!.headers.Authorization!, /^vapid t=/);
  assert.equal((await sendWebPush(sub, { title: 't', body: 'b', url: '/' }, cfg, { fetchImpl: (async () => new Response(null, { status: 410 })) as unknown as typeof fetch })).gone, true);
  assert.deepEqual(await sendWebPush(sub, { title: 't', body: 'b', url: '/' }, cfg, { fetchImpl: (async () => { throw new Error('down'); }) as unknown as typeof fetch }), { ok: false, status: 0, gone: false });
  assert.ok(pushPayload({ title: 'x'.repeat(500), body: 'y'.repeat(5000), url: '/' }).length < 1000, 'well under the push services\' limit');
});

test('only the browsers\' own push services are ever written to', () => {
  for (const ok of ['https://fcm.googleapis.com/fcm/send/x', 'https://web.push.apple.com/QGx', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-par02p.notify.windows.com/w/?token=x']) assert.equal(isPushEndpoint(ok), true, ok);
  for (const bad of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://localhost/x', 'https://169.254.169.254/latest', 'https://evil.example.com/push.apple.com', 'https://push.apple.com.evil.example/x', 'https://user:pw@fcm.googleapis.com/x', 42, null]) assert.equal(isPushEndpoint(bad), false, String(bad));
  const p256dh = createECDH('prime256v1');
  p256dh.generateKeys();
  const good = { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: p256dh.getPublicKey().toString('base64url'), auth: Buffer.alloc(16, 7).toString('base64url') } };
  assert.deepEqual(cleanPushSubscription(good), good);
  assert.equal(cleanPushSubscription({ ...good, keys: { ...good.keys, auth: 'short' } }), null);
  assert.equal(cleanPushSubscription({ ...good, endpoint: 'https://example.com/x' }), null);
  // Kept per person and device: a shared phone notifies only the person signed in now.
  assert.match(src('lib/push.ts'), /update: \{ p256dh: sub\.keys\.p256dh, auth: sub\.keys\.auth, userId: o\.userId, customerId: null,/);
  // Only from this site, as JSON, for the signed-in person.
  for (const route of [src('app/api/push/route.ts'), web('app/api/customer/push/route.ts')]) assert.match(route, /origin !== request\.nextUrl\.origin/);
});

test('a push goes out wherever a staff notice or a customer message is made', () => {
  const send = src('lib/whatsapp/send.ts');
  const toCustomer = between(send, 'export async function whatsAppToCustomer', '\n}\n');
  assert.match(toCustomer, /if \(note && m\.customerId\) await pushToCustomer\(\{ customerId: m\.customerId, message: note \}\)/);
  assert.ok(toCustomer.indexOf('pushToCustomer(') < toCustomer.indexOf('whatsAppCloudConfig()'), 'even when WhatsApp sending is not set up');
  const toStaff = between(send, 'export async function whatsAppToStaff', '\n}\n');
  assert.match(toStaff, /if \(m\.push !== false\) await pushToStaff\(\{ to: m\.to, exceptUserId: m\.exceptUserId, message: staffPush\(/);
  const notify = src('lib/workflow-notify.ts');
  assert.match(notify, /await pushToStaff\(\{ to: ids\.map\(\(id\) => \(\{ id \}\)\), message: \{ title: o\.notice\.heading,/);
  assert.match(notify, /push: false/, 'one push per notice, not two');
  // Colleagues: active and Verified only (the same people the staff emails reach), never the person who acted.
  assert.match(src('lib/push.ts'), /isActive: true, accountType: 'EMPLOYEE', \.\.\.VERIFIED_STAFF_WHERE,/);
});

test('the words on the lock screen: plain, the customer\'s own figures, and a page of the app', () => {
  const inv = customerPush('invoice', { invoiceNumber: 'INV-2026-000012', record: 'JC-2026-000123', total: '₦403,125.00', link: 'https://my.example.com/customer-portal/dashboard/payments' }, 'https://my.example.com');
  assert.deepEqual(inv, { title: 'Your invoice is ready', body: 'Invoice INV-2026-000012 · JC-2026-000123 · Total ₦403,125.00', url: '/customer-portal/dashboard/payments', tag: 'invoice' });
  assert.equal(customerPush('estimate_ready', { vehicle: 'Toyota Camry', link: 'https://evil.example.net/x' }, 'https://my.example.com')!.url, '/customer-portal/dashboard', 'a link elsewhere opens the app\'s first page');
  assert.equal(customerPush('not_a_message', {}, 'https://my.example.com'), null);
  assert.equal(pathOnSite('/workshop/job-cards/1?tab=x', 'https://portal.example.com', '/dashboard'), '/workshop/job-cards/1?tab=x');
  const staff = staffPush('staff_visitor', { details: 'Mr Example at the gate', link: 'https://portal.example.com/security/visitors' }, 'https://portal.example.com');
  assert.deepEqual(staff, { title: 'A visitor is here for you', body: 'Mr Example at the gate', url: '/security/visitors', tag: 'staff_visitor' });
});

test('the data inventory lists the new table, and the change is additive', () => {
  const entry = (DATA_INVENTORY as Record<string, { tenancy: string; classification: string[]; ai: string }>).PushSubscription;
  assert.ok(entry, 'PushSubscription is in the inventory');
  assert.equal(entry.tenancy, 'ORGANISATION');
  assert.ok(entry.classification.includes('PERSONAL'));
  assert.equal(entry.ai, 'NEVER');
  const schema = readFileSync(join(repo, 'packages', 'database', 'prisma', 'schema.prisma'), 'utf8');
  const model = between(schema, 'model PushSubscription {', '\n}');
  assert.match(model, /endpoint\s+String\s+@unique/);
  assert.match(model, /@@map\("push_subscriptions"\)/);
  assert.match(model, /onDelete: Cascade/);
});

// ── 5. "Send on WhatsApp" by device ───────────────────────────────────

test('the order: phone share sheet with the PDF; phone without it the WhatsApp app; computer WhatsApp Web and the download', () => {
  const url = 'https://wa.me/2348031234567?text=Hello';
  assert.deepEqual(whatsAppWays({ mobile: true, canShareFile: true, whatsAppUrl: url }), ['share-file', 'open-whatsapp', 'download']);
  assert.deepEqual(whatsAppWays({ mobile: true, canShareFile: false, whatsAppUrl: url }), ['open-whatsapp', 'download']);
  assert.deepEqual(whatsAppWays({ mobile: false, canShareFile: true, whatsAppUrl: url }), ['whatsapp-web', 'open-whatsapp', 'download'], 'a computer that could share still gets WhatsApp Web');
  assert.deepEqual(whatsAppWays({ mobile: false, canShareFile: false, whatsAppUrl: null }), ['download']);
  assert.deepEqual(whatsAppWays({ mobile: false, canShareFile: false, whatsAppUrl: null, message: 'The fleet report' }), ['whatsapp-web', 'download']);
  assert.deepEqual(whatsAppWays({ mobile: true, canShareFile: true, whatsAppUrl: null }), ['share-file', 'download']);
});

test('WhatsApp Web gets the same number and the same words as the wa.me message', () => {
  const text = 'Hello Tolu,\nView or download your invoice (PDF): https://portal.example.com/d/abc\n₦403,125.00 & more';
  const wa = `https://wa.me/2348031234567?text=${encodeURIComponent(text)}`;
  const webUrl = whatsAppWebUrl(wa)!;
  assert.match(webUrl, /^https:\/\/web\.whatsapp\.com\/send\?phone=2348031234567&text=/);
  assert.equal(new URL(webUrl).searchParams.get('text'), text);
  assert.ok(!webUrl.includes('+'), 'spaces are %20, never +');
  assert.equal(new URL(whatsAppWebUrl(null, 'The fleet report')!).searchParams.get('phone'), null);
  assert.equal(whatsAppWebUrl(null), null);
  assert.match(WHATSAPP_WEB_NOTE, /PDF is downloading/);
  // The screen: the PDF downloads as WhatsApp Web opens; the share sheet only on a phone.
  const actions = src('components/SharePdfActions.tsx');
  assert.match(actions, /const ways = whatsAppWays\(\{ mobile, canShareFile: canShare, whatsAppUrl, message \}\);/);
  assert.match(actions, /onClick=\{openWeb\} data-testid=\{`\$\{testId\}-web`\}[^>]*>\s*Send on WhatsApp Web/);
  assert.match(between(actions, 'const openWeb = () => {', '};'), /a\.href = download;[\s\S]*a\.download = '';[\s\S]*a\.click\(\);/);
  assert.match(actions, /if \(!detectDevice\(navigator\.userAgent, \{ maxTouchPoints: navigator\.maxTouchPoints \}\)\.mobile\) return;/);
});

test('every document message: the customer\'s name, the job card, the amount, and the secure link to view, download or approve', () => {
  const workshop = { name: 'Demo Autocare', phone: '0800 000 0001' };
  const PDF = 'https://portal.example.com/d/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde';
  const inv = invoiceMessage({ customerName: 'Tolu Example', invoiceNumber: 'INV-2026-000012', jobNumber: 'JC-2026-000123', total: 403_125, balance: 0, dueOn: null, portalUrl: null, pdfUrl: PDF, workshop });
  assert.match(inv, /^Hello Tolu,/);
  assert.match(inv, /job card JC-2026-000123 is ₦403,125\.00/);
  assert.ok(inv.includes(`View or download your invoice (PDF): ${PDF}`));
  const rct = receiptMessage({ customerName: 'Tolu Example', receiptNumber: 'RCT-2026-000077', amount: 50_000, jobNumber: 'JC-2026-000123', paidAt: new Date('2026-11-20T10:00:00Z'), balance: 0, pdfUrl: PDF, workshop });
  assert.match(rct, /₦50,000\.00/);
  assert.ok(rct.includes(`View or download your receipt (PDF): ${PDF}`));
  const est = estimateMessage({ customerName: 'Tolu Example', vehicle: { make: 'Toyota', model: 'Camry' }, jobNumber: 'JC-2026-000123', total: 116_000, deposit: 0, approvalUrl: 'https://portal.example.com/estimate/approve/x', approvalExpiresOn: null, pdfUrl: PDF, portalUrl: null, workshop });
  assert.ok(est.includes(`View or download your estimate (PDF): ${PDF}`));
  assert.match(est, /Approve or decline it here: /);
});

// ── 6. "Install the app" in every email ───────────────────────────────

test('every staff and customer email carries "Install the app" (its own app\'s Install page)', () => {
  const saved = { p: process.env.NEXT_PUBLIC_PORTAL_URL, w: process.env.NEXT_PUBLIC_WEBSITE_URL };
  process.env.NEXT_PUBLIC_PORTAL_URL = 'https://portal.example.com/';
  process.env.NEXT_PUBLIC_WEBSITE_URL = 'https://my.example.com';
  try {
    assert.equal(installAppLink('staff'), 'https://portal.example.com/install');
    assert.equal(installAppLink('customer'), 'https://my.example.com/install');
    assert.equal(installAppLink(undefined), null, 'a security email (no audience) has none');
    assert.equal(installAppLink('staff', { NEXT_PUBLIC_PORTAL_URL: '' }), null);
    const base = { previewText: 'p', companyName: "D'Phoenix Autocare", logoUrl: 'https://x/l.png', heading: 'h', bodyHtml: 'b' };
    const staff = renderEmailLayout({ ...base, audience: 'staff' });
    assert.match(staff, /<a href="https:\/\/portal\.example\.com\/install"[^>]*>Install the app<\/a>: D&#39;Phoenix Staff on your phone, tablet or computer, free\./);
    const customer = renderEmailLayout({ ...base, audience: 'customer' });
    assert.match(customer, /<a href="https:\/\/my\.example\.com\/install"[^>]*>Install the app<\/a>: D&#39;Phoenix Client/);
    assert.doesNotMatch(renderEmailLayout(base), /Install the app/);
    assert.doesNotMatch(renderEmailLayout({ ...base, audience: 'customer', installUrl: null }), /Install the app/);
    // The staff welcome (an invitation) and the customer welcome.
    const welcome = renderStaffAccessEmail({ kind: 'welcome', fullName: 'Technician One', email: 'tech@example.com', employeeId: 'DPA-0001', companyName: "D'Phoenix Autocare", branchName: 'Main', departmentName: null, roles: ['Technician'], isPlatformTeam: false, access: [], setPasswordUrl: 'https://portal.example.com/reset-password/t', setPasswordHours: 72, signInUrl: 'https://portal.example.com/login', logoUrl: 'https://x/l.png' });
    assert.match(welcome.html, /href="https:\/\/portal\.example\.com\/install"[^>]*>Install the app</);
    const cw = renderCustomerWelcomeEmail({ kind: 'welcome', customerName: 'Customer One', email: 'c@example.com', setPasswordUrl: 'https://my.example.com/customer-portal/reset-password?token=t', setPasswordHours: 72, signInUrl: 'https://my.example.com/customer-portal', logoUrl: 'https://x/l.png', companyName: "D'Phoenix Autocare", branchName: 'Main' });
    assert.match(cw.html, /href="https:\/\/my\.example\.com\/install"[^>]*>Install the app</);
  } finally {
    process.env.NEXT_PUBLIC_PORTAL_URL = saved.p;
    process.env.NEXT_PUBLIC_WEBSITE_URL = saved.w;
    if (saved.p === undefined) delete process.env.NEXT_PUBLIC_PORTAL_URL;
    if (saved.w === undefined) delete process.env.NEXT_PUBLIC_WEBSITE_URL;
  }
});

// ── 7. The staff set-password link on WhatsApp ────────────────────────

test('the set-password message: first name, the same one-time link, until when, where to sign in, and the app', () => {
  const m = staffSetPasswordMessage({ fullName: 'Technician One', organisationName: "D'Phoenix Autocare", email: 'tech@example.com', setPasswordUrl: 'https://portal.example.com/reset-password/TOKEN?callbackURL=%2Freset-password', expiresAt: new Date('2026-12-10T13:00:00Z'), signInUrl: 'https://portal.example.com/login', installUrl: 'https://portal.example.com/install', verified: false });
  assert.match(m, /^Hello Technician,\nYou have been invited to D'Phoenix Staff, the D'Phoenix Autocare staff portal\./);
  assert.match(m, /Set your password here: https:\/\/portal\.example\.com\/reset-password\/TOKEN\?callbackURL=%2Freset-password/);
  assert.match(m, /The link works once, until 10 December 2026, 14:00 \(Lagos time\)\. It is the same link as in the email to tech@example\.com; only the newest link works\./);
  assert.match(m, /Then sign in at https:\/\/portal\.example\.com\/login with your email address tech@example\.com\./);
  assert.match(m, /Install the app on your phone: https:\/\/portal\.example\.com\/install/);
  assert.match(staffSetPasswordMessage({ fullName: 'A', organisationName: 'Demo Autocare', email: 'a@example.com', setPasswordUrl: 'u', expiresAt: new Date(), signInUrl: 's', installUrl: null, verified: true }), /set a new password for your Demo Autocare staff account \(Demo Staff\)/);
});

test('the WhatsApp message carries the same single-use, expiring link as the email', () => {
  const ob = src('lib/staff-onboarding.ts');
  const fn = between(ob, 'export async function setPasswordLinkForWhatsApp(', '\n}\n');
  // The live link is sent as it is; only when there is none is a new one made, and emailed with that same link.
  assert.match(fn, /where: \{ value: userId, identifier: \{ startsWith: 'reset-password:' \}, expiresAt: \{ gt: new Date\(Date\.now\(\) \+ SHORTEST_LINK_MS\) \} \}/);
  assert.match(fn, /if \(live && token\) return \{ url: setPasswordAddress\(ctx\.baseURL, token\)/);
  assert.match(fn, /const url = await issueSetPasswordLink\(userId\);\s*const emailed = await sendStaffAccessEmail\(userId, 'welcome', undefined, url\);/);
  assert.match(ob, /const setPasswordUrl = kind === 'welcome' \? \(givenLink \?\? await issueSetPasswordLink\(userId\)\) : undefined;/);
  assert.match(between(ob, 'export async function issueSetPasswordLink(', '\n}\n'), /return setPasswordAddress\(ctx\.baseURL, token\);/);
});

test('only the people allowed to invite get the WhatsApp option: the MD for staff they manage, the Front Desk for their own invitations', () => {
  const actions = src('lib/actions/users-admin.ts');
  const fn = between(actions, 'export async function staffSetPasswordOnWhatsApp(', '\n}\n');
  assert.match(fn, /await refuseDuringAssist\('users\.set_password_whatsapp'\);/);
  assert.match(fn, /const asMd = decide\(p, 'admin\.users\.manage'\)\.allowed;/);
  assert.match(fn, /await authorize\('admin\.users\.manage', undefined, 'users\.set_password_whatsapp'\);\s*await manageableStaff\(userId\);/);
  assert.match(fn, /await authorize\('staff\.records\.manage', undefined, 'staff_records\.set_password_whatsapp'\);/);
  // The Front Desk: someone in their organisation who has a login but has not set their password, never an administrator or the MD.
  assert.match(fn, /hasLogin: true, emailVerified: false, NOT: \{ roles: \{ some: \{ role: \{ OR: \[\{ isSuperAdmin: true \}, \{ slug: \{ in: MD_ONLY_TARGET_ROLES \} \}\] \} \} \} \}/);
  assert.match(actions, /const MD_ONLY_TARGET_ROLES = \['owner', 'executive', 'administrator', 'branch-administrator', 'it-administrator'\];/);
  // Audited, without the link.
  assert.match(fn, /action: 'user\.set_password_whatsapp'[^\n]*metadata: \{ person: u\.fullName, as: asMd \? 'MD' : 'Front Desk', newOneEmailed: issued\.emailed \}/);
  assert.doesNotMatch(between(fn, "action: 'user.set_password_whatsapp'", '});'), /issued\.url|setPasswordUrl|token/);
  // The screens: on Users (the MD) beside "Send the welcome email again"; on Staff records (the Front Desk) only for people not verified yet.
  const users = src('app/(app)/users/page.tsx');
  assert.match(users, /const refused = await layoutGuard\('admin\.users\.manage', '\/users'\);\s*if \(refused\) return refused;/);
  assert.match(between(users, '{u.isActive && u.hasLogin ? (', ') : null}'), /resendWelcomeFormAction[\s\S]*<WhatsAppSendButton prepare=\{\{ staff: \{ userId: u\.id \} \}\} label="Send the link on WhatsApp" testId="staff-link-whatsapp" \/>/);
  const records = src('app/(app)/workshop/staff/page.tsx');
  assert.match(records, /\{s\.verification\.label !== 'Verified' && \(s\.phone \|\| s\.secondPhone\) \? \(\s*<div className="mt-2"><WhatsAppSendButton prepare=\{\{ staff: \{ userId: s\.id \} \}\}/);
  assert.match(src('components/WhatsAppSendButton.tsx'), /'staff' in prepare \? await staffSetPasswordOnWhatsApp\(prepare\.staff\)/);
});

// ── 8. Found by the role tests (Stage 7 fixes) ────────────────────────

test('the Install page says "Install below" only when the button is there, "already installed" in the installed app, and notifications only when set up', () => {
  const panel = src('components/install/AppInstall.tsx');
  assert.match(panel, /const guide = installSteps\(device, appName, \{ offered: canInstall, push: Boolean\(publicKey\) \}\);/);
  assert.match(panel, /guide\.canPrompt && canInstall \?/);
  assert.match(panel, /standalone \? `\$\{appName\} is already installed on this device: you are using it now\.`/);
  // The other devices' steps never say "below" (no button there) and say nothing about notifications unless set up.
  assert.match(panel, /installSteps\(detectDevice\(o\.ua\), appName, \{ push: Boolean\(publicKey\) \}\)/);
  // The notifications panel shows only when they are set up (pushSupport 'off' without VAPID keys).
  assert.match(panel, /if \(support === null \|\| support === 'off'\) return null;/);
  assert.equal(pushSupport(detectDevice(UA.iphoneSafari), { configured: false, standalone: false, hasPush: false }), 'off');
});

test('the banner and the Install pages say where the app opens from on this device', () => {
  assert.equal(opensFrom(detectDevice(UA.androidChrome)), 'from your home screen');
  assert.equal(opensFrom(detectDevice(UA.iphoneSafari)), 'from your home screen');
  assert.equal(opensFrom(detectDevice(UA.ipadAsMac, { maxTouchPoints: 5 })), 'from your home screen');
  assert.equal(opensFrom(detectDevice(UA.windowsChrome)), 'from your desktop or taskbar');
  assert.equal(opensFrom(detectDevice(UA.macSafari)), 'from the Dock');
  const panel = src('components/install/AppInstall.tsx');
  assert.match(panel, /on this device: it opens \{from\} like any other app\./);
  assert.match(panel, /setFrom\(opensFrom\(d\)\);/);
  assert.doesNotMatch(panel, /opens from your home screen like any other app/);
  assert.match(src('app/install/page.tsx'), /it opens \$\{opensFrom\(detectDevice\(userAgent\)\)\} like any other app/);
});

test('the Client Portal\'s Install page shows inside the portal (account menu, menu, bottom bar) when the customer is signed in', () => {
  const page = web('app/customer-portal/install/page.tsx');
  assert.match(page, /if \(me\) \{\s*const \{ who, initialUnread \} = await portalShellProps\(me\);\s*return \(\s*<PortalShell who=\{who\} initialUnread=\{initialUnread\}>/);
  assert.match(page, /<CustomerAuthShell/, 'signed out: the sign-in frame');
  // The dashboard's frame is built the same way.
  assert.match(web('app/customer-portal/dashboard/layout.tsx'), /const \{ who, initialUnread \} = await portalShellProps\(me\);/);
});

test('the "message is ready" note names only the buttons this device shows', () => {
  const docDesktop = waysNote(whatsAppWays({ mobile: false, canShareFile: false, whatsAppUrl: 'https://wa.me/234803?text=x' }), 'document');
  assert.match(docDesktop, /^“Send on WhatsApp Web” opens WhatsApp Web with the message and its link to the PDF, and downloads the PDF/);
  assert.match(docDesktop, /“Open WhatsApp” sends the same message from the WhatsApp app instead\.$/);
  assert.doesNotMatch(docDesktop, /Share PDF|On a phone/);
  const docPhone = waysNote(whatsAppWays({ mobile: true, canShareFile: true, whatsAppUrl: 'https://wa.me/234803?text=x' }), 'document');
  assert.equal(docPhone, '“Share PDF on WhatsApp” sends the PDF itself with the message; “Open WhatsApp” sends the message with a link to the PDF.');
  const docPhoneNoShare = waysNote(whatsAppWays({ mobile: true, canShareFile: false, whatsAppUrl: 'https://wa.me/234803?text=x' }), 'document');
  assert.equal(docPhoneNoShare, '“Open WhatsApp” sends the message with a link to the PDF; “Download PDF” saves the file.');
  assert.doesNotMatch(docPhone + docPhoneNoShare, /WhatsApp Web/);
  // A set-password link: WhatsApp Web first on a computer, the WhatsApp app on a phone.
  assert.deepEqual(linkWays({ mobile: false }), ['whatsapp-web', 'open-whatsapp']);
  assert.deepEqual(linkWays({ mobile: true }), ['open-whatsapp']);
  assert.equal(waysNote(linkWays({ mobile: false }), 'link'), '“Send on WhatsApp Web” opens WhatsApp Web with the message; “Open WhatsApp” sends the same message from the WhatsApp app instead.');
  assert.equal(waysNote(linkWays({ mobile: true }), 'link'), '“Open WhatsApp” opens WhatsApp with the message: check it and send.');
  // The server's notes name no button: the page adds the sentence for the buttons it shows.
  const wa = src('lib/actions/whatsapp.ts');
  assert.match(wa, /const STAFF_NOTE = 'The message is ready — nothing has been sent yet\.';/);
  assert.match(wa, /const DOCUMENT_NOTE = 'The message is ready — nothing has been sent yet\.';/);
  const fn = between(src('lib/actions/users-admin.ts'), 'export async function staffSetPasswordOnWhatsApp(', '\n}\n');
  assert.doesNotMatch(between(fn, 'note: issued.emailed === null', '};'), /“|Open WhatsApp|WhatsApp Web/);
  const button = src('components/WhatsAppSendButton.tsx');
  assert.match(button, /\[state\.note, waysNote\(ways, 'document' in prepare \? 'document' : 'link'\)\]\.filter\(Boolean\)\.join\(' '\)/);
  assert.match(button, /<SharePdfActions doc=\{prepare\.document\} whatsAppUrl=\{state\.url\} testId=\{testId\} onWays=\{onWays\} \/>/);
  assert.match(button, /<WhatsAppLinks url=\{state\.url\} testId=\{testId\} className=\{green\} onWays=\{onWays\} \/>/);
  assert.match(src('components/SharePdfActions.tsx'), /useEffect\(\(\) => \{ onWays\?\.\(shown\.split\(','\) as WhatsAppWay\[\]\); \}, \[shown, onWays\]\);/);
});

test('on a phone the receipt row wraps: its words on top, the WhatsApp choices below, never squeezed or off the screen', () => {
  const page = src('app/(app)/workshop/job-cards/[id]/page.tsx');
  const row = between(page, '{payments.map((p: (typeof payments)[number]) => (', '))}');
  assert.match(row, /className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 [^"]*" data-testid="payment-row"/);
  assert.match(row, /<div className="min-w-0 flex-1 basis-56">/);
  assert.match(row, /<div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">/);
  assert.doesNotMatch(row, /shrink-0/, 'the buttons never keep the words from wrapping');
  // The WhatsApp panels never grow wider than their place.
  assert.match(src('components/WhatsAppSendButton.tsx'), /className="inline-flex max-w-full flex-col items-start gap-1" data-testid=\{`\$\{testId\}-panel`\}/);
  assert.match(src('components/SharePdfActions.tsx'), /className="inline-flex max-w-full flex-col items-start gap-1" data-testid=\{`\$\{testId\}-share`\}/);
});

test('the Front Desk is told the true reason for a staff record without a login (the invitation first), and is still refused', () => {
  const fn = between(src('lib/actions/users-admin.ts'), 'export async function staffSetPasswordOnWhatsApp(', '\n}\n');
  const desk = between(fn, "await authorize('staff.records.manage'", "if (!invited) throw new Error('Only the MD can send this person a set-password link.');");
  assert.match(desk, /if \(record && \(!record\.hasLogin \|\| isNoLoginEmail\(record\.email\)\)\) throw new Error\(`\$\{record\.fullName\} has no login yet\. Send the invitation first\.`\);/);
  assert.ok(fn.indexOf('has no login yet. Send the invitation first.') < fn.indexOf("'Only the MD can send this person a set-password link.'"), 'the true reason comes first');
  // The MD gets the same reason.
  assert.match(fn, /if \(!u\.hasLogin \|\| isNoLoginEmail\(u\.email\)\) throw new Error\(`\$\{u\.fullName\} has no login yet\. Send the invitation first\.`\);/);
});

test('the staff "forgot password" email: in the organisation\'s name, with "Install the app"', () => {
  const saved = process.env.NEXT_PUBLIC_PORTAL_URL;
  process.env.NEXT_PUBLIC_PORTAL_URL = 'https://portal.example.com';
  try {
    const m = renderPasswordResetEmail({ fullName: 'Technician One', email: 'tech@example.com', url: 'https://portal.example.com/reset-password/t', companyName: "D'Phoenix Autocare", logoUrl: 'https://x/l.png' });
    assert.equal(m.subject, "Reset your D'Phoenix Autocare staff password");
    assert.match(m.html, /reset the password for your D&#39;Phoenix Autocare staff account/);
    assert.match(m.html, /href="https:\/\/portal\.example\.com\/install"[^>]*>Install the app</);
    // "EJO 100" only in the product line of the footer, as in every other email.
    const words = m.html.replace(/<[^>]+>/g, ' ');
    assert.equal((words.match(/EJO 100/g) ?? []).length, (renderEmailLayout({ previewText: 'p', companyName: "D'Phoenix Autocare", logoUrl: 'https://x/l.png', heading: 'h', bodyHtml: 'b', audience: 'staff' }).replace(/<[^>]+>/g, ' ').match(/EJO 100/g) ?? []).length);
  } finally {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_PORTAL_URL; else process.env.NEXT_PUBLIC_PORTAL_URL = saved;
  }
});

test('employee IDs: a branch coded like its organisation gives DPA-0002, not DPA-DPA-0002; earlier IDs stay and keep counting', () => {
  const one = uniqueBranchPrefixes("D'Phoenix Autocare", [{ id: 'vi', name: 'Victoria Island Workshop', code: 'DPA' }]);
  assert.equal(one.get('vi'), 'DPA');
  assert.equal(formatEmployeeId(one.get('vi')!, 2), 'DPA-0002');
  // Other branches keep ORG-BRANCH.
  const two = uniqueBranchPrefixes("D'Phoenix Autocare", [{ id: 'vi', name: 'Victoria Island Workshop', code: 'DPA' }, { id: 'ik', name: 'Ikeja' }]);
  assert.equal(two.get('ik'), 'DPA-IKE');
  // Numbers carry on after the IDs already given as DPA-DPA-NNNN (they are never changed).
  assert.deepEqual(earlierPrefixes('DPA'), ['DPA-DPA']);
  assert.deepEqual(earlierPrefixes('DPA-IKE'), []);
  const next = between(src('lib/staff-onboarding.ts'), 'export async function nextEmployeeId(', '\n}\n');
  assert.match(next, /const pattern = `\^\(\$\{\[prefix, \.\.\.earlierPrefixes\(prefix\)\]\.join\('\|'\)\}\)-\[0-9\]\{1,9\}\$`;/);
  assert.doesNotMatch(next, /update|updateMany/, 'IDs already given are never rewritten');
});


// ── Phase 5: Stage 7 brought up to date with Phases 1 to 4 ─────────────

/** The text of one exported function, up to the next top-level export. */
function fnBody(source: string, name: string): string {
  const at = source.indexOf(`export async function ${name}(`);
  assert.ok(at >= 0, `${name} exists`);
  const next = source.indexOf('\nexport ', at + 10);
  return source.slice(at, next < 0 ? undefined : next);
}

test('the Install page is open to everyone (signed in or not) and holds nothing private', () => {
  assert.match(src('middleware.ts'), /const ALWAYS_PUBLIC = \[[^\]]*'\/install'[^\]]*\]/);
  const page = src('app/install/page.tsx');
  assert.doesNotMatch(page, /prisma\./, 'no records are read for the Install page');
  assert.doesNotMatch(page, /customer|invoice|naira|amount/i);
});

test('notifications on a device: same-site JSON only, the signed-in staff member\'s own devices only', () => {
  const route = src('app/api/push/route.ts');
  assert.match(route, /if \(!origin \|\| origin !== request\.nextUrl\.origin \|\| !\(request\.headers\.get\('content-type'\) \?\? ''\)\.includes\('application\/json'\)\) return answer\(\{ error: 'Not allowed\.' \}, 403\);/);
  assert.match(route, /if \(!u\?\.isActive \|\| !u\.organisationId\) return answer\(\{ error: 'Sign in first\.' \}, 401\);/);
  // The account comes from the session, never from the request.
  assert.match(route, /keepStaffDevice\(\{ userId: me\.id, organisationId: me\.organisationId,/);
  assert.doesNotMatch(route, /b\.userId|body\.userId/);
  const push = src('lib/push.ts');
  assert.match(push, /deleteMany\(\{ where: \{ endpoint: o\.replaces, userId: o\.userId \} \}\)/, 'replacing a device only ever removes your own');
  assert.match(push, /deleteMany\(\{ where: \{ endpoint, userId \} \}\)/, 'switching off only ever removes your own');
});

test('the set-password link on WhatsApp: never during an assisted session, the MD or the Front Desk for its own invitations, and the link never reaches the audit trail', () => {
  const fn = fnBody(src('lib/actions/users-admin.ts'), 'staffSetPasswordOnWhatsApp');
  assert.ok(fn.indexOf("refuseDuringAssist('users.set_password_whatsapp')") < fn.indexOf('getPrincipal()'), 'refused during assist before anything else');
  assert.match(fn, /await authorize\('admin\.users\.manage', undefined, 'users\.set_password_whatsapp'\);\s*await manageableStaff\(userId\);/);
  assert.match(fn, /await authorize\('staff\.records\.manage', undefined, 'staff_records\.set_password_whatsapp'\);/);
  assert.match(fn, /if \(!invited\) throw new Error\('Only the MD can send this person a set-password link\.'\);/);
  const audit = fn.slice(fn.indexOf("action: 'user.set_password_whatsapp'"));
  assert.match(audit, /metadata: \{ person: u\.fullName, as: asMd \? 'MD' : 'Front Desk', newOneEmailed: issued\.emailed \}/);
  assert.doesNotMatch(audit.slice(0, audit.indexOf('}') + 1), /url|link|token/i);
});

test('a push to a colleague goes only to active, verified staff accounts', () => {
  const push = src('lib/push.ts');
  assert.match(push, /user: \{\s*isActive: true, accountType: 'EMPLOYEE', \.\.\.VERIFIED_STAFF_WHERE,/);
});
