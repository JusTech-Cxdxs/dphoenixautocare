/**
 * Fleet: each client company with its vehicles in one view (lib/fleet.ts).
 * The figures first: service due, in the workshop now, spend this month and
 * this year, what is still owed, the report for a chosen period and the
 * reminder to the fleet contact. Then the wiring, read from the source: who
 * may open a fleet, the tenant fence, money totals, and what is recorded.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  fleetVehicleRows, fleetTotals, spendBetween, outstandingOn, vehiclesToRemind, reportPeriod, fleetReport, fleetReportSheets, fleetReportFileName,
  fleetContactOf, reminderLines, fleetReminderMessage, nextDueText, dueText, lastServiceText, vehicleName,
  type FleetJob, type FleetService, type FleetVehicle, type PastInvoice,
} from '../lib/fleet';
import { PAGE_PERMISSIONS } from '../lib/authz/catalogue';
import { platformModules } from '../lib/modules';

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
  { vehicleId: 'v-hilux', lastServiceDate: at('2026-05-10'), lastServiceMileage: 90_000, lastServiceNumber: 'JC-2026-000010', nextDueDate: at('2026-11-10'), nextDueOdometer: 95_000, status: 'OVERDUE', kmRemaining: -400, daysRemaining: -24 },
  { vehicleId: 'v-hiace', lastServiceDate: at('2026-07-01'), lastServiceMileage: 55_500, lastServiceNumber: 'JC-2026-000020', nextDueDate: at('2026-12-28'), nextDueOdometer: 60_500, status: 'DUE_SOON', kmRemaining: 400, daysRemaining: 24 },
  { vehicleId: 'v-prado', lastServiceDate: at('2026-11-01'), lastServiceMileage: 139_000, lastServiceNumber: 'JC-2026-000030', nextDueDate: at('2027-05-01'), nextDueOdometer: 144_000, status: 'ON_TRACK', kmRemaining: 4_000, daysRemaining: 148 },
];
const job = (o: Partial<FleetJob> & Pick<FleetJob, 'id' | 'vehicleId' | 'openedAt'>): FleetJob => ({
  number: o.id.toUpperCase(), source: 'JOB_CARD', finishedAt: null, status: 'CLOSED', open: false, cancelled: false, service: false, mileage: null, summary: 'Work', billed: 0, payments: [], refunds: [], ...o,
});
const JOBS: FleetJob[] = [
  // Paid in full in May.
  job({ id: 'jc-10', vehicleId: 'v-hilux', openedAt: at('2026-05-08'), finishedAt: at('2026-05-10'), service: true, billed: 150_000, payments: [{ at: at('2026-05-10'), amount: 150_000 }] }),
  // Finished in November on credit: half paid in December, the rest still owed.
  job({ id: 'jc-40', vehicleId: 'v-prado', openedAt: at('2026-11-20'), finishedAt: at('2026-11-25'), billed: 400_000, payments: [{ at: at('2026-12-02'), amount: 200_000 }] }),
  // In the workshop now: a deposit paid this month, then part of it refunded.
  job({ id: 'jc-50', vehicleId: 'v-hiace', openedAt: at('2026-12-01'), status: 'IN_PROGRESS', open: true, billed: 300_000, payments: [{ at: at('2026-12-01'), amount: 100_000 }], refunds: [{ at: at('2026-12-03'), amount: 20_000 }] }),
  // Cancelled: nothing charged, nothing owed.
  job({ id: 'jc-45', vehicleId: 'v-hilux', openedAt: at('2026-11-28'), finishedAt: at('2026-11-29'), status: 'CANCELLED', cancelled: true, billed: 90_000 }),
  // A job from the system used before: listed, its money counts through its invoice.
  job({ id: 'past-1', vehicleId: 'v-hilux', openedAt: at('2025-12-15'), finishedAt: at('2025-12-16'), source: 'PAST', billed: 80_000 }),
];
const PAST: PastInvoice[] = [{ id: 'inv-1', number: 'INV-0001', at: at('2025-12-16'), amount: 80_000, vehicleId: 'v-hilux' }];
const rows = () => fleetVehicleRows(VEHICLES, SERVICES, JOBS, PAST);

test('each vehicle: plate, make and model, mileage, last service, next service due, open jobs and total spent', () => {
  const r = rows();
  // The ones needing attention come first: overdue, due soon, on track, then no service yet.
  assert.deepEqual(r.map((x) => x.id), ['v-hilux', 'v-hiace', 'v-prado', 'v-new']);
  const hilux = r[0]!;
  assert.equal(hilux.plate, 'LND 123 AB');
  assert.equal(hilux.name, '2019 Toyota Hilux');
  assert.equal(hilux.mileage, 95_400);
  assert.equal(lastServiceText(hilux), '10 May 2026 at 90,000 km');
  assert.equal(nextDueText(hilux), '10 Nov 2026 or 95,000 km');
  assert.equal(hilux.due, 'OVERDUE');
  assert.match(dueText(hilux), /^Overdue by 24 days/);
  assert.deepEqual(hilux.openJobs, []);
  assert.equal(hilux.totalSpent, 230_000, 'payments on its jobs plus the invoice from the earlier system');
  assert.equal(hilux.jobs, 3);

  const hiace = r[1]!;
  assert.equal(hiace.inWorkshop, true);
  assert.deepEqual(hiace.openJobs, [{ id: 'jc-50', number: 'JC-50', status: 'IN_PROGRESS' }]);
  assert.equal(hiace.totalSpent, 80_000, 'a refund comes off the spend');

  const fresh = r[3]!;
  assert.equal(fresh.plate, 'No plate');
  assert.equal(fresh.name, 'Vehicle');
  assert.equal(vehicleName({ make: 'Ford', model: null, year: null }), 'Ford');
  assert.equal(fresh.due, 'UNKNOWN');
  assert.equal(fresh.lastService, null);
  assert.equal(lastServiceText(fresh), 'None on record');
  assert.equal(fresh.totalSpent, 0);
});

test('the fleet: due and overdue, in the workshop now, spend this month and this year', () => {
  const t = fleetTotals(rows(), JOBS, PAST, NOW);
  assert.equal(t.vehicles, 4);
  assert.equal(t.overdue, 1);
  assert.equal(t.dueSoon, 1);
  assert.equal(t.inWorkshop, 1);
  assert.equal(t.openJobs, 1);
  // December: 200,000 + 100,000 − 20,000.
  assert.equal(t.spentThisMonth, 280_000);
  // 2026: May's 150,000 plus December; the 2025 invoice is last year's.
  assert.equal(t.spentThisYear, 430_000);
  assert.equal(t.spentAllTime, 510_000);
  // Only finished work is owed: 200,000 on the Prado. The open job and the cancelled one are not debts.
  assert.equal(t.outstanding, 200_000);
  // The Hiace is due soon but already in the workshop: only the Hilux is worth a reminder.
  assert.equal(t.toRemind, 1);
  assert.deepEqual(vehiclesToRemind(rows()).map((r) => r.id), ['v-hilux']);
});

test('spend windows: the first day is in, the day after the last is out, and a year turns on the Lagos calendar', () => {
  const j = [job({ id: 'a', vehicleId: 'v', openedAt: at('2026-01-01'), payments: [
    { at: new Date('2025-12-31T22:59:59Z'), amount: 1 }, // 23:59 on 31 Dec in Lagos
    { at: new Date('2025-12-31T23:00:00Z'), amount: 10 }, // midnight, 1 Jan in Lagos
    { at: new Date('2026-01-31T22:59:59Z'), amount: 100 }, // the last second of January in Lagos
    { at: new Date('2026-01-31T23:00:00Z'), amount: 1000 }, // 1 Feb in Lagos
  ] })];
  const january = reportPeriod({ preset: 'custom', from: '2026-01-01', to: '2026-01-31' }, NOW);
  assert.equal(spendBetween(j, [], january.from, january.to), 110);
  assert.equal(fleetTotals([], j, [], at('2026-01-15')).spentThisYear, 10, 'this year starts at midnight in Lagos, and money dated after "now" is not counted yet');
  assert.equal(fleetTotals([], j, [], at('2026-02-01')).spentThisYear, 1110);
  assert.equal(spendBetween(j, [], null, null, 'someone-else'), 0);
});

test('still owed: per job, never less than nothing', () => {
  const over = job({ id: 'o', vehicleId: 'v', openedAt: at('2026-10-01'), finishedAt: at('2026-10-02'), billed: 50_000, payments: [{ at: at('2026-10-02'), amount: 70_000 }] });
  const owing = job({ id: 'd', vehicleId: 'v', openedAt: at('2026-10-05'), finishedAt: at('2026-10-06'), billed: 30_000 });
  assert.equal(outstandingOn([over, owing]), 30_000, 'an over-payment on one job hides no debt on another');
  assert.equal(outstandingOn([job({ id: 'p', vehicleId: 'v', openedAt: at('2020-01-01'), finishedAt: at('2020-01-02'), source: 'PAST', billed: 99 })]), 0, 'jobs from the earlier system were settled there');
});

test('the report period: presets and chosen dates, in Lagos days', () => {
  assert.deepEqual(pick(reportPeriod({ preset: 'this-month' }, NOW)), ['2026-12-01', '2026-12-04']);
  assert.deepEqual(pick(reportPeriod({ preset: 'last-month' }, NOW)), ['2026-11-01', '2026-11-30']);
  assert.deepEqual(pick(reportPeriod({ preset: 'this-year' }, NOW)), ['2026-01-01', '2026-12-04']);
  assert.deepEqual(pick(reportPeriod({ preset: 'last-12-months' }, NOW)), ['2026-01-01', '2026-12-04']);
  assert.deepEqual(pick(reportPeriod({ preset: 'last-month' }, at('2026-01-10'))), ['2025-12-01', '2025-12-31']);
  assert.deepEqual(pick(reportPeriod({ preset: 'last-12-months' }, at('2026-03-10'))), ['2025-04-01', '2026-03-10']);
  // Two dates, both included; the wrong way round is put right.
  const p = reportPeriod({ preset: 'custom', from: '2026-10-31', to: '2026-09-01' }, NOW);
  assert.deepEqual(pick(p), ['2026-09-01', '2026-10-31']);
  assert.match(p.label, /^1 Sept? 2026 to 31 Oct 2026$/);
  assert.equal(+p.to - +p.from, 61 * 24 * 3600 * 1000);
  // Dates with no preset are read as chosen dates; rubbish falls back to this month.
  assert.deepEqual(pick(reportPeriod({ from: '2026-02-01', to: '2026-02-28' }, NOW)), ['2026-02-01', '2026-02-28']);
  assert.deepEqual(pick(reportPeriod({ preset: 'custom', from: '2026-02-30', to: 'x' }, NOW)), ['2026-12-01', '2026-12-04']);
  assert.deepEqual(pick(reportPeriod({ preset: 'nonsense' }, NOW)), ['2026-12-01', '2026-12-04']);
  // Never longer than five years.
  assert.ok(reportPeriod({ preset: 'custom', from: '1990-01-01', to: '2026-12-04' }, NOW).fromDay >= '2021-11-01');
});
const pick = (p: { fromDay: string; toDay: string }) => [p.fromDay, p.toDay];

test('the fleet report: the jobs opened in the period, the money received in it, and each vehicle as it stands', () => {
  const period = reportPeriod({ preset: 'custom', from: '2026-11-01', to: '2026-12-04' }, NOW);
  const r = fleetReport({ fleetName: 'Harbour Logistics', rows: rows(), jobs: JOBS, past: PAST, period, now: NOW });
  // The cancelled job is left out; the May job is outside the period.
  assert.deepEqual(r.jobs.map((j) => j.number), ['JC-40', 'JC-50']);
  assert.equal(r.totals.jobs, 2);
  assert.equal(r.totals.billed, 700_000);
  assert.equal(r.totals.spent, 280_000);
  assert.equal(r.totals.outstanding, 200_000);
  assert.deepEqual([r.totals.vehicles, r.totals.overdue, r.totals.dueSoon, r.totals.inWorkshop], [4, 1, 1, 1]);
  assert.equal(r.jobs[1]!.paid, 80_000, 'the refund in the period comes off');
  assert.equal(r.jobs[0]!.plate, 'APP 500 CD');
  const hilux = r.vehicles.find((v) => v.plate === 'LND 123 AB')!;
  assert.deepEqual([hilux.jobs, hilux.spent], [0, 0]);
  assert.match(hilux.due, /^Overdue/);

  // A year that reaches back to the earlier system: its job is listed and its invoice is the money.
  const long = fleetReport({ fleetName: 'Harbour Logistics', rows: rows(), jobs: JOBS, past: PAST, period: reportPeriod({ preset: 'custom', from: '2025-12-01', to: '2026-12-04' }, NOW), now: NOW });
  assert.equal(long.jobs[0]!.status, 'Closed (earlier system)');
  assert.equal(long.totals.spent, 510_000);
});

test('the report as Excel: Summary, Vehicles and Jobs, with amounts as numbers; without money the columns are left out', () => {
  const period = reportPeriod({ preset: 'this-year' }, NOW);
  const r = fleetReport({ fleetName: 'Harbour Logistics', rows: rows(), jobs: JOBS, past: PAST, period, now: NOW });
  const sheets = fleetReportSheets(r, 'The Workshop');
  assert.deepEqual(sheets.map((s) => s.name), ['Summary', 'Vehicles', 'Jobs']);
  const flat = (name: string) => JSON.stringify(sheets.find((s) => s.name === name));
  assert.match(flat('Summary'), /Harbour Logistics/);
  assert.match(flat('Summary'), /430000/);
  assert.match(flat('Vehicles'), /LND 123 AB/);
  assert.match(flat('Jobs'), /JC-40/);
  assert.doesNotMatch(flat('Jobs'), /₦/, 'numbers, not text, so they add up in Excel');

  const bare = fleetReportSheets(fleetReport({ fleetName: 'Harbour Logistics', rows: rows(), jobs: JOBS, past: PAST, period, now: NOW, money: false }), 'The Workshop');
  assert.doesNotMatch(JSON.stringify(bare), /Billed|Paid|owed|NGN/);
  assert.equal(fleetReportFileName('Harbour & Sons (Lagos) Ltd.', period, 'xlsx'), 'Fleet-report-Harbour-Sons-Lagos-Ltd-2026-01-01-to-2026-12-04.xlsx');
  assert.equal(fleetReportFileName('***', period, 'pdf'), 'Fleet-report-Fleet-2026-01-01-to-2026-12-04.pdf');
});

test('the fleet contact: the person looking after the fleet, else the first contact, else the company itself', () => {
  const company = { fullName: 'Harbour Logistics', email: 'accounts@harbour.example', phone: '0800 000 0001' };
  const contacts = [
    { name: 'Accounts Officer', email: 'pay@harbour.example', phone: null, role: 'Accounts' },
    { name: 'Transport Lead', email: 'transport@harbour.example', phone: '0800 000 0002', role: 'Head of Transport' },
  ];
  assert.equal(fleetContactOf(company, contacts).name, 'Transport Lead');
  assert.equal(fleetContactOf(company, contacts.slice(0, 1)).name, 'Accounts Officer');
  // A contact with only a phone gets the email on the company's address.
  assert.deepEqual(fleetContactOf(company, [{ name: 'Fleet Manager', email: null, phone: '0800 000 0009', role: 'Fleet Manager' }]), { name: 'Fleet Manager', email: 'accounts@harbour.example', phone: '0800 000 0009', role: 'Fleet Manager' });
  // A contact nobody can reach is passed over.
  assert.equal(fleetContactOf(company, [{ name: 'Fleet Manager', email: null, phone: ' ', role: 'Fleet Manager' }]).name, 'Harbour Logistics');
  assert.deepEqual(fleetContactOf(company, []), { name: 'Harbour Logistics', email: 'accounts@harbour.example', phone: '0800 000 0001', role: null });
});

test('the service reminder: one message naming each vehicle due, and not the ones already in the workshop', () => {
  const lines = reminderLines(rows());
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /^LND 123 AB \(2019 Toyota Hilux\): overdue by 24 days.*Was due 10 Nov 2026 or 95,000 km\.$/);
  const one = fleetReminderMessage({ contactName: 'Transport Lead', fleetName: 'Harbour Logistics', lines, workshop: { name: 'The Workshop', phone: '0800 000 0003' } });
  assert.match(one, /^Hello Transport Lead,\nOne vehicle of Harbour Logistics is due for service:\n• LND 123 AB/);
  assert.match(one, /Reply to this message or call 0800 000 0003 to book it in\.\nThe Workshop$/);
  const two = fleetReminderMessage({ contactName: 'Transport Lead', fleetName: 'Harbour Logistics', lines: [...lines, 'KJA 221 XW (2021 Toyota Hiace): due in 24 days. Due 28 Dec 2026 or 60,500 km.'], workshop: { name: 'The Workshop', phone: null } });
  assert.match(two, /2 vehicles of Harbour Logistics are due for service/);
  assert.match(two, /Reply to this message to book them in\./);
});

// ── The wiring, read from the source ──────────────────────────────────

test('Fleet is on the menu for the people who see customers, and every page is guarded on the server', () => {
  const mod = platformModules.find((m) => m.key === 'fleet');
  assert.ok(mod, 'the Fleet module is registered');
  assert.equal(mod!.status, 'LIVE');
  assert.equal(mod!.href, '/fleet');
  assert.equal((PAGE_PERMISSIONS as Record<string, string>).fleet, 'crm.view');
  // The section's layout (lib/authz/layout-guard) and each page.
  assert.match(src('app/(app)/fleet/layout.tsx'), /layoutGuard\('crm\.view', '\/fleet'\);\s*if \(refused\) return refused;/, 'the layout is guarded');
  for (const page of ['app/(app)/fleet/page.tsx', 'app/(app)/fleet/[id]/page.tsx']) {
    assert.match(src(page), /guardPage\('crm\.view', '\/fleet'/, `${page} is guarded`);
  }
});

test('a fleet is read inside the organisation and the branches the person reaches', () => {
  const actions = src('lib/actions/fleet.ts');
  for (const name of ['getFleets', 'getFleet', 'sendFleetServiceReminder', 'emailFleetReport']) {
    const body = actions.slice(actions.indexOf(`export async function ${name}(`));
    const end = body.indexOf('\nexport ', 10);
    const fn = end > 0 ? body.slice(0, end) : body;
    assert.match(fn, /authorize\('crm\.view'/, `${name} checks the permission`);
    assert.match(fn, /orgWhere\(\)/, `${name} stays inside the organisation`);
    assert.match(fn, /reachWhere\('crm\.view'/, `${name} stays inside the branches reached`);
  }
  // The files behind "Download PDF" and "Download Excel".
  const route = src('app/api/fleet/[id]/report/route.ts');
  assert.match(route, /refuse\(401/);
  assert.match(route, /decide\(p, 'crm\.view'\)/);
  assert.match(route, /openFleet\(id, await orgWhere\(\), reach\)/);
  // A fleet is a company customer of this organisation that has vehicles.
  const access = src('lib/fleet-access.ts');
  assert.match(access, /customerType: 'ORGANIZATION'/);
});

test('money totals switched off for the Front Desk: no spend on the fleet pages and no report', () => {
  const actions = src('lib/actions/fleet.ts');
  assert.match(actions, /'money\.totals\.view'/);
  assert.match(actions, /billed: money \? j\.billed : 0/);
  const email = actions.slice(actions.indexOf('export async function emailFleetReport('));
  assert.match(email, /seesMoney\(\)/, 'the report shows money, so it is refused without money totals');
  assert.match(src('app/api/fleet/[id]/report/route.ts'), /withheld \?\? \[\]\)\.includes\('money\.totals\.view'\)\) return refuse\(403/);
});

test('reminders and reports sent are recorded: on the vehicle, and on the audit trail', () => {
  const actions = src('lib/actions/fleet.ts');
  const remind = actions.slice(actions.indexOf('export async function sendFleetServiceReminder('), actions.indexOf('export async function emailFleetReport('));
  assert.match(remind, /authorize\('workshop\.customer\.notify'/);
  assert.match(remind, /serviceReminderLog/);
  assert.match(remind, /'fleet\.service_reminder_sent'/);
  assert.match(remind, /'vehicle\.service_reminder_sent'/);
  assert.match(actions, /'fleet\.report_sent'/);
  assert.match(src('app/api/fleet/[id]/report/route.ts'), /'fleet\.report_downloaded'/);
  // The report goes out as both files.
  const email = actions.slice(actions.indexOf('export async function emailFleetReport('));
  assert.match(email, /fleetReportPdf\(/);
  assert.match(email, /fleetReportXlsx\(/);
});
