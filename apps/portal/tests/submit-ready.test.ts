/**
 * Save and Submit buttons are greyed out until the page is ready (React has
 * hydrated), so a tap before that is never silently lost — nor sent the
 * browser's way past a confirm() question or a form's own submit handler.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const PORTAL = join(__dirname, '..', '..');
const WEBSITE = join(PORTAL, '..', 'website');

function tsx(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...tsx(p));
    else if (p.endsWith('.tsx')) out.push(p);
  }
  return out;
}

test('SubmitButton and ConfirmDeleteButton stay disabled until hydrated', () => {
  const submit = readFileSync(join(PORTAL, 'components/SubmitButton.tsx'), 'utf8');
  assert.match(submit, /const ready = useHydrated\(\);/);
  assert.match(submit, /disabled=\{pending \|\| !ready\}/);
  const del = readFileSync(join(PORTAL, 'components/ConfirmDeleteButton.tsx'), 'utf8');
  assert.match(del, /disabled=\{pending \|\| !ready\}/);
  const hook = readFileSync(join(PORTAL, 'lib/hooks/use-hydrated.ts'), 'utf8');
  assert.match(hook, /useEffect\(\(\) => setReady\(true\), \[\]\)/);
});

test('every other submit button in a client component waits for hydration; server pages use ReadyButton in server-action forms', () => {
  const missing: string[] = [];
  for (const root of [PORTAL, WEBSITE]) {
    for (const dir of ['app', 'components']) {
      for (const f of tsx(join(root, dir))) {
        const s = readFileSync(f, 'utf8');
        const client = /^\s*['"]use client['"]/.test(s);
        for (const m of s.matchAll(/<button type="submit"[^>]*>/g)) {
          if (client && !/!hydrated/.test(m[0])) missing.push(`${f}: ${m[0].slice(0, 80)}`);
        }
        // A server page's raw submit button inside a server-action form (GET search forms work natively and are left as they are).
        if (!client) for (const m of s.matchAll(/<form action=\{[^}]+\}[^>]*>(?:(?!<\/form>)[\s\S])*?<button type="submit"/g)) missing.push(`${f}: ${m[0].slice(0, 80)}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});
