'use server';

import { canRevealPrivate } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { randomBytes } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { prisma } from '@ejo/database';
import { authorize, getPrincipal } from '@/lib/authz/server';
import { writeAuditLog } from '@/lib/workshop-core';
import { lockRows } from '@/lib/integrity';
import { isUniqueClashOn, retryOnNumberClash } from '@/lib/integrity-core';
import { issueSetPasswordLink, nextEmployeeId, SET_PASSWORD_HOURS } from '@/lib/staff-onboarding';
import { cleanEmail, cleanName, cleanPhone } from '@/lib/crm';
import { friendlyError } from '@/lib/errors';
import { isNoLoginEmail } from '@/lib/staff-status';
import { customerLooksLikeTest, hasExampleAddress, looksLikeTestLeftover } from '@/lib/staff-roles';

/**
 * The platform account's two organisation tools (Organisation page):
 *
 *  1. "Owner / MD of <organisation>": appoint the organisation's first Owner /
 *     MD when it has none, and give them a one-time set-password link on
 *     screen (no email needed). The platform account never chooses or sees
 *     the password: the account starts with an unusable random one, and the
 *     MD sets their own from the link. People are managed by the MD from
 *     then on (the platform account still has no Users, customers, job cards
 *     or money: PLATFORM_KEYS).
 *  2. "Organisation check": read-only — the accounts, how many records there
 *     are, and only those customers, vehicles and job cards that look like
 *     test leftovers. Nothing is changed or deleted.
 *
 * The link is returned to the screen once and is never written to the audit
 * trail, a log or the page address; its token lives only in the auth
 * library's own verification table (lib/staff-onboarding.ts).
 */

const OWNER_SLUG = 'owner';

/** The organisation the platform account looks after here: its own (the one its Organisation page shows). */
async function platformOrganisation(where: string) {
  await authorize('platform.owner.appoint', undefined, where, 'Only the platform account can do this.');
  const p = await getPrincipal();
  // Belt and braces: the key is the platform account's alone (scopeFor), and so is this tool.
  if (!p.isSuperAdmin) throw new Error('Only the platform account can do this.');
  const me = await prisma.user.findUnique({ where: { id: p.userId }, select: { organisationId: true } });
  const org = me?.organisationId
    ? await prisma.organisation.findUnique({ where: { id: me.organisationId }, select: { id: true, name: true, slug: true, isDemo: true } })
    : null;
  if (!org) throw new Error('The platform account is not placed in an organisation, so there is nobody to appoint here.');
  return { p, org };
}

const activeOwnerWhere = (organisationId: string) => ({
  organisationId, isActive: true, hasLogin: true, binnedAt: null, erasedAt: null,
  roles: { some: { role: { slug: OWNER_SLUG, organisationId, isSuperAdmin: false } } },
});

export type OwnerCardData = {
  organisation: { id: string; name: string; isDemo: boolean };
  owners: { id: string; fullName: string; email: string; lastLoginAt: string | null; appointedHere: boolean }[];
  /** The form is shown only when nobody holds the role (and never for the demo organisation). */
  mayAppoint: boolean;
};

/** The card's contents: who holds the Owner / MD role now, and whether one may be appointed. */
/**
 * For the platform account only: its organisation's name when that
 * organisation has no active Owner / MD yet (and is not the demo), so the
 * dashboard and the "no access" page can point to Organisation → Owner / MD.
 * Anyone else, or an organisation with its MD: null. Never throws.
 */
export async function platformOwnerMissing(): Promise<{ organisationName: string } | null> {
  try {
    const p = await getPrincipal();
    if (!p.isSuperAdmin) return null;
    const me = await prisma.user.findUnique({ where: { id: p.userId }, select: { organisation: { select: { id: true, name: true, isDemo: true } } } });
    const org = me?.organisation;
    if (!org || org.isDemo) return null;
    const owners = await prisma.user.count({ where: activeOwnerWhere(org.id) });
    return owners ? null : { organisationName: org.name };
  } catch {
    return null;
  }
}

export async function getOwnerCard(): Promise<OwnerCardData> {
  const { org } = await platformOrganisation('organisation.owner_card');
  const owners = await prisma.user.findMany({ where: activeOwnerWhere(org.id), orderBy: { createdAt: 'asc' }, select: { id: true, fullName: true, email: true, lastLoginAt: true } });
  const appointed = owners.length
    ? new Set((await prisma.auditLog.findMany({ where: { action: 'organisation.owner_appointed', entityType: 'User', entityId: { in: owners.map((o) => o.id) } }, select: { entityId: true } })).map((a) => a.entityId))
    : new Set<string>();
  return {
    organisation: { id: org.id, name: org.name, isDemo: org.isDemo },
    owners: owners.map((o) => ({ id: o.id, fullName: o.fullName, email: o.email, lastLoginAt: o.lastLoginAt?.toISOString() ?? null, appointedHere: appointed.has(o.id) })),
    mayAppoint: owners.length === 0 && !org.isDemo,
  };
}

