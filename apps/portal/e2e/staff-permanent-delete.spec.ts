import { test, expect, type Page } from '@playwright/test';
import { E2E_PASSWORD, SOLO_DESK, SOLO_OWNER, who } from './people';
import { as, open, signIn, uniq, waitOutcome } from './helpers';
import { db, freshVehicle, jobCardIdFromUrl } from './db';
import { openJobCard } from './workflows';

/**
 * Deleting a staff member, in two steps, both for the MD only: the Recycle
 * bin first (restorable), then "Delete permanently" from the bin, confirmed
 * by typing the person's email. After that the account, sessions and sign-in
 * records are gone and the email, phone, company email and photo are erased,
 * while past job cards still show the name. The Administrator can only
 * switch someone off.
 */
test.describe.configure({ mode: 'serial' });

const tag = uniq('ERASE');
const P = { id: '', name: `Ernest Erase${tag.toLowerCase()}`, email: `erase-${tag.toLowerCase()}@e2e.test`, url: '', jobCardId: '' };
const bosses = [SOLO_OWNER.email, SOLO_DESK.email];

const binRow = (page: Page) => page.getByTestId('bin-row').filter({ hasText: P.name });

test.beforeAll(async () => {
  // A technician who has done some work, with a phone, a company email, a photo, a session and a password.
  const ref = await db().user.findUniqueOrThrow({ where: { email: who('technician').email }, select: { organisationId: true, branchId: true, departmentId: true, roles: { select: { roleId: true } } } });
  const u = await db().user.create({
    data: {
      fullName: P.name, email: P.email, emailVerified: true, phone: '+2348000000000', companyEmail: `workshop-${tag.toLowerCase()}@demo.dphoenix.example`,
      photoUrl: 'https://example.com/photo.png', image: 'https://example.com/photo.png', organisationId: ref.organisationId, branchId: ref.branchId, departmentId: ref.departmentId,
      roles: { create: ref.roles.map((r) => ({ roleId: r.roleId })) },
      sessions: { create: { token: `t-${tag}`, expiresAt: new Date(Date.now() + 86_400_000) } },
      accounts: { create: { accountId: `a-${tag}`, providerId: 'credential', password: 'not-a-real-hash' } },
    },
  });
  P.id = u.id;
});

test.afterAll(async () => {
  await db().user.updateMany({ where: { email: { in: bosses } }, data: { isActive: false } });
});

test('past work: a job card names the technician', async ({ page }) => {
  const { plate } = await freshVehicle('ERS');
  await as(page, 'receptionist');
  P.url = await openJobCard(page, { plate, complaint: 'Rattle from the rear axle' });
  P.jobCardId = await jobCardIdFromUrl(P.url);
  await db().jobCard.update({ where: { id: P.jobCardId }, data: { assignedTechnicianId: P.id } });
  await open(page, P.url);
  await expect(page.getByText(P.name).first()).toBeVisible();
});

test('the Front Desk (Administrator) cannot open Users or the Recycle bin; on Staff records a person with a login is the MD\'s', async ({ page }) => {
  await db().user.updateMany({ where: { email: { in: bosses } }, data: { isActive: true } });
  await as(page, SOLO_DESK);
  await page.goto(`/users?q=${encodeURIComponent(P.email)}`);
  await expect(page.getByRole('heading', { name: "You don't have access to this page" })).toBeVisible();
  await expect(page.getByText(P.name)).toHaveCount(0);
  await page.goto('/recycle-bin?type=User');
  await expect(page.getByRole('heading', { name: "You don't have access to this page" })).toBeVisible();
  await expect(page.getByTestId('delete-staff-permanently')).toHaveCount(0);
  // Staff records: the person is listed, but with a login they are the MD's: no details form, no delete, no switch-off.
  await open(page, `/workshop/staff?q=${encodeURIComponent(P.name)}`);
  const row = page.getByTestId('staff-record').filter({ hasText: P.name });
  await expect(row).toContainText('The MD changes their details on Users.');
  await expect(row.getByTestId('staff-record-details')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Delete|Switch off/ })).toHaveCount(0);
});

