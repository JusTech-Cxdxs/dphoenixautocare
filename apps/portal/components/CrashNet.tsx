'use client';

import { useEffect } from 'react';
import { newRef } from '@/lib/errors';

/**
 * The last safety net under the error screens (app/error.tsx,
 * app/global-error.tsx). When Next.js's own router fails (for example React
 * error #310 while a "Page not found" page loads), neither of our screens can
 * show: Next.js puts up its built-in "Application error: a client-side
 * exception has occurred" page instead. This watches for that page. The first
 * time on an address it loads the page again, the plain way (round 7: a page
 * whose router failed opens normally when loaded afresh); if it fails again
 * within a minute, it puts the same plain message as our own screens over it: "Go back", a link
 * home and "Try again", with a reference reported to /api/error-report (the
 * details go to the log, never on screen). Mounted once in the root layout;
 * it keeps watching after the app's own components are gone.
 */
let watching = false;

const HOME = '/dashboard';
const HOME_LABEL = 'Back to the dashboard';

function covered(): boolean {
  return Boolean(document.getElementById('ejo-crash-net'));
}

function frameworkErrorShowing(): boolean {
  if (document.documentElement.id === '__next_error__') return true;
  const h = document.body?.querySelector('h2');
  return Boolean(h && /^Application error: a (client|server)-side exception has occurred/.test(h.textContent ?? ''));
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, style: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.setAttribute('style', style);
  if (text) e.textContent = text;
  return e;
}

/** Remembers the one automatic reload per address (a minute), so a page that fails every time is never reloaded in a loop. */
const RELOADED_KEY = 'ejo.crash-net.reloaded';

/**
 * The first time on an address: load the page again, the plain way. When the router itself fails (round 7: a
 * refresh of a "Page not found" page, React error #310), the page is fine when opened afresh; the app behind the
 * built-in error page has already stopped, so a reload loses nothing more. Returns false when it already did that
 * for this address in the last minute (then the message is shown).
 */
function reloadOnce(): boolean {
  const here = window.location.pathname + window.location.search;
  try {
    const raw = window.sessionStorage.getItem(RELOADED_KEY);
    const last = raw ? (JSON.parse(raw) as { at?: string; t?: number }) : null;
    if (last && last.at === here && typeof last.t === 'number' && Date.now() - last.t < 60_000) return false;
    window.sessionStorage.setItem(RELOADED_KEY, JSON.stringify({ at: here, t: Date.now() }));
  } catch {
    return false; // storage blocked: no way to stop a loop, so show the message
  }
  window.location.reload();
  return true;
}

function reloadOnceAllowed(): boolean {
  const here = window.location.pathname + window.location.search;
  try {
    const raw = window.sessionStorage.getItem(RELOADED_KEY);
    const last = raw ? (JSON.parse(raw) as { at?: string; t?: number }) : null;
    return !(last && last.at === here && typeof last.t === 'number' && Date.now() - last.t < 60_000);
  } catch {
    return false;
  }
}

function cover(): void {
  if (covered() || !document.body) return;
  const ref = newRef();
  const reloadFirst = reloadOnceAllowed();
  try {
    fetch('/api/error-report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ref, name: 'FrameworkError', message: reloadFirst ? 'The built-in Next.js error page was shown (the router failed); the page was loaded again.' : 'The built-in Next.js error page was shown (the router failed).', path: window.location.pathname }), keepalive: true }).catch(() => undefined);
  } catch { /* reporting is best effort */ }
  // Hide the built-in page (React still owns it), then add ours beside it.
  for (const c of Array.from(document.body.children)) (c as HTMLElement).style.display = 'none';
  if (reloadFirst && reloadOnce()) return;
  const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  const fg = dark ? '#e2e8f0' : '#0f172a';
  const muted = dark ? '#94a3b8' : '#475569';
  const line = dark ? '#1e293b' : '#e2e8f0';
  const wrap = el('div', `position:fixed;inset:0;overflow:auto;display:flex;align-items:center;justify-content:center;padding:24px 16px;background:${dark ? '#0b1220' : '#f8fafc'};color:${fg};font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif`);
  wrap.id = 'ejo-crash-net';
  wrap.setAttribute('role', 'alert');
  const card = el('main', `width:100%;max-width:440px;box-sizing:border-box;background:${dark ? '#111a2b' : '#fff'};border:1px solid ${line};border-radius:20px;padding:32px 24px;text-align:center`);
  card.append(
    el('h1', 'font-size:1.25rem;margin:0 0 8px', 'Something went wrong on this page'),
    el('p', `margin:0;color:${muted};font-size:.9rem;line-height:1.55`, 'Nothing you entered has been lost. Go back, or try again. If it keeps happening, tell IT and quote the reference below.'),
  );
  const r = el('p', `margin:20px 0 0;color:${muted};font-size:.8rem`, 'Reference: ');
  const b = el('b', `font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.9rem;color:${fg}`, ref);
  b.setAttribute('data-testid', 'error-reference');
  r.append(b);
  const actions = el('div', 'margin-top:24px;display:flex;flex-wrap:wrap;gap:10px;justify-content:center');
  const btn = `border-radius:10px;padding:9px 16px;font-size:.875rem;font-weight:600;cursor:pointer;text-decoration:none;border:1px solid ${line};background:transparent;color:${fg}`;
  const back = el('button', btn, 'Go back');
  back.type = 'button';
  back.addEventListener('click', () => {
    // The page before, loaded afresh: the app behind this message has stopped and cannot show it.
    if (window.history.length <= 1) { window.location.assign(HOME); return; }
    window.addEventListener('popstate', () => window.location.reload(), { once: true });
    window.history.back();
  });
  const home = el('a', btn, HOME_LABEL);
  home.href = HOME;
  const again = el('button', `${btn};background:#965509;border-color:#965509;color:#fff`, 'Try again');
  again.type = 'button';
  again.addEventListener('click', () => window.location.reload());
  actions.append(back, home, again);
  card.append(r, actions);
  wrap.append(card);
  document.body.append(wrap);
}

export function CrashNet() {
  useEffect(() => {
    if (watching) return;
    watching = true;
    const check = () => { if (!covered() && frameworkErrorShowing()) cover(); };
    new MutationObserver(check).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['id'] });
    check();
  }, []);
  return null;
}
