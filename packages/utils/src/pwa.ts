/**
 * The installed apps (PWA), shared by both: "<Brand> Staff" (the staff
 * portal) and "<Brand> Client" (the Client Portal). Pure: no browser, no
 * database, so the pages, the banner and the tests read the same rules.
 *
 *   appNames         the two apps' names, from the organisation's name
 *   detectDevice     which phone, tablet or computer, from the browser's user agent
 *   installSteps     what to tap on that device to install the app
 *   opensFrom        where the installed app opens from on that device
 *   installBanner    whether the gentle "Install the app" banner shows
 *   pushSupport      whether this device can get notifications, or what it needs first
 */

/** "D'Phoenix Autocare" → "D'Phoenix": the first word of the organisation's name. */
export function brandWord(organisationName: string | null | undefined): string {
  const name = String(organisationName ?? '').trim();
  return name.split(/\s+/)[0] || 'EJO';
}

/** The two installed apps: "D'Phoenix Staff" and "D'Phoenix Client". */
export function appNames(organisationName: string | null | undefined): { staff: string; client: string } {
  const brand = brandWord(organisationName);
  return { staff: `${brand} Staff`, client: `${brand} Client` };
}

export type DeviceOs = 'android' | 'ios' | 'desktop';
export type DeviceBrowser = 'chrome' | 'edge' | 'samsung' | 'safari' | 'firefox' | 'opera' | 'other';
export type Device = {
  os: DeviceOs;
  browser: DeviceBrowser;
  /** A phone or a tablet (Android, iPhone, iPad). */
  mobile: boolean;
  /** iPhone or iPad's iOS version (16.4 → 16.4), or null. */
  iosVersion: number | null;
  /** Inside another app's own browser (WhatsApp, Facebook, Instagram…), which cannot install. */
  inApp: boolean;
};

/**
 * The device from the browser's user agent. An iPad on iPadOS 13 and later
 * says it is a Mac: it is told apart by its touch screen (maxTouchPoints).
 */
