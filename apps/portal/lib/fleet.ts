import { salutation } from '@ejo/utils/customer-name';
import { invoiceFigures } from '@ejo/utils/billing';
/**
 * Fleet: a client company and its vehicles in one view. The plain rules,
 * with nothing from the database, so the figures are tested as they are and
 * the page, the report (PDF and Excel) and the reminder can never disagree.
 *
 *   Spend        money received less refunds, plus invoices from the system
 *                used before (the same reading as the customer's own page).
 *   Open job     a Job Card not yet closed, checked out or cancelled: the
 *                vehicle is in the workshop now.
 *   Service due  from the vehicle's last service (a Job Card opened as a
 *                service) and its interval: by date or by mileage, whichever
 *                comes first (lib/vehicle-service-cycle).
 */
import { lagosMonthStart, lagosYearStart } from './crm';
import type { SheetSpec } from './data-exchange/xlsx-writer';

const r2 = (n: number) => Math.round(n * 100) / 100;
const HOUR = 3600000;
const DAY = 24 * HOUR;

export type FleetVehicle = { id: string; plateNumber: string | null; workshopNumber?: string | null; make: string | null; model: string | null; year: number | null; mileage: number | null };

export type DueStatus = 'OVERDUE' | 'DUE_SOON' | 'ON_TRACK' | 'UNKNOWN';

/** One vehicle's current service prediction (none: no service on record yet). */
export type FleetService = {
  vehicleId: string;
  lastServiceDate: Date | null;
  lastServiceMileage: number | null;
  lastServiceNumber: string | null;
  nextDueDate: Date | null;
  nextDueOdometer: number | null;
  status: Exclude<DueStatus, 'UNKNOWN'>;
  kmRemaining: number | null;
  daysRemaining: number | null;
};

type Money = { at: Date; amount: number };

export type FleetJob = {
  id: string;
  number: string;
  /** A Job Card here, or a job from the system used before (read-only history). */
  source: 'JOB_CARD' | 'PAST';
  vehicleId: string | null;
  openedAt: Date;
  finishedAt: Date | null;
  status: string;
  open: boolean;
  cancelled: boolean;
  service: boolean;
  mileage: number | null;
  /** What the job was for, in a few words. */
  summary: string;
  /** What the customer is charged for it (the estimate's total; a past job's own total). */
  billed: number;
  payments: Money[];
  refunds: Money[];
  /** Its invoice, once issued: the balance is then the one rule Owed uses (@ejo/utils/billing invoiceFigures). */
  invoice?: { total: number; credited: number } | null;
  /** Phase 5: a direct invoice: counted in spend and what is owed, never as a visit or a job in the workshop. */
  direct?: boolean;
};

/** An invoice from the system used before: already settled there; it counts as spend on its date. */
export type PastInvoice = { id: string; number: string; at: Date; amount: number; vehicleId: string | null };

export function vehicleName(v: Pick<FleetVehicle, 'make' | 'model' | 'year'>): string {
  return [v.year, v.make, v.model].filter(Boolean).join(' ') || 'Vehicle';
}

const sum = (xs: Money[]) => xs.reduce((s, x) => s + (Number.isFinite(x.amount) ? x.amount : 0), 0);
const within = (at: Date, from: Date | null, to: Date | null) => (!from || +at >= +from) && (!to || +at < +to);
const netPaid = (j: FleetJob) => sum(j.payments) - sum(j.refunds);
/**
 * Still owed on one finished job, never below nothing. Invoiced: the same balance as Owed and the invoice (its
 * total, less the approved credit notes never above it, less payments less refunds, to the kobo). Not invoiced yet
 * (finished, waiting to be released): what is billed less what was paid.
 */
export function owedOnJob(j: FleetJob): number {
  if (j.invoice) return invoiceFigures({ total: j.invoice.total, creditNotes: [{ amount: j.invoice.credited }], payments: j.payments, refunds: j.refunds }).balance;
  return Math.max(0, r2(j.billed - netPaid(j)));
}

/**
 * Spend in a window (from inclusive, to exclusive; null = no limit): money
 * received less refunds on the jobs, plus invoices from before. One vehicle
 * when `vehicleId` is given.
 */
