/**
 * Fleet: every figure opens the list of exactly what it counts
 * (lib/fleet.ts). The figures are worked out from those same lists, so the
 * number on a tile is always the number of rows (or the total) behind it.
 * Then the wiring, read from the source: each tile has its link, the new
 * pages are guarded, and the lists stay inside the person's fleets.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  fleetVehicleRows, fleetTotals, outstandingOn, spendBetween, countVehicles, vehicleShows, vehicleMatches, sortVehicles, jobsBehind, jobsTotal,
  vehicleListHref, jobListHref, isVehicleShow, isVehicleSort, isJobShow, jobShowIsMoney, VEHICLE_SHOWS, VEHICLE_SORTS, JOB_SHOWS, VEHICLE_SHOW_LABEL, JOB_SHOW_LABEL,
  type FleetJob, type FleetService, type FleetVehicle, type PastInvoice,
} from '../lib/fleet';
import { lagosMonthStart, lagosYearStart } from '../lib/crm';

const ROOT = join(__dirname, '..', '..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** A moment on a Lagos day (UTC+1), at noon. */
const at = (day: string) => new Date(`${day}T12:00:00+01:00`);
const NOW = at('2026-12-04');

const VEHICLES: FleetVehicle[] = [
  { id: 'v-hilux', plateNumber: 'LND 123 AB', make: 'Toyota', model: 'Hilux', year: 2019, mileage: 95_400 },
  { id: 'v-hiace', plateNumber: 'KJA 221 XW', make: 'Toyota', model: 'Hiace', year: 2021, mileage: 60_100 },
  { id: 'v-prado', plateNumber: 'APP 500 CD', make: 'Toyota', model: 'Prado', year: 2018, mileage: 140_000 },
  { id: 'v-new', plateNumber: ' ', make: null, model: null, year: null, mileage: null },
];
const SERVICES: FleetService[] = [
  { vehicleId: 'v-hilux', lastServiceDate: at('2026-05-10'), lastServiceMileage: 90_000, lastServiceNumber: 'JC-10', nextDueDate: at('2026-11-10'), nextDueOdometer: 95_000, status: 'OVERDUE', kmRemaining: -400, daysRemaining: -24 },
  { vehicleId: 'v-hiace', lastServiceDate: at('2026-07-01'), lastServiceMileage: 55_500, lastServiceNumber: 'JC-20', nextDueDate: at('2026-12-28'), nextDueOdometer: 60_500, status: 'DUE_SOON', kmRemaining: 400, daysRemaining: 24 },
  { vehicleId: 'v-prado', lastServiceDate: at('2026-11-01'), lastServiceMileage: 139_000, lastServiceNumber: 'JC-30', nextDueDate: at('2027-05-01'), nextDueOdometer: 144_000, status: 'ON_TRACK', kmRemaining: 4_000, daysRemaining: 148 },
];
const job = (o: Partial<FleetJob> & Pick<FleetJob, 'id' | 'vehicleId' | 'openedAt'>): FleetJob => ({
  number: o.id.toUpperCase(), source: 'JOB_CARD', finishedAt: null, status: 'CLOSED', open: false, cancelled: false, service: false, mileage: null, summary: 'Work', billed: 0, payments: [], refunds: [], ...o,
});
const JOBS: FleetJob[] = [
  job({ id: 'jc-10', vehicleId: 'v-hilux', openedAt: at('2026-05-08'), finishedAt: at('2026-05-10'), service: true, billed: 150_000, payments: [{ at: at('2026-05-10'), amount: 150_000 }] }),
  job({ id: 'jc-40', vehicleId: 'v-prado', openedAt: at('2026-11-20'), finishedAt: at('2026-11-25'), billed: 400_000, payments: [{ at: at('2026-12-02'), amount: 200_000 }] }),
  job({ id: 'jc-50', vehicleId: 'v-hiace', openedAt: at('2026-12-01'), status: 'IN_PROGRESS', open: true, billed: 300_000, payments: [{ at: at('2026-12-01'), amount: 100_000 }], refunds: [{ at: at('2026-12-03'), amount: 20_000 }] }),
  job({ id: 'jc-45', vehicleId: 'v-hilux', openedAt: at('2026-11-28'), finishedAt: at('2026-11-29'), status: 'CANCELLED', cancelled: true, billed: 90_000 }),
  job({ id: 'past-1', vehicleId: 'v-hilux', openedAt: at('2025-12-15'), finishedAt: at('2025-12-16'), source: 'PAST', billed: 80_000 }),
  // Paid in kobo: the list's lines and the figure must still agree to the kobo.
  job({ id: 'jc-60', vehicleId: 'v-prado', openedAt: at('2026-12-02'), finishedAt: at('2026-12-03'), billed: 1_000.1, payments: [{ at: new Date('2026-12-04T09:00:00+01:00'), amount: 0.1 }, { at: new Date('2026-12-04T09:30:00+01:00'), amount: 0.2 }] }),
];
const PAST: PastInvoice[] = [{ id: 'inv-1', number: 'INV-0001', at: at('2025-12-16'), amount: 80_000, vehicleId: 'v-hilux' }];
const rows = () => fleetVehicleRows(VEHICLES, SERVICES, JOBS, PAST);

