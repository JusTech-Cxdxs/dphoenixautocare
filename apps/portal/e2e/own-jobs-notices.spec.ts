import { test, expect } from '@playwright/test';
import { as, open } from './helpers';
import { who } from './people';
import { db } from './db';
import { scopePeopleOff, scopePeopleOn, seedScopeJob, type ScopeJob } from './scope';

/**
 * A notice about a job that stopped being a person's is not listed: a supervisor who was replaced is no longer told about
 * the job (its link would say "Page not found"). While the job is theirs, the notice is there.
 */
test.describe.configure({ mode: 'serial' });
test.beforeAll(scopePeopleOn);
test.afterAll(scopePeopleOff);

let job: ScopeJob;

test('the supervisor is told about their job while it is theirs, and not after it moves to another supervisor', async ({ page }) => {
  job = await seedScopeJob(page, 'NTC', { assignTo: null });
  const sup = await db().user.findUniqueOrThrow({ where: { email: who('workshop-supervisor').email }, select: { id: true, organisationId: true } });
  const desk = await db().user.findUniqueOrThrow({ where: { email: who('receptionist').email }, select: { id: true } });
  const other = await db().user.findUniqueOrThrow({ where: { email: 'supermanager@e2e.test' }, select: { id: true } });
  const base = { organisationId: sup.organisationId, entityType: 'JobCard', entityId: job.id, metadata: { jobNumber: job.number } };
  await db().auditLog.create({ data: { ...base, userId: desk.id, action: 'job_card.created' } });
  await db().auditLog.create({ data: { ...base, userId: sup.id, action: 'job_card.supervisor_reassigned' } });

  await as(page, 'workshop-supervisor');
  await open(page, '/notifications?tab=activity&show=all');
  const feed = async () => (await page.locator('main').innerText());
  expect(await feed(), 'listed while the job is theirs').toContain(job.number);

  // The job moves to another supervisor: it is no longer theirs.
  await db().jobCard.update({ where: { id: job.id }, data: { supervisorId: other.id } });
  await open(page, '/notifications?tab=activity&show=all');
  expect(await feed(), 'not listed once the job is not theirs').not.toContain(job.number);
  await expect(page.locator(`main a[href^="/workshop/job-cards/${job.id}"]`)).toHaveCount(0);
  await open(page, job.url);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
});