export function spendBetween(jobs: FleetJob[], past: PastInvoice[], from: Date | null, to: Date | null, vehicleId?: string): number {
  const mine = <T extends { vehicleId: string | null }>(x: T) => vehicleId === undefined || x.vehicleId === vehicleId;
  const paid = jobs.filter(mine).reduce((s, j) => s + sum(j.payments.filter((p) => within(p.at, from, to))) - sum(j.refunds.filter((p) => within(p.at, from, to))), 0);
  return r2(paid + sum(past.filter(mine).filter((p) => within(p.at, from, to))));
}

/** Still owed on finished work: per job, never less than nothing (an over-payment on one job hides no debt on another). */
export function outstandingOn(jobs: FleetJob[]): number {
  return jobsTotal(jobsBehind(jobs, [], 'owed'));
}

export type FleetVehicleRow = {
  id: string;
  plate: string;
  name: string;
  mileage: number | null;
  lastService: { date: Date | null; mileage: number | null; number: string | null } | null;
  nextDue: { date: Date | null; odometer: number | null; kmRemaining: number | null; daysRemaining: number | null } | null;
  due: DueStatus;
  openJobs: { id: string; number: string; status: string }[];
  inWorkshop: boolean;
  jobs: number;
  lastVisit: Date | null;
  totalSpent: number;
};

const DUE_ORDER: Record<DueStatus, number> = { OVERDUE: 0, DUE_SOON: 1, ON_TRACK: 2, UNKNOWN: 3 };

/** Each vehicle of the fleet with its figures; the ones needing attention first. */
export function fleetVehicleRows(vehicles: FleetVehicle[], services: FleetService[], jobs: FleetJob[], past: PastInvoice[]): FleetVehicleRow[] {
  const service = new Map(services.map((s) => [s.vehicleId, s]));
  return vehicles
    .map((v) => {
      const s = service.get(v.id) ?? null;
      const mine = jobs.filter((j) => j.vehicleId === v.id);
      const open = mine.filter((j) => j.open && j.source === 'JOB_CARD');
      const visits = [...mine.filter((j) => !j.direct).map((j) => j.openedAt), ...past.filter((p) => p.vehicleId === v.id).map((p) => p.at)];
      return {
        id: v.id,
        plate: v.plateNumber?.trim() || v.workshopNumber || 'No plate',
        name: vehicleName(v),
        mileage: v.mileage,
        lastService: s ? { date: s.lastServiceDate, mileage: s.lastServiceMileage, number: s.lastServiceNumber } : null,
        nextDue: s && (s.nextDueDate || s.nextDueOdometer !== null) ? { date: s.nextDueDate, odometer: s.nextDueOdometer, kmRemaining: s.kmRemaining, daysRemaining: s.daysRemaining } : null,
        due: (s?.status ?? 'UNKNOWN') as DueStatus,
        openJobs: open.map((j) => ({ id: j.id, number: j.number, status: j.status })),
        inWorkshop: open.length > 0,
        jobs: mine.filter((j) => !j.direct).length,
        lastVisit: visits.length ? new Date(Math.max(...visits.map((d) => +d))) : null,
        totalSpent: spendBetween(jobs, past, null, null, v.id),
      };
    })
    .sort((a, b) => DUE_ORDER[a.due] - DUE_ORDER[b.due] || a.plate.localeCompare(b.plate));
}

export type FleetTotals = {
  vehicles: number;
  overdue: number;
  dueSoon: number;
  /** Due or overdue and not already in the workshop: the ones to remind about. */
  toRemind: number;
  inWorkshop: number;
  openJobs: number;
  spentThisMonth: number;
  spentThisYear: number;
  spentAllTime: number;
  outstanding: number;
};

/** The fleet's own figures: service due, in the workshop now, and spend this month and this year (Lagos calendar). */
export function fleetTotals(rows: FleetVehicleRow[], jobs: FleetJob[], past: PastInvoice[], now: Date = new Date()): FleetTotals {
  return {
    // Each figure is worked out from the list it opens (vehicleShows, jobsBehind), so the two always agree.
    vehicles: countVehicles(rows, 'all'),
    overdue: countVehicles(rows, 'overdue'),
    dueSoon: countVehicles(rows, 'due-soon'),
    toRemind: vehiclesToRemind(rows).length,
    inWorkshop: countVehicles(rows, 'in-workshop'),
    openJobs: jobsBehind(jobs, past, 'open', now).length,
    spentThisMonth: jobsTotal(jobsBehind(jobs, past, 'month', now)),
    spentThisYear: jobsTotal(jobsBehind(jobs, past, 'year', now)),
    spentAllTime: jobsTotal(jobsBehind(jobs, past, 'all-time', now)),
    outstanding: jobsTotal(jobsBehind(jobs, past, 'owed', now)),
  };
}

