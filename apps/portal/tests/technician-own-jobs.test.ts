/**
 * A technician sees and opens only the jobs assigned to them (D'Phoenix):
 * the record check counts the people on the job, and every list, count and
 * search of Job Cards and Vehicle Services adds "assigned to me" for them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROLE_GRANTS, decide, type Principal } from '../lib/authz/catalogue';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const tech: Principal = { userId: 'tech', isSuperAdmin: false, roleSlugs: ['technician'], branchId: 'b1', departmentId: null, orgBranchIds: ['b1'] };
const job = (people: { tech?: string; sup?: string; by?: string }) => ({ branchId: 'b1', assigneeIds: [people.sup ?? null, people.tech ?? null], ownerIds: [people.by ?? 'desk'] });

test('the technician’s view of Job Cards is the jobs assigned to them', () => {
  assert.equal(ROLE_GRANTS.technician?.['workshop.job_card.view'], 'ASSIGNED');
  assert.equal(decide(tech, 'workshop.job_card.view', job({ tech: 'tech' })).allowed, true, 'their job opens');
  assert.equal(decide(tech, 'workshop.job_card.view', job({ tech: 'someone-else' })).allowed, false, 'another technician’s job does not');
  assert.equal(decide(tech, 'workshop.job_card.view', job({})).allowed, false, 'an unassigned job does not');
  assert.equal(decide(tech, 'workshop.job_card.view', { branchId: 'b1' }).allowed, false, 'the branch alone is not enough');
  // They still reach the Workshop (their own jobs) and the menu.
  assert.equal(decide(tech, 'workshop.view').allowed, true);
  assert.equal(decide(tech, 'workshop.job_card.view').allowed, true);
  // A technician may work assigned records, but is not a front-desk customer or job-card creator.
  assert.equal(decide(tech, 'crm.view').allowed, false);
  assert.equal(decide(tech, 'crm.manage').allowed, false);
  assert.equal(decide(tech, 'workshop.customer.manage').allowed, false);
  assert.equal(decide(tech, 'workshop.job_card.create').allowed, false);
  assert.equal(decide(tech, 'workshop.customer.notify').allowed, false);
  // Everyone else who sees jobs keeps the branch (a person with both roles keeps the wider one).
  for (const r of ['receptionist', 'workshop-manager', 'finance-officer', 'front-desk-admin', 'owner']) {
    assert.equal(decide({ ...tech, roleSlugs: [r] }, 'workshop.job_card.view', job({})).allowed, true, r);
  }
  // A supervisor works their own jobs too (the ones they supervise or opened), and sees a job they turned down while its approval stays Rejected.
  const sup: Principal = { ...tech, userId: 'sup', roleSlugs: ['workshop-supervisor'] };
  assert.equal(ROLE_GRANTS['workshop-supervisor']?.['workshop.job_card.view'], 'ASSIGNED');
  assert.equal(decide(sup, 'workshop.job_card.view', job({ sup: 'sup' })).allowed, true, 'their job opens');
  assert.equal(decide(sup, 'workshop.job_card.view', job({ sup: 'another' })).allowed, false, 'another supervisor’s job does not');
  assert.equal(decide({ ...tech, roleSlugs: ['technician', 'workshop-manager'] }, 'workshop.job_card.view', job({})).allowed, true, 'a person with both roles keeps the wider one');
});

test('opening a job checks the people on it, on the server', () => {
  const s = read('lib/authz/server.ts');
  assert.match(s, /function onTheJob\(j[\s\S]{0,900}assigneeIds: \[j\.supervisorId, j\.assignedTechnicianId, turnedDown\], ownerIds: \[j\.createdById\]/);
  assert.match(s, /export async function seeJobCard[\s\S]{0,200}canSeeRecord\(key, onTheJob\(j\), where\)/);
  assert.match(s, /export async function seeService[\s\S]{0,200}canSeeRecord\(key, onTheJob\(v\), where\)/);
  assert.match(s, /export async function jobCardVisible\(id: string, where: string\): Promise<boolean> \{\s*return mayOpenJobCard\(id, where\);/);
  assert.match(read('lib/actions/workshop.ts'), /export async function getJobCard\(id: string\) \{[\s\S]{0,300}await mayOpenJobCard\(id, `JobCard:\$\{id\}`\)/);
  assert.match(read('lib/actions/vehicle-service.ts'), /export async function getVehicleService\(serviceId: string\) \{[\s\S]{0,300}await serviceVisible\(serviceId/);
});

test('lists, counts and search add "assigned to me" for a technician', () => {
  const s = read('lib/authz/server.ts');
  assert.match(s, /if \(decide\(p, 'workshop\.job_card\.view'\)\.scope !== 'ASSIGNED'\) return reach;[\s\S]{0,260}return \{ \.\.\.reach, AND: \[\{ OR: \[\{ assignedTechnicianId: p\.userId \}, \{ supervisorId: p\.userId \}, \{ createdById: p\.userId \}, \{ approvalStatus: 'REJECTED', approvedById: p\.userId \}\] \}\] \};/);
  assert.match(s, /const reach = key === 'workshop\.job_card\.view' \? await jobReach\(\) : await reachWhere\(key\);/);
  // No Job Card or Vehicle Service list is left on the plain branch reach.
  for (const f of ['lib/actions/workshop.ts', 'lib/actions/dashboard.ts', 'lib/actions/vehicle-passport.ts', 'lib/actions/visit-outcomes.ts', 'lib/actions/support.ts', 'lib/enyo/tools/records.ts']) {
    assert.doesNotMatch(read(f), /reachWhere\('workshop\.job_card\.view'/, f);
  }
  assert.match(read('lib/actions/workflow-actions.ts'), /const reachJobs = await jobReach\(\{ lens: false \}\);/);
  assert.match(read('lib/actions/my-work.ts'), /const \[work, parts, store, desk, mine\] = await Promise\.all\(\[jobReach\(\{ lens: false \}\)/);
  const search = read('lib/actions/search.ts');
  assert.match(search, /canWorkshop && allowed\('workshop\.job_card\.view'\) \? assignedJobReach\(\{ lens: false \}\) : null/);
  assert.match(search, /find\(mayMoney && jobReach && \{ jobCard: jobReach \}, \{ numbers: \[\['INV', 'invoiceNumber'\]\] \}/);
  // The vehicle page lists the vehicle's other jobs: not for a technician.
  assert.match(read('app/(app)/workshop/vehicles/[id]/edit/page.tsx'), /if \(await jobsAssignedOnly\(\)\) notFound\(\);/);
});

test('a technician who declines a job goes back to their list (the job is no longer theirs)', () => {
  const h = read('lib/actions/workshop-form-handlers.ts');
  assert.match(h, /if \(await jobsAssignedOnly\(\)\) redirect\('\/workshop\/job-cards\?status=technician-declined'\);/);
  assert.match(read('app/(app)/workshop/job-cards/page.tsx'), /sp\.status === 'technician-declined'/);
});

test('a technician finds only the vehicles and customers on their jobs (lists, vehicle page and search)', () => {
  const s = read('lib/authz/server.ts');
  const mine = s.slice(s.indexOf('export async function onMyJobsOnly'), s.indexOf('export type JobReach'));
  assert.match(mine, /if \(!\(await jobsAssignedOnly\(\)\)\) return null;/);
  assert.match(mine, /jobCards: \{ some: reach \}/);
  assert.match(mine, /vehicleServices: \{ some: reach \}/);
  const w = read('lib/actions/workshop.ts');
  assert.match(w, /async function vehicleListWhere[\s\S]{0,1100}const mine = \(await onMyJobsOnly\(\)\) \?\? \{\};[\s\S]{0,120}customer: fence,\s*\.\.\.mine,/);
  assert.match(w, /export async function listAllVehicles[\s\S]{0,400}vehicleListWhere\(await orgWhere\(\)/);
  assert.match(w, /export async function listCustomers[\s\S]{0,220}const mine = await onMyJobsOnly\(\);[\s\S]{0,250}\.\.\.\(mine \?\? \{\}\)/);
  assert.match(w, /export async function searchCustomers[\s\S]{0,500}const mine = \(await onMyJobsOnly\(\)\) \?\? \{\};[\s\S]{0,250}\.\.\.mine/);
  assert.match(w, /export async function listRecentCustomers[\s\S]{0,300}const mine = \(await onMyJobsOnly\(\)\) \?\? \{\};[\s\S]{0,200}\.\.\.mine/);
  assert.match(w, /export async function listVehiclesForCustomer[\s\S]{0,300}const mine = \(await onMyJobsOnly\(\)\) \?\? \{\};[\s\S]{0,200}\.\.\.mine/);
  assert.match(w, /export async function getVehicle\([\s\S]{0,300}const mine = \(await onMyJobsOnly\(\)\) \?\? \{\};[\s\S]{0,200}\.\.\.mine/);
  assert.match(s, /export async function seeVehicle[\s\S]{0,1200}const mine = await onMyJobsOnly\(\);[\s\S]{0,300}customerVehicle\.count\(\{ where: \{ id: vehicleId, \.\.\.mine \} \}\)/);
  assert.match(read('lib/actions/vehicle-service.ts'), /getVehicleServiceHealth\(vehicleId: string\)[\s\S]{0,200}await seeVehicle\(vehicleId, 'getVehicleServiceHealth'\)/);
  const reminders = read('lib/actions/vehicle-service-reminders.ts');
  assert.match(reminders, /sendManualServiceReminder\(vehicleId: string\)[\s\S]{0,250}authorize\('workshop\.customer\.notify'[\s\S]{0,120}seeVehicle\(vehicleId/);
  assert.match(read('app/(app)/workshop/job-cards/page.tsx'), /const canCreateJobCard = await allows\('workshop\.job_card\.create'\)/);
  assert.match(read('app/(app)/workshop/job-cards/page.tsx'), /canCreateJobCard \? await listStaffForNewJobCard\(\)/);
  assert.match(read('app/(app)/workshop/job-cards/page.tsx'), /\{canCreateJobCard \? \(/);
  assert.match(read('lib/actions/vehicle-passport.ts'), /const onMine = await onMyOwnJobs\(\);[\s\S]{0,250}customerVehicle\.count\(\{ where: \{ id: vehicle\.id, \.\.\.onMine \} \}\)\)\) return null;/);
  const search = read('lib/actions/search.ts');
  assert.match(search, /find\(access !== 'none' && \{ customer: mineOrg, \.\.\.\(hidePrivate \? \{ isPrivate: false \} : \{\}\), \.\.\.\(access === 'own-jobs' \? \(onMine \?\? \{\}\) : \{\}\) \}, \{ text: \['make', 'model'\]/);
  assert.match(search, /find\(canCustomers && mineOrg && { \.\.\.mineOrg, \.\.\.\(hidePrivate \? \{ isPrivate: false \} : \{\}\), \.\.\.\(onMine && !allowed\('crm\.view'\) \? onMine : \{\}\) \}/);
});


test('customer and fleet records require explicit customer permissions, even through direct server actions', () => {
  const w = read('lib/actions/workshop.ts');
  assert.match(w, /async function authorizeCustomerLookup[\s\S]{0,350}allows\('crm\.view'\)[\s\S]{0,220}allows\('crm\.manage'\)[\s\S]{0,220}allows\('workshop\.customer\.manage'\)/);
  for (const name of ['listCustomers', 'searchCustomers', 'listRecentCustomers', 'listVehiclesForCustomer', 'listAllVehicles', 'getVehicle', 'getVehicleColourSuggestions']) {
    const start = w.indexOf(`export async function ${name}(`);
    assert.notEqual(start, -1, name);
    const end = w.indexOf('\nexport ', start + 10);
    const body = w.slice(start, end === -1 ? undefined : end);
    assert.ok(body.includes('authorizeCustomerLookup('), `${name} must enforce customer-record permission server-side`);
  }

  const server = read('lib/authz/server.ts');
  const mine = server.slice(server.indexOf('export async function onMyJobsOnly'), server.indexOf('export type JobReach'));
  assert.match(mine, /jobCards: \{ some: reach \}/);
  assert.match(mine, /vehicleServices: \{ some: reach \}/);
  assert.match(server, /export async function seeVehicle[\s\S]{0,1100}outside assigned jobs/);

  const counts = w.slice(w.indexOf('export async function getWorkshopDashboardCounts'), w.indexOf('\n// ---------------------------------------------------------------------------', w.indexOf('export async function getWorkshopDashboardCounts')));
  assert.match(counts, /allows\('workshop\.job_card\.view'\)/);
  assert.match(counts, /allows\('crm\.view'\)/);
  assert.match(counts, /totalCustomers: null, totalVehicles: null/);
});

test('dashboard metrics and Workshop navigation are permission-specific', () => {
  const dashboard = read('app/(app)/dashboard/page.tsx');
  assert.match(dashboard, /allows\('workshop\.job_card\.view'\)/);
  assert.match(dashboard, /allows\('crm\.view'\)/);
  assert.match(dashboard, /seesJobCards \? getDashboardTrend\(\)/);
  assert.match(dashboard, /typeof counts\.totalCustomers === 'number'/);
  assert.match(dashboard, /typeof counts\.totalVehicles === 'number'/);

  const workshop = read('app/(app)/workshop/page.tsx');
  // Every card goes by the same rule as the page it opens (lib/authz/page-areas pageOpens).
  assert.match(workshop, /pageOpens\(s\.href, allowed, principal\)/);

  const areas = read('lib/authz/page-areas.ts');
  assert.match(areas, /url: '\/workshop\/customers', needs: \['crm\.view', 'crm\.manage', 'workshop\.customer\.manage'\]/);
  assert.match(areas, /url: '\/workshop\/service-tracker', needs: \['crm\.view', 'crm\.manage', 'workshop\.customer\.manage'\]/);
  assert.match(areas, /url: '\/workshop\/vehicle-service-custody', needs: \['crm\.view', 'crm\.manage', 'workshop\.customer\.manage'\]/);
  assert.match(areas, /const area = longestMatch\(AREAS, path\);[\s\S]{0,600}const pair = longestMatch\(BOTH, path\)/);
});

test('workshop create panels and sensitive pages are not exposed without their action permissions', () => {
  const jobCards = read('app/(app)/workshop/job-cards/page.tsx');
  assert.match(jobCards, /const canCreateJobCard = await allows\('workshop\.job_card\.create'\)/);
  assert.match(jobCards, /\{canCreateJobCard \? \(/);

  const customers = read('app/(app)/workshop/customers/page.tsx');
  assert.match(customers, /const canManageCustomers = .*allows\('workshop\.customer\.manage'\)/);
  assert.match(customers, /\{canManageCustomers \? \(/);

  const vehicles = read('app/(app)/workshop/vehicles/page.tsx');
  assert.match(vehicles, /const canRegisterVehicle = await allows\('workshop\.customer\.manage'\)/);
  assert.match(vehicles, /\{canRegisterVehicle \? \(/);

  const reminders = read('lib/actions/vehicle-service-reminders.ts');
  assert.match(reminders, /sendManualServiceReminder\(vehicleId: string\)[\s\S]{0,250}authorize\('workshop\.customer\.notify'/);

  const refunds = read('lib/actions/refunds.ts');
  assert.match(refunds, /listAllRefunds\(search\?: string, pageAsked\?: Paging\)[\s\S]{0,150}authorize\('workshop\.refund\.record'/);

  const service = read('lib/actions/vehicle-service.ts');
  assert.match(service, /getServiceTracker\(branchId: string\)[\s\S]{0,350}allows\('crm\.view'\)/);
  assert.match(service, /getVehicleServiceCustodySummary\(branchId: string, search\?: string\)[\s\S]{0,350}allows\('crm\.view'\)/);
});

test('roles add up for vehicles: a technician who is also in Accounts keeps the vehicle page of a car on their own jobs (round 2)', async () => {
  const { worksOwnJobs } = await import('../lib/authz/catalogue');
  const { vehicleAccessFor } = await import('../lib/authz/vehicle-link');
  const { decide } = await import('../lib/authz/catalogue');
  const who = (roleSlugs: string[]) => ({ userId: 'u', isSuperAdmin: false, roleSlugs, branchId: 'b', departmentId: null });
  for (const roles of [['technician'], ['technician', 'finance-officer'], ['finance-officer', 'technician'], ['workshop-supervisor', 'finance-officer']]) {
    const p = who(roles);
    assert.equal(worksOwnJobs(p), true, roles.join('+'));
    assert.equal(vehicleAccessFor((k) => decide(p, k).allowed, worksOwnJobs(p)), 'own-jobs', roles.join('+'));
  }
  // Accounts alone opens no vehicle; the platform account works no jobs.
  assert.equal(vehicleAccessFor((k) => decide(who(['finance-officer']), k).allowed, worksOwnJobs(who(['finance-officer']))), 'none');
  assert.equal(worksOwnJobs({ ...who(['technician']), isSuperAdmin: true }), false);
  // A wider vehicle role still wins: the technician who is also Front Desk opens the workshop record.
  const desk = who(['technician', 'receptionist']);
  assert.equal(vehicleAccessFor((k) => decide(desk, k).allowed, worksOwnJobs(desk)), 'record');
  // The page guard lets 'own-jobs' through to the page, which checks the vehicle is on one of THEIR jobs.
  assert.match(read('lib/authz/layout-guard.tsx'), /const ownJobs = rule\.ownJobs && [^;]*\(await vehicleAccess\(\)\) === 'own-jobs';/);
  assert.match(read('lib/actions/vehicle-passport.ts'), /if \(access === 'own-jobs'\) \{\s*const onMine = await onMyOwnJobs\(\);\s*if \(!vehicle \|\| !\(await prisma\.customerVehicle\.count\(\{ where: \{ id: vehicle\.id, \.\.\.onMine \} \}\)\)\) return null;/);
});
