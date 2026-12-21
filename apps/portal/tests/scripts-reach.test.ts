/**
 * The scripts (demo people, the demo pulse, ...) run outside Next, with no request and no session: nothing they
 * import may reach the session-bound modules (lib/private-customers, lib/authz/server). Follows the imports.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';

const PORTAL = join(__dirname, '..', '..', '..', '..', 'apps', 'portal');
const FORBIDDEN = [join(PORTAL, 'lib', 'private-customers.ts'), join(PORTAL, 'lib', 'authz', 'server.ts')];

function resolve(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = join(PORTAL, spec.slice(2));
  else if (spec.startsWith('.')) base = normalize(join(dirname(from), spec));
  else return null;
  for (const c of [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), base]) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
}

test('no script reaches a module that needs a request or a session', () => {
  const offenders: string[] = [];
  for (const name of readdirSync(join(PORTAL, 'scripts')).filter((n) => n.endsWith('.ts'))) {
    const start = join(PORTAL, 'scripts', name);
    const seen = new Map<string, string | null>([[start, null]]);
    const stack = [start];
    while (stack.length) {
      const f = stack.pop()!;
      const text = readFileSync(f, 'utf8');
      if (/^\s*['"]use client['"]/.test(text)) continue;
      for (const m of text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
        const r = resolve(f, m[1]!);
        if (r && !seen.has(r)) { seen.set(r, f); stack.push(r); }
      }
    }
    for (const bad of FORBIDDEN) {
      if (!seen.has(bad)) continue;
      const chain: string[] = [];
      for (let x: string | null = bad; x; x = seen.get(x) ?? null) chain.push(x.slice(PORTAL.length + 1));
      offenders.push(`${name}: ${chain.slice(0, 4).join(' <- ')}`);
    }
  }
  assert.deepEqual(offenders, []);
});
