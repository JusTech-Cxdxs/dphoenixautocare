/**
 * Phase 5, Part 2 (the owner's decision of 27 December): the direct invoice. The MD or the Front Desk chooses a
 * customer and a vehicle, adds the items and issues the invoice, without the job card steps; the same invoice
 * numbers, payments and history. A Job Card flagged directInvoice, CLOSED with its invoice from the start.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..', '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const body = (src: string, fn: string) => {
  const i = src.search(new RegExp(`(export )?async function ${fn}\\(`));
  assert.ok(i >= 0, `${fn} not found`);
  const end = src.indexOf('\n}\n', i);
  return src.slice(i, end + 2);
};

test('the permission: the MD always, the Front Desk by default, a role the MD switches on; never a technician; the switch is the MD’s alone', async () => {
  const c = await import('../lib/authz/catalogue');
  assert.ok(c.ROLE_GRANTS.owner?.[c.DIRECT_INVOICE], 'the MD holds it by role');
  for (const [slug, grants] of Object.entries(c.ROLE_GRANTS)) if (slug !== 'owner') assert.equal(grants?.[c.DIRECT_INVOICE], undefined, `${slug} holds it only by the organisation's list`);
  assert.equal(c.issuesDirectInvoices(['front-desk-admin'], undefined), true, 'the Front Desk by default');
  assert.equal(c.issuesDirectInvoices(['front-desk-admin'], []), false, 'the MD switched the Front Desk off');
  assert.equal(c.issuesDirectInvoices(['receptionist'], ['front-desk-admin', 'receptionist']), true, 'switched on for the receptionist');
  for (const t of ['technician', 'qc-inspector', 'pdi-inspector', 'store-manager']) assert.equal(c.issuesDirectInvoices([t], [t]), false, `${t} never holds it, even if listed`);
  // Nor a technician who also holds a role that does (the server's rule and the page table's).
  assert.equal(c.issuesDirectInvoices(['technician', 'front-desk-admin'], undefined), false, 'a technician with the Front Desk role: never');
  const { opensForRoles } = await import('../lib/authz/page-table');
  assert.equal(opensForRoles(['technician', 'front-desk-admin'], '/workshop/invoices/new'), false);
  assert.equal(opensForRoles(['front-desk-admin'], '/workshop/invoices/new'), true);
  // The Front Desk holds admin.roles.manage, so switching for a role is its own permission: the MD's alone.
  assert.ok(c.isOwnerOnlyKey('admin.approval_switches.set'));
  assert.equal(c.ROLE_GRANTS['front-desk-admin']?.['admin.approval_switches.set'], undefined);
  const roles = read('apps/portal/lib/actions/roles.ts');
  assert.match(roles, /export async function setDirectInvoice\(roleId: string, on: boolean\): Promise<void> \{ return setSwitch\('direct', roleId, on\); \}/);
  assert.match(roles, /if \(key === DIRECT_INVOICE\) throw new Error/, 'the role editor refuses it: the switch is on the Roles page');
  assert.match(read('apps/portal/lib/authz/server.ts'), /issuesDirectInvoices\([\s\S]{0,160}granted\[DIRECT_INVOICE\] = 'ALL'/);
  // Additive only.
  const schema = read('packages/database/prisma/schema.prisma');
  assert.match(schema, /directInvoiceRoles String\[\] @default\(\["front-desk-admin"\]\)/);
  assert.match(schema, /directInvoice Boolean @default\(false\)/);
});

test('the server: the permission at the branch, no assisted session, the vehicle is the customer’s and in this organisation, a price on every item', () => {
  const a = read('apps/portal/lib/actions/direct-invoice.ts');
  const issue = body(a, 'issueNow');
  assert.match(issue, /await refuseDuringAssist\('directInvoice\.issue'\);[\s\S]{0,200}await authorize\(DIRECT_INVOICE, \{ branchId \}/);
  assert.match(issue, /customer: await orgWhere\(\)/);
  assert.match(issue, /vehicle\.customerId !== input\.customerId\) throw/);
  assert.match(issue, /entry\.lines\.some\(\(l\) => l\.unitPrice === null\)\) throw/);
  assert.match(issue, /discountNeedsManager\([\s\S]{0,200}!givesFinalEstimateWord\(p, settings\.estimateNeedsMdApproval\)\) \{\s*throw/, 'a discount over the limit is the MD’s');
  for (const fn of ['directInvoiceSettings', 'directInvoiceVehicle']) assert.match(body(a, fn), /await authorize\(DIRECT_INVOICE,/, `${fn} checks the permission`);
});

test('two taps make one invoice: the page’s token, checked before and again under the customer’s lock', async () => {
  const { directInvoiceToken, DIRECT_SOURCE } = await import('../lib/direct-invoice-core');
  assert.equal(directInvoiceToken('short'), null);
  assert.equal(directInvoiceToken('a'.repeat(65)), null);
  assert.equal(directInvoiceToken('has spaces in it 1234'), null);
  assert.equal(directInvoiceToken('0b6e1f9c-4a4d-4bd5-9a43-2f1f6c1a9e10'), '0b6e1f9c-4a4d-4bd5-9a43-2f1f6c1a9e10');
  const issue = body(read('apps/portal/lib/actions/direct-invoice.ts'), 'issueNow');
  assert.equal(DIRECT_SOURCE, 'DIRECT_INVOICE');
  assert.match(issue, /const before = await prisma\.jobCard\.findFirst\(\{ where: \{ externalSource: DIRECT_SOURCE, externalId: token \}/);
  assert.match(issue, /await lockExisting\(tx, 'customer', \[vehicle\.customerId\][\s\S]{0,120}\);\s*const again = await tx\.jobCard\.findFirst\(\{ where: \{ externalSource: DIRECT_SOURCE, externalId: token \}/);
  assert.match(issue, /if \(made\.repeat\) return/, 'a repeat writes no history and sends nothing');
});

test('one transaction: the Job Card (CLOSED, directInvoice), its approved items and the invoice for exactly the total on the screen', () => {
  const issue = body(read('apps/portal/lib/actions/direct-invoice.ts'), 'issueNow');
  assert.match(issue, /if \(!shownMatches\(input\.shownTotalKobo, t\.total\)\) throw/);
  assert.match(issue, /status: 'CLOSED',\s*closedAt: now,\s*directInvoice: true,/);
  assert.match(issue, /status: 'MANAGER_APPROVED'/);
  assert.match(issue, /billTo: 'CUSTOMER' as const/);
  assert.match(issue, /retryOnNumberClash\('jobNumber', \(\) => retryOnNumberClash\('invoiceNumber', \(\) => prisma\.\$transaction\(async \(tx\) => \{/);
  assert.match(issue, /const issued = await issueInvoiceIn\(tx, job\.id, user\.id, \{ totalKobo: Number\(input\.shownTotalKobo\), changed: DIRECT_CHANGED \}\);/);
  assert.match(issue, /action: 'invoice\.direct_issued'/);
  assert.match(issue, /action: 'invoice\.issued'/);
  assert.match(issue, /await sendInvoiceEmail\(made\.invoiceId\);/);
  // The job number is the same sequence as every Job Card (shared, not a copy).
  assert.match(read('apps/portal/lib/actions/workshop.ts'), /import \{ generateJobNumber \} from '@\/lib\/job-number';/);
});

test('₦0 and over the credit limit: each confirmed once, never refused; over the limit is recorded', async () => {
  const issue = body(read('apps/portal/lib/actions/direct-invoice.ts'), 'issueNow');
  assert.match(issue, /toKobo\(t\.total\) === 0\) && !input\.confirmZero\) return \{ ok: false, error: [^\n]+, confirm: 'zero' \}/);
  assert.match(issue, /const credit = await creditStandingAdding\(vehicle\.customerId, t\.total\);/);
  assert.match(issue, /if \(overLimit && !input\.confirmOverLimit\) return \{ ok: false, error: overLimitWords\(credit\), confirm: 'over-limit' \}/);
  assert.match(issue, /action: 'credit\.direct_invoice_over_limit'/);
  const { overLimitWords } = await import('../lib/direct-invoice-core');
  const w = overLimitWords({ companyName: 'Fleet Co', owedIncludingThis: 1_250_000, limit: 1_000_000 });
  assert.match(w, /Fleet Co would owe ₦1,250,000\.00/);
  assert.match(w, /credit limit of ₦1,000,000\.00/);
  assert.match(w, /still issued/);
  assert.match(read('apps/portal/lib/credit.ts'), /export async function creditStandingAdding\(customerId: string, adding: number\)/);
});

test('the due date: a company on credit gets its terms; everyone else is due on the day of issue', () => {
  const inv = body(read('apps/portal/lib/invoices.ts'), 'issueInvoiceIn');
  assert.match(inv, /const dueDate = isOnCredit\(String\(jc\.customer\.customerType\), company\) \? invoiceDueDate\(issuedAt, company!\.paymentTermsDays!\) : jc\.directInvoice \? issuedAt : null;/);
});

test('no workshop steps: status, QC, release, the gate’s road test and a rework all refuse a direct invoice', async () => {
  const { DIRECT_NO_STEPS } = await import('../lib/direct-invoice-core');
  assert.match(DIRECT_NO_STEPS, /credit note/);
  assert.match(read('apps/portal/lib/actions/workshop.ts'), /if \(jobCard\.directInvoice\) throw new WorkshopActionError\(DIRECT_NO_STEPS\);/);
  assert.match(read('apps/portal/lib/actions/release.ts'), /if \(j\.directInvoice\) throw new ReleaseError\(DIRECT_NO_STEPS\);/);
  assert.match(read('apps/portal/lib/actions/quality-check.ts'), /if \(j\.directInvoice\) throw new QcError\(DIRECT_NO_STEPS\);/);
  assert.match(read('apps/portal/lib/actions/security.ts'), /active: JC_ACTIVE\.includes\(j\.status\) && !j\.directInvoice/);
  const { mayBeReworkOf } = await import('../lib/money-rules');
  assert.match(String(mayBeReworkOf({ vehicleId: 'v', status: 'CLOSED', directInvoice: true }, 'v')), /direct invoice/);
  assert.equal(mayBeReworkOf({ vehicleId: 'v', status: 'CLOSED', directInvoice: false }, 'v'), null);
});

test('never counted as a vehicle with us, a visit, turnaround or work: custody, lists, the to-do list, CRM, analytics, team, the tag', async () => {
  const custody = read('apps/portal/lib/custody.ts');
  assert.match(custody, /return \{ status: \{ not: 'CHECKED_OUT' \}, directInvoice: false \};/);
  assert.match(custody, /return \{ status: \{ notIn: \['CHECKED_OUT', 'CANCELLED'\] \}, directInvoice: false \};/);
  assert.match(read('apps/portal/lib/actions/workshop.ts'), /\.\.\.\(statuses \? \{ directInvoice: false \} : \{\}\),/, 'the dashboard figures’ lists');
  const todo = read('apps/portal/lib/actions/workflow-actions.ts');
  assert.match(todo, /status: 'CLOSED', directInvoice: false,/);
  assert.match(todo, /customerNotifiedAt: null, jobCard: \{ status: \{ notIn: \['CHECKED_OUT', 'CANCELLED'\] \}, directInvoice: false,/);
  const crm = read('apps/portal/lib/actions/crm.ts');
  assert.match(crm, /AND NOT j\."directInvoice"/);
  assert.match(crm, /receivedAt: j\.directInvoice \? null : j\.createdAt/, 'money, not a visit or a turnaround');
  assert.match(read('apps/portal/lib/master-analytics.ts'), /jobsOpened: jobs\.filter\(\(j\) => !j\.direct && /);
  assert.match(read('apps/portal/lib/actions/team.ts'), /jobCard: \{ \.\.\.inB, directInvoice: false \}/);
  assert.match(read('apps/portal/lib/actions/leadership.ts'), /createdAt: \{ gte: monthStart \}, directInvoice: false/);
  assert.match(read('apps/portal/lib/actions/headquarters.ts'), /createdAt: range, directInvoice: false/);
  const { noCustomerApproval } = await import('../lib/continue-without-approval-core');
  assert.equal(noCustomerApproval({ status: 'CLOSED', workStartedAt: null, reworkCharge: null, directInvoice: true, estimate: { customerApprovedAt: null, customerApprovedVia: null } }), false);
  assert.equal(noCustomerApproval({ status: 'CLOSED', workStartedAt: null, reworkCharge: null, estimate: { customerApprovedAt: null, customerApprovedVia: null } }), true, 'an ordinary job keeps its tag');
});

test('exports and the other lists: left out of the Job Card and estimate exports, marked in the invoices export and in every list that keeps it', async () => {
  const kinds = read('apps/portal/lib/exports/kinds.ts');
  // The Job Cards and Estimates exports: the workshop's jobs only.
  assert.equal((kinds.match(/AND: \[reach as Prisma\.JobCardWhereInput, NOT_DIRECT, jobSearch\(p\.q\?\.trim\(\)\)/g) ?? []).length, 2, 'Job Cards and Estimates');
  // The Invoices export keeps it (it is an invoice), with "Direct invoice" under Kind.
  assert.match(kinds, /\{ header: 'Kind', type: 'text', width: 14, get: \(r\) => \(r\.jobCard\?\.directInvoice \? DIRECT_LABEL : 'Job Card'\) \}/);
  assert.match(kinds, /jobCard: \{ select: \{ jobNumber: true, directInvoice: true,/);
  // Lists that keep it say what it is: the Job Card list, the vehicle's history and the fleet (by its invoice number).
  assert.match(read('apps/portal/app/(app)/workshop/job-cards/page.tsx'), /\{jc\.directInvoice \? <span[^>]*data-testid="direct-invoice-chip">Direct invoice<\/span> : null\}/);
  assert.match(read('apps/portal/lib/actions/vehicle-passport.ts'), /\? \{ id: j\.id, number: j\.invoice\?\.invoiceNumber \?\? j\.jobNumber, status: DIRECT_LABEL,/);
  const fleetServer = read('apps/portal/lib/fleet-server.ts');
  assert.match(fleetServer, /number: j\.directInvoice \? \(j\.invoice\?\.invoiceNumber \?\? j\.jobNumber\) : j\.jobNumber,[^\n]*direct: j\.directInvoice,/);
  assert.match(fleetServer, /summary: j\.directInvoice \? DIRECT_LABEL :/);
  // Never a decision to time, a job to learn from, or a job opened or closed in "my work".
  const decisions = read('apps/portal/lib/insights/decisions.ts');
  assert.match(decisions, /prisma\.jobCard\.findMany\(\{ where: \{ \.\.\.inOrg, directInvoice: false, approvedAt/);
  assert.match(decisions, /prisma\.estimate\.findMany\(\{ where: \{ jobCard: \{ \.\.\.inOrg, directInvoice: false \}, managerApprovedAt/);
  assert.match(read('apps/portal/lib/enyo/predict/dataset.ts'), /status: \{ not: 'CANCELLED' \}, directInvoice: false, estimate:/);
  assert.match(read('apps/portal/lib/enyo/predict/similar.ts'), /directInvoice: false,\s*estimate: \{ is: \{ status: 'MANAGER_APPROVED' \} \},/);
  const myWork = read('apps/portal/lib/actions/my-work.ts');
  assert.match(myWork, /prisma\.jobCard\.count\(\{ where: \{ \.\.\.work, directInvoice: false, createdById: user\.id/);
  assert.match(myWork, /prisma\.jobCard\.count\(\{ where: \{ \.\.\.work, directInvoice: false, closedAt: \{ gte: since \} \} \}\)/);

  // The fleet's figures: the direct invoice counts in spend and in what is owed, never as a job or a visit.
  const { fleetVehicleRows, fleetReport, outstandingOn } = await import('../lib/fleet');
  const at = new Date('2026-12-10T10:00:00Z');
  const base = { source: 'JOB_CARD' as const, vehicleId: 'v1', status: 'CLOSED', open: false, cancelled: false, service: false, mileage: null, refunds: [] };
  const workshop = { ...base, id: 'j1', number: 'JC-1', openedAt: new Date('2026-12-01T10:00:00Z'), finishedAt: new Date('2026-12-02T10:00:00Z'), summary: 'Brakes', billed: 50_000, payments: [{ at: new Date('2026-12-02T11:00:00Z'), amount: 50_000 }], invoice: { total: 50_000, credited: 0 } };
  const direct = { ...base, id: 'j2', number: 'INV-2026-000009', openedAt: at, finishedAt: at, summary: 'Direct invoice', billed: 8_000, payments: [{ at, amount: 3_000 }], invoice: { total: 8_000, credited: 0 }, direct: true };
  const vehicles = [{ id: 'v1', plateNumber: 'ABC-123', make: 'Toyota', model: 'Hilux', year: 2020, mileage: 50_000 }];
  const [row] = fleetVehicleRows(vehicles, [], [workshop, direct], []);
  assert.equal(row!.jobs, 1, 'one job in the workshop, not two');
  assert.equal(+row!.lastVisit!, +workshop.openedAt, 'the last visit is the workshop job');
  assert.equal(row!.totalSpent, 53_000, 'what was paid on both');
  assert.equal(outstandingOn([workshop, direct]), 5_000, 'the direct invoice still owes 5,000');
  const period = { from: new Date('2026-12-01T00:00:00+01:00'), to: new Date('2027-01-01T00:00:00+01:00'), label: 'December', fromDay: '2026-12-01', toDay: '2026-12-31' };
  const report = fleetReport({ fleetName: 'Fleet', rows: [row!], jobs: [workshop, direct], past: [], period, now: new Date('2026-12-28T10:00:00Z') });
  assert.equal(report.totals.jobs, 1);
  assert.equal(report.totals.billed, 58_000, 'billed counts the direct invoice');
  assert.equal(report.vehicles[0]!.jobs, 1);
  assert.deepEqual(report.jobs.map((j) => [j.number, j.summary]), [['JC-1', 'Brakes'], ['INV-2026-000009', 'Direct invoice']], 'listed, as a direct invoice');
});

test('the Client Portal: an invoice, not a visit (no steps, not with us, not counted as a visit), with how to pay', () => {
  const data = read('apps/website/lib/customer-portal/data.ts');
  assert.match(data, /directInvoice: true/);
  assert.match(data, /number: direct && jc\.invoice \? jc\.invoice\.invoiceNumber : jc\.jobNumber/);
  assert.match(data, /phase: direct \? 'completed' : jobCardPhase\(status\)/);
  assert.match(data, /inCustody: !direct && /);
  assert.match(data, /const waitingForCollection = !direct && /);
  assert.match(read('apps/website/app/customer-portal/dashboard/page.tsx'), /i\.status !== 'ESCALATED' && !i\.direct\)\.length/);
  assert.match(read('apps/website/app/customer-portal/dashboard/vehicles/page.tsx'), /i\.status !== 'ESCALATED' && !i\.direct\)/);
  const detail = read('apps/website/components/customer/ServiceDetail.tsx');
  assert.match(detail, /if \(i\.direct\) \{/);
  assert.match(detail, /owe > 0 && \(item\.phase === 'active' \|\| item\.direct\) \? <PayHow/);
  assert.match(read('apps/website/lib/customer-portal/format.ts'), /if \(i\.direct\) return 'Direct invoice';/);
});

test('the job page: "Direct invoice" with the invoice number first, its money, and none of the workshop steps', () => {
  const page = read('apps/portal/app/(app)/workshop/job-cards/[id]/page.tsx');
  assert.match(page, /\{mayMoney && invoice \? invoice\.invoiceNumber : DIRECT_LABEL\}<\/PageTitle>/);
  assert.match(page, /data-testid="direct-invoice-label"/);
  assert.match(page, /const paymentsSectionShown = mayMoney && \(payments\.length > 0 \|\| \(direct && Boolean\(invoice\)\)/);
  assert.match(page, /\{direct \? null : \(<>\s*<div id="status-panel"/);
  assert.match(page, /\{direct \? 'Items' : 'Estimate'\}/);
});

test('the entry: first among the dashboard shortcuts, on the Workshop page, its page guarded by the permission; the role table says it honestly', async () => {
  const dash = read('apps/portal/app/(app)/dashboard/page.tsx');
  assert.match(dash, /const QUICK: [^\n]+\n(?:\s*\/\/[^\n]*\n)*\s*\{ key: 'workshop\.invoice\.direct', label: 'Direct invoice', href: '\/workshop\/invoices\/new'/);
  assert.match(read('apps/portal/app/(app)/workshop/page.tsx'), /\{ name: 'Direct invoice', href: '\/workshop\/invoices\/new'/);
  assert.match(read('apps/portal/app/(app)/workshop/invoices/new/page.tsx'), /const refused = await layoutGuardRoute\('\/workshop\/invoices\/new'\);\s*if \(refused\) return refused;/);
  const { opensFor } = await import('../lib/authz/page-table');
  assert.equal(opensFor('owner', '/workshop/invoices/new'), 'yes');
  assert.equal(opensFor('front-desk-admin', '/workshop/invoices/new'), 'switched on');
  assert.equal(opensFor('technician', '/workshop/invoices/new'), 'no');
  assert.equal(opensFor('workshop-manager', '/workshop/invoices/new'), 'switched');
});