/** Vehicles to remind the fleet contact about: due soon or overdue, and not in the workshop already. */
export function vehiclesToRemind(rows: FleetVehicleRow[]): FleetVehicleRow[] {
  return rows.filter((r) => (r.due === 'OVERDUE' || r.due === 'DUE_SOON') && !r.inWorkshop);
}

// ── Lists behind the figures ─────────────────────────────────────────
// Every figure on the Fleet pages opens the list of exactly the vehicles or
// jobs it counts, with the same rules as the figure itself.

export const VEHICLE_SHOWS = ['all', 'overdue', 'due-soon', 'in-workshop'] as const;
export type VehicleShow = (typeof VEHICLE_SHOWS)[number];
export const VEHICLE_SHOW_LABEL: Record<VehicleShow, string> = { all: 'All vehicles', overdue: 'Overdue for service', 'due-soon': 'Due for service', 'in-workshop': 'In the workshop now' };
export const VEHICLE_SORTS = ['attention', 'next-service', 'mileage', 'plate'] as const;
export type VehicleSort = (typeof VEHICLE_SORTS)[number];
export const VEHICLE_SORT_LABEL: Record<VehicleSort, string> = { attention: 'Needs attention first', 'next-service': 'Next service date', mileage: 'Mileage (highest first)', plate: 'Plate' };
export const isVehicleShow = (v: unknown): v is VehicleShow => typeof v === 'string' && (VEHICLE_SHOWS as readonly string[]).includes(v);
export const isVehicleSort = (v: unknown): v is VehicleSort => typeof v === 'string' && (VEHICLE_SORTS as readonly string[]).includes(v);

/** Does this vehicle belong to the figure? The same rules as fleetTotals. */
export function vehicleShows(r: FleetVehicleRow, show: VehicleShow): boolean {
  if (show === 'overdue') return r.due === 'OVERDUE';
  if (show === 'due-soon') return r.due === 'DUE_SOON';
  if (show === 'in-workshop') return r.inWorkshop;
  return true;
}

/** How many vehicles a figure counts: the length of its list. */
export function countVehicles(rows: FleetVehicleRow[], show: VehicleShow): number {
  return rows.filter((r) => vehicleShows(r, show)).length;
}

/** The list behind a vehicle figure, for one company when `company` is given. */
export function vehicleListHref(show: VehicleShow, company?: string): string {
  const q = new URLSearchParams({ show });
  if (company) q.set('company', company);
  return `/fleet/vehicles?${q.toString()}`;
}

