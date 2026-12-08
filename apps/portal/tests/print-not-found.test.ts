/**
 * Print pages and edit pages answer "Page not found" for a record the person
 * may not see (another organisation's, another branch's, removed) — never
 * "Something went wrong".
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');

function pages(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...pages(p));
    else if (name === 'page.tsx') out.push(p);
  }
  return out;
}

test('every print page and edit page for one record reads it through orNotFound', () => {
  const app = join(ROOT, 'app');
  const printPages = pages(join(app, 'print')).filter((p) => p.includes('[id]'));
  const editPages = pages(join(app, '(app)')).filter((p) => /\[id\][\\/]edit[\\/]page\.tsx$/.test(p));
  assert.ok(printPages.length >= 15 && editPages.length >= 5);
  for (const p of [...printPages, ...editPages]) assert.match(readFileSync(p, 'utf8'), /orNotFound\(/, p);
});

test('orNotFound turns only the "not available" refusals into Page not found', () => {
  const helper = readFileSync(join(ROOT, 'lib/or-not-found.ts'), 'utf8');
  assert.match(helper, /NOT_AVAILABLE/);
  assert.match(helper, /no longer exists — refresh the page/);
  assert.match(helper, /if \(isUnavailable\(err\)\) notFound\(\);\s*throw err;/);
});