export function detectDevice(userAgent: string | null | undefined, o: { maxTouchPoints?: number } = {}): Device {
  const ua = String(userAgent ?? '');
  const ipadAsMac = /Macintosh/.test(ua) && (o.maxTouchPoints ?? 0) > 1;
  const ios = /iPhone|iPad|iPod/.test(ua) || ipadAsMac;
  const android = !ios && /Android/i.test(ua);
  const os: DeviceOs = ios ? 'ios' : android ? 'android' : 'desktop';
  const inApp = /FBAN|FBAV|FB_IAB|Instagram|WhatsApp|Line\/|; wv\)|GSA\//.test(ua);
  let browser: DeviceBrowser = 'other';
  if (/SamsungBrowser/i.test(ua)) browser = 'samsung';
  else if (/EdgA?\/|EdgiOS\//.test(ua)) browser = 'edge';
  else if (/OPR\/|Opera|OPT\//.test(ua)) browser = 'opera';
  else if (/FxiOS|Firefox\//.test(ua)) browser = 'firefox';
  else if (/CriOS|Chrome\/|Chromium\//.test(ua)) browser = 'chrome';
  else if (/Safari\//.test(ua) && /Version\//.test(ua)) browser = 'safari';
  const v = ios ? /OS (\d+)[_.](\d+)/.exec(ua) ?? (ipadAsMac ? /Version\/(\d+)\.(\d+)/.exec(ua) : null) : null;
  const iosVersion = v ? Number(`${v[1]}.${v[2]}`) : null;
  return { os, browser, mobile: os !== 'desktop' || /Mobi|Tablet/i.test(ua), iosVersion, inApp };
}

export type InstallGuide = {
  /** Which device the steps are for, in plain words. */
  device: string;
  steps: string[];
  /** Chrome and Edge offer their own install window: the page shows an "Install" button that opens it. */
  canPrompt: boolean;
  /** Said under the steps (another browser to use, notifications on iPhone…). */
  note: string | null;
};

const IOS_PUSH_NOTE = 'Notifications on iPhone and iPad need iOS 16.4 or later, and the app opened from its icon on the home screen.';

export type InstallStepsOptions = {
  /**
   * The browser has offered its own install window, so the page shows an
   * "Install" button: only then do the steps say to press it. Without the
   * offer (already installed, or Chrome has not offered it yet) the steps go
   * through the browser's menu.
   */
  offered?: boolean;
  /** Notifications are set up on the server: only then is anything said about them. */
  push?: boolean;
};

/** The steps to install the app on this device, in plain words. */
export function installSteps(d: Device, appName: string, o: InstallStepsOptions = {}): InstallGuide {
  const offered = o.offered === true;
  const iosNote = o.push ? IOS_PUSH_NOTE : null;
  if (d.inApp) {
    return {
      device: d.os === 'ios' ? 'iPhone or iPad' : d.os === 'android' ? 'Android phone or tablet' : 'Computer',
      steps: [
        'This page is open inside another app (for example WhatsApp), which cannot install apps.',
        d.os === 'ios' ? 'Tap the menu, then “Open in Safari”.' : 'Tap the menu (⋮), then “Open in Chrome” (or your browser).',
        'Then follow the steps shown there.',
      ],
      canPrompt: false,
      note: null,
    };
  }
  if (d.os === 'ios') {
    const safari = [
      'Tap the Share button (the square with an arrow pointing up). In Safari it is at the bottom of the screen on iPhone, at the top on iPad.',
      'Scroll down and tap “Add to Home Screen”.',
      `Tap “Add”. The ${appName} icon appears on your home screen: open the app from there.`,
    ];
    if (d.browser === 'safari') return { device: 'iPhone or iPad (Safari)', steps: safari, canPrompt: false, note: iosNote };
    return {
      device: 'iPhone or iPad',
      steps: [
        d.browser === 'chrome' || d.browser === 'edge'
          ? 'Tap the Share button at the top right of the address bar (on older versions, open this page in Safari instead).'
          : 'Open this page in Safari (copy the address, open Safari, paste it).',
        'Tap “Add to Home Screen” (scroll down the list if you do not see it).',
        `Tap “Add”. The ${appName} icon appears on your home screen: open the app from there.`,
      ],
      canPrompt: false,
      note: iosNote,
    };
  }
  if (d.os === 'android') {
    if (d.browser === 'samsung') {
      return {
        device: 'Android (Samsung Internet)',
        steps: ['Tap the menu (☰) at the bottom right.', 'Tap “Add page to”, then “Home screen” (or “Install app” where it is offered).', `Tap “Add”. The ${appName} icon appears on your home screen.`],
        canPrompt: true,
        note: null,
      };
    }
    if (d.browser === 'firefox') {
      return {
        device: 'Android (Firefox)',
        steps: ['Tap the menu (⋮).', 'Tap “Install” (or “Add to Home screen”).', `Tap “Add”. The ${appName} icon appears on your home screen.`],
        canPrompt: false,
        note: 'Chrome is the easiest way to install it on Android.',
      };
    }
    return {
      device: d.browser === 'edge' ? 'Android (Edge)' : 'Android (Chrome)',
      steps: offered
        ? [
          'Tap “Install” below.',
          'Tap “Install” again in the window that opens.',
          `The ${appName} icon appears on your home screen and in your apps: open it from there.`,
        ]
        : [
          d.browser === 'edge' ? 'Tap the menu (…) at the bottom of the screen.' : 'Tap the menu (⋮) at the top right of Chrome.',
          d.browser === 'edge' ? 'Tap “Add to phone” (or “Install app”), then “Install”.' : 'Tap “Install app” (or “Add to Home screen”), then “Install”.',
          `The ${appName} icon appears on your home screen and in your apps: open it from there.`,
        ],
      canPrompt: true,
      note: offered ? null : `If the menu does not offer it, ${appName} may already be installed: look for its icon on your home screen or in your apps.`,
    };
  }
  // Computers.
  if (d.browser === 'chrome' || d.browser === 'edge' || d.browser === 'opera') {
    const edge = d.browser === 'edge';
    return {
      device: edge ? 'Computer (Microsoft Edge)' : 'Computer (Google Chrome)',
      steps: [
        offered
          ? 'Click “Install” below, or the install icon at the right end of the address bar (a small screen with a down arrow).'
          : 'Click the install icon at the right end of the address bar (a small screen with a down arrow).',
        edge ? `Or open the menu (…), then Apps → “Install ${appName}”.` : `Or open the menu (⋮), then “Install ${appName}…” (in newer versions under “Cast, save and share”).`,
        `Click “Install”. ${appName} opens in its own window, and you can pin it to the taskbar or dock.`,
      ],
      canPrompt: true,
      note: offered ? null : `If there is no install icon or menu item, ${appName} may already be installed: open it from your desktop, Start menu, taskbar or dock.`,
    };
  }
  if (d.browser === 'safari') {
    return {
      device: 'Mac (Safari)',
      steps: ['In the menu bar, click File → “Add to Dock” (macOS Sonoma or later).', `Click “Add”. ${appName} opens from the Dock in its own window.`],
      canPrompt: false,
      note: 'On an older Mac, open this page in Google Chrome or Microsoft Edge to install it.',
    };
  }
  return {
    device: 'Computer',
    steps: ['Open this page in Google Chrome or Microsoft Edge.', 'Click the install icon at the right end of the address bar.', `Click “Install”. ${appName} opens in its own window.`],
    canPrompt: false,
    note: 'This browser cannot install apps; it still works here as a website.',
  };
}

/**
 * Where the installed app opens from on this device, for the banner and
 * the Install page: the home screen on a phone or tablet, the desktop or
 * taskbar on a computer (the Dock on a Mac with Safari).
 */
export function opensFrom(d: Device): string {
  if (d.os !== 'desktop') return 'from your home screen';
  return d.browser === 'safari' ? 'from the Dock' : 'from your desktop or taskbar';
}

/** How long "Not now" on the banner is remembered: for good on this browser (the Install page is always in the menu). */
export const INSTALL_BANNER_KEY = 'ejo-install-banner-dismissed';
export const PUSH_PROMPT_KEY = 'ejo-push-prompt-dismissed';

/**
 * Whether the gentle "Install the app" banner shows after sign-in: only on
 * the app's first page (where signing in lands: never over a form or a
 * page someone is working on), never in the installed app, never once
 * dismissed on this browser, never on the Install page itself, and never
 * inside another app's browser (it cannot install there).
 */
export function installBanner(o: { standalone: boolean; dismissed: boolean; path: string; home: string; inApp?: boolean }): boolean {
  if (o.standalone || o.dismissed || o.inApp) return false;
  if (/(^|\/)install\/?$/.test(o.path)) return false;
  const bare = (p: string) => p.replace(/\/+$/, '') || '/';
  return bare(o.path) === bare(o.home);
}

export type PushSupport = 'ready' | 'install-first' | 'update-ios' | 'unsupported' | 'off';

/**
 * Whether this device can turn notifications on now:
 *   off            notifications are not set up on the server (no VAPID keys): nothing is offered
 *   ready          the browser can do it
 *   install-first  iPhone or iPad: only the installed app (from the home screen) gets notifications
 *   update-ios     iPhone or iPad older than iOS 16.4
 *   unsupported    this browser has no Web Push
 */
export function pushSupport(d: Device, o: { configured: boolean; standalone: boolean; hasPush: boolean }): PushSupport {
  if (!o.configured) return 'off';
  if (d.os === 'ios') {
    if (d.iosVersion !== null && d.iosVersion < 16.4) return 'update-ios';
    if (!o.standalone) return 'install-first';
  }
  return o.hasPush ? 'ready' : 'unsupported';
}

/** "Android · Chrome": how a device is named in the list of notification devices (never the whole user agent). */
export function deviceLabel(d: Device): string {
  const os = d.os === 'ios' ? 'iPhone or iPad' : d.os === 'android' ? 'Android' : 'Computer';
  const b = { chrome: 'Chrome', edge: 'Edge', samsung: 'Samsung Internet', safari: 'Safari', firefox: 'Firefox', opera: 'Opera', other: 'browser' }[d.browser];
  return `${os} · ${b}`;
}

/** The VAPID public key (base64url) as the bytes PushManager.subscribe wants. */
export function base64UrlToBytes(value: string): Uint8Array {
  const b64 = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
  const bin = typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('binary');
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/** The parts of a push subscription the server keeps (PushSubscription.toJSON()). */
export type PushSubscriptionInput = { endpoint: string; keys: { p256dh: string; auth: string } };

/**
 * Only the browsers' own push services are written to (Google, Apple,
 * Mozilla, Microsoft), over https: the server never posts to an address a
 * browser made up.
 */
export function isPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length > 1000) return false;
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  return ['fcm.googleapis.com', 'android.googleapis.com', 'updates.push.services.mozilla.com', 'push.services.mozilla.com'].includes(host)
    || host.endsWith('.push.apple.com')
    || host.endsWith('.notify.windows.com');
}

/** A subscription as the browser sent it, checked (null: not one to keep). */
export function cleanPushSubscription(input: unknown): PushSubscriptionInput | null {
  const s = input as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  if (!s || !isPushEndpoint(s.endpoint)) return null;
  const p256dh = s.keys?.p256dh;
  const auth = s.keys?.auth;
  const b64url = /^[A-Za-z0-9_-]+={0,2}$/;
  if (typeof p256dh !== 'string' || typeof auth !== 'string' || !b64url.test(p256dh) || !b64url.test(auth)) return null;
  if (p256dh.length < 80 || p256dh.length > 100 || auth.length < 16 || auth.length > 32) return null;
  return { endpoint: s.endpoint, keys: { p256dh: p256dh.replace(/=+$/, ''), auth: auth.replace(/=+$/, '') } };
}