test('each vehicle figure counts exactly the vehicles its list shows', () => {
  const r = rows();
  const t = fleetTotals(r, JOBS, PAST, NOW);
  const list = (show: (typeof VEHICLE_SHOWS)[number]) => r.filter((x) => vehicleShows(x, show)).map((x) => x.id);
  assert.deepEqual(list('all'), ['v-hilux', 'v-hiace', 'v-prado', 'v-new']);
  assert.deepEqual(list('overdue'), ['v-hilux']);
  assert.deepEqual(list('due-soon'), ['v-hiace']);
  assert.deepEqual(list('in-workshop'), ['v-hiace']);
  assert.equal(t.vehicles, list('all').length);
  assert.equal(t.overdue, list('overdue').length);
  assert.equal(t.dueSoon, list('due-soon').length);
  assert.equal(t.inWorkshop, list('in-workshop').length);
  for (const show of VEHICLE_SHOWS) assert.equal(countVehicles(r, show), list(show).length, show);
});

test('each job and money figure is the length or the total of its list', () => {
  const t = fleetTotals(rows(), JOBS, PAST, NOW);
  const open = jobsBehind(JOBS, PAST, 'open', NOW);
  assert.deepEqual(open.map((l) => l.id), ['jc-50']);
  assert.equal(t.openJobs, open.length);
  assert.equal(open[0]!.amount, 300_000, 'an open job shows what is billed so far');

  const month = jobsBehind(JOBS, PAST, 'month', NOW);
  assert.deepEqual(month.map((l) => [l.id, l.amount]), [['jc-60', 0.3], ['jc-50', 80_000], ['jc-40', 200_000]], 'newest first; the refund comes off; kobo kept');
  assert.equal(t.spentThisMonth, jobsTotal(month));
  assert.equal(t.spentThisMonth, 280_000.3);

  const year = jobsBehind(JOBS, PAST, 'year', NOW);
  assert.deepEqual(year.map((l) => l.id).sort(), ['jc-10', 'jc-40', 'jc-50', 'jc-60']);
  assert.equal(t.spentThisYear, jobsTotal(year));

  const all = jobsBehind(JOBS, PAST, 'all-time', NOW);
  assert.deepEqual(all.map((l) => l.id).sort(), ['inv-1', 'jc-10', 'jc-40', 'jc-50', 'jc-60']);
  assert.equal(all.find((l) => l.id === 'inv-1')!.source, 'PAST_INVOICE', 'an invoice from before is a line of its own');
  assert.equal(all.some((l) => l.id === 'past-1'), false, 'a past job counts through its invoice, never twice');
  assert.equal(t.spentAllTime, jobsTotal(all));
  assert.equal(t.spentAllTime, 510_000.3);

  const owed = jobsBehind(JOBS, PAST, 'owed', NOW);
  assert.deepEqual(owed.map((l) => [l.id, l.amount]), [['jc-40', 200_000], ['jc-60', 999.8]], 'oldest first; cancelled and paid-up jobs left out');
  assert.equal(t.outstanding, jobsTotal(owed));
  assert.equal(outstandingOn(JOBS), t.outstanding, 'the report reads the same "still owed"');
});

