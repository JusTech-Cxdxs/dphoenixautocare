/**
 * Whether the page is being left, for the automatic "your session ended" redirect (Phase 4, round 4).
 *
 * The live check can answer "signed out" while the person is already on their way somewhere else (they typed an
 * address, opened a link, or a test cleared the cookies and opened a page). A `location.assign` then would
 * override the navigation they chose. So: from the moment the page starts to be left (beforeunload, pagehide), an
 * automatic redirect waits. If the page turns out to stay — the leave was cancelled (the "unsaved changes"
 * warning), the link was a download, the page came back from the back/forward cache, or nothing happened for a
 * while — the waiting redirects get their turn again (they should check afresh, not act on the old answer).
 *
 * Browser only; does nothing until watchPageLeaving() is called (once per page, from a client component).
 */

/** How long a leave may take before the page is taken to be staying after all. */
export const LEAVE_GRACE_MS = 10_000;

let leavingSince = 0;
let graceTimer: ReturnType<typeof setTimeout> | null = null;
let watchers = 0;
const waiting = new Set<() => void>();

/** True while the page is being left (and not yet known to be staying). */
export function pageIsLeaving(): boolean {
  return leavingSince > 0;
}

/** Run `fn` once the page turns out to be staying; at once when it is not being left. */
export function whenPageStays(fn: () => void): void {
  if (!pageIsLeaving()) { fn(); return; }
  waiting.add(fn);
}

function leaving(): void {
  leavingSince = Date.now();
  if (graceTimer) clearTimeout(graceTimer);
  graceTimer = setTimeout(staying, LEAVE_GRACE_MS);
}

function staying(): void {
  if (!leavingSince) return;
  leavingSince = 0;
  if (graceTimer) { clearTimeout(graceTimer); graceTimer = null; }
  const run = [...waiting];
  waiting.clear();
  for (const fn of run) fn();
}

const onPageShow = (e: PageTransitionEvent) => { if (e.persisted || leavingSince) staying(); };
// After a cancelled leave or a download, the person goes on using the page: their next tap or key says so.
const onUse = () => { if (leavingSince) staying(); };

/** Start watching (idempotent). Returns the function that stops. */
export function watchPageLeaving(): () => void {
  if (typeof window === 'undefined') return () => undefined;
  if (watchers++ === 0) {
    window.addEventListener('beforeunload', leaving);
    window.addEventListener('pagehide', leaving);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('pointerdown', onUse, true);
    window.addEventListener('keydown', onUse, true);
  }
  return () => {
    if (--watchers > 0) return;
    window.removeEventListener('beforeunload', leaving);
    window.removeEventListener('pagehide', leaving);
    window.removeEventListener('pageshow', onPageShow);
    window.removeEventListener('pointerdown', onUse, true);
    window.removeEventListener('keydown', onUse, true);
    staying();
  };
}

/** For tests: forget everything. */
export function resetPageLeaving(): void {
  leavingSince = 0;
  if (graceTimer) { clearTimeout(graceTimer); graceTimer = null; }
  waiting.clear();
}
