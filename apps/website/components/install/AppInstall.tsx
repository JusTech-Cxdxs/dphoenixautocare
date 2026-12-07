'use client';

/*
 * The installed app on the page, the same file in the staff portal and the
 * Client Portal (a unit test keeps the two copies identical): the service
 * worker, the "Install the app" banner after sign-in, the Install page's
 * steps for this device, and turning notifications on or off. The rules
 * themselves are in @ejo/utils/pwa.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';
import {
  INSTALL_BANNER_KEY, PUSH_PROMPT_KEY, base64UrlToBytes, detectDevice, deviceLabel, installBanner, installSteps, opensFrom, pushSupport,
  type Device, type InstallGuide, type PushSupport,
} from '@ejo/utils/pwa';

type InstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };

// Chrome and Edge offer their own install window: the offer is kept here so
// the "Install" buttons can open it when pressed.
let offer: InstallPromptEvent | null = null;
let installedNow = false;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    offer = e as InstallPromptEvent;
    changed();
  });
  window.addEventListener('appinstalled', () => {
    offer = null;
    installedNow = true;
    changed();
  });
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Whether the browser has offered to install the app (Chrome, Edge, Samsung Internet). */
function useInstallOffer(): { canInstall: boolean; installed: boolean; install: () => Promise<boolean> } {
  const canInstall = useSyncExternalStore(subscribe, () => offer !== null, () => false);
  const installed = useSyncExternalStore(subscribe, () => installedNow, () => false);
  const install = useCallback(async () => {
    const o = offer;
    if (!o) return false;
    await o.prompt();
    const choice = await o.userChoice.catch(() => ({ outcome: 'dismissed' as const }));
    offer = null;
    changed();
    return choice.outcome === 'accepted';
  }, []);
  return { canInstall, installed, install };
}

/** Opened from the home screen or the app's own window, not a browser tab. */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay'].some((m) => window.matchMedia?.(`(display-mode: ${m})`).matches);
}

function thisDevice(): Device {
  return detectDevice(navigator.userAgent, { maxTouchPoints: navigator.maxTouchPoints });
}

function remembered(key: string): boolean {
  try {
    return Boolean(window.localStorage.getItem(key));
  } catch {
    return false;
  }
}

function remember(key: string): void {
  try {
    window.localStorage.setItem(key, new Date().toISOString());
  } catch {
    // Private browsing: the banner simply comes back next time.
  }
}

function hasPush(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

/** The service worker address: where the app starts and where it keeps the notification subscription. */
function workerUrl(home: string, api: string): string {
  return `/sw.js?home=${encodeURIComponent(home)}&api=${encodeURIComponent(api)}`;
}

// The pages the service worker looks after: the whole staff portal ('/'),
// only the Client Portal on the website ('/customer-portal').
let workerScope = '/';

/**
 * Registers the service worker (public/sw.js) once the page has loaded. Not
 * in development, where the build's files change under the same names.
 */
export function ServiceWorkerRegister({ home, api, scope = '/' }: { home: string; api: string; scope?: string }) {
  useEffect(() => {
    workerScope = scope;
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    const go = () => { navigator.serviceWorker.register(workerUrl(home, api), { scope }).catch(() => undefined); };
    if (document.readyState === 'complete') go();
    else window.addEventListener('load', go, { once: true });
  }, [home, api, scope]);
  return null;
}

async function registration(home: string, api: string): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  const existing = await navigator.serviceWorker.getRegistration().catch(() => undefined);
  if (existing) return existing;
  return navigator.serviceWorker.register(workerUrl(home, api), { scope: workerScope }).catch(() => null);
}

async function currentSubscription(): Promise<PushSubscription | null> {
  if (!hasPush()) return null;
  const reg = await navigator.serviceWorker.getRegistration().catch(() => undefined);
  return reg ? reg.pushManager.getSubscription().catch(() => null) : null;
}