export type OwnerLinkState = { error: string | null; link?: string; hours?: number; name?: string; email?: string; values?: Record<string, string> };

/**
 * Appoint the organisation's Owner / MD: an active login with the Owner / MD
 * role, an employee ID and its branch, exactly as the MD's own Users form
 * makes a person (lib/actions/users-admin.ts createStaff) — then a one-time
 * set-password link (72 hours, works once) for the screen.
 */
export async function appointOwner(input: { fullName: string; email: string; phone: string }): Promise<{ link: string; hours: number; userId: string; name: string; email: string }> {
  const { p, org } = await platformOrganisation('organisation.appoint_owner');
  if (org.isDemo) throw new Error('The demo organisation already has its own MD. Appoint an Owner / MD only for a real organisation.');
  const fullName = cleanName(input.fullName, 'Full name');
  if (fullName.length < 2) throw new Error('Enter the Owner / MD’s full name.');
  const email = cleanEmail(input.email);
  if (isNoLoginEmail(email)) throw new Error('Enter the email address they will sign in with.');
  const phone = cleanPhone(input.phone, { required: true, label: 'Phone number' });

  const ownerRole = await prisma.role.findUnique({ where: { organisationId_slug: { organisationId: org.id, slug: OWNER_SLUG } }, select: { id: true, name: true, isSuperAdmin: true } });
  if (!ownerRole || ownerRole.isSuperAdmin) throw new Error(`${org.name} has no Owner / MD role yet. Ask for the roles to be set up first.`);
  // The organisation's oldest active branch (one workshop: its only one), as the Users form places a person.
  const branch = await prisma.branch.findFirst({ where: { businessUnit: { organisationId: org.id }, isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true } });
  if (!branch) throw new Error(`${org.name} has no branch yet. Add its branch first (Structure).`);

  // A clear word when the email is taken: an old, switched-off account is never silently reused.
  const clash = await prisma.user.findUnique({ where: { email }, select: { organisationId: true, isActive: true, binnedAt: true, erasedAt: true } });
  if (clash) {
    if (!clash.isActive || clash.binnedAt || clash.erasedAt) throw new Error('An old account with this email already exists and is switched off (a leftover). It is not reused: use a different email for the Owner / MD.');
    throw new Error('This email already belongs to an account. Use a different email for the Owner / MD.');
  }

  const unusable = await hashPassword(randomBytes(32).toString('hex'));
  const created = await retryOnNumberClash('employeeId', async () => {
    const employeeId = await nextEmployeeId(branch.id);
    return prisma.$transaction(async (tx) => {
      // Two appointments at the same moment: the second waits here and then finds the first.
      await lockRows(tx, 'role', [ownerRole.id]);
      const holder = await tx.user.findFirst({ where: activeOwnerWhere(org.id), select: { fullName: true } });
      if (holder) throw new Error(`${org.name} already has an Owner / MD (${holder.fullName}). People are managed by the MD.`);
      const user = await tx.user.create({
        data: { fullName, email, employeeId, phone, organisationId: org.id, branchId: branch.id, departmentId: null, isActive: true, hasLogin: true, accountType: 'EMPLOYEE' },
        select: { id: true, employeeId: true },
      });
      // Unusable until they set their own password from the link.
      await tx.account.create({ data: { userId: user.id, accountId: user.id, providerId: 'credential', password: unusable } });
      await tx.userRole.create({ data: { userId: user.id, roleId: ownerRole.id } });
      return user;
    });
  }).catch((err) => {
    if (isUniqueClashOn(err, 'email')) throw new Error('This email already belongs to an account. Use a different email for the Owner / MD.');
    throw err;
  });

  // Who appointed, which organisation, the new person — never a password or the link.
  await writeAuditLog({ userId: p.userId, action: 'organisation.owner_appointed', entityType: 'User', entityId: created.id, organisationId: org.id, metadata: { organisation: org.name, organisationId: org.id, person: fullName, email, employeeId: created.employeeId, setPasswordLink: 'shown on screen once' } });
  await writeAuditLog({ userId: p.userId, action: 'user.created', entityType: 'User', entityId: created.id, organisationId: org.id, metadata: { person: fullName, email, login: true, employeeId: created.employeeId, branchId: branch.id, role: ownerRole.name, by: 'platform account' } });
  await writeAuditLog({ userId: p.userId, action: 'user.role_assigned', entityType: 'User', entityId: created.id, organisationId: org.id, metadata: { person: fullName, role: ownerRole.name } });
  const link = await issueSetPasswordLink(created.id, SET_PASSWORD_HOURS);
  return { link, hours: SET_PASSWORD_HOURS, userId: created.id, name: fullName, email };
}

