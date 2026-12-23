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
import { test, expect, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { closeSync, openSync, readSync, statSync, writeFileSync } from 'node:fs';
import { DEMO_E2E_PASSWORD, SOLO_DESK, SOLO_OWNER, ORGANISATION_SLUG } from '../../apps/portal/e2e/people';
import { as, signIn, waitOutcome } from '../../apps/portal/e2e/helpers';
import { db } from '../../apps/portal/e2e/db';
import { fillCustomer } from '../../apps/portal/e2e/customer-form';
import { passQc, recordPayment } from '../../apps/portal/e2e/workflows';

test.describe.configure({ mode: 'serial' });

const RUNS = Number(process.env.PERF_RUNS ?? 5);
const WEB = process.env.E2E_WEBSITE_URL ?? 'http://localhost:3002';
const DEMO = 'demo.dphoenix.example';
type Row = { kind: 'page' | 'action'; who: string; what: string; url: string; ms: number; queries: number; slowestMs: number; slowest: string; status?: number };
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
  await new Promise((r) => setTimeout(r, 120)); // the last lines of the answer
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

/** The id a server action is known by in the built client code (createServerReference(id, …, "name")). */
async function actionId(page: Page, name: string): Promise<string | null> {
  const ids = await page.evaluate(async (wanted) => {
    const srcs = [...document.querySelectorAll('script[src]')].map((s) => (s as HTMLScriptElement).src);
    for (const src of srcs) {
      const text = await (await fetch(src)).text();
      const m = new RegExp(`createServerReference\\)\\("([0-9a-f]{40,42})",[^)]*?"${wanted}"\\)`).exec(text);
      if (m) return m[1];
    }
    return null;
  }, name);
  return ids;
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
  await md.page.goto('/dashboard');
  const bell = await actionId(md.page, 'getNotificationSummary');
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
async function timeAction(who: string, what: string, page: Page, tap: () => Promise<void>, done: () => Promise<void>) {
  const m = mark();
  const t0 = performance.now();
  await tap();
  await done();
  const ms = performance.now() - t0;
  const q = await queriesSince(m);
  rows.push({ kind: 'action', who, what, url: new URL(page.url()).pathname, ms: Math.round(ms), queries: q.count, slowestMs: q.slowestMs, slowest: q.slowest });
}

test('actions: a walk-in checked in, its Job Order saved, the estimate saved and sent, a payment, the release', async ({ page }) => {
  // The page's own background requests (the live pulse, the bell) are held back while measuring, so the
  // queries counted are the action's own.
  await page.route(/\/api\/live\//, (r) => r.abort());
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
    await timeAction('Front Desk', 'Walk-in: check in and open the Job Card', page, () => form.getByRole('button', { name: 'Check in and open the Job Card' }).click(), () => page.waitForURL(/\/workshop\/job-cards\/[^/?]+\?status=job_card_created/, { timeout: 60_000 }));
    const id = /\/workshop\/job-cards\/([^/?#]+)/.exec(page.url())![1]!;

    // The Job Order (check-in).
    await page.goto(`/workshop/job-cards/${id}/check-in`);
    const jobOrder = page.getByTestId('check-in-form').filter({ visible: true });
    await expect(jobOrder).toHaveCount(1);
    for (const s of ['A', 'B', 'C', 'D']) await page.getByTestId(`inventory-${s}`).filter({ visible: true }).getByRole('button', { name: 'Mark all present' }).click();
    await jobOrder.getByLabel('Odometer (km)').fill('84210');
    for (const box of await page.locator('[data-testid="check-in-ticks"] input[type="checkbox"]').all()) await box.check().catch(() => undefined);
    await timeAction('Front Desk', 'Save the check-in (Job Order)', page, () => jobOrder.getByRole('button', { name: 'Save the Job Order' }).click(), () => expect(jobOrder.getByText('Job Order saved.')).toBeVisible({ timeout: 60_000 }));

    // The estimate: saved, approved, sent.
    await page.goto(`/workshop/job-cards/${id}`);
    const answer = page.getByTestId('technician-answer').filter({ visible: true });
    if (await answer.count()) await answer.getByRole('button', { name: /^Accept for/ }).click().catch(() => undefined);
    const editor = page.getByTestId('estimate-editor').filter({ visible: true });
    await expect(editor).toBeVisible({ timeout: 60_000 });
    await editor.getByLabel('Line 1 description').fill('Front brake pads (set)');
    await editor.getByLabel('Line 1 quantity').fill('1');
    await editor.getByLabel('Line 1 unit price').fill('45000');
    await timeAction('Front Desk', 'Save the estimate', page, () => editor.getByRole('button', { name: 'Save estimate' }).click(), () => expect(editor.getByRole('button', { name: 'Saved', exact: true })).toBeVisible({ timeout: 60_000 }));
    const approve = page.getByRole('button', { name: 'Approve estimate', exact: true }).filter({ visible: true });
    await timeAction('Front Desk', 'Approve the estimate', page, () => approve.click(), () => waitOutcome(page, /status=estimate-approved-alone/));
    await timeAction('Front Desk', 'Send the estimate', page, () => page.getByRole('button', { name: 'Send estimate', exact: true }).filter({ visible: true }).click(), () => expect(page.getByTestId('estimate-sent').filter({ visible: true })).toBeVisible({ timeout: 60_000 }));

    // The job moves on (not measured): the customer's yes by phone, work done, QC by the MD, ready.
    await page.goto(`/workshop/job-cards/${id}?editStatus=true`);
    const move = page.locator('form').filter({ has: page.getByLabel('New status') }).filter({ visible: true });
    await move.getByLabel('New status').selectOption('IN_PROGRESS');
    await move.getByLabel('Reason, if this skips a step').fill('Customer said yes on the phone');
    await move.getByRole('button', { name: 'Update status' }).click();
    await expect(page.getByText('In Progress').first()).toBeVisible({ timeout: 60_000 });
    await page.goto(`/workshop/job-cards/${id}`);
    await page.getByTestId('flow-send-to-qc').filter({ visible: true }).getByRole('button', { name: 'Work done: send to QC' }).click();
    await waitOutcome(page, /status=flow-qc-sent/);
    await as(page, SOLO_OWNER);
    await passQc(page, id);
    await as(page, SOLO_DESK);
    await page.goto(`/workshop/job-cards/${id}`);
    await page.getByTestId('flow-ready').filter({ visible: true }).getByRole('button', { name: 'QC passed: ready for collection' }).click();
    await waitOutcome(page, /status=flow-ready/);

    // The payment (measured inside the helper's own wait: from the tap until the new row is listed).
    const m = mark();
    const t0 = performance.now();
    await recordPayment(page, 'FULL', 'BANK_TRANSFER');
    const q = await queriesSince(m);
    rows.push({ kind: 'action', who: 'Front Desk', what: 'Record a payment (full, bank transfer)', url: `/workshop/job-cards/${id}`, ms: Math.round(performance.now() - t0), queries: q.count, slowestMs: q.slowestMs, slowest: q.slowest });

    // The release, by the MD.
    await as(page, SOLO_OWNER);
    await page.goto(`/workshop/job-cards/${id}/release`);
    const release = page.getByTestId('release-form').filter({ visible: true });
    await release.getByLabel('Name of the person collecting the vehicle').fill('Perf Driver');
    await timeAction('MD', 'Release the vehicle', page, () => release.getByRole('button', { name: 'Release the vehicle' }).click(), () => waitOutcome(page, /status=released/));
  } finally {
    await db().user.updateMany({ where: { email: { in: people } }, data: { isActive: false } });
  }
});

test.afterAll(async () => {
  if (process.env.PERF_OUT) writeFileSync(process.env.PERF_OUT, JSON.stringify({ at: new Date().toISOString(), label: process.env.PERF_LABEL ?? '', rows }, null, 2));
  const table = ['| Who | Page or action | ms | queries | slowest query ms |', '|---|---|---:|---:|---:|', ...rows.map((r) => `| ${r.who} | ${r.what}${r.status && r.status >= 300 ? ` (HTTP ${r.status})` : ''} | ${r.ms} | ${r.queries} | ${r.slowestMs} |`)];
  console.log(`\n${table.join('\n')}\n`);
});