test('the lists agree with the spend windows the report uses', () => {
  const tomorrow = new Date(+NOW + 1);
  assert.equal(jobsTotal(jobsBehind(JOBS, PAST, 'month', NOW)), spendBetween(JOBS, PAST, lagosMonthStart(NOW), tomorrow));
  assert.equal(jobsTotal(jobsBehind(JOBS, PAST, 'year', NOW)), spendBetween(JOBS, PAST, lagosYearStart(NOW), tomorrow));
  assert.equal(jobsTotal(jobsBehind(JOBS, PAST, 'all-time', NOW)), spendBetween(JOBS, PAST, null, null));
});

test('nothing at all: every figure is nought and every list empty', () => {
  const r = fleetVehicleRows([], [], [], []);
  const t = fleetTotals(r, [], [], NOW);
  for (const show of VEHICLE_SHOWS) assert.equal(countVehicles(r, show), 0);
  for (const show of JOB_SHOWS) assert.deepEqual(jobsBehind([], [], show, NOW), []);
  assert.deepEqual([t.vehicles, t.openJobs, t.spentThisMonth, t.spentThisYear, t.spentAllTime, t.outstanding], [0, 0, 0, 0, 0, 0]);
});

test('the vehicle list: sorted by need, next service, mileage or plate; searched by plate, make, model or company', () => {
  const r = rows();
  const ids = (xs: { id: string }[]) => xs.map((x) => x.id);
  assert.deepEqual(ids(sortVehicles(r, 'attention')), ['v-hilux', 'v-hiace', 'v-prado', 'v-new']);
  assert.deepEqual(ids(sortVehicles(r, 'next-service')), ['v-hilux', 'v-hiace', 'v-prado', 'v-new'], 'soonest first, not known last');
  assert.deepEqual(ids(sortVehicles(r, 'mileage')), ['v-prado', 'v-hilux', 'v-hiace', 'v-new'], 'highest first, not known last');
  assert.deepEqual(ids(sortVehicles(r, 'plate')), ['v-prado', 'v-hiace', 'v-hilux', 'v-new']);
  assert.equal(sortVehicles(r, 'plate').length, r.length, 'sorting never drops a vehicle');
  assert.deepEqual(ids(r), ['v-hilux', 'v-hiace', 'v-prado', 'v-new'], 'the rows given are left as they were');

  const named = r.map((x) => ({ ...x, fleetName: 'Harbour Logistics' }));
  assert.deepEqual(ids(named.filter((x) => vehicleMatches(x, 'lnd123'))), ['v-hilux'], 'a plate matches without its spaces');
  assert.deepEqual(ids(named.filter((x) => vehicleMatches(x, 'toyota HIACE'))), ['v-hiace']);
  assert.equal(named.filter((x) => vehicleMatches(x, 'harbour')).length, 4);
  assert.equal(named.filter((x) => vehicleMatches(x, '  ')).length, 4, 'an empty search keeps everything');
  assert.equal(named.filter((x) => vehicleMatches(x, 'nissan')).length, 0);
});

