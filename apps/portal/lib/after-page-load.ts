/**
 * Runs fn once the page has finished loading (at once if it has). For work started in the background (a timer,
 * a live check) that goes through the page's router, such as router.refresh(): while a page is still opening, its
 * router is not ready for a second answer, and on some pages it then fails with React error #310 (round 7).
 */
export function afterPageLoad(fn: () => void): void {
  if (typeof document === 'undefined') return;
  if (document.readyState === 'complete') { fn(); return; }
  window.addEventListener('load', () => fn(), { once: true });
}
