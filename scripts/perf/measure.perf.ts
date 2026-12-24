/**
 * The speed measurements behind the Phase 4 numbers (scripts/perf/README.md).
 *
 *  • Pages: each page is loaded once to warm it, then 5 times; the median server time (the full answer, read on
 *    the same machine), the database queries of the request and the slowest of them.
 *  • Actions: the daily jobs done in the browser as the Front Desk and the MD (a walk-in, the check-in, the estimate
 *    saved and sent, a payment, the release); the time from the tap to the next screen and every query in between.
 *
 * The portal (and the Client Portal) must run with PRISMA_QUERY_STATS=1 and their output written to the files named
 * by PERF_PORTAL_LOG (and PERF_WEB_LOG): each query is one "[prisma-query] <ms> <sql>" line there.
 * Results: PERF_OUT (JSON), and a table printed at the end.
 */
import { test, expect, type APIRequestContext, type Browser, type Locator, type Page } from '@playwright/test';
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEMO_E2E_PASSWORD, SOLO_DESK, SOLO_OWNER, ORGANISATION_SLUG } from '../../apps/portal/e2e/people';
import { as, open, signIn, waitOutcome } from '../../apps/portal/e2e/helpers';
import { db } from '../../apps/portal/e2e/db';
import { fillCustomer } from '../../apps/portal/e2e/customer-form';
import { expectStatus, passQc, statusPanel } from '../../apps/portal/e2e/workflows';

test.describe.configure({ mode: 'serial' });

const RUNS = Number(process.env.PERF_RUNS ?? 5);
const WEB = process.env.E2E_WEBSITE_URL ?? 'http://localhost:3002';
const DEMO = 'demo.dphoenix.example';
type Row = { kind: 'page' | 'action'; who: string; what: string; url: string; ms: number; queries: number; slowestMs: number; slowest: string; status?: number; runs?: number[]; polledMs?: number };
const rows: Row[] = [];

/* ---------- the query log ---------- */
function size(file: string | undefined): number {
  if (!file) return 0;
  try { return statSync(file).size; } catch { return 0; }
}
function linesSince(file: string | undefined, from: number): string[] {
  if (!file) return [];
  const end = size(file);
  if (end <= from) return [];
  const buf = Buffer.alloc(end - from);
  const fd = openSync(file, 'r');
  try { readSync(fd, buf, 0, buf.length, from); } finally { closeSync(fd); }
  return buf.toString('utf8').split('\n');
}
type Mark = { portal: number; web: number };
const mark = (): Mark => ({ portal: size(process.env.PERF_PORTAL_LOG), web: size(process.env.PERF_WEB_LOG) });
async function queriesSince(m: Mark): Promise<{ count: number; slowestMs: number; slowest: string }> {
  // Work the request finishes after its answer (emails, the audit journal) still belongs to it: wait until the
  // logs have been quiet for 400 ms (at most 8 s).
  const until = Date.now() + 8000;
  let last = -1;
  for (;;) {
    await new Promise((r) => setTimeout(r, 400));
    const now = size(process.env.PERF_PORTAL_LOG) + size(process.env.PERF_WEB_LOG);
    if (now === last || Date.now() > until) break;
    last = now;
  }
  const lines = [...linesSince(process.env.PERF_PORTAL_LOG, m.portal), ...linesSince(process.env.PERF_WEB_LOG, m.web)];
  let count = 0, slowestMs = 0, slowest = '';
  for (const l of lines) {
    const q = /\[prisma-query\] (\d+) (.*)$/.exec(l);
    if (!q) continue;
    count += 1;
    const ms = Number(q[1]);
    if (ms >= slowestMs) { slowestMs = ms; slowest = q[2]!.slice(0, 160); }
  }
  return { count, slowestMs, slowest };
}
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]!; };

