import { test, expect, type Page } from '@playwright/test';
import { FLOW_DESK, FLOW_MD, who } from './people';
import { as, open, waitOutcome } from './helpers';
import { db, freshVehicle, jobCardIdFromUrl } from './db';
import { assignTechnician, openJobCard, passQc, releaseVehicle } from './workflows';

/**
 * The job timeline, run by Front Desk alone: nobody else signs in.
 * Checked in → Examined (skipped with a reason) → the technician picked from
 * the staff list and accepted for them → supervisor sign-off recorded on
 * their behalf → work → QC / ready → released. Every step is in the job
 * history.
 */
test.describe.configure({ mode: 'serial' });

const J = { url: '', id: '' };
const step = (page: Page, key: string) => page.locator(`[data-testid="job-flow-step"][data-step="${key}"]`);

test.beforeAll(async () => {
  await db().user.updateMany({ where: { email: { in: [FLOW_DESK.email, FLOW_MD.email] } }, data: { isActive: true } });
});
test.afterAll(async () => {
  await db().user.updateMany({ where: { email: { in: [FLOW_DESK.email, FLOW_MD.email] } }, data: { isActive: false } });
});

test('the job card shows the eight-step timeline, check-in done and the examination next', async ({ page }) => {
  const { plate } = await freshVehicle('FLW');
  await as(page, 'receptionist');
  J.url = await openJobCard(page, { plate, complaint: 'Brakes squeal when stopping' });
  J.id = await jobCardIdFromUrl(J.url);
  await as(page, FLOW_DESK);
  await open(page, J.url);
  await expect(page.getByTestId('job-flow-step')).toHaveCount(8);
  await expect(page.getByTestId('job-flow-step')).toHaveText([/Checked in/, /Examined/, /Estimate/, /Approved/, /Work in progress/, /QC/, /Ready/, /Released/]);
  await expect(step(page, 'check-in')).toHaveAttribute('data-state', 'done');
  await expect(step(page, 'inspection')).toHaveAttribute('data-state', 'current');
});

test('the examination is skipped with a reason, kept in the history', async ({ page }) => {
  await as(page, FLOW_DESK);
  await open(page, J.url);
  const f = page.getByTestId('flow-inspection-skip');
  // The skip form sits behind "Skip the examination": open it first.
  if (!(await f.isVisible())) await step(page, 'inspection').getByText('Skip the examination').first().click();
  await f.getByLabel('Reason for skipping').fill('Customer described the fault clearly');
  await f.getByRole('button', { name: 'Skip the examination' }).click();
  await waitOutcome(page, /status=flow-inspection-skipped/);
  await expect(step(page, 'inspection')).toHaveAttribute('data-state', 'skipped');
  await expect(step(page, 'inspection')).toContainText('Customer described the fault clearly');
  const audit = await db().auditLog.findFirstOrThrow({ where: { entityId: J.id, action: 'job_card.inspection_skipped' } });
  expect(JSON.stringify(audit.metadata)).toContain('Customer described the fault clearly');
});

test('the technician is picked from the staff list and accepted for them; the supervisor\'s step is recorded on their behalf', async ({ page }) => {
  const sup = who('workshop-supervisor');
  const tech = who('technician');
  await as(page, FLOW_DESK);
  await open(page, J.url);
  await assignTechnician(page, tech);
  await page.getByTestId('technician-answer').getByRole('button', { name: `Accept for ${tech.name.split(' ')[0]}` }).click();
  await waitOutcome(page, /status=technician-accepted/);
  await expect(page.getByTestId('technician-line')).toContainText(`${tech.name}, accepted`);
  const accepted = await db().auditLog.findFirstOrThrow({ where: { entityId: J.id, action: 'assignment.accepted' } });
  expect((accepted.metadata as { line?: string }).line).toBe(`Accepted by ${FLOW_DESK.name.split(' ')[0]} for ${tech.name.split(' ')[0]}`);

  const people = page.getByTestId('flow-people');
  if (!(await people.isVisible())) await page.getByText('Supervisor sign-off steps').click();
  const pick = async (lbl: string, name: string) => {
    const box = people.getByLabel(lbl, { exact: true });
    const value = await box.locator('option', { hasText: name }).first().getAttribute('value');
    await box.selectOption(value ?? '');
  };
  await pick('Supervisor', sup.name);
  await people.getByTestId('flow-needs-sign-off').check();
  await people.getByRole('button', { name: 'Save' }).click();
  await waitOutcome(page, /status=flow-people/);
  await expect(page.getByTestId('job-flow-step')).toHaveCount(10);
  await expect(step(page, 'supervisor')).toContainText(`Supervisor: ${sup.name}`);
  const j = await db().jobCard.findUniqueOrThrow({ where: { id: J.id } });
  expect([j.supervisorName, j.technicianName, j.needsSignOff]).toEqual([sup.name, tech.name, true]);

  // Each step's action shows only at its own stage: the supervisor approves once the estimate has gone to the customer.
  await expect(step(page, 'supervisor')).toHaveAttribute('data-state', 'waiting');
  await expect(page.getByTestId('flow-sign-supervisor')).toHaveCount(0);
  const desk = await db().user.findFirstOrThrow({ where: { email: FLOW_DESK.email }, select: { id: true } });
  const sent = { status: 'MANAGER_APPROVED' as const, managerApprovedAt: new Date(), customerNotifiedAt: new Date() };
  await db().estimate.upsert({ where: { jobCardId: J.id }, update: sent, create: { jobCardId: J.id, createdById: desk.id, ...sent } });
  await open(page, J.url);
  await expect(step(page, 'supervisor')).toHaveAttribute('data-state', 'current');
  const s = page.getByTestId('flow-sign-supervisor');
  await s.getByLabel(/Short reason/).fill('Approved on the paper job card');
  await s.getByRole('button', { name: 'Approve for the supervisor' }).click();
  await waitOutcome(page, /status=flow-signed/);
  await expect(step(page, 'supervisor')).toHaveAttribute('data-state', 'done');
  const a = await db().auditLog.findFirstOrThrow({ where: { entityId: J.id, action: 'job_card.supervisor_signed_on_behalf' } });
  expect(JSON.stringify(a.metadata)).toContain(sup.name);
});

