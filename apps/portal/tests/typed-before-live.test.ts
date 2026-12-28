import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createLiveStore } from '@ejo/utils/live-store';
import { EARLY_TYPING_SCRIPT } from '@ejo/utils/early-typing';
import { THEME_BOOT_SCRIPT } from '../lib/theme';

/**
 * Round 6: what a person types before the page is live is kept, and the page hears it.
 * (1) Providers around every page hand down a value that never changes (a store), so a change in the live counts or
 *     the theme no longer makes the browser throw away and redraw a part of the page that is not live yet.
 * (2) A boot script tells each field typed into early what it holds, once the page has taken it over.
 * The browser tests are e2e/typed-before-live.spec.ts.
 */
const root = join(__dirname, '..', '..', '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

test('the store: one value, subscribers told of a change once, not of the same value again, and not after leaving', () => {
  const s = createLiveStore({ n: 1 });
  const first = s.get();
  let told = 0;
  const stop = s.subscribe(() => { told += 1; });
  s.set(first);
  assert.equal(told, 0, 'the same value is no change');
  s.set({ n: 2 });
  assert.equal(told, 1);
  assert.deepEqual(s.get(), { n: 2 });
  stop();
  s.set({ n: 3 });
  assert.equal(told, 1, 'not told after unsubscribing');
});

test('the providers around every page hand down a store, and nothing hands down a fresh object as a context value', () => {
  const notif = read('apps/portal/components/NotificationProvider.tsx');
  assert.match(notif, /<NotificationContext\.Provider value=\{store\}>/);
  assert.match(notif, /useSyncExternalStore\(store\.subscribe, store\.get, store\.getFirst\)/);
  const theme = read('apps/website/lib/theme.tsx');
  assert.match(theme, /<ThemeContext\.Provider value=\{store\}>/);
  assert.match(read('apps/portal/components/NavigationLoadingProvider.tsx'), /<NavigationLoadingContext\.Provider value=\{value\}>/);

  // Anywhere in either app: `Provider value={{ … }}` makes a new value on every render.
  const bad: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(join(root, dir))) {
      if (name === 'node_modules' || name === '.next' || name === 'e2e' || name === 'tests') continue;
      const rel = `${dir}/${name}`;
      if (statSync(join(root, rel)).isDirectory()) walk(rel);
      else if (/\.tsx?$/.test(name) && /\.Provider value=\{\{/.test(read(rel))) bad.push(rel);
    }
  };
  for (const d of ['apps/portal/app', 'apps/portal/components', 'apps/portal/lib', 'apps/website/app', 'apps/website/components', 'apps/website/lib']) walk(d);
  assert.deepEqual(bad, [], 'a context value written as a new object');
});

test('both apps run the early-typing script first thing, inside the boot script the security policy allows', () => {
  assert.ok(THEME_BOOT_SCRIPT.endsWith(EARLY_TYPING_SCRIPT), 'portal boot script');
  assert.match(read('apps/website/lib/theme-init-script.ts'), /` \+ EARLY_TYPING_SCRIPT;/);
  // The policy hashes the same constants, so the script is allowed without a nonce.
  assert.match(read('apps/portal/lib/security-headers.ts'), /encode\(THEME_BOOT_SCRIPT\)/);
  assert.match(read('apps/website/lib/security-headers.ts'), /encode\(themeInitScript\)/);
  assert.doesNotThrow(() => new Function(EARLY_TYPING_SCRIPT), 'plain script that parses');
  // It only reads the page library's mark; it never writes to the library.
  assert.doesNotMatch(EARLY_TYPING_SCRIPT, /__react\w*\$?\s*=|_valueTracker/);
  assert.match(EARLY_TYPING_SCRIPT, /20000/, 'gives up after 20 seconds');
});