/* ---------- pages ---------- */
async function measureGet(request: APIRequestContext, who: string, what: string, url: string, opts: { post?: { action: string; body: string } } = {}) {
  const once = async () => {
    const m = mark();
    const t0 = performance.now();
    const res = opts.post
      ? await request.post(url, { headers: { 'next-action': opts.post.action, 'content-type': 'text/plain;charset=UTF-8', accept: 'text/x-component' }, data: opts.post.body, maxRedirects: 0 })
      : await request.get(url, { maxRedirects: 0 });
    await res.body();
    const ms = performance.now() - t0;
    return { ms, status: res.status(), q: await queriesSince(m) };
  };
  await once(); // warm
  const runs = [];
  for (let i = 0; i < RUNS; i++) runs.push(await once());
  const mid = runs.slice().sort((a, b) => a.ms - b.ms)[Math.floor(runs.length / 2)]!;
  rows.push({ kind: 'page', who, what, url, ms: Math.round(median(runs.map((r) => r.ms))), queries: mid.q.count, slowestMs: Math.max(...runs.map((r) => r.q.slowestMs)), slowest: mid.q.slowest, status: mid.status });
}

async function demoSession(browser: Browser, email: string): Promise<{ page: Page; request: APIRequestContext }> {
  const context = await browser.newContext({ baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3001' });
  const page = await context.newPage();
  await signIn(page, email, DEMO_E2E_PASSWORD);
  await page.goto('about:blank');
  return { page, request: context.request };
}

/** The id a server action is known by in the built client code (createServerReference(id, …, "name")), read from the build. */
function actionId(name: string): string | null {
  const dir = join(__dirname, '..', '..', 'apps', 'portal', '.next', 'static', 'chunks');
  const re = new RegExp(`createServerReference\\)\\("([0-9a-f]{40,42})",[^)]*?"${name}"\\)`);
  const walk = (d: string): string | null => {
    for (const f of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, f.name);
      if (f.isDirectory()) { const hit = walk(p); if (hit) return hit; }
      else if (f.name.endsWith('.js')) { const m = re.exec(readFileSync(p, 'utf8')); if (m) return m[1]!; }
    }
    return null;
  };
  try { return walk(dir); } catch { return null; }
}

test('pages: the demo organisation as the MD, the Front Desk and a technician', async ({ browser }) => {
  const org = await db().organisation.findUniqueOrThrow({ where: { slug: 'dphoenix-demo' }, select: { id: true } });
  const inOrg = { branch: { businessUnit: { organisationId: org.id } } };
  const open = await db().jobCard.findFirstOrThrow({ where: { ...inOrg, status: 'IN_PROGRESS' }, select: { id: true }, orderBy: { createdAt: 'desc' } });
  const draft = (await db().jobCard.findFirst({ where: { ...inOrg, estimate: { status: 'DRAFT' } }, select: { id: true }, orderBy: { createdAt: 'desc' } })) ?? open;
  const invoiced = await db().jobCard.findFirstOrThrow({ where: { ...inOrg, invoice: { isNot: null }, payments: { some: {} } }, select: { id: true, invoice: { select: { id: true } } }, orderBy: { createdAt: 'desc' } });
  const customer = await db().customer.findFirstOrThrow({ where: { organisationId: org.id, isPrivate: false, jobCards: { some: {} } }, select: { id: true, fullName: true }, orderBy: { createdAt: 'asc' } });

  const md = await demoSession(browser, `md@${DEMO}`);
  const pages: [string, string][] = [
    ['Dashboard', '/dashboard'],
    ['Workshop hub', '/workshop'],
    ['Job Cards (list)', '/workshop/job-cards'],
    ['Job Card page', `/workshop/job-cards/${open.id}`],
    ['Estimate editor (Job Card with a draft estimate)', `/workshop/job-cards/${draft.id}`],
    ['Check-in (Job Order)', `/workshop/job-cards/${open.id}/check-in`],
    ['Walk-in', '/workshop/walk-in'],
    ['Job Card with invoice and payments', `/workshop/job-cards/${invoiced.id}`],
    ['Invoice page', `/print/invoices/${invoiced.invoice!.id}`],
    ['Customers (list)', '/crm'],
    ['Customer page', `/crm/customers/${customer.id}`],
    ['Vehicles', '/workshop/vehicles'],
    ['Service Tracker', '/workshop/service-tracker'],
    ['Custody', '/workshop/custody'],
    ['Users', '/users'],
    ['Search', `/api/search?q=${encodeURIComponent(customer.fullName.split(' ')[0]!)}`],
  ];
  for (const [what, url] of pages) await measureGet(md.request, 'MD', what, url);
  // The bell: the notification summary every page asks for (a server action).
  const bell = actionId('getNotificationSummary');
  if (bell) await measureGet(md.request, 'MD', 'Notifications bell', '/dashboard', { post: { action: bell, body: '[]' } });

  const desk = await demoSession(browser, `frontdesk@${DEMO}`);
  for (const [what, url] of [['Dashboard', '/dashboard'], ['Job Cards (list)', '/workshop/job-cards'], ['Staff records', '/workshop/staff'], ['Walk-in', '/workshop/walk-in'], ['Customers (list)', '/crm']] as const) await measureGet(desk.request, 'Front Desk', what, url);

  const tech = await demoSession(browser, `tech.1@${DEMO}`);
  for (const [what, url] of [['Dashboard', '/dashboard'], ['My jobs', '/workshop/job-cards']] as const) await measureGet(tech.request, 'Technician', what, url);
});

test('pages: the Client Portal, as the demo customer', async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const up = await page.request.get(`${WEB}/customer-portal`).then((r) => r.status() < 500).catch(() => false);
  test.skip(!up, 'the Client Portal is not running');
  await page.goto(`${WEB}/customer-portal`);
  const form = page.getByTestId('customer-sign-in-form').filter({ visible: true });
  await expect(form).toHaveCount(1);
  await form.getByLabel('Email').fill(`customer.individual@${DEMO}`);
  await form.getByLabel('Password', { exact: true }).fill(DEMO_E2E_PASSWORD);
  await form.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/customer-portal\/dashboard/, { timeout: 30_000 }).catch(() => page.goto(`${WEB}/customer-portal/dashboard`));
  const me = await db().customer.findFirstOrThrow({ where: { email: `customer.individual@${DEMO}` }, select: { id: true } });
  const job = await db().jobCard.findFirst({ where: { customerId: me.id, invoice: { isNot: null } }, select: { id: true }, orderBy: { createdAt: 'desc' } });
  await measureGet(context.request, 'Customer', 'Client Portal home', `${WEB}/customer-portal/dashboard`);
  if (job) await measureGet(context.request, 'Customer', 'Client Portal invoice', `${WEB}/customer-portal/dashboard/services/jc/${job.id}/invoice`);
});