test('the links behind the figures, and the words of the lists', () => {
  assert.equal(vehicleListHref('overdue'), '/fleet/vehicles?show=overdue');
  assert.equal(vehicleListHref('in-workshop', 'cmp123'), '/fleet/vehicles?show=in-workshop&company=cmp123');
  assert.equal(jobListHref('owed', 'cmp123'), '/fleet/jobs?show=owed&company=cmp123');
  assert.equal(jobListHref('all-time'), '/fleet/jobs?show=all-time');
  for (const s of VEHICLE_SHOWS) assert.ok(isVehicleShow(s) && VEHICLE_SHOW_LABEL[s]);
  for (const s of VEHICLE_SORTS) assert.ok(isVehicleSort(s));
  for (const s of JOB_SHOWS) assert.ok(isJobShow(s) && JOB_SHOW_LABEL[s]);
  for (const bad of ['', 'ALL', 'everything', undefined, 3]) {
    assert.equal(isVehicleShow(bad), false);
    assert.equal(isVehicleSort(bad), false);
    assert.equal(isJobShow(bad), false);
  }
  assert.deepEqual(JOB_SHOWS.filter(jobShowIsMoney), ['month', 'year', 'all-time', 'owed'], 'only "Open jobs" is shown without money totals');
});

// ── The wiring, read from the source ──────────────────────────────────

const PAGES = {
  list: 'app/(app)/fleet/page.tsx',
  one: 'app/(app)/fleet/[id]/page.tsx',
  vehicles: 'app/(app)/fleet/vehicles/page.tsx',
  jobs: 'app/(app)/fleet/jobs/page.tsx',
  vehicle: 'app/(app)/fleet/vehicles/[id]/page.tsx',
};

test('every figure on the Fleet pages opens its list', () => {
  for (const page of [PAGES.list, PAGES.one]) {
    const tiles = src(page).split('<Kpi ').slice(1).map((t) => t.slice(0, t.indexOf('/>')));
    assert.ok(tiles.length >= 6, `${page} has its figures`);
    for (const tile of tiles) assert.match(tile, /\shref=/, `${page}: ${tile.slice(0, 80)} opens a list`);
  }
  const one = src(PAGES.one);
  for (const [label, link] of [['Vehicles', "vehicleListHref('all', fleet.id)"], ['Overdue for service', "vehicleListHref('overdue', fleet.id)"], ['Open jobs', "jobListHref('open', fleet.id)"], ['Spend this year', "jobListHref('year', fleet.id)"], ['Still owed', "jobListHref('owed', fleet.id)"]] as const) {
    const tile = one.split('<Kpi ').slice(1).map((t) => t.slice(0, t.indexOf('/>'))).find((t) => t.includes(`label="${label}"`)) ?? '';
    assert.ok(tile.includes(link), `"${label}" opens ${link}`);
  }
  // Plates open the fleet vehicle page.
  assert.equal((one.match(/href=\{`\/fleet\/vehicles\/\$\{r\.id\}`\}/g) ?? []).length, 2);
  assert.doesNotMatch(one, /\/workshop\/vehicles\/\$\{r\.id\}\/edit/);
});

test('the lists and the vehicle page are guarded, and read only the person’s own fleets', () => {
  for (const page of Object.values(PAGES)) assert.match(src(page), /layoutGuard\('crm\.view', '\/fleet'/, `${page} is guarded`);
  for (const page of [PAGES.vehicles, PAGES.jobs]) {
    const s = src(page);
    assert.match(s, /data-testid="fleet-list-count"/);
    assert.match(s, /data-testid="fleet-list-row"/);
  }
  const actions = src('lib/actions/fleet.ts');
  for (const name of ['getFleetVehicles', 'getFleetJobs', 'getFleetVehicle']) {
    const body = actions.slice(actions.indexOf(`export async function ${name}(`));
    const fn = body.slice(0, body.indexOf('\nexport ', 10));
    assert.match(fn, /authorize\('crm\.view'/, `${name} checks the permission`);
    assert.match(fn, /fleetsFor\(|openFleet\(v\.customerId, await orgWhere\(\), await reachWhere\('crm\.view'/, `${name} reads inside the organisation and the branches reached`);
  }
  const helper = actions.slice(actions.indexOf('async function fleetsFor('), actions.indexOf('export async function getFleetVehicles('));
  assert.match(helper, /orgWhere\(\)/);
  assert.match(helper, /reachWhere\('crm\.view'/);
  assert.match(actions, /jobShowIsMoney\(opts\.show\) && !money\) return/, 'money lists are refused without money totals');
});