/** Plate, make, model or company name, ignoring case and spaces in the plate. */
export function vehicleMatches(r: FleetVehicleRow & { fleetName?: string }, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = `${r.plate} ${r.plate.replace(/[\s-]/g, '')} ${r.name} ${r.fleetName ?? ''}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

const never = Number.MAX_SAFE_INTEGER;
/** The order of the list: needing attention first (as on the fleet page), next service date (soonest first, unknown last), mileage (highest first) or plate. */
export function sortVehicles<T extends FleetVehicleRow>(rows: T[], sort: VehicleSort): T[] {
  const by = [...rows];
  if (sort === 'next-service') {
    const at = (r: FleetVehicleRow) => (r.nextDue?.date ? +new Date(r.nextDue.date) : never);
    const km = (r: FleetVehicleRow) => r.nextDue?.kmRemaining ?? never;
    return by.sort((a, b) => at(a) - at(b) || km(a) - km(b) || a.plate.localeCompare(b.plate));
  }
  if (sort === 'mileage') return by.sort((a, b) => (b.mileage ?? -1) - (a.mileage ?? -1) || a.plate.localeCompare(b.plate));
  if (sort === 'plate') return by.sort((a, b) => a.plate.localeCompare(b.plate));
  return by.sort((a, b) => DUE_ORDER[a.due] - DUE_ORDER[b.due] || a.plate.localeCompare(b.plate));
}

export const JOB_SHOWS = ['open', 'month', 'year', 'all-time', 'owed'] as const;
export type JobShow = (typeof JOB_SHOWS)[number];
export const JOB_SHOW_LABEL: Record<JobShow, string> = { open: 'Open jobs', month: 'Spend this month', year: 'Spend this year', 'all-time': 'Spend, all time', owed: 'Still owed' };
export const isJobShow = (v: unknown): v is JobShow => typeof v === 'string' && (JOB_SHOWS as readonly string[]).includes(v);
/** Lists that show money (every one but "Open jobs"). */
export const jobShowIsMoney = (s: JobShow) => s !== 'open';

/** The list behind a job or money figure, for one company when `company` is given. */
export function jobListHref(show: JobShow, company?: string): string {
  const q = new URLSearchParams({ show });
  if (company) q.set('company', company);
  return `/fleet/jobs?${q.toString()}`;
}

/** One line of a job list: the job (or an invoice from before) and the amount the figure counts for it. */
export type JobListLine = { id: string; number: string; source: FleetJob['source'] | 'PAST_INVOICE'; vehicleId: string | null; at: Date; status: string; summary: string; amount: number };

/** What a list's lines add up to: the figure it opens from. */
export function jobsTotal(lines: Pick<JobListLine, 'amount'>[]): number {
  return r2(lines.reduce((s, l) => s + (Number.isFinite(l.amount) ? l.amount : 0), 0));
}

/** The window a spend list covers (from inclusive, to exclusive; null = no limit). */
function spendWindow(show: 'month' | 'year' | 'all-time', now: Date): [Date | null, Date | null] {
  if (show === 'all-time') return [null, null];
  return [show === 'month' ? lagosMonthStart(now) : lagosYearStart(now), new Date(+now + 1)];
}

/**
 * The jobs behind a figure, each with the amount it adds to it:
 *   open      Job Cards not yet closed (the amount is what is billed so far)
 *   month     money received this month (Lagos) less refunds, per job, plus invoices from before dated this month
 *   year      the same for this year (Lagos)
 *   all-time  the same with no limit
 *   owed      finished Job Cards with something still to pay (the amount is the balance)
 * The fleet figures are worked out from these lists (fleetTotals), so the
 * count of "open" is the number of jobs, and the amounts add up to the money figures.
 */
export function jobsBehind(jobs: FleetJob[], past: PastInvoice[], show: JobShow, now: Date = new Date()): JobListLine[] {
  const line = (j: FleetJob, amount: number, at: Date): JobListLine => ({ id: j.id, number: j.number, source: j.source, vehicleId: j.vehicleId, at, status: j.status, summary: j.summary, amount: r2(amount) });
  if (show === 'open') return jobs.filter((j) => j.open && j.source === 'JOB_CARD').map((j) => line(j, j.billed, j.openedAt)).sort((a, b) => +b.at - +a.at);
  if (show === 'owed') {
    return jobs
      .filter((j) => j.source === 'JOB_CARD' && !j.cancelled && j.finishedAt)
      .map((j) => line(j, owedOnJob(j), j.finishedAt!))
      .filter((l) => l.amount > 0)
      .sort((a, b) => +a.at - +b.at);
  }
  const [from, to] = spendWindow(show, now);
  const out: JobListLine[] = [];
  for (const j of jobs) {
    const pays = j.payments.filter((p) => within(p.at, from, to));
    const refunds = j.refunds.filter((p) => within(p.at, from, to));
    if (!pays.length && !refunds.length) continue;
    const last = [...pays, ...refunds].reduce((m, p) => (+p.at > +m ? p.at : m), new Date(0));
    out.push(line(j, sum(pays) - sum(refunds), last));
  }
  for (const p of past.filter((x) => within(x.at, from, to))) {
    out.push({ id: p.id, number: p.number, source: 'PAST_INVOICE', vehicleId: p.vehicleId, at: p.at, status: 'PAID', summary: 'Invoice from the system used before', amount: r2(Number.isFinite(p.amount) ? p.amount : 0) });
  }
  return out.sort((a, b) => +b.at - +a.at);
}

// ── Words ─────────────────────────────────────────────────────────────

const km = (n: number) => `${Math.round(n).toLocaleString('en-NG')} km`;
/** A day as people write it, in Lagos time: "5 Dec 2026". */
export function dayText(d: Date | null | undefined): string {
  return d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Lagos' }) : '—';
}
/** Naira for a report: "NGN 1,250,000.00" reads in every PDF font and spreadsheet. */
export function ngn(n: number): string {
  return `NGN ${r2(n).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** "12 Jan 2027 or 95,000 km" (whichever comes first), or "Not known yet". */
export function nextDueText(r: Pick<FleetVehicleRow, 'nextDue'>): string {
  if (!r.nextDue) return 'Not known yet';
  return [r.nextDue.date ? dayText(r.nextDue.date) : null, r.nextDue.odometer !== null ? km(r.nextDue.odometer) : null].filter(Boolean).join(' or ') || 'Not known yet';
}

/** "Overdue by 12 days", "Due in 9 days", "Due in 600 km", "On track", "No service on record". */
export function dueText(r: Pick<FleetVehicleRow, 'due' | 'nextDue'>): string {
  if (r.due === 'UNKNOWN' || !r.nextDue) return 'No service on record';
  const { daysRemaining: d, kmRemaining: k } = r.nextDue;
  if (r.due === 'OVERDUE') {
    if (d !== null && d <= 0) return d === 0 ? 'Due today' : `Overdue by ${-d} ${-d === 1 ? 'day' : 'days'}`;
    if (k !== null && k <= 0) return k === 0 ? 'Due now' : `Overdue by ${km(-k)}`;
    return 'Overdue';
  }
  if (r.due === 'DUE_SOON') {
    const parts = [d !== null && d > 0 ? `${d} ${d === 1 ? 'day' : 'days'}` : null, k !== null && k > 0 ? km(k) : null].filter(Boolean);
    return parts.length ? `Due in ${parts.join(' or ')}` : 'Due soon';
  }
  return 'On track';
}

export const DUE_LABEL: Record<DueStatus, string> = { OVERDUE: 'Overdue', DUE_SOON: 'Due soon', ON_TRACK: 'On track', UNKNOWN: 'No service yet' };

export function lastServiceText(r: Pick<FleetVehicleRow, 'lastService'>): string {
  if (!r.lastService) return 'None on record';
  return [r.lastService.date ? dayText(r.lastService.date) : null, r.lastService.mileage !== null ? `at ${km(r.lastService.mileage)}` : null].filter(Boolean).join(' ') || 'On record';
}

// ── The fleet contact ─────────────────────────────────────────────────

export type FleetContact = { name: string; email: string | null; phone: string | null; role: string | null; title?: string | null; /** The company itself, not a person: greeted by its name. */ organisation?: boolean };

/**
 * Who the report and the reminders go to: the contact whose role says
 * fleet (or transport, logistics), else the first contact that can be
 * reached, else the company's own email and phone.
 */
export function fleetContactOf(company: { fullName: string; email: string | null; phone: string | null }, contacts: { name: string; title?: string | null; email: string | null; phone: string | null; role: string | null }[]): FleetContact {
  const reachable = contacts.filter((c) => c.email?.trim() || c.phone?.trim());
  const pick = reachable.find((c) => /fleet|transport|logistic/i.test(c.role ?? '')) ?? reachable[0];
  if (pick) return { name: pick.name, email: pick.email?.trim() || company.email, phone: pick.phone?.trim() || company.phone, role: pick.role, ...(pick.title ? { title: pick.title } : {}) };
  return { name: company.fullName, email: company.email, phone: company.phone, role: null, organisation: true };
}

// ── The report for a chosen period ────────────────────────────────────

export const PERIOD_PRESETS = [
  { key: 'this-month', label: 'This month' },
  { key: 'last-month', label: 'Last month' },
  { key: 'this-year', label: 'This year' },
  { key: 'last-12-months', label: 'Last 12 months' },
  { key: 'custom', label: 'Choose dates' },
] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number]['key'];

export type Period = { from: Date; /** The first moment after the period. */ to: Date; label: string; fromDay: string; toDay: string };

const lagosDayKey = (d: Date) => new Date(+d + HOUR).toISOString().slice(0, 10);
const lagosMidnight = (day: string) => new Date(`${day}T00:00:00+01:00`);
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (s: string | null | undefined): s is string => Boolean(s && DAY_KEY.test(s) && !Number.isNaN(+lagosMidnight(s)) && lagosDayKey(lagosMidnight(s)) === s);

/**
 * The period a report covers, in Lagos days. A preset, or two dates
 * (first and last day, both included). Anything unreadable falls back to
 * this month; dates the wrong way round are swapped; never longer than
 * five years.
 */
export function reportPeriod(input: { preset?: string | null; from?: string | null; to?: string | null }, now: Date = new Date()): Period {
  const today = lagosDayKey(now);
  const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  const first = (yy: number, mm: number) => `${new Date(Date.UTC(yy, mm - 1, 1)).toISOString().slice(0, 7)}-01`;
  const dayBefore = (day: string) => lagosDayKey(new Date(+lagosMidnight(day) - DAY));
  let fromDay = first(y, m);
  let toDay = today;
  const preset = input.preset ?? (validDay(input.from) && validDay(input.to) ? 'custom' : 'this-month');
  if (preset === 'last-month') { fromDay = first(y, m - 1); toDay = dayBefore(first(y, m)); }
  else if (preset === 'this-year') { fromDay = `${y}-01-01`; }
  else if (preset === 'last-12-months') { fromDay = first(y, m - 11); }
  else if (preset === 'custom' && validDay(input.from) && validDay(input.to)) {
    [fromDay, toDay] = input.from <= input.to ? [input.from, input.to] : [input.to, input.from];
    const limit = lagosDayKey(new Date(+lagosMidnight(toDay) - 5 * 366 * DAY));
    if (fromDay < limit) fromDay = limit;
  }
  const from = lagosMidnight(fromDay);
  const to = new Date(+lagosMidnight(toDay) + DAY);
  return { from, to, fromDay, toDay, label: fromDay === toDay ? dayText(from) : `${dayText(from)} to ${dayText(lagosMidnight(toDay))}` };
}

export type FleetReport = {
  fleetName: string;
  period: Period;
  madeOn: Date;
  /** Money columns are left out when the reader may not see money totals. */
  money: boolean;
  totals: { vehicles: number; overdue: number; dueSoon: number; inWorkshop: number; jobs: number; billed: number; spent: number; outstanding: number };
  vehicles: { plate: string; name: string; mileage: number | null; lastService: string; nextDue: string; due: string; jobs: number; spent: number }[];
  jobs: { date: Date; number: string; plate: string; summary: string; mileage: number | null; status: string; billed: number; paid: number }[];
};

/**
 * The fleet report for a period: each vehicle's service position as it
 * stands today, the jobs opened in the period, and the money received in
 * it. Past jobs (from the system used before) are listed with their own
 * total; their money counts through their invoice.
 */
export function fleetReport(o: { fleetName: string; rows: FleetVehicleRow[]; jobs: FleetJob[]; past: PastInvoice[]; period: Period; now?: Date; money?: boolean; statusLabel?: (j: FleetJob) => string }): FleetReport {
  const { from, to } = o.period;
  const plate = new Map(o.rows.map((r) => [r.id, r.plate]));
  const inPeriod = o.jobs.filter((j) => !j.cancelled && within(j.openedAt, from, to)).sort((a, b) => +a.openedAt - +b.openedAt);
  const label = o.statusLabel ?? ((j: FleetJob) => (j.source === 'PAST' ? 'Closed (earlier system)' : j.status.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase())));
  return {
    fleetName: o.fleetName,
    period: o.period,
    madeOn: o.now ?? new Date(),
    money: o.money !== false,
    totals: {
      vehicles: o.rows.length,
      overdue: o.rows.filter((r) => r.due === 'OVERDUE').length,
      dueSoon: o.rows.filter((r) => r.due === 'DUE_SOON').length,
      inWorkshop: o.rows.filter((r) => r.inWorkshop).length,
      jobs: inPeriod.filter((j) => !j.direct).length,
      billed: r2(inPeriod.reduce((s, j) => s + j.billed, 0)),
      spent: spendBetween(o.jobs, o.past, from, to),
      outstanding: outstandingOn(o.jobs),
    },
    vehicles: o.rows.map((r) => ({
      plate: r.plate, name: r.name, mileage: r.mileage, lastService: lastServiceText(r), nextDue: nextDueText(r), due: dueText(r),
      jobs: inPeriod.filter((j) => j.vehicleId === r.id && !j.direct).length,
      spent: spendBetween(o.jobs, o.past, from, to, r.id),
    })),
    jobs: inPeriod.map((j) => ({
      date: j.openedAt, number: j.number, plate: (j.vehicleId && plate.get(j.vehicleId)) || '—', summary: j.summary, mileage: j.mileage, status: label(j),
      billed: r2(j.billed), paid: r2(sum(j.payments.filter((p) => within(p.at, from, to))) - sum(j.refunds.filter((p) => within(p.at, from, to)))),
    })),
  };
}