test('work, technician\'s work done, QC, ready and released by the right person', async ({ page }) => {
  await as(page, FLOW_DESK);
  await open(page, J.url);
  // Waiting for the customer's answer; once it is in (here by phone), the work starts in one tap.
  await expect(step(page, 'approved')).toHaveAttribute('data-state', 'current');
  await db().estimate.update({ where: { jobCardId: J.id }, data: { customerApprovedAt: new Date(), customerApprovedVia: 'PHONE' } });
  await open(page, J.url);
  const w = page.getByTestId('flow-start-work');
  await w.getByLabel(/Reason/).fill('Customer approved by phone');
  await w.getByRole('button', { name: 'Start the work' }).click();
  await waitOutcome(page, /status=flow-work/);
  await expect(step(page, 'work')).toHaveAttribute('data-state', 'done');

  const t = page.getByTestId('flow-sign-technician');
  await t.getByLabel(/Short reason/).fill('Signed on the paper job card');
  await t.getByRole('button', { name: 'Work done, for the technician' }).click();
  await waitOutcome(page, /status=flow-signed/);
  await expect(step(page, 'technician')).toHaveAttribute('data-state', 'done');

  // Work done: to QC (Stage 3). Ready only once QC has passed.
  await expect(page.getByTestId('flow-ready')).toHaveCount(0);
  await page.getByTestId('flow-send-to-qc').getByRole('button', { name: 'Work done: send to QC' }).click();
  await waitOutcome(page, /status=flow-qc-sent/);
  await expect(step(page, 'qc')).toHaveAttribute('data-state', 'current');
  await expect(page.getByTestId('flow-qc-waiting')).toBeVisible();

  await as(page, 'workshop-manager');
  await passQc(page, J.id);

  await as(page, FLOW_DESK);
  await open(page, J.url);
  await expect(step(page, 'qc')).toHaveAttribute('data-state', 'done');
  const r = page.getByTestId('flow-ready');
  await r.getByRole('button', { name: 'QC passed: ready for collection' }).click();
  await waitOutcome(page, /status=flow-ready/);
  await expect(step(page, 'ready')).toHaveAttribute('data-state', 'done');
  // The release is the MD's alone: Front Desk sees only that it is waiting.
  await expect(page.getByTestId('flow-release')).toHaveCount(0);
  await expect(page.getByTestId('flow-release-waiting')).toBeVisible();

  // The Workshop Manager does not release in D'Phoenix unless the MD adds it on the Roles page.
  await as(page, 'workshop-manager');
  await open(page, J.url);
  await expect(page.getByTestId('flow-release')).toHaveCount(0);
  await open(page, `${J.url}/release`);
  await expect(page.getByRole('heading', { name: "You don't have access to this page" })).toBeVisible();
  await expect(page.getByTestId('release-form')).toHaveCount(0);

  await as(page, FLOW_MD);
  await releaseVehicle(page, J.id, 'Driver Collector');
  await expect(step(page, 'collected')).toHaveAttribute('data-state', 'done');
  await expect(step(page, 'collected')).toContainText('Collected by Driver Collector');
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: J.id } })).status).toBe('CHECKED_OUT');
});