/* ---------- actions ---------- */
/** Times one tap: from the click to `done`, with every query in between. */
/** Times one tap: from the moment the button can be pressed (the page has loaded) until the answer shows. */
async function timeAction(who: string, what: string, page: Page, button: Locator, done: () => Promise<void>) {
  await expect(button).toBeEnabled({ timeout: 60_000 });
  await queriesSince(mark()); // what the page load left running has finished
  const m = mark();
  const t0 = performance.now();
  // PERF_NET=1: every request the tap makes, with when it started and how long it took.
  const seen: string[] = [];
  const onDone = (r: import('@playwright/test').Request) => {
    const t = r.timing();
    seen.push(`${Math.round(t.startTime - performance.timeOrigin - t0)}ms +${Math.round(t.responseEnd)}ms ${r.method()} ${r.url().replace(/^https?:\/\/[^/]+/, '').slice(0, 90)}`);
  };
  // Every request that STARTS in the window too (a server action names itself in its Next-Action header).
  const onStart = (r: import('@playwright/test').Request) => { if (!/\/_next\/static|favicon/.test(r.url())) seen.push(`start ${Math.round(performance.now() - t0)}ms ${r.method()} ${r.url().replace(/^https?:\/\/[^/]+/, '').slice(0, 70)}${r.headers()['next-action'] ? ` action=${r.headers()['next-action']!.slice(0, 12)}` : ''}${r.headers()['next-router-state-tree'] ? ' (router)' : ''}`); };
  if (process.env.PERF_NET) { page.on('requestfinished', onDone); page.on('request', onStart); }
  // In the page: when the page last changed and when the address changed. The time is the moment the answer
  // showed on screen, not when the test runner's next check noticed it (those checks are 100 ms to 1 s apart).
  await page.evaluate(() => {
    const w = window as unknown as { __perf: { t0: number; urls: string[]; last: number; busy: string[] } };
    w.__perf = { t0: performance.now(), urls: [], last: 0, busy: [] };
    // Long tasks (the page busy for 50 ms or more): a slow answer from heavy work in the browser shows here.
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__perf.busy.push(`${Math.round(e.startTime - w.__perf.t0)}ms+${Math.round(e.duration)}`); }).observe({ type: 'longtask' }); } catch { /* not offered */ }
    for (const k of ['pushState', 'replaceState'] as const) {
      const orig = history[k].bind(history);
      history[k] = (...a: Parameters<typeof history.pushState>) => { w.__perf.urls.push(`${Math.round(performance.now() - w.__perf.t0)}ms ${k} ${String(a[2] ?? '').slice(-60)}`); return orig(...a); };
    }
    new MutationObserver(() => { w.__perf.last = Math.round(performance.now() - w.__perf.t0); }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  await button.click();
  await done();
  const polled = performance.now() - t0;
  // A full page load (the walk-in opens a new page) loses the marker: the runner's own time is kept then.
  const inPage = await page.evaluate(() => (window as unknown as { __perf?: { urls: string[]; last: number; busy: string[] } }).__perf ?? null).catch(() => null);
  const ms = inPage && inPage.last > 0 ? Math.min(polled, inPage.last) : polled;
  if (process.env.PERF_NET) {
    page.off('requestfinished', onDone); page.off('request', onStart);
    console.log(`\n${what} (${Math.round(ms)} ms; the runner saw it at ${Math.round(polled)} ms):\n  ${seen.join('\n  ')}\n  in page: last change ${inPage?.last ?? '?'}ms; ${inPage?.urls.join(', ') ?? ''}; busy: ${inPage?.busy.join(' ') ?? ''}`);
  }
  const q = await queriesSince(m);
  if (process.env.PERF_TRACE_ACTIONS) printQueries(what, m);
  rows.push({ kind: 'action', who, what, url: new URL(page.url()).pathname, ms: Math.round(ms), polledMs: Math.round(polled), queries: q.count, slowestMs: q.slowestMs, slowest: q.slowest });
}

