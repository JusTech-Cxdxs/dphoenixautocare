import { test, expect, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { CUSTOMER, MASTER, ORGANISATION_SLUG, SOLO_OWNER } from './people';
import { countMail, noSidewaysScroll, signIn, waitOutcome } from './helpers';
import { db, freshVehicle } from './db';
import { jcForm } from './workflows';

/**
 * Part A: creating the first accounts, on an organisation with no Owner / MD.
 *
 *  1. The platform account appoints the Owner / MD (Organisation page); a
 *     one-time set-password link shows once; a second appointment is refused.
 *  2. The MD opens the link in a fresh browser, sets a password, signs in.
 *  3. The MD adds the Front Desk (Admin) with an on-screen link (no email);
 *     the Front Desk sets a password and signs in.
 *  4. The Front Desk adds a technician staff record (role from the picker),
 *     offered in a job card's technician picker; a forged role is refused.
 *  5. The platform account's Organisation check, and its "no access" pages.
 *
 * The seeded organisation's Owner / MD accounts are switched off for this
 * file and switched back on after; everything it makes is switched off at
 * the end, so the other specs see the organisation as before.
 */
test.describe.configure({ mode: 'serial' });

/**
 * Waits until React has taken over this element. A press before that is lost:
 * the server-rendered form does nothing until the page has hydrated.
 */
const reactReady = (l: Locator) => l.evaluate((el) => new Promise<void>((done) => { const t = setInterval(() => { if (Object.keys(el).some((k) => k.startsWith('__reactProps'))) { clearInterval(t); done(); } }, 50); }));

const SHOTS = process.env.PART_A_SHOTS ?? '';
const tag = Date.now().toString(36);
const MD = { name: `Ola Firstowner${tag}`, email: `first.md.${tag}@e2e.test`, phone: '0803 123 4567', password: 'First-Md-Pass-2026!' };
const DESK = { name: `Dami Firstdesk${tag}`, email: `first.desk.${tag}@e2e.test`, password: 'First-Desk-Pass-2026!' };
const TECH = `Kunle Firsttech${tag}`;
const TECH_LOGIN = `Sola Firstlogin${tag}`;
const TECH_LOGIN_EMAIL = `first.tech.${tag}@e2e.test`;
const MANAGER_REC = `Bode Firstmanager${tag}`;
const MANAGER_EMAIL = `first.manager.${tag}@e2e.test`;
const S = { link: '', newLink: '', deskLink: '', ownerIdsWereActive: [] as string[], realCustomerId: '', exampleCustomerId: '' };
const REAL_CUSTOMER = `Ademola Okonkwo${tag}`;
const EXAMPLE_CUSTOMER = { name: `Chinedu Okafor${tag}`, email: `chinedu.okafor.${tag}@example.com` };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}

async function platformContext(browser: Browser, phone = false): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext(phone ? PHONE : {});
  const page = await ctx.newPage();
  await signIn(page, MASTER.email, MASTER.password);
  return { ctx, page };
}

/** Open a staff record's "Change details or send an invitation" (a <details>), whatever state it is in. */
async function openRecord(row: Locator) {
  const details = row.locator('details').filter({ has: row.page().getByText('Change details or send an invitation') }).first();
  await expect(details).toBeVisible();
  await details.evaluate((d) => { (d as HTMLDetailsElement).open = true; });
  await expect(details.locator('input:not([type=hidden])').first()).toBeVisible();
}

/** Set a password from a one-time link in a fresh browser (nobody signed in), then sign in with it. */
async function setPasswordFromLink(browser: Browser, link: string, email: string, password: string, shotName?: string) {
  const ctx = await browser.newContext(PHONE);
  const page = await ctx.newPage();
  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Set your password' })).toBeVisible();
  if (shotName) await shot(page, shotName);
  await page.getByLabel('New password').fill(password);
  await page.getByLabel('Type it again').fill(password);
  const setIt = page.getByRole('button', { name: 'Set password' });
  await reactReady(setIt);
  await setIt.click();
  await page.waitForURL(/\/login\?reset=done/);
  await signIn(page, email, password);
  return { ctx, page };
}