/** Turns notifications on for this device: the browser asks, then the server keeps the subscription. */
async function turnOn(o: { publicKey: string; api: string; home: string }): Promise<'on' | 'blocked' | 'failed'> {
  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') return permission === 'denied' ? 'blocked' : 'failed';
    const reg = await registration(o.home, o.api);
    if (!reg) return 'failed';
    await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(o.publicKey) as BufferSource }));
    const res = await fetch(o.api, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON(), device: deviceLabel(thisDevice()) }) });
    return res.ok ? 'on' : 'failed';
  } catch {
    return 'failed';
  }
}

/**
 * Notifications off on this device: the server forgets it and the browser
 * drops the subscription. Also used when signing out, so the next person
 * on a shared phone never gets someone else's notifications. Never takes
 * more than a moment and never throws.
 */
export async function forgetThisDevice(api: string): Promise<void> {
  const work = (async () => {
    const sub = await currentSubscription();
    if (!sub) return;
    await fetch(api, { method: 'DELETE', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => undefined);
    await sub.unsubscribe().catch(() => undefined);
  })().catch(() => undefined);
  await Promise.race([work, new Promise((r) => setTimeout(r, 1500))]);
}

const btn = 'inline-flex min-h-10 items-center justify-center rounded-full px-4 text-sm font-semibold';
const primary = `${btn} bg-[var(--ejo-primary)] text-white hover:opacity-95 disabled:opacity-60`;
const quiet = `${btn} border border-[var(--ejo-border)] text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]`;

/**
 * The gentle banner after sign-in: a slim strip under the header (it never
 * covers the page), on the app's first page only, so it never moves a form
 * or a page someone is working on. In a browser tab it offers to install
 * the app; once installed, it offers notifications (where the server has
 * them set up). "Not now" is remembered on this browser; it never shows in
 * the installed app for installing, nor on the Install page.
 */
export function InstallBanner({ appName, installHref, publicKey, api, home }: { appName: string; installHref: string; publicKey: string | null; api: string; home: string }) {
  const [mode, setMode] = useState<'none' | 'install' | 'push'>('none');
  // Where the app will open from: the home screen on a phone, the desktop or taskbar on a computer.
  const [from, setFrom] = useState('from your home screen');
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { canInstall, installed, install } = useInstallOffer();
  const path = usePathname() ?? '';
  const bare = (p: string) => p.replace(/\/+$/, '') || '/';
  const onHome = bare(path) === bare(home);

  useEffect(() => {
    if (!onHome) { setMode('none'); return; }
    const d = thisDevice();
    setFrom(opensFrom(d));
    const standalone = isStandalone();
    if (installBanner({ standalone: standalone || installed, dismissed: remembered(INSTALL_BANNER_KEY), path: window.location.pathname, home, inApp: d.inApp })) {
      setMode('install');
      return;
    }
    if (standalone && pushSupport(d, { configured: Boolean(publicKey), standalone, hasPush: hasPush() }) === 'ready' && Notification.permission === 'default' && !remembered(PUSH_PROMPT_KEY)) {
      setMode('push');
      return;
    }
    setMode('none');
  }, [installed, publicKey, onHome, home]);

  // Leaving the first page hides it in the same moment (no jump on the next page).
  if (mode === 'none' || !onHome) return null;
  const notNow = () => {
    remember(mode === 'install' ? INSTALL_BANNER_KEY : PUSH_PROMPT_KEY);
    setMode('none');
  };
  const pressInstall = async () => {
    if (await install()) setMode('none');
  };
  const pressPush = async () => {
    if (!publicKey) return;
    setBusy(true);
    const r = await turnOn({ publicKey, api, home });
    setBusy(false);
    if (r === 'on') { remember(PUSH_PROMPT_KEY); setMode('none'); return; }
    setNote(r === 'blocked' ? 'Notifications are blocked for this app. Allow them in your phone’s settings, then try again.' : 'Notifications could not be turned on just now. Try again from the Install page.');
  };

  return (
    <div role="region" aria-label={mode === 'install' ? 'Install the app' : 'Notifications'} data-testid="install-banner" className="border-b border-[var(--ejo-border)] bg-[var(--ejo-surface)] px-4 py-2 sm:px-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icons/icon-192.png" alt="" width={28} height={28} className="h-7 w-7 shrink-0 rounded-md" />
        <p className="min-w-0 flex-1 basis-48 text-sm text-[var(--ejo-text)]">
          {mode === 'install'
            ? <><span className="font-semibold">Install the {appName} app</span> on this device: it opens {from} like any other app.</>
            : <><span className="font-semibold">Get notifications</span> from {appName} on this device.</>}
        </p>
        <span className="flex shrink-0 items-center gap-2">
          {mode === 'install' ? (
            canInstall
              ? <button type="button" onClick={pressInstall} className={primary} data-testid="install-banner-install">Install</button>
              : <a href={installHref} className={primary} data-testid="install-banner-how">How to install</a>
          ) : (
            <button type="button" onClick={pressPush} disabled={busy} className={primary} data-testid="install-banner-push">{busy ? 'Turning on…' : 'Turn on'}</button>
          )}
          <button type="button" onClick={notNow} className={quiet} data-testid="install-banner-dismiss">Not now</button>
        </span>
      </div>
      {note ? <p role="status" className="mt-1 text-xs text-[var(--ejo-text-muted)]">{note}</p> : null}
    </div>
  );
}

function StepList({ guide }: { guide: InstallGuide }) {
  return (
    <ol className="space-y-2">
      {guide.steps.map((s, i) => (
        <li key={i} className="flex gap-3 text-sm text-[var(--ejo-text)]">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--ejo-primary)] text-xs font-bold text-white" aria-hidden="true">{i + 1}</span>
          <span className="min-w-0 pt-0.5">{s}</span>
        </li>
      ))}
    </ol>
  );
}

