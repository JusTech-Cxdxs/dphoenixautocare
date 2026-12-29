import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vehicleAsKnownBy, vehiclesAsKnownBy } from '../src/vehicle-as-known';

/** Extra A: a sold car as each customer knew it (one customer never sees another's plate or details). */
type Change = { vehicleId: string; fromCustomerId: string; toCustomerId: string; changedAt: Date; plateNumber: string | null; workshopNumber: string | null; chassisNumber: string | null; make: string | null; model: string | null; year: number | null; colour: string | null };
const db = (changes: Change[]) => ({
  vehicleOwnerChange: {
    findMany: async ({ where }: { where: { vehicleId: { in: string[] } } }) =>
      changes.filter((c) => where.vehicleId.in.includes(c.vehicleId)).sort((a, b) => b.changedAt.getTime() - a.changedAt.getTime()),
  },
}) as never;
const at = (d: string) => new Date(`2026-${d}T10:00:00Z`);
const sale = (from: string, to: string, when: string, plate: string): Change => ({ vehicleId: 'v1', fromCustomerId: from, toCustomerId: to, changedAt: at(when), plateNumber: plate, workshopNumber: 'DPX-0001', chassisNumber: null, make: 'Toyota', model: 'Corolla', year: 2015, colour: 'Silver' });
// Today the car belongs to C, who gave it a new plate.
const now = { id: 'v1', plateNumber: 'NEW-333', workshopNumber: 'DPX-0001', make: 'Toyota', model: 'Corolla', colour: 'Black' };

test('the seller sees the car as it was when they sold it, whatever plate or colour it was given later', async () => {
  const d = db([sale('A', 'B', '03-01', 'OLD-111'), sale('B', 'C', '06-01', 'MID-222')]);
  assert.deepEqual(await vehicleAsKnownBy(d, 'A', now), { id: 'v1', plateNumber: 'OLD-111', workshopNumber: 'DPX-0001', make: 'Toyota', model: 'Corolla', colour: 'Silver' });
  assert.equal((await vehicleAsKnownBy(d, 'B', now)).plateNumber, 'MID-222');
  // Only the fields the reader asked for are set: nothing extra is added to the row.
  assert.equal('year' in (await vehicleAsKnownBy(d, 'A', now)), false);
});

test('the owner today, a customer who never had the car, and a car never sold see it as it is', async () => {
  const d = db([sale('A', 'B', '03-01', 'OLD-111'), sale('B', 'C', '06-01', 'MID-222')]);
  assert.equal(await vehicleAsKnownBy(d, 'C', now), now);
  assert.equal(await vehicleAsKnownBy(d, 'Z', now), now);
  assert.equal(await vehicleAsKnownBy(db([]), 'A', now), now);
  assert.equal(await vehicleAsKnownBy(d, null, now), now);
  assert.equal(await vehicleAsKnownBy(d, 'A', null), null);
});

test('a car bought back is its owner’s as it is again', async () => {
  const d = db([sale('A', 'B', '03-01', 'OLD-111'), sale('B', 'A', '06-01', 'MID-222')]);
  assert.equal(await vehicleAsKnownBy(d, 'A', now), now);
  assert.equal((await vehicleAsKnownBy(d, 'B', now)).plateNumber, 'MID-222');
});

test('many cars in one read; each is worked out on its own', async () => {
  const other = { id: 'v2', plateNumber: 'KEEP-1', workshopNumber: null, make: 'Kia', model: 'Rio', colour: null };
  const out = await vehiclesAsKnownBy(db([sale('A', 'B', '03-01', 'OLD-111')]), 'A', [now, other]);
  assert.equal(out[0]!.plateNumber, 'OLD-111');
  assert.equal(out[1], other);
});