/**
 * "Get a new set-password link" for an Owner / MD the platform account
 * appointed who has not signed in yet (the link ran out, or was lost). Any
 * earlier link stops working.
 */
export async function newOwnerSetPasswordLink(userId: string): Promise<{ link: string; hours: number; name: string }> {
  const { p, org } = await platformOrganisation('organisation.owner_link');
  const user = await prisma.user.findFirst({ where: { id: String(userId).slice(0, 60), ...activeOwnerWhere(org.id) }, select: { id: true, fullName: true, email: true, lastLoginAt: true } });
  if (!user) throw new Error('That Owner / MD no longer exists or is switched off — refresh the page.');
  if (user.lastLoginAt) throw new Error(`${user.fullName} has already signed in. People, passwords included, are managed by the MD now (“Forgot password” on the sign-in page).`);
  const appointed = await prisma.auditLog.count({ where: { action: 'organisation.owner_appointed', entityType: 'User', entityId: user.id } });
  if (!appointed) throw new Error('Only an Owner / MD appointed here can be given a new link here.');
  const link = await issueSetPasswordLink(user.id, SET_PASSWORD_HOURS);
  await writeAuditLog({ userId: p.userId, action: 'user.set_password_link_issued', entityType: 'User', entityId: user.id, organisationId: org.id, metadata: { person: user.fullName, email: user.email, organisation: org.name, shown: 'on screen', hours: SET_PASSWORD_HOURS, earlierLinks: 'withdrawn' } });
  return { link, hours: SET_PASSWORD_HOURS, name: user.fullName };
}

/** The appoint form (useActionState): what was typed stays when something is wrong; the link comes back once. */
export async function appointOwnerAction(_prev: OwnerLinkState, formData: FormData): Promise<OwnerLinkState> {
  const v = (k: string) => String(formData.get(k) ?? '').trim();
  const values = { fullName: v('fullName'), email: v('email'), phone: v('phone') };
  try {
    const r = await appointOwner(values);
    return { error: null, link: r.link, hours: r.hours, name: r.name, email: r.email };
  } catch (err) {
    return { error: friendlyError(err, 'Could not appoint the Owner / MD.', 'first-owner'), values };
  }
}

/** The "Get a new set-password link" button (useActionState). */
export async function newOwnerLinkAction(_prev: OwnerLinkState, formData: FormData): Promise<OwnerLinkState> {
  try {
    const r = await newOwnerSetPasswordLink(String(formData.get('userId') ?? ''));
    return { error: null, link: r.link, hours: r.hours, name: r.name };
  } catch (err) {
    return { error: friendlyError(err, 'Could not make a new link.', 'first-owner') };
  }
}

// ── The Organisation check (read-only) ────────────────────────────────────

export type CheckAccount = { id: string; fullName: string; email: string; roles: string[]; isActive: boolean; hasLogin: boolean; inBin: boolean; lastLoginAt: string | null; createdAt: string; testHint: boolean };
export type CheckRow = { id: string; label: string; detail: string; createdAt: string; testHint: boolean };
export type OrganisationCheck = {
  organisation: { name: string; slug: string; isDemo: boolean };
  accounts: CheckAccount[];
  counts: { label: string; value: number }[];
  customers: CheckRow[];
  /** Customers with an example.com / example.org address (and no test word in the name): counted, never listed. */
  exampleAddressCustomers: number;
  vehicles: CheckRow[];
  jobCards: CheckRow[];
};

/**
 * What is in the platform account's organisation, read-only: every account
 * (never a password or token) and the number of records. Customers,
 * vehicles and job cards are counted only; of them, only rows that look like
 * test leftovers are listed (no real customer's details). No money amounts.
 * The view is recorded.
 */