const OTHER: { key: string; label: string; ua: string; touch?: number }[] = [
  { key: 'android', label: 'Android phone or tablet (Chrome)', ua: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36' },
  { key: 'ios', label: 'iPhone or iPad (Safari)', ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1' },
  { key: 'desktop', label: 'Computer (Chrome or Edge)', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36' },
];

/**
 * The Install page: the steps for this device first (worked out from the
 * browser on the server, then checked again here, e.g. for an iPad), an
 * "Install" button where the browser offers it, notifications, and the
 * steps for the other kinds of device.
 */
export function InstallGuidePanel({ appName, userAgent, publicKey, api, home, openHref, openLabel }: {
  appName: string; userAgent: string; publicKey: string | null; api: string; home: string; openHref: string; openLabel: string;
}) {
  const [device, setDevice] = useState<Device>(() => detectDevice(userAgent));
  const [standalone, setStandalone] = useState(false);
  const { canInstall, installed, install } = useInstallOffer();
  useEffect(() => {
    setDevice(thisDevice());
    setStandalone(isStandalone());
  }, []);
  // "Install below" only when the button is there; notifications only when they are set up.
  const guide = installSteps(device, appName, { offered: canInstall, push: Boolean(publicKey) });
  const done = standalone || installed;
  return (
    <div className="space-y-5" data-testid="install-guide" data-os={device.os} data-browser={device.browser}>
      <section className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-5">
        <p className="text-xs font-semibold uppercase tracking-wide text-[var(--ejo-text-muted)]" data-testid="install-device">On this device: {guide.device}</p>
        {done ? (
          <p className="mt-3 text-sm font-medium text-[var(--ejo-success)]" data-testid="install-done">
            {standalone ? `${appName} is already installed on this device: you are using it now.` : `${appName} is now installed on this device: open it ${opensFrom(device)}.`}
          </p>
        ) : (
          <>
            <h2 className="mb-3 mt-2 text-base font-semibold text-[var(--ejo-text)]">Install {appName}</h2>
            {guide.canPrompt && canInstall ? (
              <button type="button" onClick={() => void install()} className={`${primary} mb-4 w-full sm:w-auto`} data-testid="install-now">Install</button>
            ) : null}
            <div data-testid="install-steps"><StepList guide={guide} /></div>
            {guide.note ? <p className="mt-3 text-xs text-[var(--ejo-text-muted)]" data-testid="install-note">{guide.note}</p> : null}
          </>
        )}
      </section>

      <PushPanel appName={appName} device={device} publicKey={publicKey} api={api} home={home} standalone={standalone} />

      <details className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-5">
        <summary className="cursor-pointer text-sm font-semibold text-[var(--ejo-text)]">Steps for other devices</summary>
        <div className="mt-4 space-y-5">
          {OTHER.map((o) => {
            const g = installSteps(detectDevice(o.ua), appName, { push: Boolean(publicKey) });
            return (
              <div key={o.key} data-testid={`install-other-${o.key}`}>
                <h3 className="mb-2 text-sm font-semibold text-[var(--ejo-text)]">{o.label}</h3>
                <StepList guide={g} />
              </div>
            );
          })}
        </div>
      </details>

      <a href={openHref} className={`${quiet} w-full sm:w-auto`}>{openLabel}</a>
    </div>
  );
}

const PUSH_WORDS: Record<Exclude<PushSupport, 'ready' | 'off'>, string> = {
  'install-first': 'On iPhone and iPad, notifications work in the installed app: add it to your home screen first, open it from its icon, then turn notifications on here.',
  'update-ios': 'Notifications on iPhone and iPad need iOS 16.4 or later. Update in Settings → General → Software Update.',
  unsupported: 'This browser cannot show notifications. Chrome, Edge or Safari can.',
};

/** Notifications for this device: shown only when the server has them set up. Free (Web Push). */
export function PushPanel({ appName, device, publicKey, api, home, standalone }: { appName: string; device: Device; publicKey: string | null; api: string; home: string; standalone: boolean }) {
  const [state, setState] = useState<'checking' | 'on' | 'off' | 'blocked'>('checking');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // Worked out in the browser only (the server cannot know), so nothing shows until then.
  const [support, setSupport] = useState<PushSupport | null>(null);
  useEffect(() => {
    const s = pushSupport(device, { configured: Boolean(publicKey), standalone, hasPush: hasPush() });
    setSupport(s);
    if (s !== 'ready') return;
    if (Notification.permission === 'denied') { setState('blocked'); return; }
    void currentSubscription().then((sub) => setState(sub && Notification.permission === 'granted' ? 'on' : 'off'));
  }, [device, publicKey, standalone]);
  if (support === null || support === 'off') return null;
  const on = async () => {
    if (!publicKey) return;
    setBusy(true);
    setNote(null);
    const r = await turnOn({ publicKey, api, home });
    setBusy(false);
    if (r === 'on') { setState('on'); setNote('Notifications are on. A first one is on its way.'); return; }
    if (r === 'blocked') { setState('blocked'); return; }
    setNote('Notifications could not be turned on just now. Please try again.');
  };
  const off = async () => {
    setBusy(true);
    await forgetThisDevice(api);
    setBusy(false);
    setState('off');
    setNote('Notifications are off on this device.');
  };
  return (
    <section className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-5" data-testid="push-panel" data-support={support}>
      <h2 className="text-base font-semibold text-[var(--ejo-text)]">Notifications</h2>
      <p className="mt-1 text-sm text-[var(--ejo-text-muted)]">Free notifications from {appName} on this device, as things happen.</p>
      {support !== 'ready' ? <p className="mt-3 text-sm text-[var(--ejo-text)]">{PUSH_WORDS[support]}</p>
        : state === 'blocked' ? <p className="mt-3 text-sm text-[var(--ejo-text)]">Notifications are blocked for this site. Allow them in the browser’s or phone’s settings for this site, then come back here.</p>
          : state === 'checking' ? null
            : state === 'on'
              ? <button type="button" onClick={off} disabled={busy} className={`${quiet} mt-3`} data-testid="push-off">{busy ? 'Turning off…' : 'Turn off notifications'}</button>
              : <button type="button" onClick={on} disabled={busy} className={`${primary} mt-3`} data-testid="push-on">{busy ? 'Turning on…' : 'Turn on notifications'}</button>}
      {note ? <p role="status" className="mt-2 text-xs text-[var(--ejo-text-muted)]">{note}</p> : null}
    </section>
  );
}