/** The report as an Excel workbook: Summary, Vehicles, Jobs. Amounts are numbers, so they add up in Excel. */
export function fleetReportSheets(r: FleetReport, workshopName: string): SheetSpec[] {
  const m = r.money;
  const summary: SheetSpec['rows'] = [
    ['Fleet report', r.fleetName],
    ['From', workshopName],
    ['Period', r.period.label],
    ['Made on', dayText(r.madeOn)],
    [],
    ['Vehicles', r.totals.vehicles],
    ['Overdue for service', r.totals.overdue],
    ['Due soon', r.totals.dueSoon],
    ['In the workshop now', r.totals.inWorkshop],
    ['Jobs in the period', r.totals.jobs],
    ...(m ? ([['Billed in the period (NGN)', r.totals.billed], ['Paid in the period (NGN)', r.totals.spent], ['Still owed today (NGN)', r.totals.outstanding]] as SheetSpec['rows']) : []),
  ];
  return [
    { name: 'Summary', rows: summary, widths: [30, 40] },
    {
      name: 'Vehicles', header: true, widths: [14, 28, 14, 26, 28, 24, 12, ...(m ? [18] : [])],
      rows: [
        ['Plate', 'Vehicle', 'Mileage (km)', 'Last service', 'Next service due', 'Service position', 'Jobs in period', ...(m ? ['Paid in period (NGN)'] : [])],
        ...r.vehicles.map((v) => [v.plate, v.name, v.mileage, v.lastService, v.nextDue, v.due, v.jobs, ...(m ? [v.spent] : [])]),
      ],
    },
    {
      name: 'Jobs', header: true, widths: [14, 18, 14, 46, 14, 24, ...(m ? [16, 18] : [])],
      rows: [
        ['Date', 'Job', 'Plate', 'Work', 'Mileage (km)', 'Status', ...(m ? ['Billed (NGN)', 'Paid in period (NGN)'] : [])],
        ...r.jobs.map((j) => [dayText(j.date), j.number, j.plate, j.summary, j.mileage, j.status, ...(m ? [j.billed, j.paid] : [])]),
      ],
    },
  ];
}

