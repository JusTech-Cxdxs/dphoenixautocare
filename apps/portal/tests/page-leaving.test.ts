import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Round 4: an automatic redirect ("your session ended") waits while the page is being left, so the person's own
 * navigation wins; if the page stays after all (a cancelled leave, a download, back from the back/forward cache,
 * or simply nothing for a while), the waiting work gets its turn again.
 */
const root = join(__dirname, '..', '..', '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

// A stand-in window: the module listens on `window`.
const win = new EventTarget() as EventTarget & { addEventListener: EventTarget['addEventListener'] };
(globalThis as unknown as { window: unknown }).window = win;
const fire = (type: string, extra: Record<string, unknown> = {}) => win.dispatchEvent(Object.assign(new Event(type), extra));

test('while the page is being left, waiting work is held; it runs once the page stays', async () => {
  const m = await import('@ejo/utils/page-leaving');
  const stop = m.watchPageLeaving();
  try {
    const ran: string[] = [];
    m.whenPageStays(() => ran.push('not leaving: at once'));
    assert.deepEqual(ran, ['not leaving: at once']);

    // A cancelled leave (the unsaved-changes warning), then the person taps the page again.
    fire('beforeunload');
    assert.equal(m.pageIsLeaving(), true);
    m.whenPageStays(() => ran.push('after a cancelled leave'));
    assert.equal(ran.length, 1, 'held while leaving');
    fire('pointerdown');
    assert.equal(m.pageIsLeaving(), false);
    assert.deepEqual(ran.slice(1), ['after a cancelled leave']);

    // Back from the back/forward cache.
    fire('pagehide');
    m.whenPageStays(() => ran.push('back from the cache'));
    fire('pageshow', { persisted: true });
    assert.deepEqual(ran.slice(2), ['back from the cache']);

    // A key counts as using the page too.
    fire('beforeunload');
    m.whenPageStays(() => ran.push('a key'));
    fire('keydown');
    assert.deepEqual(ran.slice(3), ['a key']);
  } finally {
    stop();
    m.resetPageLeaving();
  }
});

test('a leave that never finishes (a download link) lets the waiting work run after the grace time', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const m = await import('@ejo/utils/page-leaving');
  const stop = m.watchPageLeaving();
  try {
    let ran = false;
    fire('beforeunload');
    m.whenPageStays(() => { ran = true; });
    t.mock.timers.tick(m.LEAVE_GRACE_MS - 1);
    assert.equal(ran, false);
    t.mock.timers.tick(1);
    assert.equal(ran, true);
    assert.equal(m.pageIsLeaving(), false);
  } finally {
    stop();
    m.resetPageLeaving();
  }
});

test('both automatic sign-out redirects, in the portal and the Client Portal, wait while the page is being left', () => {
  const portal = read('apps/portal/components/NotificationProvider.tsx');
  assert.match(portal, /useEffect\(\(\) => watchPageLeaving\(\), \[\]\)/);
  // Every location.assign in it goes through goSignedOut, which checks pageIsLeaving first.
  assert.equal((portal.match(/window\.location\.assign\(/g) ?? []).length, 1, 'one place that redirects');
  assert.match(portal, /const goSignedOut = useCallback\(\(to: string\) => \{\s*if \(pageIsLeaving\(\)\) \{[\s\S]{0,200}whenPageStays\(\(\) => checkAgain\.current\(\)\);[\s\S]{0,80}\}\s*if \(!typing\(\)\) window\.location\.assign\(to\);/);
  assert.match(portal, /setTimeout\(\(\) => goSignedOut\(to\), 300\)/, 'the focusout path too');
  const web = read('apps/website/components/customer/NotificationBell.tsx');
  assert.match(web, /useEffect\(\(\) => watchPageLeaving\(\), \[\]\)/);
  assert.match(web, /if \(res\.status === 401\) \{\s*if \(pageIsLeaving\(\)\) \{ whenPageStays\(\(\) => \{ void poll\(\); \}\); return; \}\s*window\.location\.assign/);
});
