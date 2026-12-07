import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..');

test('staff pages show naira with two decimals (fleet, customers, owed list)', () => {
  const src = readFileSync(join(root, 'lib', 'crm.ts'), 'utf8');
  const fn = src.slice(src.indexOf('export function naira('), src.indexOf('export function nairaShort('));
  assert.match(fn, /minimumFractionDigits: 2, maximumFractionDigits: 2/);
  assert.doesNotMatch(fn, /hasKobo/);
});