/** A file name for the report: "Fleet-report-Acme-Logistics-2026-11-01-to-2026-11-30.pdf". */
export function fleetReportFileName(fleetName: string, period: Period, ext: 'pdf' | 'xlsx'): string {
  const safe = fleetName.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'Fleet';
  return `Fleet-report-${safe}-${period.fromDay}-to-${period.toDay}.${ext}`;
}

// ── The service reminder to the fleet contact ─────────────────────────

/** One line per vehicle: "LND-123-AB (2019 Toyota Hilux): overdue by 12 days. Was due 3 Nov 2026 or 95,000 km." */
export function reminderLines(rows: FleetVehicleRow[]): string[] {
  return vehiclesToRemind(rows).map((r) => `${r.plate} (${r.name}): ${dueText(r).replace(/^./, (c) => c.toLowerCase())}. ${r.due === 'OVERDUE' ? 'Was due' : 'Due'} ${nextDueText(r)}.`);
}

/** The reminder as a WhatsApp message (the email says the same). */
export function fleetReminderMessage(o: { contactName: string; contactTitle?: string | null; organisation?: boolean; fleetName: string; lines: string[]; workshop: { name: string; phone: string | null } }): string {
  const n = o.lines.length;
  return [
    salutation({ fullName: o.contactName, title: o.contactTitle, organisation: o.organisation }),
    `${n === 1 ? 'One vehicle' : `${n} vehicles`} of ${o.fleetName} ${n === 1 ? 'is' : 'are'} due for service:`,
    ...o.lines.map((l) => `• ${l}`),
    `Reply to this message${o.workshop.phone ? ` or call ${o.workshop.phone}` : ''} to book ${n === 1 ? 'it' : 'them'} in.`,
    o.workshop.name,
  ].join('\n');
}
