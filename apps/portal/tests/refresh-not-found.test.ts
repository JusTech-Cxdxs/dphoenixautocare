import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Round 7: a "Page not found" page must survive a refresh (browser test: e2e/refresh-not-found.spec.ts).
 * (1) Every page that can say "not found" has a loading screen in its own section, not only the app-wide one:
 *     without it, a refresh of that page breaks Next's router (React error #310).
 * (2) The live counts and the mail badge are plain GET routes, not server actions, and a self-refresh waits until
 *     the page has loaded.
 * (3) CrashNet loads the page again once (per address, per minute) before it shows its message.
 */
const app = join(__dirname, '..', '..', 'app');
const portal = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(portal, p), 'utf8');

test('every page that can say "not found" has a loading screen in its own section', () => {
  const group = join(app, '(app)');
  const missing: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (name !== 'page.tsx' || !/\bnotFound\(\)/.test(readFileSync(p, 'utf8'))) continue;
      let d = dirname(p);
      let ok = false;
      while (d !== group) { if (existsSync(join(d, 'loading.tsx'))) { ok = true; break; } d = dirname(d); }
      if (!ok) missing.push(dirname(p).slice(group.length + 1));
    }
  };
  walk(group);
  assert.deepEqual(missing, [], 'add a loading.tsx (export { default } from \'@/components/RouteLoading\')');
});

test('the live counts and the mail badge are fetched from GET routes; a self-refresh waits for the page to load', () => {
  const p = read('components/NotificationProvider.tsx');
  assert.doesNotMatch(p, /\bgetNotificationSummary\b|\bgetMailUnreadNow\b/, 'no server action for a background check');
  assert.match(p, /fetch\('\/api\/live\/summary'/);
  assert.match(p, /fetch\('\/api\/live\/mail-unread'/);
  assert.match(p, /afterPageLoad\(\(\) => router\.refresh\(\)\)/);
  assert.match(read('components/AssistBanner.tsx'), /afterPageLoad\(\(\) => router\.refresh\(\)\)/);
  for (const r of ['app/api/live/summary/route.ts', 'app/api/live/mail-unread/route.ts']) {
    const src = read(r);
    assert.match(src, /export async function GET\(\)/, r);
    assert.match(src, /status: 401/, `${r} refuses without a session`);
  }
});

test('CrashNet loads the page again once per address and minute, then shows its message', () => {
  for (const net of [read('components/CrashNet.tsx'), readFileSync(join(portal, '..', 'website', 'components', 'CrashNet.tsx'), 'utf8')]) {
    assert.match(net, /window\.location\.reload\(\)/);
    assert.match(net, /60_000/);
    assert.match(net, /if \(reloadFirst && reloadOnce\(\)\) return;/);
  }
});