test.beforeAll(async () => {
  const org = await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true } });
  // No active Owner / MD in the organisation for this file (put back after).
  const owners = await db().user.findMany({ where: { organisationId: org.id, isActive: true, roles: { some: { role: { slug: 'owner', organisationId: org.id } } } }, select: { id: true } });
  S.ownerIdsWereActive = owners.map((o) => o.id);
  await db().user.updateMany({ where: { id: { in: S.ownerIdsWereActive } }, data: { isActive: false } });
  await db().session.deleteMany({ where: { userId: { in: S.ownerIdsWereActive } } });
  // A real-looking customer (no test word, no test address): the Organisation check must only count it.
  S.realCustomerId = (await db().customer.create({ data: { organisationId: org.id, fullName: REAL_CUSTOMER, phone: '0803 555 0101' }, select: { id: true } })).id;
  // A real-looking customer typed with a placeholder example.com address: counted, never listed.
  S.exampleCustomerId = (await db().customer.create({ data: { organisationId: org.id, fullName: EXAMPLE_CUSTOMER.name, email: EXAMPLE_CUSTOMER.email }, select: { id: true } })).id;
});

test.afterAll(async () => {
  const mine = await db().user.findMany({ where: { OR: [{ email: { in: [MD.email, DESK.email, TECH_LOGIN_EMAIL, MANAGER_EMAIL] } }, { fullName: { in: [TECH, TECH_LOGIN, MANAGER_REC] } }, { fullName: { startsWith: `Race Firsttech${tag}` } }] }, select: { id: true } });
  await db().user.updateMany({ where: { id: { in: mine.map((m) => m.id) } }, data: { isActive: false } });
  await db().session.deleteMany({ where: { userId: { in: mine.map((m) => m.id) } } });
  await db().user.updateMany({ where: { id: { in: S.ownerIdsWereActive } }, data: { isActive: true } });
  if (S.realCustomerId) await db().customer.delete({ where: { id: S.realCustomerId } }).catch(() => undefined);
  if (S.exampleCustomerId) await db().customer.delete({ where: { id: S.exampleCustomerId } }).catch(() => undefined);
});

