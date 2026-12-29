import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchesOutcomeFilter, OUTCOME_FILTERS, refundState, vehicleServiceOutcome, vehicleServiceOutcomeWhere } from '../lib/visit-outcome';

/** Phase 4, round 2: the Vehicle Service outcome filter, run by the database, keeps exactly what the page kept in code. */
type Row = { status: string; collectedAt: Date | null; escalatedToJobCardId: string | null; payments: { amount: number }[]; refunds: { amount: number }[] };
// A tiny reader of the Prisma conditions vehicleServiceOutcomeWhere writes (AND, NOT, equals, not, gt, some).
function holds(row: Row, w: Record<string, unknown>): boolean {
  return Object.entries(w).every(([k, v]) => {
    if (k === 'AND') return (v as Record<string, unknown>[]).every((x) => holds(row, x));
    if (k === 'NOT') return !holds(row, v as Record<string, unknown>);
    const value = (row as unknown as Record<string, unknown>)[k];
    if (v === null) return value === null;
    if (typeof v !== 'object') return value === v;
    const o = v as Record<string, unknown>;
    if ('some' in o) return (value as { amount: number }[]).some((x) => holds(x as unknown as Row, o.some as Record<string, unknown>));
    if ('not' in o) return o.not === null ? value !== null : value !== o.not;
    if ('gt' in o) return (value as number) > (o.gt as number);
    throw new Error(`unread condition ${k}`);
  });
}
test('the Vehicle Service outcome filter in the database matches the filter in code, for every combination', () => {
  const day = new Date('2026-01-01');
  let checked = 0;
  for (const status of ['IN_PROGRESS', 'READY', 'COLLECTED', 'CANCELLED', 'ESCALATED'])
    for (const collectedAt of [null, day])
      for (const escalatedToJobCardId of [null, 'jc'])
        for (const payments of [[], [{ amount: 5000 }]])
          for (const refunds of [[], [{ amount: 2000 }], [{ amount: 5000 }]]) {
            const row: Row = { status, collectedAt, escalatedToJobCardId, payments, refunds };
            const outcome = vehicleServiceOutcome({ status, collectedAt, escalated: Boolean(escalatedToJobCardId) });
            const refund = refundState(payments.reduce((a, p) => a + p.amount, 0), refunds.reduce((a, r) => a + r.amount, 0));
            for (const f of OUTCOME_FILTERS) {
              assert.equal(holds(row, vehicleServiceOutcomeWhere(f.key)), matchesOutcomeFilter(f.key, outcome, refund), `${f.key}: ${JSON.stringify(row)}`);
              checked++;
            }
          }
  assert.ok(checked > 500);
});