export async function getOrganisationCheck(): Promise<OrganisationCheck> {
  const reveal = await canRevealPrivate();
  await authorize('audit.view', undefined, 'organisation.check');
  const { p, org } = await platformOrganisation('organisation.check');
  const id = org.id;
  const inOrgBranch = { branch: { businessUnit: { organisationId: id } } };
  const [users, staff, customers, vehicles, jobCards, estimates, invoices, payments, recentCustomers, recentVehicles, recentJobs, exampleCustomers] = await Promise.all([
    prisma.user.findMany({
      // Every account of the organisation; the platform account itself is not one of the business's people.
      where: { organisationId: id, NOT: { roles: { some: { role: { isSuperAdmin: true } } } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 500,
      select: { id: true, fullName: true, email: true, isActive: true, hasLogin: true, binnedAt: true, erasedAt: true, lastLoginAt: true, createdAt: true, roles: { select: { role: { select: { name: true } } } } },
    }),
    prisma.user.count({ where: { organisationId: id, accountType: 'EMPLOYEE', erasedAt: null, NOT: { roles: { some: { role: { isSuperAdmin: true } } } } } }),
    prisma.customer.count({ where: { organisationId: id } }),
    prisma.customerVehicle.count({ where: { customer: { organisationId: id } } }),
    prisma.jobCard.count({ where: inOrgBranch }),
    prisma.estimate.count({ where: { jobCard: inOrgBranch } }),
    prisma.invoice.count({ where: { organisationId: id } }),
    prisma.payment.count({ where: { OR: [{ jobCard: inOrgBranch }, { vehicleService: inOrgBranch }] } }),
    prisma.customer.findMany({ where: { organisationId: id }, orderBy: { createdAt: 'desc' }, take: 300, select: { id: true, fullName: true, email: true, createdAt: true } }),
    prisma.customerVehicle.findMany({ where: { customer: { organisationId: id } }, orderBy: { createdAt: 'desc' }, take: 300, select: { id: true, plateNumber: true, make: true, model: true, createdAt: true, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, email: true } } } }),
    prisma.jobCard.findMany({ where: inOrgBranch, orderBy: { createdAt: 'desc' }, take: 300, select: { id: true, jobNumber: true, status: true, createdAt: true, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, email: true } } } }),
    // Customers with an example.com / example.org address: counted only (a placeholder may stand for a real customer).
    prisma.customer.findMany({ where: { organisationId: id, OR: [{ email: { endsWith: '@example.com', mode: 'insensitive' } }, { email: { endsWith: '@example.org', mode: 'insensitive' } }] }, take: 5000, select: { email: true, fullName: true } }),
  ]);
  await writeAuditLog({ userId: p.userId, action: 'organisation.check_viewed', entityType: 'Organisation', entityId: id, organisationId: id, metadata: { organisation: org.name, accounts: users.length } });
  const shownEmail = (e: string, hasLogin: boolean) => (!hasLogin && isNoLoginEmail(e) ? '' : e);
  return {
    organisation: { name: org.name, slug: org.slug, isDemo: org.isDemo },
    accounts: users.map((u) => {
      const email = u.erasedAt ? '' : shownEmail(u.email, u.hasLogin);
      return { id: u.id, fullName: u.fullName, email, roles: u.roles.map((r) => r.role.name), isActive: u.isActive, hasLogin: u.hasLogin, inBin: Boolean(u.binnedAt), lastLoginAt: u.lastLoginAt?.toISOString() ?? null, createdAt: u.createdAt.toISOString(), testHint: looksLikeTestLeftover(email, u.fullName) };
    }),
    counts: [
      { label: 'Staff records', value: staff },
      { label: 'Customers', value: customers },
      { label: 'Vehicles', value: vehicles },
      { label: 'Job cards', value: jobCards },
      { label: 'Estimates', value: estimates },
      { label: 'Invoices', value: invoices },
      { label: 'Payments', value: payments },
    ],
    // Customers' personal details are not the platform account's to see: only rows that look like test
    // leftovers (test data) are listed, at most 20 from the newest 300; real-looking rows only count.
    exampleAddressCustomers: exampleCustomers.filter((c: { email: string | null; fullName: string }) => hasExampleAddress(c.email) && !customerLooksLikeTest(c.email, c.fullName)).length,
    customers: recentCustomers.map((c) => ({ id: c.id, label: c.fullName, detail: c.email ?? '', createdAt: c.createdAt.toISOString(), testHint: customerLooksLikeTest(c.email, c.fullName) })).filter((r) => r.testHint).slice(0, 20),
    vehicles: recentVehicles.map((v) => ({ id: v.id, label: v.plateNumber ?? 'No plate', detail: [[v.make, v.model].filter(Boolean).join(' '), customerName(v.customer, reveal)].filter(Boolean).join(' · '), createdAt: v.createdAt.toISOString(), testHint: customerLooksLikeTest(v.customer.email, `${customerName(v.customer, reveal)} ${v.plateNumber ?? ''}`) })).filter((r) => r.testHint).slice(0, 20),
    jobCards: recentJobs.map((j) => ({ id: j.id, label: j.jobNumber, detail: [customerName(j.customer, reveal), j.status.replace(/_/g, ' ').toLowerCase()].join(' · '), createdAt: j.createdAt.toISOString(), testHint: customerLooksLikeTest(j.customer.email, customerName(j.customer, reveal)) })).filter((r) => r.testHint).slice(0, 20),
  };
}
