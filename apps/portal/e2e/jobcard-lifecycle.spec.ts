import { test, expect } from '@playwright/test';
import { CUSTOMER, LIFE_MD, SEED_PARTS, SUPERMANAGER, who } from './people';
import { as, open, eventually, bellText, countMail, expectAuditEntry, expectNoUrlError, latestMail, readStock, urlError, waitOutcome } from './helpers';
import { db, freshVehicle, idOfPart, journalDiagnosis, paymentsOn } from './db';
import {
  addLine, assignTechnician, passQc, expectEstimateTotal, expectStatus, jobNumber, jcForm, nextStep, notifyCustomer, openJobCard, recordPayment,
  requestStoreMatching, statusPanel, storeMatchesAll, submitEstimate, supervisorApproves, supervisorApprovesEstimate, technicianAccepts, priceLine } from './workflows';
import { EXTERNAL_PROCUREMENT_ENABLED, EXTERNAL_PROCUREMENT_OFF, INVENTORY_ENABLED, INVENTORY_OFF, WARRANTY_ENABLED, WARRANTY_OFF, SECURITY_ENABLED, SECURITY_OFF } from './edition';

/**
 * One Job Card, A to Z, by the people who really do each step:
 * front desk opens → supervisor (who is ALSO a Manager) approves and assigns
 * → technician accepts and drafts the estimate (Store Part + outside part)
 * → supervisor prices labour + sundry → Store matches the part → submitted,
 * approved by the supervisor → the same person may NOT give the Manager's
 * final approval (segregation of duties) → another Manager does → front desk
 * notifies the customer (email in Mailpit) → Finance records the 70% deposit
 * (a double click records ONE payment) → In Progress → parts request: HOD →
 * Store reserves → Store releases (stock moves, part warranty issued) →
 * outside purchase: Finance review → Manager → Finance disburses → quality
 * check → completed → ready → balance paid → close requested → Manager
 * approves → checked out. Audit trail and notifications checked on the way.
 * The D'Phoenix edition has no Store, Warranty or outside purchases
 * (edition.ts): there the brake pads are an outside part the technician
 * prices, and the parts request, the part warranty and the outside purchase
 * are skipped — the rest of the story is the same.
 */
test.describe.configure({ mode: 'serial' });

const S = { url: '', id: '', number: '', plate: '', partUrl: '', stockBefore: { onHand: 0, reserved: 0 }, prsUrl: '', eprUrl: '' };

test.beforeAll(async () => {
  const v = await freshVehicle('JCL');
  S.plate = v.plate;
  if (INVENTORY_ENABLED) S.partUrl = `/inventory/parts/${await idOfPart(SEED_PARTS.brakePads.number)}`;
});

test('front desk opens the Job Card; the supervisor approves and assigns; the technician accepts', async ({ page }) => {
  await as(page, 'receptionist');
  S.url = await openJobCard(page, { plate: S.plate, supervisor: SUPERMANAGER, complaint: 'Grinding noise from the front brakes' });
  S.id = S.url.split('/').pop()!;
  S.number = await jobNumber(page);
  await expect(page.getByText('Awaiting Supervisor Approval').first()).toBeVisible();
  await expect(page.getByText('Grinding noise from the front brakes')).toBeVisible();

  await supervisorApproves(page, S.url, SUPERMANAGER);
  await assignTechnician(page);
  await test.step('the technician sees the assignment in the bell', async () => {
    await as(page, 'technician');
    // The bell's summary is refreshed on a timer (and shared by every tab of this person).
    await eventually(page, async () => expect(await bellText(page)).toContain(S.number));
  });
  await technicianAccepts(page, S.url);
  // One line says who the technician is and where they stand: "<name>, accepted".
  await expect(page.getByTestId('technician-line').first()).toContainText('accepted');
});

