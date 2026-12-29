import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Row 18: the customer's credit moved from one of their jobs to another is written as a refund on the first job and
 * a payment on the second (method CUSTOMER_CREDIT). It pays the job, but it is no money in or out: every place that
 * adds up payments or refunds by date (takings, collections, cash, postings, branch totals, alerts) leaves it out.
 *
 * Every reader of payments or refunds filtered by when they were recorded is listed here, with how it handles the
 * credit. A new one fails this test until it is added (and leaves the credit out, or says why it need not).
 */
const root = join(__dirname, '..', '..');
const apps = join(root, '..');

const EXCLUDES = 'leaves CUSTOMER_CREDIT out';
const READERS: Record<string, { count: number; how: string }> = {
  'portal/lib/sap/postings-server.ts': { count: 2, how: EXCLUDES },
  'portal/lib/actions/leadership.ts': { count: 2, how: EXCLUDES },
  'portal/lib/actions/headquarters.ts': { count: 4, how: EXCLUDES },
  'portal/lib/actions/dashboard.ts': { count: 2, how: EXCLUDES },
  // Stage 6: the daily cash summary (payments and refunds; cash only, or everything but the moved credit).
  'portal/lib/purchase-requests/server.ts': { count: 2, how: EXCLUDES },
  'portal/lib/integrity/scan.ts': { count: 5, how: 'the refund and Benford scans leave it out; the cash scan reads CASH only; the own-vehicle scan counts any money a colleague records on their own vehicle' },
  // Jobs with a payment in the period are loaded; the period sums then leave the credit out (lib/master-analytics.ts).
  'portal/lib/actions/master-analytics.ts': { count: 4, how: 'loads the jobs; the sums leave the credit out' },
  // A repeat of the same payment within 20 seconds (a double tap), not a sum.
  'portal/lib/actions/refunds.ts': { count: 1, how: 'double-tap check' },
  'portal/lib/actions/vehicle-service-payment.ts': { count: 1, how: 'double-tap check' },
  'portal/lib/actions/workshop.ts': { count: 1, how: 'double-tap check' },
  // How many payments this person recorded (their own work), not money.
  'portal/lib/actions/my-work.ts': { count: 1, how: 'a count of records' },
};

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

const DATE_FILTER = /recordedAt: (?:\{ (?:gte|gt|lt|lte)\b|range\b|period\b|window\b)/g;

test('row 18: every reader of payments or refunds by date is known, and those that add up money leave the moved credit out', () => {
  const found: Record<string, number> = {};
  for (const a of ['portal', 'website']) {
    for (const d of ['lib', 'app']) {
      for (const f of files(join(apps, a, d))) {
        const n = (readFileSync(f, 'utf8').match(DATE_FILTER) ?? []).length;
        if (n) found[relative(apps, f)] = n;
      }
    }
  }
  assert.deepEqual(Object.fromEntries(Object.entries(found).sort()), Object.fromEntries(Object.entries(READERS).map(([k, v]) => [k, v.count]).sort()), 'a new reader of payments or refunds by date: add it to READERS (and leave CUSTOMER_CREDIT out of any sum)');
  for (const [f, r] of Object.entries(READERS)) {
    if (r.how !== EXCLUDES) continue;
    const src = readFileSync(join(apps, f), 'utf8');
    const filters = (src.match(DATE_FILTER) ?? []).length;
    const excluded = (src.match(/method: \{ not: 'CUSTOMER_CREDIT' \}/g) ?? []).length;
    assert.ok(excluded >= filters, `${f}: ${filters} sums by date, only ${excluded} leave the credit out`);
  }
});

test('row 18: the period sums of the analytics, Enyo’s takings and the fleet report leave the moved credit out', () => {
  const m = readFileSync(join(root, 'lib/master-analytics.ts'), 'utf8');
  assert.match(m, /const moved = \(p: \{ at: Date; credit\?: boolean \}\) => !p\.credit && inRange\(p\.at, from, to\);/);
  assert.match(m, /const refundsInPeriod = r2\(sum\(jobs\.flatMap\(\(j\) => j\.refunds\.filter\(moved\)/);
  assert.match(m, /const collections = r2\(sum\(jobs\.flatMap\(\(j\) => j\.payments\.filter\(moved\)\.map\(\(p\) => p\.amount\)\)\) - sum\(jobs\.flatMap\(\(j\) => j\.refunds\.filter\(moved\)/);
  // No other period sum of payments or refunds there.
  assert.equal((m.match(/\.(payments|refunds)\.filter\(/g) ?? []).length, 3);
  const a = readFileSync(join(root, 'lib/actions/master-analytics.ts'), 'utf8');
  assert.match(a, /credit: p\.method === CUSTOMER_CREDIT_METHOD/);
  assert.equal((a.match(/(payments|refunds): \{ select: \{ amount: true, recordedAt: true, method: true \} \}/g) ?? []).length, 4);
  // Enyo's takings and leadership briefing read these same figures.
  assert.match(readFileSync(join(root, 'lib/enyo/tools/business.ts'), 'utf8'), /takings: c\.collections,/);
  const fleet = readFileSync(join(root, 'lib/fleet-server.ts'), 'utf8');
  assert.equal((fleet.match(/credit: p\.method === 'CUSTOMER_CREDIT'/g) ?? []).length, 2);
});