test('actions: a walk-in checked in, its Job Order saved, the estimate saved and sent, a payment, the release', async ({ page }) => {
  // Three rounds (PERF_ACTION_RUNS), each with a new walk-in; the table shows the median of each step.
  for (let i = 0; i < Number(process.env.PERF_ACTION_RUNS ?? 3); i++) await actionRound(page);
});

async function actionRound(page: Page) {
  // The page's own background requests (the live pulse, the bell) are held back while measuring, so the
  // queries counted are the action's own.
  await page.route(/\/api\/live\//, (r) => r.abort());
  // PERF_NO_NUDGE=1: the page's commit nudge (components/CommitNudge.tsx) switched off, to measure what it changes.
  if (process.env.PERF_NO_NUDGE) await page.addInitScript(() => { (window as { __ejoNoCommitNudge?: boolean }).__ejoNoCommitNudge = true; });
  const people = [SOLO_DESK.email, SOLO_OWNER.email];
  await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: true } });
  await db().organisation.update({ where: { slug: ORGANISATION_SLUG }, data: { estimateNeedsMdApproval: false, frontDeskSeesMoney: true } });
  try {
    await as(page, SOLO_DESK);
    const tag = Date.now().toString(36).toUpperCase().slice(-5);
    await page.goto('/workshop/walk-in');
    const form = page.getByTestId('walk-in-form').filter({ visible: true });
    await expect(form).toHaveCount(1);
    await page.waitForTimeout(1000);
    await fillCustomer(form, { name: `Perf Walkin ${tag}`, phone: `0806${String(Date.now()).slice(-7)}` });
    await form.locator('input[name="make"]').fill('Toyota');
    await form.locator('input[name="model"]').fill('Corolla');
    const plate = form.getByRole('group', { name: /Plate number/ }).locator('input[type="text"]').first();
    await plate.click();
    await page.keyboard.type(`PRF${tag.slice(0, 3)}XX`.slice(0, 8));
    await form.locator('input[name="complaints"]').first().fill('Brakes squeal');
    await timeAction('Front Desk', 'Walk-in: check in and open the Job Card', page, form.getByRole('button', { name: 'Check in and open the Job Card' }), () => page.waitForURL(/\/workshop\/job-cards\/[^/?]+\?status=job_card_created/, { timeout: 60_000 }));
    const id = /\/workshop\/job-cards\/([^/?#]+)/.exec(page.url())![1]!;

    // The Job Order (check-in).
    await page.goto(`/workshop/job-cards/${id}/check-in`);
    const jobOrder = page.getByTestId('check-in-form').filter({ visible: true });
    await expect(jobOrder).toHaveCount(1);
    // Everything present: one tap where the page offers it, else each section (an older build); again until the page has taken it.
    await expect(async () => {
      const all = page.getByTestId('inventory-all-present').filter({ visible: true });
      if (await all.count()) await all.click();
      else for (const s of ['A', 'B', 'C', 'D']) await page.getByTestId(`inventory-${s}`).filter({ visible: true }).getByRole('button', { name: 'Mark all present' }).click();
      await expect(page.getByTestId('inventory-left').filter({ visible: true })).toHaveText('All answered.', { timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await jobOrder.getByLabel('Odometer (km)').fill('84210');
    for (const box of await page.locator('[data-testid="check-in-ticks"] input[type="checkbox"]').all()) await box.check().catch(() => undefined);
    await timeAction('Front Desk', 'Save the check-in (Job Order)', page, jobOrder.getByRole('button', { name: 'Save the Job Order' }), () => expect(jobOrder.getByText('Job Order saved.')).toBeVisible({ timeout: 60_000 }));

    // The estimate: saved, approved, sent.
    await page.goto(`/workshop/job-cards/${id}`);
    const answer = page.getByTestId('technician-answer').filter({ visible: true });
    if (await answer.count()) await answer.getByRole('button', { name: /^Accept for/ }).click().catch(() => undefined);
    const editor = page.getByTestId('estimate-editor').filter({ visible: true });
    await expect(editor).toBeVisible({ timeout: 60_000 });
    await editor.getByLabel('Line 1 description').fill('Front brake pads (set)');
    await editor.getByLabel('Line 1 quantity').fill('1');
    await editor.getByLabel('Line 1 unit price').fill('45000');
    await timeAction('Front Desk', 'Save the estimate', page, editor.getByRole('button', { name: 'Save estimate' }), () => expect(editor.getByRole('button', { name: 'Saved', exact: true })).toBeVisible({ timeout: 60_000 }));
    if (process.env.PERF_APPROVE_AND_SEND) {
      // One tap for both (Phase 4): "Approve and send to the customer".
      await timeAction('Front Desk', 'Approve and send (one tap)', page, page.getByTestId('approve-and-send').filter({ visible: true }), () => waitOutcome(page, /status=estimate-approved-sent/));
    } else {
      const approve = page.getByRole('button', { name: 'Approve estimate', exact: true }).filter({ visible: true });
      await timeAction('Front Desk', 'Approve the estimate', page, approve, () => waitOutcome(page, /status=estimate-approved-alone/));
      await timeAction('Front Desk', 'Send the estimate', page, page.getByRole('button', { name: 'Send estimate', exact: true }).filter({ visible: true }), () => expect(page.getByTestId('estimate-sent').filter({ visible: true })).toBeVisible({ timeout: 60_000 }));
    }

    // The job moves on (not measured): the customer's yes by phone, work done, QC by the MD, ready.
    await open(page, `/workshop/job-cards/${id}`);
    await page.getByRole('link', { name: 'Move to another step, or skip one' }).filter({ visible: true }).click();
    await page.waitForURL(/editStatus=true/);
    const move = statusPanel(page).locator('form').filter({ has: page.getByLabel('New status') });
    await move.getByLabel('New status').selectOption('IN_PROGRESS');
    await move.getByLabel('Reason, if this skips a step').fill('Customer said yes on the phone');
    await move.getByRole('button', { name: 'Update status' }).click();
    await expectStatus(page, 'In Progress');
    await open(page, `/workshop/job-cards/${id}`);
    await page.getByTestId('flow-send-to-qc').filter({ visible: true }).getByRole('button', { name: 'Work done: send to QC' }).click();
    await waitOutcome(page, /status=flow-qc-sent/);
    await as(page, SOLO_OWNER);
    await passQc(page, id);
    await as(page, SOLO_DESK);
    await open(page, `/workshop/job-cards/${id}`);
    await page.getByTestId('flow-ready').filter({ visible: true }).getByRole('button', { name: 'QC passed: ready for collection' }).click();
    await waitOutcome(page, /status=flow-ready/);

    // The payment: the form is filled first, then timed from the tap until the new row is listed.
    await open(page, `/workshop/job-cards/${id}`);
    const pay = page.locator('form').filter({ visible: true }).filter({ has: page.getByRole('button', { name: 'Record payment' }) });
    await pay.locator('select').first().selectOption('FULL');
    // Bank transfer is chosen already (the pills, or the old dropdown on an older build).
    if (await pay.locator('select[name="method"]').count()) await pay.locator('select[name="method"]').selectOption('BANK_TRANSFER');
    else await pay.locator('input[name="method"][value="BANK_TRANSFER"]').check();
    const paid = page.getByRole('heading', { name: 'Payments', exact: true }).filter({ visible: true }).locator('xpath=ancestor::div[contains(@class,"p-6") or contains(@class,"p-5")][1]').getByText(/— (Bank Transfer|Cash)$/);
    const before = await paid.count();
    await timeAction('Front Desk', 'Record a payment (full, bank transfer)', page, pay.getByRole('button', { name: 'Record payment' }), () => expect(paid).toHaveCount(before + 1, { timeout: 60_000 }));

    // The release, by the MD.
    await as(page, SOLO_OWNER);
    await page.goto(`/workshop/job-cards/${id}/release`);
    const release = page.getByTestId('release-form').filter({ visible: true });
    await release.getByLabel('Name of the person collecting the vehicle').fill('Perf Driver');
    await timeAction('MD', 'Release the vehicle', page, release.getByRole('button', { name: 'Release the vehicle' }), () => waitOutcome(page, /status=released/));
  } finally {
    await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: false } });
  }
}

/**
 * One page's queries, grouped: PERF_TRACE=<path> (and PERF_TRACE_AS=<demo email local part>, default md) prints
 * each distinct query with how many times it ran. Skipped unless PERF_TRACE is set.
 */
test('trace one page', async ({ browser }) => {
  const url = process.env.PERF_TRACE;
  test.skip(!url, 'PERF_TRACE is not set');
  const who = await demoSession(browser, `${process.env.PERF_TRACE_AS ?? 'md'}@${DEMO}`);
  await who.request.get(url!);
  await queriesSince(mark()); // whatever the sign-in left running has finished
  const m = mark();
  const res = await who.request.get(url!, { maxRedirects: 0 });
  await res.body();
  await queriesSince(m);
  printQueries(`${url}: HTTP ${res.status()}`, m);
});

/** Each distinct query since `m`, with how many times it ran, most repeated first. */
function printQueries(title: string, m: Mark) {
  const lines = [...linesSince(process.env.PERF_PORTAL_LOG, m.portal)].map((l) => /\[prisma-query\] (\d+) (.*)$/.exec(l)).filter(Boolean) as RegExpExecArray[];
  const groups = new Map<string, number>();
  for (const q of lines) {
    const key = q[2]!.replace(/\$\d+/g, '?').replace(/"public"\./g, '').slice(0, 220);
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  console.log(`\n${title}: ${lines.length} queries`);
  for (const [k, n] of [...groups.entries()].sort((a, b) => b[1] - a[1]).slice(0, Number(process.env.PERF_TRACE_TOP ?? 40))) console.log(`${String(n).padStart(4)}  ${k}`);
}

test.afterAll(async () => {
  if (!rows.length) return;
  // Repeated actions: one row each, the median of the rounds.
  const merged: Row[] = [];
  for (const r of rows) {
    if (merged.some((x) => x.who === r.who && x.what === r.what)) continue;
    const same = rows.filter((x) => x.who === r.who && x.what === r.what);
    const mid = <T,>(xs: T[], by: (x: T) => number) => [...xs].sort((a, b) => by(a) - by(b))[Math.floor(xs.length / 2)]!;
    merged.push(same.length === 1 ? r : { ...mid(same, (x) => x.ms), queries: mid(same, (x) => x.queries).queries, runs: same.map((x) => x.ms), polledMs: mid(same, (x) => x.polledMs ?? x.ms).polledMs } as Row);
  }
  rows.splice(0, rows.length, ...merged);
  if (process.env.PERF_OUT) writeFileSync(process.env.PERF_OUT, JSON.stringify({ at: new Date().toISOString(), label: process.env.PERF_LABEL ?? '', rows }, null, 2));
  const table = ['| Who | Page or action | ms | queries | slowest query ms |', '|---|---|---:|---:|---:|', ...rows.map((r) => `| ${r.who} | ${r.what}${r.status && r.status >= 300 ? ` (HTTP ${r.status})` : ''} | ${r.ms} | ${r.queries} | ${r.slowestMs} |`)];
  console.log(`\n${table.join('\n')}\n`);
});
