import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createLiveStore } from '@ejo/utils/live-store';
import { EARLY_TYPING_SCRIPT } from '@ejo/utils/early-typing';

/**
 * Phase 4, round 8. The browser tests are e2e/session-ended-and-first-draw.spec.ts,
 * e2e/typed-through-takeover.spec.ts and e2e/typed-before-live.spec.ts.
 */
const root = join(__dirname, '..', '..', '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

test('the store keeps the value it was made with for the first drawing, whatever it holds now', () => {
  const s = createLiveStore({ state: 'loading' });
  const first = s.get();
  s.set({ state: 'ready' });
  assert.equal(s.getFirst(), first, 'what the server drew');
  assert.deepEqual(s.get(), { state: 'ready' });
});

test('both stores are read with the first value as the server snapshot (no React #418 on a part that goes live later)', () => {
  for (const f of ['apps/portal/components/NotificationProvider.tsx', 'apps/website/lib/theme.tsx']) {
    const src = read(f);
    assert.match(src, /useSyncExternalStore\(store\.subscribe, store\.get, store\.getFirst\)/, f);
    assert.doesNotMatch(src, /store\.get, store\.get\)/, f);
  }
});

test('a password link always shows its own page: the middleware sends signed-in browsers away from the other sign-in pages only', () => {
  const mw = read('apps/portal/middleware.ts');
  assert.match(mw, /if \(sessionCookie && !pathname\.startsWith\('\/reset-password'\)\)/);
});

test('a page failing because the session ended goes to sign-in, not "Something went wrong"', () => {
  const page = read('apps/portal/app/(app)/error.tsx');
  assert.match(page, /fetch\('\/api\/auth\/get-session'/);
  assert.match(page, /window\.location\.replace\('\/signed-out'\)/);
  assert.match(page, /CHECK_MS = 2500/, 'a real failure still shows within seconds');
});

test('the early-typing script follows a field through the takeover and tells the page only what it missed', () => {
  const s = EARLY_TYPING_SCRIPT;
  assert.doesNotThrow(() => new Function(s));
  assert.doesNotMatch(s, /__react\w*\$?\s*=|_valueTracker/, 'reads the page library’s marks, never writes them');
  assert.doesNotMatch(s, /\\/, 'no backslash: the script sits in a template string');
  assert.match(s, /if\(!f\)\{if\(started<0\|\|\(live\(t\)&&!timer\)\)return;/, 'a field typed into once the page is live is noted only while earlier typing is still to be told; never once the script is done');
  assert.match(s, /f\.v=secret\(t\)\?null:now\(t\);/, 'a noted field is followed, every letter; a password is never copied');
  assert.match(s, /was=secret\(el\)\?el\.value:f\.v;/, 'a password is read from its own box when told');
  assert.match(s, /if\(held\(el\)\?agrees\(el,was\):!hears\(el\)\)return;/, 'tells only a field the page missed; never one it neither keeps nor listens to');
  for (const ev of ['keydown', 'beforeinput', 'click', 'change']) assert.match(s, new RegExp(`d\\.addEventListener\\('${ev}',act,true\\)`), `told before the person's next ${ev} on the live page lands`);
  assert.equal(s.split('setInterval(').length, 2, 'one timer');
  assert.match(s, /if\(!timer\)\{started=started\|\|Date\.now\(\);timer=setInterval\(tick,100\);\}/, 'the timer starts only when something was typed early');
  assert.match(s, /function stop\(\)\{clearInterval\(timer\);timer=0;list=\[\];started=-1;\}/, 'and it stops for good');
  assert.doesNotMatch(s, /console\.|localStorage|sessionStorage|fetch\(|XMLHttpRequest|sendBeacon|setTimeout/, 'nothing is logged, kept or sent');
});

test('both sign-in forms leave the password in its own box and read it when sent (a redraw cannot empty it; no copy is kept)', () => {
  for (const [form, field] of [
    ['apps/portal/app/(auth)/login/page.tsx', 'apps/portal/components/PasswordField.tsx'],
    ['apps/website/app/customer-portal/SignInForm.tsx', 'apps/website/components/customer/PasswordField.tsx'],
  ] as const) {
    const src = read(form);
    assert.doesNotMatch(src, /\[password, setPassword\]/, form);
    assert.match(src, /<PasswordField id="password" name="password" label="Password" autoComplete="current-password"/, form);
    assert.match(src, /elements\.namedItem\('password'\)/, form);
    assert.match(read(field), /\{\.\.\.\(value === undefined \? \{\} : \{ value \}\)\}/, field);
  }
});

test('the Client Portal page waits for its part of the stream in a component of its own, not in the shell’s <div> (no React #418, no redraw of the shell)', () => {
  const src = read('apps/website/components/customer/PortalShell.tsx');
  assert.match(src, /<PageSlot>\{children\}<\/PageSlot>/);
  assert.match(src, /function PageSlot\(\{ children \}: \{ children: ReactNode \}\) \{\n  return <>\{children\}<\/>;\n\}/);
});
