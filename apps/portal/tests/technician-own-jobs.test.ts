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
  // Everyone else who sees jobs keeps the branch (a person with both roles keeps the wider one).
  for (const r of ['receptionist', 'workshop-supervisor', 'workshop-manager', 'finance-officer', 'front-desk-admin', 'owner']) {
    assert.equal(decide({ ...tech, roleSlugs: [r] }, 'workshop.job_card.view', job({})).allowed, true, r);
  }
  assert.equal(decide({ ...tech, roleSlugs: ['technician', 'workshop-supervisor'] }, 'workshop.job_card.view', job({})).allowed, true);
});

test('opening a job checks the people on it, on the server', () => {
  const s = read('lib/authz/server.ts');
  assert.match(s, /function onTheJob\(j[\s\S]{0,200}assigneeIds: \[j\.supervisorId, j\.assignedTechnicianId\], ownerIds: \[j\.createdById\]/);
  assert.match(s, /export async function seeJobCard[\s\S]{0,200}canSeeRecord\(key, onTheJob\(j\), where\)/);
  assert.match(s, /export async function seeService[\s\S]{0,200}canSeeRecord\(key, onTheJob\(v\), where\)/);
  assert.match(s, /export async function jobCardVisible\(id: string, where: string\): Promise<boolean> \{\s*return mayOpenJobCard\(id, where\);/);
  assert.match(read('lib/actions/workshop.ts'), /export async function getJobCard\(id: string\) \{[\s\S]{0,300}await mayOpenJobCard\(id, `JobCard:\$\{id\}`\)/);
  assert.match(read('lib/actions/vehicle-service.ts'), /export async function getVehicleService\(serviceId: string\) \{[\s\S]{0,300}await serviceVisible\(serviceId/);
});

test('lists, counts and search add "assigned to me" for a technician', () => {
  const s = read('lib/authz/server.ts');
  assert.match(s, /if \(decide\(p, 'workshop\.job_card\.view'\)\.scope !== 'ASSIGNED'\) return reach;\s*return \{ \.\.\.reach, AND: \[\{ OR: \[\{ assignedTechnicianId: p\.userId \}, \{ supervisorId: p\.userId \}, \{ createdById: p\.userId \}\] \}\] \};/);
  assert.match(s, /const reach = key === 'workshop\.job_card\.view' \? await jobReach\(\) : await reachWhere\(key\);/);
  // No Job Card or Vehicle Service list is left on the plain branch reach.
  for (const f of ['lib/actions/workshop.ts', 'lib/actions/dashboard.ts', 'lib/actions/vehicle-passport.ts', 'lib/actions/visit-outcomes.ts', 'lib/actions/support.ts', 'lib/enyo/tools/records.ts']) {
    assert.doesNotMatch(read(f), /reachWhere\('workshop\.job_card\.view'/, f);
  }
  assert.match(read('lib/actions/workflow-actions.ts'), /const reachJobs = await jobReach\(\{ lens: false \}\);/);
  assert.match(read('lib/actions/my-work.ts'), /const \[work, parts, store, desk, mine\] = await Promise\.all\(\[jobReach\(\{ lens: false \}\)/);
  const search = read('lib/actions/search.ts');
  assert.match(search, /canWorkshop && allowed\('workshop\.job_card\.view'\) \? assignedJobReach\(\{ lens: false \}\) : null/);
  assert.match(search, /find\(jobReach && \{ jobCard: jobReach \}, \{ numbers: \[\['INV', 'invoiceNumber'\]\] \}/);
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
  assert.match(s, /export async function onMyJobsOnly\(\)[\s\S]{0,120}if \(!\(await jobsAssignedOnly\(\)\)\) return null;\s*return \{ jobCards: \{ some: await jobReach\(\{ lens: false \}\) \} \};/);
  const w = read('lib/actions/workshop.ts');
  assert.match(w, /export async function listAllVehicles[\s\S]{0,900}const mine = \(await onMyJobsOnly\(\)\) \?\? \{\};[\s\S]{0,120}customer: fence,\s*\.\.\.mine,/);
  assert.match(w, /export async function listCustomers[\s\S]{0,200}const mine = \(await onMyJobsOnly\(\)\) \?\? \{\};[\s\S]{0,150}\.\.\.mine,[\s\S]{0,400}: \{ \.\.\.\(await orgWhere\(\)\), \.\.\.mine \},/);
  assert.match(read('lib/actions/vehicle-passport.ts'), /const onMine = await onMyJobsOnly\(\);[\s\S]{0,250}customerVehicle\.count\(\{ where: \{ id: vehicle\.id, \.\.\.onMine \} \}\)\)\) return null;/);
  const search = read('lib/actions/search.ts');
  assert.match(search, /find\(canWorkshop && \{ customer: mineOrg, \.\.\.\(hidePrivate \? \{ isPrivate: false \} : \{\}\), \.\.\.\(onMine \?\? \{\}\) \}, \{ text: \['make', 'model'\]/);
  assert.match(search, /find\(canCustomers && mineOrg && \{ \.\.\.mineOrg, \.\.\.\(hidePrivate \? \{ isPrivate: false \} : \{\}\), \.\.\.\(onMine && !allowed\('crm\.view'\) \? onMine : \{\}\) \}/);
});
