/*
 * The installed app's service worker: the same file in the staff portal and
 * the Client Portal (a unit test keeps the two copies identical and checks
 * every rule below).
 *
 * What it keeps on the device: ONLY the build's own files (/_next/static,
 * named by their content), the app icons, the logo and the offline page.
 * Never a page, never data, never a document: pages are always fetched
 * from the server, and when there is no connection the offline page is
 * shown instead.
 *
 * What it never touches: anything that is not a GET (sign-in, server
 * actions, every form), /api/ (sign-in, PDFs and downloads, live data),
 * /d/ (a customer's document link), other sites, and the app's data
 * requests while moving between pages. Those go to the server exactly as
 * without a service worker.
 *
 * It also shows the free push notifications (Web Push) and opens the page
 * a notification points to when it is tapped.
 *
 * Registered as /sw.js?home=<the app's first page>&api=<where to keep the
 * notification subscription>.
 */
const VERSION = 'ejo-sw-1';
const STATIC_CACHE = VERSION + '-static';
const OFFLINE_URL = '/offline.html';
const MAX_STATIC_FILES = 200;

const params = new URL(self.location.href).searchParams;
const sameSitePath = (value, fallback) => (typeof value === 'string' && /^\/(?![/\\])/.test(value) ? value : fallback);
const HOME = sameSitePath(params.get('home'), '/');
const PUSH_API = sameSitePath(params.get('api'), '');

/** Files that may be kept on the device: the build's files, icons, the logo and the offline page. */
function isStaticAsset(url) {
  return url.pathname.startsWith('/_next/static/')
    || url.pathname.startsWith('/icons/')
    || url.pathname.startsWith('/images/logo/')
    || url.pathname === OFFLINE_URL;
}

/** Never answered by the service worker: sign-in, data, PDFs and downloads, document links, the app's own files. */
function isPassThrough(url) {
  return url.pathname.startsWith('/api/')
    || url.pathname.startsWith('/d/')
    || url.pathname.startsWith('/_next/data/')
    || url.pathname.startsWith('/_next/image')
    || url.pathname === '/sw.js'
    || url.pathname === '/manifest.webmanifest';
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE)
      .then((cache) => cache.add(new Request(OFFLINE_URL, { cache: 'reload' })))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith('ejo-sw-') && n !== STATIC_CACHE).map((n) => caches.delete(n)));
    if (self.registration.navigationPreload) await self.registration.navigationPreload.enable().catch(() => undefined);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  // Sign-in, server actions and every form: straight to the server.
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isPassThrough(url)) return;
  if (request.mode === 'navigate') {
    event.respondWith(page(event));
    return;
  }
  if (isStaticAsset(url)) event.respondWith(staticFile(request, url));
  // Anything else (the app's data while moving between pages…): untouched.
});

/** A page: always from the server, never kept. With no connection, the offline page. */
async function page(event) {
  try {
    const preloaded = await event.preloadResponse;
    if (preloaded) return preloaded;
    return await fetch(event.request);
  } catch (err) {
    const offline = await caches.match(OFFLINE_URL);
    return offline || Response.error();
  }
}

/** Only a plain, public, successful answer from this site is kept. */
function keepable(response) {
  if (!response || !response.ok || response.type !== 'basic') return false;
  const cacheControl = response.headers.get('Cache-Control') || '';
  return !/no-store|private/i.test(cacheControl);
}

async function staticFile(request, url) {
  const cache = await caches.open(STATIC_CACHE);
  const kept = await cache.match(request);
  // The build's files never change under the same name: the kept copy is used.
  if (kept && url.pathname.startsWith('/_next/static/')) return kept;
  const fresh = fetch(request).then((response) => {
    if (keepable(response)) cache.put(request, response.clone()).then(() => trim(cache)).catch(() => undefined);
    return response;
  });
  // Icons, the logo and the offline page: the kept copy at once, refreshed for next time.
  if (kept) {
    fresh.catch(() => undefined);
    return kept;
  }
  return fresh;
}

async function trim(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_STATIC_FILES; i += 1) await cache.delete(keys[i]);
}

/** Only a page of this app is ever opened from a notification. */
function openable(value) {
  try {
    const url = new URL(value, self.location.origin);
    return url.origin === self.location.origin ? url.href : new URL(HOME, self.location.origin).href;
  } catch (err) {
    return new URL(HOME, self.location.origin).href;
  }
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (err) {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'New notification';
  const options = {
    body: typeof data.body === 'string' ? data.body : '',
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-96.png',
    data: { url: openable(data.url || HOME) },
  };
  if (typeof data.tag === 'string' && data.tag) options.tag = data.tag;
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = openable(event.notification.data && event.notification.data.url);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin !== self.location.origin) continue;
      await client.focus();
      if ('navigate' in client) await client.navigate(target).catch(() => undefined);
      return;
    }
    await self.clients.openWindow(target);
  })());
});

/** The browser renewed the subscription: the new one replaces the old one on the server. */
self.addEventListener('pushsubscriptionchange', (event) => {
  if (!PUSH_API) return;
  event.waitUntil((async () => {
    const old = event.oldSubscription;
    const key = old && old.options && old.options.applicationServerKey;
    const renewed = event.newSubscription || (key ? await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }) : null);
    if (!renewed) return;
    await fetch(PUSH_API, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscription: renewed.toJSON(), replaces: old ? old.endpoint : null }),
    });
  })().catch(() => undefined));
});
