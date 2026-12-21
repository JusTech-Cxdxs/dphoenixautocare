/**
 * A 'use server' file may only export async functions (and types): Next refuses the page that imports
 * anything else when it renders, which no type check catches. Reads every such file.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const PORTAL = join(__dirname, '..', '..', '..', '..');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next' || name === '.test-out' || name === 'e2e') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

test("a 'use server' file exports only async functions and types", () => {
  const offenders: string[] = [];
  for (const root of ['lib', 'app', 'components']) {
    for (const f of walk(join(PORTAL, 'apps', 'portal', root))) {
      const text = readFileSync(f, 'utf8');
      if (!/^\s*(\/\*[\s\S]*?\*\/\s*)?['"]use server['"]/.test(text)) continue;
      for (const m of text.matchAll(/^export\s+(const|let|var|class|enum|function)\b(?!\s*\*)(.*)$/gm)) offenders.push(`${f.slice(PORTAL.length)}: ${m[0].slice(0, 80)}`);
      // A re-export (`export { x }`, `export type { T }`) is read as a value by Next's server-action check.
      for (const m of text.matchAll(/^export\s+(type\s*)?\{.*$/gm)) offenders.push(`${f.slice(PORTAL.length)}: ${m[0].slice(0, 80)}`);
      for (const m of text.matchAll(/^export default\b.*$/gm)) if (!/async/.test(m[0])) offenders.push(`${f.slice(PORTAL.length)}: ${m[0].slice(0, 80)}`);
    }
  }
  assert.deepEqual(offenders, []);
});