test('the platform account still has no access to people, customers, job cards or money', async ({ browser }) => {
  const { ctx, page } = await platformContext(browser);
  for (const url of ['/users', '/users/new', '/crm', '/workshop/job-cards', '/workshop/staff', '/workshop/refunds', '/analytics']) {
    await page.goto(url);
    await expect(page.getByRole('heading', { name: "You don't have access to this page" }), url).toBeVisible();
  }
  // With no Owner / MD yet, the refusal on Users and the dashboard point to Organisation → Owner / MD.
  for (const url of ['/users', '/users/new', '/dashboard']) {
    await page.goto(url);
    const pointer = page.getByTestId('no-owner-pointer');
    await expect(pointer, url).toContainText(/has no Owner \/ MD yet\.\s*Appoint one under Organisation → Owner \/ MD\./);
  }
  await page.getByTestId('no-owner-pointer').getByRole('link', { name: 'Organisation → Owner / MD' }).click();
  await expect(page).toHaveURL(/\/organisation#owner-md$/);
  await expect(page.getByTestId('owner-md-card').filter({ visible: true }).getByRole('heading', { name: /^Owner \/ MD of / })).toBeVisible();
  await ctx.close();
});

test('the platform account appoints the Owner / MD on a phone: the link shows once; a second appointment is refused', async ({ browser }) => {
  // A second window, open on the form before the appointment (desktop), to try again after it.
  const second = await platformContext(browser);
  await second.page.goto('/organisation');
  // (A streamed page briefly holds a hidden copy of the card: only the visible one counts.)
  await expect(second.page.getByTestId('appoint-owner').filter({ visible: true })).toBeVisible();

  const { ctx, page } = await platformContext(browser, true);
  await page.goto('/organisation');
  const card = page.getByTestId('owner-md-card').filter({ visible: true });
  await expect(card.getByRole('heading', { name: /^Owner \/ MD of / })).toBeVisible();
  const form = card.getByTestId('appoint-owner');
  await noSidewaysScroll(page);
  await card.scrollIntoViewIfNeeded();
  await shot(page, '01-appoint-form-phone');
  // Checked on the server: a bad phone, then an old switched-off account's email (never reused).
  await form.getByLabel('Full name').fill(MD.name);
  await form.getByLabel('Email').fill(MD.email);
  await form.getByLabel('Phone').fill('call me');
  await form.getByRole('button', { name: 'Appoint the Owner / MD' }).click();
  await expect(form.getByRole('alert')).toContainText('Phone number can only contain digits');
  await form.getByLabel('Email').fill(SOLO_OWNER.email);
  await form.getByLabel('Phone').fill(MD.phone);
  await form.getByRole('button', { name: 'Appoint the Owner / MD' }).click();
  await expect(form.getByRole('alert')).toContainText('switched off (a leftover). It is not reused');
  expect(await db().user.count({ where: { fullName: MD.name } })).toBe(0);

  await form.getByLabel('Email').fill(MD.email);
  await form.getByRole('button', { name: 'Appoint the Owner / MD' }).click();
  const shown = page.getByTestId('one-time-link');
  await expect(shown).toBeVisible();
  await expect(card.getByTestId('no-owner-yet')).toHaveCount(0);
  await expect(shown).toContainText("Open this on the MD's phone or computer so they set their own password. It works once and expires in 72 hours. It will not be shown again.");
  S.link = await shown.getByTestId('one-time-link-value').inputValue();
  expect(S.link).toMatch(/\/reset-password\/[A-Za-z0-9_-]{20,}/);
  expect(page.url()).not.toContain(S.link.split('/reset-password/')[1]!.split('?')[0]!);
  await noSidewaysScroll(page);
  await shown.scrollIntoViewIfNeeded();
  await shot(page, '02-one-time-link-phone');
  // The page updates itself within about 10 s of any change: the link must still be there afterwards.
  await page.waitForTimeout(15_000);
  await expect(shown).toBeVisible();
  expect(await shown.getByTestId('one-time-link-value').inputValue()).toBe(S.link);

  // The account: active, the Owner / MD role, a branch and an employee ID, an unusable password.
  const md = await db().user.findUniqueOrThrow({ where: { email: MD.email }, select: { id: true, isActive: true, hasLogin: true, branchId: true, employeeId: true, phone: true, lastLoginAt: true, roles: { select: { role: { select: { slug: true } } } }, accounts: { select: { providerId: true } } } });
  expect(md).toMatchObject({ isActive: true, hasLogin: true, phone: MD.phone, lastLoginAt: null });
  expect(md.branchId).toBeTruthy();
  expect(md.employeeId).toBeTruthy();
  expect(md.roles.map((r) => r.role.slug)).toEqual(['owner']);
  expect(md.accounts.map((a) => a.providerId)).toEqual(['credential']);
  // Audited: who, which organisation, the person; never the link or its token.
  const token = S.link.split('/reset-password/')[1]!.split('?')[0]!;
  const audit = await db().auditLog.findMany({ where: { entityId: md.id }, select: { action: true, metadata: true, userId: true } });
  expect(audit.map((a) => a.action)).toContain('organisation.owner_appointed');
  const appointed = audit.find((a) => a.action === 'organisation.owner_appointed')!;
  expect(appointed.metadata).toMatchObject({ email: MD.email, organisationId: expect.any(String) });
  expect(JSON.stringify(audit)).not.toContain(token);
  const anywhere = await db().$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint AS n FROM audit_logs WHERE metadata::text LIKE ${'%' + token + '%'}`;
  expect(Number(anywhere[0]!.n)).toBe(0);

  // Done: the card shows who holds the role, and no form.
  await shown.getByRole('button', { name: 'Done: I have copied it' }).click();
  await expect(card.getByTestId('owner-md-holders')).toContainText(MD.email);
  await expect(card).toContainText('people are managed by the MD');
  await expect(card.getByTestId('appoint-owner')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('one-time-link')).toHaveCount(0);
  expect(await page.content()).not.toContain(token);

  // The old form in the second window: refused on the server.
  const old = second.page.getByTestId('appoint-owner').filter({ visible: true });
  await old.getByLabel('Full name').fill('Second Owner');
  await old.getByLabel('Email').fill(`second.md.${tag}@e2e.test`);
  await old.getByLabel('Phone').fill('0803 999 0000');
  await old.getByRole('button', { name: 'Appoint the Owner / MD' }).click();
  await expect(old.getByRole('alert')).toContainText('already has an Owner / MD');
  expect(await db().user.count({ where: { email: `second.md.${tag}@e2e.test` } })).toBe(0);

  // A new link (desktop) for the MD who has not signed in yet: the first one stops working.
  await second.page.goto('/organisation');
  const newMdLink = second.page.getByRole('button', { name: `Get a new set-password link for ${MD.name}` });
  await reactReady(newMdLink);
  await newMdLink.click();
  const again = second.page.getByTestId('one-time-link');
  await expect(again).toBeVisible();
  S.newLink = await again.getByTestId('one-time-link-value').inputValue();
  expect(S.newLink).not.toBe(S.link);
  await noSidewaysScroll(second.page);
  expect(await db().auditLog.count({ where: { action: 'user.set_password_link_issued', entityId: md.id } })).toBe(1);
  await ctx.close();
  await second.ctx.close();
});

test('the MD opens the link in a fresh browser, sets a password, signs in and lands on the dashboard', async ({ browser }) => {
  // The first link was replaced: it no longer works.
  const stale = await browser.newContext();
  const sp = await stale.newPage();
  await sp.goto(S.link);
  await expect(sp.getByRole('heading', { name: 'This link can’t be used' })).toBeVisible();
  await stale.close();

  const { ctx, page } = await setPasswordFromLink(browser, S.newLink, MD.email, MD.password, '03-set-password-phone');
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByText(/Good (morning|afternoon|evening), Ola/).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('heading', { name: 'Loading…' })).toHaveCount(0);
  await noSidewaysScroll(page);
  await shot(page, '04-md-first-dashboard-phone');
  // He manages people now.
  await page.goto('/users');
  await expect(page.getByRole('heading', { name: 'Users', level: 1 })).toBeVisible();
  await ctx.close();

  // Single use: the link cannot be used again.
  const again = await browser.newContext();
  const ap = await again.newPage();
  await ap.goto(S.newLink);
  await expect(ap.getByRole('heading', { name: 'This link can’t be used' })).toBeVisible();
  await again.close();

  // Signed in: the platform account's card offers no new link any more.
  const platform = await platformContext(browser);
  await platform.page.goto('/organisation');
  await expect(platform.page.getByTestId('owner-md-holders').filter({ visible: true })).toContainText(MD.email);
  await expect(platform.page.getByRole('button', { name: /Get a new set-password link/ })).toHaveCount(0);
  await platform.page.goto('/dashboard');
  await expect(platform.page.getByText(/Good (morning|afternoon|evening)/).first()).toBeVisible({ timeout: 30_000 });
  await expect(platform.page.getByTestId('no-owner-pointer')).toHaveCount(0);
  await platform.ctx.close();
});

test('the MD adds the Front Desk (Admin) with an on-screen link; the Front Desk sets a password and signs in', async ({ browser, request }) => {
  const ctx = await browser.newContext(PHONE);
  const page = await ctx.newPage();
  await signIn(page, MD.email, MD.password);
  await page.goto('/users/new');
  const form = page.locator('#add-staff');
  await form.getByLabel('Full name').fill(DESK.name);
  await form.getByLabel('Job title').fill('Front office');
  await form.getByLabel('Work email').fill(DESK.email);
  await form.getByLabel('Show me a set-password link now (no email needed)').check();
  // A role typed but not picked from the list: refused, nobody is created.
  await form.getByRole('textbox', { name: 'First role' }).fill('Mechanic');
  await form.getByRole('textbox', { name: 'First role' }).press('Escape');
  await form.getByRole('button', { name: 'Add and show the link' }).click();
  await expect(form.getByRole('alert')).toContainText('Choose a role from the list.');
  expect(await db().user.count({ where: { email: DESK.email } })).toBe(0);
  await form.getByLabel('Full name').fill(DESK.name);
  await form.getByLabel('Work email').fill(DESK.email);
  await form.getByLabel('Show me a set-password link now (no email needed)').check();
  await form.getByRole('textbox', { name: 'First role' }).fill('Front Desk');
  await page.getByRole('option', { name: 'Front Desk (Admin)' }).first().click();
  await noSidewaysScroll(page);
  await shot(page, '05-users-new-role-picker-and-link-option-phone');
  await form.getByRole('button', { name: 'Add and show the link' }).click();
  const shown = page.getByTestId('one-time-link');
  await expect(shown).toBeVisible();
  await expect(shown).toContainText('It works once and expires in 72 hours. It will not be shown again.');
  const first = await shown.getByTestId('one-time-link-value').inputValue();
  // Still there after the page's own live update (within about 10 s of a change).
  await page.waitForTimeout(15_000);
  await expect(shown).toBeVisible();
  expect(await shown.getByTestId('one-time-link-value').inputValue()).toBe(first);
  const desk = await db().user.findUniqueOrThrow({ where: { email: DESK.email }, select: { id: true, hasLogin: true, roles: { select: { role: { select: { slug: true } } } } } });
  expect(desk.hasLogin).toBe(true);
  expect(desk.roles.map((r) => r.role.slug)).toEqual(['front-desk-admin']);
  // No email was needed (none sent).
  expect(await countMail(request, DESK.email, /./)).toBe(0);

  // On the person's card: "Get a new set-password link" (not signed in yet); the first link stops working.
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(`/users?q=${encodeURIComponent(DESK.email)}`);
  const cardItem = page.getByRole('listitem', { name: DESK.name });
  await cardItem.getByText('More actions…').click();
  const newDeskLink = cardItem.getByRole('button', { name: `Get a new set-password link for ${DESK.name}` });
  await reactReady(newDeskLink);
  await newDeskLink.click();
  await expect(cardItem.getByTestId('one-time-link')).toBeVisible();
  S.deskLink = await cardItem.getByTestId('one-time-link-value').inputValue();
  expect(S.deskLink).not.toBe(first);
  await ctx.close();

  const signedIn = await setPasswordFromLink(browser, S.deskLink, DESK.email, DESK.password);
  await expect(signedIn.page).toHaveURL(/\/dashboard/);
  await signedIn.ctx.close();
  expect(await db().auditLog.count({ where: { action: 'user.set_password_link_issued', entityId: desk.id } })).toBe(2);
});

test('the Front Desk adds a technician staff record with the role from the picker; a forged role is refused; the technician is offered on a job card', async ({ browser }) => {
  const ctx = await browser.newContext(PHONE);
  const page = await ctx.newPage();
  await signIn(page, DESK.email, DESK.password);
  await page.goto('/workshop/staff');
  // A streamed page briefly holds a hidden copy of the form and rows: act on the visible one only.
  const form = page.getByTestId('add-staff-record').filter({ visible: true });
  const roleSelect = form.getByTestId('staff-record-role');
  // Only real, switched-on roles the Front Desk may give: never the Owner / MD or Front Desk (Admin).
  await expect(roleSelect.locator('option', { hasText: 'Technician' })).toHaveCount(1);
  await expect(roleSelect.locator('option', { hasText: 'Owner / MD' })).toHaveCount(0);
  await expect(roleSelect.locator('option', { hasText: 'Front Desk (Admin)' })).toHaveCount(0);
  await form.getByLabel('Full name').fill(TECH);
  await roleSelect.selectOption({ label: 'Technician' });
  await form.getByLabel('Job title').fill('Auto electrician');
  await noSidewaysScroll(page);
  await shot(page, '06-staff-record-role-picker-phone');
  await form.getByRole('button', { name: 'Add the staff record' }).click();
  await waitOutcome(page, /status=record_added/);
  const row = page.getByTestId('staff-record').filter({ hasText: TECH, visible: true });
  await expect(row.getByTestId('staff-record-role-line')).toHaveText('Technician');
  const t = await db().user.findFirstOrThrow({ where: { fullName: TECH }, select: { hasLogin: true, roles: { select: { role: { select: { slug: true } } } }, employeeProfile: { select: { jobTitle: true } } } });
  expect(t.hasLogin).toBe(false);
  expect(t.roles.map((r) => r.role.slug)).toEqual(['technician']);
  expect(t.employeeProfile?.jobTitle).toBe('Auto electrician');

  // A forged role (the Owner / MD's, and a made-up one) is refused on the server, whatever the page sends.
  const org = await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true } });
  const ownerRole = await db().role.findUniqueOrThrow({ where: { organisationId_slug: { organisationId: org.id, slug: 'owner' } }, select: { id: true } });
  for (const [forged, message] of [[ownerRole.id, 'Only the MD gives the Owner / MD role'], ['typed-role-technician', 'Choose a role from the list.']] as const) {
    await page.goto('/workshop/staff');
    const f = page.getByTestId('add-staff-record').filter({ visible: true });
    await f.getByLabel('Full name').fill(`Forged Role${tag}`);
    await f.getByTestId('staff-record-role').evaluate((el, value) => {
      const s = el as HTMLSelectElement;
      const o = document.createElement('option');
      o.value = value; o.text = 'Forged';
      s.appendChild(o);
      s.value = value;
      s.dispatchEvent(new Event('change', { bubbles: true }));
    }, forged);
    await f.getByRole('button', { name: 'Add the staff record' }).click();
    await expect(f.getByRole('alert')).toContainText(message);
  }
  expect(await db().user.count({ where: { fullName: `Forged Role${tag}` } })).toBe(0);

  // A LOGIN from the Front Desk: the Technician role only (as before Part A). The MD gives other roles a login.
  const managerRole = await db().role.findUniqueOrThrow({ where: { organisationId_slug: { organisationId: org.id, slug: 'workshop-manager' } }, select: { id: true, name: true } });
  await page.goto('/workshop/staff');
  let f = page.getByTestId('add-staff-record').filter({ visible: true });
  await f.getByLabel('Full name').fill(TECH_LOGIN);
  await f.getByTestId('staff-record-role').selectOption({ label: 'Technician' });
  await f.getByLabel('Email').fill(TECH_LOGIN_EMAIL);
  await f.getByRole('button', { name: 'Add the staff record' }).click();
  await waitOutcome(page, /status=record_invite/);
  const tl = await db().user.findUniqueOrThrow({ where: { email: TECH_LOGIN_EMAIL }, select: { hasLogin: true, roles: { select: { role: { select: { slug: true } } } } } });
  expect(tl.hasLogin).toBe(true);
  expect(tl.roles.map((r) => r.role.slug)).toEqual(['technician']);
  // Manager is not offered to the Front Desk at all (round 2: no role wider than Technician, with or without a
  // login); forced anyway, with an email or without, the server refuses it and nothing is saved.
  const forceRole = async (form: Locator, value: string) => form.getByTestId('staff-record-role').evaluate((el, v) => {
    const sel = el as HTMLSelectElement;
    if (![...sel.options].some((o) => o.value === v)) { const o = document.createElement('option'); o.value = v; o.text = 'Forged'; sel.appendChild(o); }
    sel.value = v;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
  for (const email of [MANAGER_EMAIL, '']) {
    await page.goto('/workshop/staff');
    f = page.getByTestId('add-staff-record').filter({ visible: true });
    await expect(f.getByTestId('staff-record-role').locator(`option[value="${managerRole.id}"]`)).toHaveCount(0);
    await f.getByLabel('Full name').fill(MANAGER_REC);
    if (email) await f.getByLabel('Email').fill(email);
    await forceRole(f, managerRole.id);
    await f.getByRole('button', { name: 'Add the staff record' }).click();
    await expect(f.getByRole('alert')).toContainText(`Only the MD gives the ${managerRole.name} role: it can do more than a Technician.`);
  }
  expect(await db().user.count({ where: { OR: [{ email: MANAGER_EMAIL }, { fullName: MANAGER_REC }] } })).toBe(0);
  // A Manager record without a login, as the MD adds it (only the MD may).
  const mgr = await db().user.create({ data: { email: `mgr-${tag}@no-login.invalid`, fullName: MANAGER_REC, organisationId: org.id, accountType: 'EMPLOYEE', hasLogin: false, emailVerified: false, isActive: true }, select: { id: true } });
  await db().userRole.create({ data: { userId: mgr.id, roleId: managerRole.id } });
  await page.goto('/workshop/staff');
  // "Send the invitation" later: not offered for the Manager record, and refused if posted anyway.
  // (A streamed page briefly holds a hidden copy of each row: only the visible one counts.)
  const mgrRow = page.getByTestId('staff-record').filter({ hasText: MANAGER_REC, visible: true });
  await openRecord(mgrRow);
  await expect(mgrRow.getByTestId('staff-record-invite')).toHaveCount(0);
  await expect(mgrRow.getByTestId('staff-record-invite-md-only')).toContainText(`Only the MD can give a login with the ${managerRole.name} role`);
  await page.goto(`/workshop/staff?q=${encodeURIComponent(TECH)}`);
  const techRow = page.getByTestId('staff-record').filter({ hasText: TECH, visible: true });
  await openRecord(techRow);
  const invite = techRow.getByTestId('staff-record-invite');
  await invite.locator('input[name="userId"]').evaluate((el, id) => { (el as HTMLInputElement).value = id; }, mgr.id);
  await invite.getByLabel(`Email for ${TECH}`).fill(MANAGER_EMAIL);
  await invite.getByRole('button', { name: 'Send the invitation' }).click();
  await page.waitForURL(/error=/);
  expect(new URL(page.url()).searchParams.get('error')).toContain(`Only the MD can give a login with the ${managerRole.name} role`);
  expect((await db().user.findUniqueOrThrow({ where: { id: mgr.id }, select: { hasLogin: true } })).hasLogin).toBe(false);

  // Offered in the job card's technician picker; the Front Desk (not a technician) is not.
  await page.setViewportSize({ width: 1280, height: 860 });
  const { plate } = await freshVehicle('FAC');
  await page.goto('/workshop/job-cards');
  const jobForm = jcForm(page, 'Open Job Card');
  const reveal = page.getByRole('button', { name: 'Open a new Job Card' });
  if (await reveal.isVisible().catch(() => false)) {
    await expect(async () => {
      if (!(await jobForm.isVisible()) && (await reveal.isVisible())) await reveal.click();
      await expect(jobForm).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 30_000 });
  }
  await jobForm.getByPlaceholder('Search by name, email, or phone…').fill(CUSTOMER.name);
  await page.getByRole('option', { name: new RegExp(CUSTOMER.name) }).first().click();
  const vehicle = jobForm.locator('select[name="vehicleId"]');
  await expect(vehicle.locator('option', { hasText: plate })).toHaveCount(1);
  await vehicle.selectOption((await vehicle.locator('option', { hasText: plate }).first().getAttribute('value'))!);
  const pick = jobForm.locator('select[name="technicianId"]');
  await expect(pick.locator('option', { hasText: TECH })).toHaveCount(1);
  await expect(pick.locator('option', { hasText: DESK.name })).toHaveCount(0);
  await expect(pick.locator('option', { hasText: MD.name })).toHaveCount(0);
  await ctx.close();
});

test('a forged Manager role and an invitation sent at the same moment never give the Front Desk a Manager login', async ({ browser }) => {
  // The Front Desk has the record open in two tabs: in one they change the role to Manager, in the
  // other they send the invitation, and both are pressed at the same moment.
  const ctx = await browser.newContext();
  const tabA = await ctx.newPage();
  await signIn(tabA, DESK.email, DESK.password);
  const tabB = await ctx.newPage();
  const org = await db().organisation.findUniqueOrThrow({ where: { slug: ORGANISATION_SLUG }, select: { id: true } });
  const roleOf = (slug: string) => db().role.findUniqueOrThrow({ where: { organisationId_slug: { organisationId: org.id, slug } }, select: { id: true } });
  const tech = await roleOf('technician');
  const manager = await roleOf('workshop-manager');
  const hydrated = (l: Locator) => l.evaluate((el) => new Promise<void>((done) => { const t = setInterval(() => { if (Object.keys(el).some((k) => k.startsWith('__reactProps'))) { clearInterval(t); done(); } }, 50); }));
  const bad: string[] = [];
  for (let i = 0; i < 10; i++) {
    const name = `Race Firsttech${tag} ${i}`;
    const u = await db().user.create({ data: { email: `race-${tag}-${i}@no-login.invalid`, fullName: name, organisationId: org.id, accountType: 'EMPLOYEE', hasLogin: false, emailVerified: false, isActive: true }, select: { id: true } });
    await db().userRole.create({ data: { userId: u.id, roleId: tech.id } });
    const open = async (tab: Page) => {
      await tab.goto(`/workshop/staff?q=${encodeURIComponent(name)}`);
      const row = tab.getByTestId('staff-record').filter({ hasText: name }).filter({ visible: true });
      await expect(row).toHaveCount(1);
      await openRecord(row);
      return row;
    };
    const rowA = await open(tabA);
    const rowB = await open(tabB);
    const details = rowA.getByTestId('staff-record-details');
    const invite = rowB.getByTestId('staff-record-invite');
    await hydrated(details);
    await hydrated(invite);
    // Manager is not offered to the Front Desk (round 2): the forged choice is refused on the server whatever the timing.
    await details.locator('select[name="roleId"]').evaluate((el, v) => { const sel = el as HTMLSelectElement; const o = document.createElement('option'); o.value = v; o.text = 'Forged'; sel.appendChild(o); sel.value = v; }, manager.id);
    await invite.getByLabel(`Email for ${name}`).fill(`race.${tag}.${i}@e2e.test`);
    const delay = [0, 0, 5, 10, 20, 30, 40, 60, 80, 120][i]!;
    await Promise.all([
      invite.evaluate((f) => (f as HTMLFormElement).requestSubmit()),
      new Promise((r) => setTimeout(r, delay)).then(() => details.evaluate((f) => (f as HTMLFormElement).requestSubmit())),
    ]);
    const state = () => db().user.findUniqueOrThrow({ where: { id: u.id }, select: { hasLogin: true, roles: { select: { role: { select: { slug: true } } } } } });
    // Wait until at least one of the two has been saved (or 20 s), then a moment more for the other.
    await expect.poll(async () => (await state()).hasLogin, { timeout: 20_000 }).toBe(true).catch(() => undefined);
    await tabA.waitForTimeout(1500);
    const after = await state();
    const slugs = after.roles.map((r) => r.role.slug);
    if (after.hasLogin && slugs.some((x) => x !== 'technician')) bad.push(`${i}: login with ${slugs.join(',')}`);
    // The Front Desk never gives Manager, with or without a login; the invitation (Technician) goes through.
    if (slugs.includes('workshop-manager')) bad.push(`${i}: the Front Desk gave Manager (${after.hasLogin ? 'with' : 'without'} a login)`);
    if (!after.hasLogin) bad.push(`${i}: the invitation did not go through (${slugs.join(',')})`);
  }
  expect(bad, 'no Front Desk login with a role other than Technician').toEqual([]);
  await ctx.close();
});

test('the MD gives the Manager record a login (only the MD may)', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await signIn(page, MD.email, MD.password);
  await page.goto(`/workshop/staff?q=${encodeURIComponent(MANAGER_REC)}`);
  const row = page.getByTestId('staff-record').filter({ hasText: MANAGER_REC });
  await openRecord(row);
  await row.getByLabel(`Email for ${MANAGER_REC}`).fill(MANAGER_EMAIL);
  await row.getByRole('button', { name: 'Send the invitation' }).click();
  await waitOutcome(page, /status=record_invite/);
  const m = await db().user.findUniqueOrThrow({ where: { email: MANAGER_EMAIL }, select: { hasLogin: true, roles: { select: { role: { select: { slug: true } } } } } });
  expect(m.hasLogin).toBe(true);
  expect(m.roles.map((r) => r.role.slug)).toEqual(['workshop-manager']);
  await ctx.close();
});

test('the Organisation check shows the accounts and counts, read-only, and flags test leftovers', async ({ browser }) => {
  const { ctx, page } = await platformContext(browser, true);
  await page.goto('/organisation');
  // A click made while the page is still starting up can be lost: click again until it opens.
  await expect(async () => {
    if (!/\/organisation\/check/.test(page.url())) await page.getByRole('link', { name: 'Organisation check' }).click({ timeout: 5_000 });
    await expect(page).toHaveURL(/\/organisation\/check/, { timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByRole('heading', { name: 'Organisation check', level: 1 })).toBeVisible();
  const counts = page.getByTestId('check-counts');
  for (const label of ['Staff records', 'Customers', 'Vehicles', 'Job cards', 'Estimates', 'Invoices', 'Payments']) await expect(counts.getByText(label, { exact: true })).toBeVisible();
  const accounts = page.getByTestId('check-accounts');
  const mdRow = accounts.getByTestId('check-account').filter({ hasText: MD.email });
  await expect(mdRow).toContainText('Owner / MD');
  await expect(mdRow).toContainText('Has a login');
  await expect(mdRow.getByTestId('test-leftover')).toBeVisible();
  // A staff record without a login: its placeholder address is never shown or flagged.
  const techRow = accounts.getByTestId('check-account').filter({ hasText: TECH });
  await expect(techRow).toContainText('No login');
  await expect(techRow.getByTestId('test-leftover')).toHaveCount(0);
  // Customers: counted; only test leftovers are listed, never a real-looking customer.
  const leftovers = page.getByTestId('check-customers');
  await expect(leftovers.getByTestId('test-leftover').first()).toBeVisible();
  expect(await leftovers.locator('li').count()).toBe(await leftovers.getByTestId('test-leftover').count());
  await expect(page.locator('main')).not.toContainText(REAL_CUSTOMER);
  await expect(page.locator('main')).not.toContainText(EXAMPLE_CUSTOMER.name);
  await expect(page.locator('main')).not.toContainText(EXAMPLE_CUSTOMER.email);
  await expect(page.getByTestId('check-example-customers')).toContainText('an example.com address — not listed');
  // Read-only: no buttons to change or delete anything.
  await expect(page.locator('main').getByRole('button', { name: /delete|remove|clean/i })).toHaveCount(0);
  await expect(page.locator('main form')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('₦');
  await noSidewaysScroll(page);
  await shot(page, '07-organisation-check-phone');
  expect(await db().auditLog.count({ where: { action: 'organisation.check_viewed' } })).toBeGreaterThan(0);
  await ctx.close();

  // Nobody but the platform account opens it (the MD holds audit.view, but this is the platform's tool).
  const md = await browser.newContext();
  const mp = await md.newPage();
  await signIn(mp, MD.email, MD.password);
  await mp.goto('/organisation/check');
  await expect(mp.getByRole('heading', { name: "You don't have access to this page" })).toBeVisible();
  await mp.goto('/organisation');
  await expect(mp.getByTestId('owner-md-card')).toHaveCount(0);
  await md.close();
});