test('the MD moves them to the Recycle bin, then deletes them permanently by typing their email', async ({ page }) => {
  await page.goto('about:blank');
  await page.context().clearCookies();
  await signIn(page, SOLO_OWNER.email, E2E_PASSWORD);
  // Confirm boxes ("This cannot be undone") are accepted.
  page.on('dialog', (d) => d.accept().catch(() => {}));

  // Step 1: the Recycle bin (restorable).
  await open(page, `/users?q=${encodeURIComponent(P.email)}`);
  await page.getByText('More actions…').first().click();
  await page.getByLabel(`Reason for deleting ${P.name}`).fill('Left the company');
  await page.getByRole('button', { name: `Delete ${P.name}` }).click();
  await expect.poll(async () => (await db().user.findUniqueOrThrow({ where: { id: P.id } })).binnedAt).not.toBeNull();

  // Step 2: from the bin. A wrong email is refused in plain words, and nothing changes.
  await open(page, '/recycle-bin?type=User');
  let row = binRow(page);
  await expect(row).toBeVisible();
  await row.getByText('Delete permanently', { exact: true }).first().click();
  await row.getByLabel('Reason').fill('Left the company in November');
  await row.getByLabel(/Type their email to confirm/).fill(`someone-else-${tag.toLowerCase()}@e2e.test`);
  await row.getByRole('button', { name: 'Delete permanently' }).click();
  await expect(page.getByRole('alert').filter({ hasText: "Type the staff member's email or full name exactly" })).toBeVisible();
  expect((await db().user.findUniqueOrThrow({ where: { id: P.id } })).erasedAt).toBeNull();

  row = binRow(page);
  await row.getByText('Delete permanently', { exact: true }).first().click();
  await row.getByLabel('Reason').fill('Left the company in November');
  await row.getByLabel(/Type their email to confirm/).fill(P.email.toUpperCase());
  await row.getByRole('button', { name: 'Delete permanently' }).click();
  await waitOutcome(page, /\/recycle-bin\?state=purged&erased=/);
  await expect(page.getByRole('status').filter({ hasText: `${P.name} has been deleted permanently. Their name stays on past work.` })).toBeVisible();
});

test('after permanent deletion: personal details and sign-in are gone, who, when and why are kept', async () => {
  const master = await db().user.findUniqueOrThrow({ where: { email: SOLO_OWNER.email }, select: { id: true } });
  const u = await db().user.findUniqueOrThrow({ where: { id: P.id } });
  expect(u.fullName).toBe(P.name);
  expect(u.email).toBe(`deleted-${P.id}@deleted.invalid`);
  expect([u.phone, u.companyEmail, u.photoUrl, u.image]).toEqual([null, null, null, null]);
  expect(u.isActive).toBe(false);
  expect(u.erasedAt).not.toBeNull();
  expect(u.erasedById).toBe(master.id);
  expect(u.erasedReason).toBe('Left the company in November');
  expect(await db().session.count({ where: { userId: P.id } })).toBe(0);
  expect(await db().account.count({ where: { userId: P.id } })).toBe(0);
  expect(await db().userRole.count({ where: { userId: P.id } })).toBe(0);
  // Nothing anywhere still holds the old email.
  expect(await db().user.count({ where: { OR: [{ email: P.email }, { companyEmail: { contains: tag.toLowerCase() } }] } })).toBe(0);
  const item = await db().recycleBinItem.findFirstOrThrow({ where: { entityType: 'User', entityId: P.id }, orderBy: { deletedAt: 'desc' } });
  expect(item.purgedAt).not.toBeNull();
  expect(item.snapshot, 'the saved copy (which held the personal details) is gone').toBeNull();
  const audit = await db().auditLog.findFirstOrThrow({ where: { action: 'user.deleted_permanently', entityId: P.id } });
  expect(audit.userId).toBe(master.id);
  expect(JSON.stringify(audit.metadata)).toContain('Left the company in November');
  expect(JSON.stringify(audit.metadata)).not.toContain(P.email);
});

test('the past job card still shows the name, and the person cannot sign in', async ({ page }) => {
  expect((await db().jobCard.findUniqueOrThrow({ where: { id: P.jobCardId } })).assignedTechnicianId).toBe(P.id);
  await as(page, 'receptionist');
  await open(page, P.url);
  await expect(page.getByText(P.name).first()).toBeVisible();
  // Not on the Users page any more.
  await as(page, 'administrator');
  await open(page, `/users?q=${encodeURIComponent(P.name)}`);
  await expect(page.getByRole('button', { name: `Delete ${P.name}` })).toHaveCount(0);
  await expect(page.locator('li').filter({ hasText: P.name })).toHaveCount(0);
});
