import { test, expect, type Page } from '@playwright/test';
import { FLOW_DESK, who } from './people';
import { as, open, waitOutcome } from './helpers';
import { db, freshVehicle, jobCardIdFromUrl } from './db';
import { openJobCard } from './workflows';

/**
 * The short job flow, done by the Administrator alone: nobody else signs in.
 * Check in → inspection skipped with a reason → supervisor and technician
 * picked from the staff list, their steps recorded on their behalf with a
 * reason → work → ready → collected and closed. Every step is in the job
 * history.
 */
test.describe.configure({ mode: 'serial' });

const J = { url: '', id: '' };
const step = (page: Page, key: string) => page.locator(`[data-testid="job-flow-step"][data-step="${key}"]`);

test.beforeAll(async () => {
  await db().user.updateMany({ where: { email: FLOW_DESK.email }, data: { isActive: true } });
});
test.afterAll(async () => {
  await db().user.updateMany({ where: { email: FLOW_DESK.email }, data: { isActive: false } });
});

test('the job card shows the seven steps, check-in done and the inspection next', async ({ page }) => {
  const { plate } = await freshVehicle('FLW');
  await as(page, 'receptionist');
  J.url = await openJobCard(page, { plate, complaint: 'Brakes squeal when stopping' });
  J.id = await jobCardIdFromUrl(J.url);
  await as(page, FLOW_DESK);
  await open(page, J.url);
  await expect(page.getByTestId('job-flow-step')).toHaveCount(7);
  await expect(step(page, 'check-in')).toHaveAttribute('data-state', 'done');
  await expect(step(page, 'inspection')).toHaveAttribute('data-state', 'current');
});

test('the inspection is skipped with a reason, kept in the history', async ({ page }) => {
  await as(page, FLOW_DESK);
  await open(page, J.url);
  const f = page.getByTestId('flow-inspection-skip');
  await f.getByLabel('Reason for skipping').fill('Customer described the fault clearly');
  await f.getByRole('button', { name: 'Skip the inspection' }).click();
  await waitOutcome(page, /status=flow-inspection-skipped/);
  await expect(step(page, 'inspection')).toHaveAttribute('data-state', 'skipped');
  await expect(step(page, 'inspection')).toContainText('Customer described the fault clearly');
  const audit = await db().auditLog.findFirstOrThrow({ where: { entityId: J.id, action: 'job_card.inspection_skipped' } });
  expect(JSON.stringify(audit.metadata)).toContain('Customer described the fault clearly');
});

test('supervisor and technician are picked from the staff list; their steps are recorded on their behalf', async ({ page }) => {
  const sup = who('workshop-supervisor');
  const tech = who('technician');
  await as(page, FLOW_DESK);
  await open(page, J.url);
  const people = page.getByTestId('flow-people');
  if (!(await people.isVisible())) await page.getByText('Supervisor and technician on this job').click();
  const pick = async (lbl: string, name: string) => {
    const box = people.getByLabel(lbl, { exact: true });
    const value = await box.locator('option', { hasText: name }).first().getAttribute('value');
    await box.selectOption(value ?? '');
  };
  await pick('Supervisor', sup.name);
  await pick('Technician', tech.name);
  await people.getByTestId('flow-needs-sign-off').check();
  await people.getByRole('button', { name: 'Save' }).click();
  await waitOutcome(page, /status=flow-people/);
  await expect(page.getByTestId('job-flow-step')).toHaveCount(9);
  await expect(step(page, 'supervisor')).toContainText(`Supervisor: ${sup.name}`);
  const j = await db().jobCard.findUniqueOrThrow({ where: { id: J.id } });
  expect([j.supervisorName, j.technicianName, j.needsSignOff]).toEqual([sup.name, tech.name, true]);

  const s = page.getByTestId('flow-sign-supervisor');
  if (!(await s.isVisible())) await step(page, 'supervisor').getByText("Approve on the supervisor's behalf").click();
  await s.getByLabel(/Short reason/).fill('Approved on the paper job card');
  await s.getByRole('button', { name: 'Approve for the supervisor' }).click();
  await waitOutcome(page, /status=flow-signed/);
  await expect(step(page, 'supervisor')).toHaveAttribute('data-state', 'done');
  const a = await db().auditLog.findFirstOrThrow({ where: { entityId: J.id, action: 'job_card.supervisor_signed_on_behalf' } });
  expect(JSON.stringify(a.metadata)).toContain(sup.name);
});

test('work, ready, collected and closed: one tap each', async ({ page }) => {
  await as(page, FLOW_DESK);
  await open(page, J.url);
  const w = page.getByTestId('flow-start-work');
  if (!(await w.isVisible())) await step(page, 'work').getByText('Start the work now').click();
  await w.getByLabel(/Reason/).fill('Customer approved by phone');
  await w.getByRole('button', { name: 'Start the work' }).click();
  await waitOutcome(page, /status=flow-work/);
  await expect(step(page, 'work')).toHaveAttribute('data-state', 'done');

  const t = page.getByTestId('flow-sign-technician');
  if (!(await t.isVisible())) await step(page, 'technician').getByText(/on the technician's behalf/).click();
  await t.getByLabel(/Short reason/).fill('Signed on the paper job card');
  await t.getByRole('button', { name: 'Work done, for the technician' }).click();
  await waitOutcome(page, /status=flow-signed/);
  await expect(step(page, 'technician')).toHaveAttribute('data-state', 'done');

  const r = page.getByTestId('flow-ready');
  if (!(await r.isVisible())) await step(page, 'ready').getByText('Mark ready for collection now').click();
  await r.getByRole('button', { name: 'Ready for collection' }).click();
  await waitOutcome(page, /status=flow-ready/);
  await expect(step(page, 'ready')).toHaveAttribute('data-state', 'done');

  const c = page.getByTestId('flow-collect');
  await c.getByLabel('Name of the person collecting the vehicle').fill('Driver Collector');
  await c.getByRole('button', { name: 'Collected and closed' }).click();
  await waitOutcome(page, /status=flow-collected/);
  await expect(step(page, 'collected')).toHaveAttribute('data-state', 'done');
  await expect(step(page, 'collected')).toContainText('Collected by Driver Collector');
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: J.id } })).status).toBe('CHECKED_OUT');
});