test(`the estimate is drafted by the technician and the supervisor${INVENTORY_ENABLED ? ', and Store prices the part' : ''}`, async ({ page }) => {
  await as(page, 'technician');
  await open(page, S.url);
  await test.step('a technician sees no price and no money: the supervisor prices every line', async () => {
    const editor = page.getByTestId('estimate-editor');
    if ((await editor.count()) > 0) {
      // The one-screen entry: no price box on any kind of line, and no ₦ anywhere in it.
      const row = editor.getByTestId('estimate-row').first();
      for (const type of ['LABOUR', 'EXTERNAL_PART', 'EXTERNAL_JOB']) {
        await row.locator('select[data-field="type"]').selectOption(type);
        await expect(row.getByLabel(/unit price$/), type).toHaveCount(0);
      }
      await expect(editor).not.toContainText('₦');
      await expect(editor).not.toContainText('Unit price');
      return;
    }
    const form = page.locator('form').filter({ has: page.locator('select[name="type"]') });
    for (const type of ['LABOUR', 'EXTERNAL_PART']) {
      await form.locator('select[name="type"]').selectOption(type);
      await expect(form.locator('input[name="unitPrice"]')).toHaveCount(0);
    }
  });
  // Without the Store (the D'Phoenix edition) the pads are bought outside, at the same price.
  if (INVENTORY_ENABLED) await addLine(page, { type: 'STORE_PART', partType: SEED_PARTS.brakePads.type, qty: 2 });
  else await addLine(page, { type: 'EXTERNAL_PART', description: 'Front brake pad set (outside supplier)', qty: 2 });
  await addLine(page, { type: 'EXTERNAL_PART', description: 'Brake disc skimming (outside machine shop)' });
  if (INVENTORY_ENABLED) {
    await expect(page.getByText('Awaiting Store match')).toBeVisible();
    // Submission is held until Store has priced the part.
    await expect(page.getByRole('button', { name: 'Submit for validation' })).toHaveCount(0);
  }

  await as(page, SUPERMANAGER);
  await open(page, S.url);
  // The supervisor prices what the technician wrote.
  if ((await page.getByTestId('estimate-editor').count()) > 0) {
    if (!INVENTORY_ENABLED) await priceLine(page, 'Front brake pad set (outside supplier)', SEED_PARTS.brakePads.price);
    await priceLine(page, 'Brake disc skimming (outside machine shop)', 8000);
  }
  await addLine(page, { type: 'LABOUR', description: 'Front brake overhaul', price: 20000 });
  await addLine(page, { type: 'SUNDRY', description: 'Brake cleaner and consumables', price: 1500 });
  await test.step('only one Sundry line is allowed', async () => {
    const editor = page.getByTestId('estimate-editor');
    if ((await editor.count()) > 0) {
      // The one-screen entry refuses the save and keeps what was typed.
      await editor.getByRole('button', { name: '+ Add a line' }).click();
      const row = editor.getByTestId('estimate-row').last();
      await row.locator('[data-field="description"]').fill('A second sundry line');
      await row.locator('select').selectOption('SUNDRY');
      await row.getByLabel(/unit price$/).fill('500');
      await editor.getByRole('button', { name: 'Save estimate' }).click();
      await expect(editor.getByRole('alert')).toContainText('one Sundry line');
      await row.getByRole('button', { name: /^Remove line/ }).click();
      await editor.getByRole('button', { name: 'Save estimate' }).click();
      await expect(editor.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();
      return;
    }
    const form = page.locator('form').filter({ has: page.locator('select[name="type"]') });
    await expect(form.locator('select[name="type"] option[value="SUNDRY"]')).toHaveCount(0);
  });
  if (INVENTORY_ENABLED) {
    await requestStoreMatching(page);
    await storeMatchesAll(page, S.id, who('store-officer'));

    await as(page, SUPERMANAGER);
    await open(page, S.url);
    await expect(page.getByText(`Matched: ${SEED_PARTS.brakePads.name}`).first()).toBeVisible();
  }
  // 2 × 15,000 + 8,000 + 20,000 + 1,500 = 59,500
  await expectEstimateTotal(page, '₦59,500.00');
});

test('approvals respect segregation of duties; the customer is notified by email', async ({ page, request }) => {
  await as(page, SUPERMANAGER);
  await open(page, S.url);
  await submitEstimate(page);
  await supervisorApprovesEstimate(page);
  await test.step('the supervisor who approved may not also give the Manager’s final approval', async () => {
    await page.getByRole('button', { name: 'Approve as Manager' }).click();
    await page.waitForURL(/error=/);
    expect(urlError(page)).toMatch(/approved this estimate as its supervisor/);
    await expect(page.getByText(/approved this estimate as its supervisor/)).toBeVisible();
    await expect(page.getByText('Awaiting manager review').first()).toBeVisible();
  });
  await test.step('another Manager gives the final approval', async () => {
    await as(page, 'workshop-manager');
    await open(page, S.url);
    await page.getByRole('button', { name: 'Approve as Manager' }).click();
    await expect(page.getByRole('button', { name: 'Approve as Manager' })).toHaveCount(0);
    expectNoUrlError(page);
  });
  const toFrontDesk = await latestMail(request, who('receptionist').email, new RegExp(`${S.number} approved by manager`));
  expect(toFrontDesk.subject).toContain(S.number);

  await as(page, 'receptionist');
  await open(page, S.url);
  await notifyCustomer(page);
  const mail = await latestMail(request, CUSTOMER.email, new RegExp(`Your estimate is ready: job card ${S.number}\\b.*\\(${S.plate}\\)`));
  expect(mail.html).toContain(S.number);
  // The customer sees one combined figure — never the internal line types.
  expect(mail.html).not.toContain('STORE_PART');
  // Notified exactly once — the button is gone.
  await expect(page.getByRole('button', { name: 'Send estimate', exact: true })).toHaveCount(0);
});

test('Finance records the 70% deposit — a double click records ONE payment — and work starts', async ({ page, request }) => {
  await as(page, 'finance-officer');
  await open(page, S.url);
  await expectStatus(page, 'Awaiting Customer Approval');
  const form = jcForm(page, 'Record payment');
  await form.locator('select').first().selectOption('DEPOSIT');
  await form.getByRole('button', { name: 'Record payment' }).dblclick();
  await expectStatus(page, 'In Progress');
  await page.reload();
  await expect(page.getByText('Deposit Met — Balance Pending').first()).toBeVisible();
  expect(await paymentsOn(S.id), 'payments recorded for one deposit').toBe(1);
  await latestMail(request, CUSTOMER.email, new RegExp(`Payment received: job card ${S.number}`));
  // Refresh after the submit does not record it again.
  await page.reload();
  expect(await paymentsOn(S.id)).toBe(1);
});

test('parts: technician requests → HOD approves → Store reserves → Store releases (stock moves, warranty issued)', async ({ page }) => {
  test.skip(!INVENTORY_ENABLED, INVENTORY_OFF);
  await as(page, 'store-manager');
  S.stockBefore = await readStock(page, S.partUrl);

  await as(page, 'technician');
  await open(page, S.url);
  await page.getByRole('link', { name: '+ Request Store Parts' }).click();
  await expect(page.getByRole('heading', { name: 'Request Store Parts' })).toBeVisible();
  await page.getByRole('button', { name: 'Raise Parts Request' }).click();
  await waitOutcome(page, /status=parts_requested/);
  await expectStatus(page, 'Awaiting Parts');
  await page.getByRole('link', { name: /^PRS-/ }).first().click();
  await page.waitForURL(/\/workshop\/parts-requests\//);
  S.prsUrl = new URL(page.url()).pathname;

  await test.step('the Workshop HOD (Manager) approves', async () => {
    await as(page, 'workshop-manager');
    await open(page, S.prsUrl);
    await page.getByRole('heading', { name: 'Workshop HOD Approval' }).locator('..').getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByText('Approved — now awaiting Store.')).toBeVisible();
  });
  await test.step('Store approves and reserves the stock', async () => {
    await as(page, 'store-manager');
    await open(page, S.prsUrl);
    await page.getByRole('button', { name: 'Approve & Reserve' }).click();
    await expect(page.getByText('Approved and stock reserved — now ready for release.')).toBeVisible();
    const s = await readStock(page, S.partUrl);
    expect(s.onHand).toBe(S.stockBefore.onHand);
    expect(s.reserved).toBe(S.stockBefore.reserved + 2);
  });
  await test.step('Store releases to the technician', async () => {
    await open(page, S.prsUrl);
    await page.getByRole('button', { name: 'Release', exact: true }).click();
    await expect(page.getByText('Released.', { exact: true })).toBeVisible();
    if (WARRANTY_ENABLED) await expect(page.getByText(/Warranties issued with this release/)).toBeVisible();
    const s = await readStock(page, S.partUrl);
    expect(s.onHand).toBe(S.stockBefore.onHand - 2);
    expect(s.reserved).toBe(S.stockBefore.reserved);
  });
  await test.step('the Job Card resumes and lists the part warranty', async () => {
    await open(page, S.url);
    await expectStatus(page, 'In Progress');
    if (WARRANTY_ENABLED) await expect(page.getByRole('heading', { name: 'Warranties issued' })).toBeVisible();
  });
});

test('the data-change journal records the part warranty issued with the release', async () => {
  test.skip(!INVENTORY_ENABLED || !WARRANTY_ENABLED, !INVENTORY_ENABLED ? INVENTORY_OFF : WARRANTY_OFF);
  const warranties = await db().warranty.findMany({ where: { jobCardId: S.id }, select: { id: true } });
  expect(warranties.length, 'a part warranty was issued').toBeGreaterThan(0);
  const rows = await db().auditLog.count({ where: { entityType: 'db:Warranty', action: 'data.create', metadata: { path: ['after', 'jobCardId'], equals: S.id } } });
  expect(rows, `journal rows for the warranties created for this Job Card${rows ? '' : ` — ${await journalDiagnosis(who('administrator').email)}`}`).toBe(warranties.length);
});

test('each journal row names the record it changed (the issued warranty)', async () => {
  test.skip(!INVENTORY_ENABLED || !WARRANTY_ENABLED, !INVENTORY_ENABLED ? INVENTORY_OFF : WARRANTY_OFF);
  const warranties = await db().warranty.findMany({ where: { jobCardId: S.id }, select: { id: true } });
  const linked = await db().auditLog.count({ where: { entityType: 'db:Warranty', entityId: { in: warranties.map((w) => w.id) } } });
  expect(linked, 'journal rows that name the issued warranties').toBe(warranties.length);
});

test('outside purchase: technician requests → Finance reviews → Manager approves → Finance disburses', async ({ page }) => {
  test.skip(!EXTERNAL_PROCUREMENT_ENABLED, EXTERNAL_PROCUREMENT_OFF);
  await as(page, 'technician');
  await open(page, S.url);
  await expect(page.getByRole('link', { name: '+ Request Procurement' })).toHaveAttribute('href', `${S.url}/request-procurement`);
  // open() waits for the page to settle, so the button is live before it is pressed.
  await open(page, `${S.url}/request-procurement`);
  await expect(page.getByRole('heading', { name: 'Request External Procurement' })).toBeVisible();
  await page.getByRole('button', { name: 'Raise Procurement Request' }).click();
  await waitOutcome(page, /status=procurement_requested/);
  await expectStatus(page, 'Awaiting Parts');
  await page.getByRole('link', { name: /^EPR-/ }).first().click();
  await page.waitForURL(/\/workshop\/external-procurement\//);
  S.eprUrl = new URL(page.url()).pathname;

  await as(page, 'finance-officer');
  await open(page, S.eprUrl);
  await expect(page.getByRole('heading', { name: 'Finance Review' })).toBeVisible();
  await page.getByRole('button', { name: 'Send to Manager' }).click();
  await expect(page.getByText('Sent to the Manager for approval.')).toBeVisible();

  await as(page, 'workshop-manager');
  await open(page, S.eprUrl);
  await page.getByRole('heading', { name: 'Manager Approval' }).locator('..').getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Approved — now awaiting Finance disbursement.')).toBeVisible();

  await as(page, 'finance-officer');
  await open(page, S.eprUrl);
  await page.locator('input[name="paymentMethod"]').fill('Cash');
  await page.locator('textarea[name="disbursementNotes"]').fill('Cash advance to the technician');
  await page.getByRole('button', { name: 'Disburse' }).click();
  await expect(page.getByText('Disbursed.', { exact: true })).toBeVisible();

  await open(page, S.url);
  await expectStatus(page, 'In Progress');
});

test('quality check → completed → ready; balance paid; close approved; vehicle checked out', async ({ page, request }) => {
  await as(page, 'technician');
  await open(page, S.url);
  await nextStep(page, 'Work done — send to quality check', 'Quality Check');
  // The technician cannot sign off their own work.
  await expect(page.locator('#status-panel').getByRole('button', { name: /Passed quality check/ })).toHaveCount(0);

  // The QC checklist (Stage 3) by the Manager, who closes and releases where the role is used.
  await as(page, SUPERMANAGER);
  await passQc(page, S.id);
  await open(page, S.url);
  await nextStep(page, 'Passed quality check — mark Completed', 'Completed');
  await nextStep(page, 'Mark Ready for Collection', 'Ready for Collection');
  await expect(page.getByText(/Next: collect the balance/)).toBeVisible();

  await as(page, 'finance-officer');
  await open(page, S.url);
  await recordPayment(page, 'REMAINING', 'CASH', 'Balance at collection');
  await expect(page.getByText('Paid in full — nothing further to record.')).toBeVisible();
  await expect(page.getByText('Payment Completed').first()).toBeVisible();
  expect(await paymentsOn(S.id)).toBe(2);
  await latestMail(request, CUSTOMER.email, new RegExp(`Payment received: job card ${S.number}`));

  await as(page, 'receptionist');
  await open(page, S.url);
  await page.getByRole('button', { name: 'Request close' }).click();
  await expect(page.getByText(/Close requested — waiting on a Manager.s approval\./)).toBeVisible();

  await as(page, 'workshop-manager');
  await open(page, S.url);
  await page.locator('#close-request').getByRole('button', { name: 'Approve close' }).click();
  await expectStatus(page, 'Closed');

  // Collection: the release is the MD's alone (Stage 3), on the release page, after QC passed and the payment.
  // The Manager closes but does not release unless the MD switches it on for the role.
  await open(page, S.url);
  await expect(page.getByRole('button', { name: 'Check out vehicle' })).toHaveCount(0);
  await expect(page.getByTestId('status-release-link')).toHaveCount(0);
  await open(page, `${S.url}/release`);
  await expect(page.getByRole('heading', { name: "You don't have access to this page" })).toBeVisible();

  // The MD is switched on for this step only, so the other specs' counts of who is told stay as they were.
  await db().user.updateMany({ where: { email: LIFE_MD.email }, data: { isActive: true } });
  try {
    await as(page, LIFE_MD);
    await open(page, S.url);
    // The MD's way in: "Release the vehicle" in the job timeline.
    await page.getByTestId('flow-release').click();
    await page.waitForURL(/\/release$/);
    const release = page.getByTestId('release-form');
    await expect(release.getByLabel('Name of the person collecting the vehicle')).toHaveValue(CUSTOMER.name);
    await release.getByRole('button', { name: 'Release the vehicle' }).click();
    await waitOutcome(page, /status=released/);
  } finally {
    await db().user.updateMany({ where: { email: LIFE_MD.email }, data: { isActive: false } });
  }
  await expect(statusPanel(page).locator('span').first()).toHaveText('Checked Out', { timeout: 30_000 });
  await expect(page.getByText(new RegExp(`Checked out on .* collected by ${CUSTOMER.name}`))).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Vehicle Collection Receipt' })).toBeVisible();
  // Nothing left to do on a checked-out Job Card.
  await expect(page.getByRole('button', { name: 'Request cancellation' })).toHaveCount(0);
});

test('Security lets the collected vehicle out through the gate', async ({ page }) => {
  test.skip(!SECURITY_ENABLED, SECURITY_OFF);
  await as(page, 'security-officer');
  await page.goto(`/security/vehicles?q=${encodeURIComponent(S.plate)}`);
  await expect(page.getByRole('heading', { name: 'Vehicles cleared to leave' })).toBeVisible();
  await page.getByRole('row').filter({ hasText: S.plate }).getByRole('link', { name: 'Confirm exit' }).click();
  await page.waitForURL(/\/security\/vehicles\/release\/job-card\//);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(S.plate);
  await expect(page.locator('input[name="collectedBy"]')).toHaveValue(CUSTOMER.name);
  await page.locator('input[name="notes"]').fill('Plate and VIN checked');
  await page.getByRole('button', { name: 'Confirm exit' }).click();
  await waitOutcome(page, /\/security\/vehicles\/exits\/[^/?]+\?status=vehicle_out/);
  await expect(page.getByText(/Exit recorded/)).toBeVisible();
});

test('the whole story is on the audit trail and in the Audit Logs', async ({ page }) => {
  await as(page, 'workshop-manager');
  await open(page, S.url);
  const trail = page.getByRole('heading', { name: 'Audit trail' }).locator('..');
  await trail.getByRole('button', { name: /^Show all/ }).click();
  for (const label of ['Job Card created', 'Job Card approved', /^Accepted by /, 'Estimate submitted for validation', 'Estimate approved by manager', 'Customer notified of approved estimate', 'Payment recorded', ...(INVENTORY_ENABLED ? ['Parts request released'] : []), 'Close requested', ...(SECURITY_ENABLED ? ['Left through the gate'] : [])]) {
    await expect(trail.getByText(label).first(), String(label)).toBeVisible();
  }
  await as(page, 'administrator');
  await expectAuditEntry(page, S.number);
  // The printable estimate opens for the customer copy.
  const res = await page.goto(`/print/job-cards/${S.id}/estimate?variant=client`);
  expect(res?.status()).toBeLessThan(400);
  await expect(page.getByText(S.number).first()).toBeVisible();
  expect(await db().jobCard.count({ where: { id: S.id, status: 'CHECKED_OUT' } })).toBe(1);
  // Exactly one estimate email for this Job Card. The plate is in the subject too: a Job Card number
  // comes round again after the test database is rebuilt, while the mailbox may still hold older runs' mail.
  expect(await countMail(page.request, CUSTOMER.email, new RegExp(`Your estimate is ready: job card ${S.number}\\b.*\\(${S.plate}\\)`))).toBe(1);
});
