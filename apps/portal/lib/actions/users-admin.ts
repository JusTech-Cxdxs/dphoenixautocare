'use server';

import { forgetRequestMemo } from '@/lib/request-memo';
import { lockRows } from '@/lib/integrity';
import { isUniqueClashOn, retryOnNumberClash } from '@/lib/integrity-core';
import { after } from 'next/server';
import { issueSetPasswordLink, nextEmployeeId, sendStaffAccessEmail, setPasswordLinkForWhatsApp, SET_PASSWORD_HOURS } from '@/lib/staff-onboarding';
import { frontDeskMayGiveRole, loginRoleRefusal, roleRefusal, noWiderThanTechnician } from '@/lib/staff-roles';
import { revalidatePath } from 'next/cache';
import { prisma, type Prisma } from '@ejo/database';
import { clampPaging, type Paging } from '@/lib/list-paging';
import { writeAuditLog } from '@/lib/workshop-core';
import { eraseStaffAccount } from '@/lib/staff-delete';
import { allows, authorize, getPrincipal, inMyOrganisation, refuseDuringAssist } from '@/lib/authz/server';
import { ACCESS_GRANT_KEYS, decide, roleInUse, scopeFor } from '@/lib/authz/catalogue';
import { whatsAppNumber, whatsAppShareUrlFor } from '@ejo/utils/whatsapp';
import { staffSetPasswordMessage } from '@/lib/staff-whatsapp';
import { friendlyError } from '@/lib/errors';
import type { WhatsAppPrepared } from '@/lib/actions/whatsapp';
import { featureOn } from '@/lib/modules';
import { moveStaffToBin } from '@/lib/recycle-bin/server';
import { roleShown } from '@/lib/edition';
import { hashPassword } from 'better-auth/crypto';
import { randomBytes } from 'node:crypto';
import { sendEmail } from '@/lib/email';
import { portalBaseUrl } from '@/lib/portal-url';
import { logFailure } from '@/lib/log';
import { renderWorkflowNoticeEmail } from '@/lib/email-templates/workflow-notice';
import { portalConfig } from '@/lib/site-config';
import { isNoLoginEmail, NO_LOGIN_DOMAIN, staffStatusLabel, VERIFIED_STAFF_WHERE } from '@/lib/staff-status';

export type AdminUserRow = { id: string; fullName: string; email: string; companyEmail: string | null; employeeId: string | null; phone: string | null; secondPhone: string | null; address: string | null; jobTitle: string | null; isActive: boolean; hasLogin: boolean; /** Verified or Not verified (lib/staff-status.ts), with the reason. */ verification: { label: 'Verified' | 'Not verified'; hint: string }; accessGrants: string[]; branch: string | null; department: string | null; departmentId: string | null; roles: { id: string; name: string; isPlatform: boolean }[];
  /** Has a login but has never signed in: a new one-time set-password link can be shown on screen for them. */
  neverSignedIn: boolean };
export type AssignableRole = { id: string; name: string; isPlatform: boolean; slug: string };

async function actorOrg() {
  const p = await getPrincipal();
  const me = await prisma.user.findUnique({ where: { id: p.userId }, select: { organisationId: true } });
  // Headquarters administrators manage the whole organisation; a Branch
  // Administrator only their own branch. Decided by the scope held, whatever
  // role gave it: a custom role granted user management on the Roles page
  // manages only its own branch.
  const branchOnly = !p.isSuperAdmin && scopeFor(p, 'admin.users.manage') === 'BRANCH' ? (p.branchId ?? '__no_branch__') : null;
  return { p, organisationId: me?.organisationId ?? null, branchOnly };
}

/** The roles an organisation has switched on besides the edition's own two (Roles → Other roles). */
async function extraRolesOf(organisationId: string | null): Promise<string[] | null> {
  if (!organisationId) return null;
  return (await prisma.organisation.findUnique({ where: { id: organisationId }, select: { extraRoles: true } }))?.extraRoles ?? [];
}
/** Offered in a role picker: switched on for the organisation (the platform team, who belong to none, see every role). */
const offered = (slug: string, extra: string[] | null) => extra === null || roleInUse(slug, extra);

/** Roles only headquarters (or the platform team) may hand out — no one can make themselves or a colleague an administrator from a branch. */
const ADMIN_ROLE_SLUGS = ['administrator', 'branch-administrator'];

/** Users of the person's organisation (search by name, email or employee ID). */
export type UserFilters = { status?: string; branchId?: string; roleId?: string; departmentId?: string; /** Every matching person (an export). */ all?: boolean; /** One page, read from the database (the Users page): `total` is every match. */ paging?: Paging };
export type UserCounts = { total: number; active: number; off: number; withoutId: number; notVerified: number };

export async function listUsersForAdmin(q?: string, filters: UserFilters = {}): Promise<{ users: AdminUserRow[]; roles: AssignableRole[]; isPlatformTeam: boolean; isMd: boolean; me: string; counts: UserCounts; total: number; paging: Paging | null }> {
  await authorize('admin.users.manage', undefined, 'users.list');
  const { p, organisationId, branchOnly } = await actorOrg();
  const term = q?.trim().slice(0, 80);
  // Everyone this administrator manages (the platform team is invisible to organisations).
  // Accounts in the Recycle bin are left out (restore them there).
  const scope = { binnedAt: null, ...(organisationId ? { organisationId } : {}), ...(branchOnly ? { branchId: branchOnly } : {}), ...(p.isSuperAdmin ? {} : { NOT: { roles: { some: { role: { isSuperAdmin: true } } } } }) };
  const extra = await extraRolesOf(organisationId);
  // Each figure at the top of the Users page opens exactly the people it counts.
  const status = filters.status === 'active' ? { isActive: true } : filters.status === 'off' ? { isActive: false } : filters.status === 'no-id' ? { employeeId: null, branchId: { not: null } } : filters.status === 'verified' ? { ...VERIFIED_STAFF_WHERE } : filters.status === 'not-verified' ? { isActive: true, NOT: { ...VERIFIED_STAFF_WHERE } } : {};
  // A branch asked for, or the branch lens (headquarters looking at one branch).
  const wanted = filters.branchId || p.lensBranchId || '';
  const branch = wanted && !branchOnly ? { branchId: wanted.slice(0, 40) } : {};
  const role = filters.roleId ? { roles: { some: { roleId: filters.roleId.slice(0, 40) } } } : {};
  const dept = filters.departmentId ? { departmentId: filters.departmentId.slice(0, 40) } : {};
  // The platform team is invisible to organisations.
  const where: Prisma.UserWhereInput = { ...scope, ...status, ...branch, ...role, ...dept, ...(term ? { OR: [{ fullName: { contains: term, mode: 'insensitive' } }, { email: { contains: term, mode: 'insensitive' } }, { employeeId: { contains: term, mode: 'insensitive' } }] } : {}) };
  // One page from the database, with the real total (a page past the end moves back to the last one).
  const total = await prisma.user.count({ where });
  const paging = filters.paging ? clampPaging(filters.paging, total) : null;
  const [users, roles, byActive, withoutId, notVerified] = await Promise.all([
    prisma.user.findMany({
      where,
      orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
      skip: paging ? paging.skip : 0,
      take: paging ? paging.take : filters.all ? 20_000 : 300,
      select: { id: true, fullName: true, email: true, emailVerified: true, companyEmail: true, employeeId: true, phone: true, isActive: true, hasLogin: true, lastLoginAt: true, accessGrants: true, employeeProfile: { select: { jobTitle: true, secondPhone: true, address: true } }, departmentId: true, branch: { select: { name: true } }, department: { select: { name: true } }, roles: { select: { role: { select: { id: true, name: true, isSuperAdmin: true } } } } },
    }),
    prisma.role.findMany({ where: { ...(organisationId ? { organisationId } : {}), ...(branchOnly ? { slug: { notIn: ADMIN_ROLE_SLUGS } } : {}) }, orderBy: { name: 'asc' }, select: { id: true, name: true, slug: true, isSuperAdmin: true } }),
    prisma.user.groupBy({ by: ['isActive'], where: scope, _count: { _all: true } }),
    prisma.user.count({ where: { ...scope, employeeId: null, branchId: { not: null } } }),
    prisma.user.count({ where: { ...scope, isActive: true, NOT: { ...VERIFIED_STAFF_WHERE } } }),
  ]);
  const active = byActive.find((r: { isActive: boolean }) => r.isActive)?._count._all ?? 0;
  const off = byActive.find((r: { isActive: boolean }) => !r.isActive)?._count._all ?? 0;
  return {
    me: p.userId,
    isPlatformTeam: p.isSuperAdmin,
    isMd: p.roleSlugs.includes('owner'),
    total,
    paging,
    counts: { total: active + off, active, off, withoutId, notVerified },
    users: users.map((u: (typeof users)[number]) => ({ id: u.id, fullName: u.fullName, email: u.hasLogin || !isNoLoginEmail(u.email) ? u.email : '', companyEmail: u.companyEmail, employeeId: u.employeeId, phone: u.phone, secondPhone: u.employeeProfile?.secondPhone ?? null, address: u.employeeProfile?.address ?? null, jobTitle: u.employeeProfile?.jobTitle ?? null, isActive: u.isActive, hasLogin: u.hasLogin, verification: staffStatusLabel(u), accessGrants: u.accessGrants, branch: u.branch?.name ?? null, department: u.department?.name ?? null, departmentId: u.departmentId, roles: u.roles.map((r: { role: { id: string; name: string; isSuperAdmin: boolean } }) => ({ id: r.role.id, name: r.role.name, isPlatform: r.role.isSuperAdmin })), neverSignedIn: u.hasLogin && !u.lastLoginAt })),
    // Organisation administrators never see the platform role as an option.
    // …and, with Store, Warranty or the plant off, never a role that only does that work (holders keep theirs).
    roles: roles.filter((r: { isSuperAdmin: boolean; slug: string }) => (p.isSuperAdmin || !r.isSuperAdmin) && roleShown(r.slug) && (r.isSuperAdmin || offered(r.slug, extra))).map((r: { id: string; name: string; slug: string; isSuperAdmin: boolean }) => ({ id: r.id, name: r.name, slug: r.slug, isPlatform: r.isSuperAdmin })),
  };
}

async function checkPair(userId: string, roleId: string) {
  const { p, organisationId, branchOnly } = await actorOrg();
  const [user, role] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { id: true, fullName: true, email: true, organisationId: true, branchId: true, roles: { select: { role: { select: { isSuperAdmin: true } } } } } }),
    prisma.role.findUnique({ where: { id: roleId }, select: { id: true, name: true, slug: true, isSuperAdmin: true, organisationId: true } }),
  ]);
  if (!user || !role) throw new Error('That person or role no longer exists — refresh the page.');
  if (!p.isSuperAdmin && (user.organisationId !== organisationId || role.organisationId !== organisationId)) throw new Error('You can only manage people and roles in your own organisation.');
  if (role.isSuperAdmin && !p.isSuperAdmin) throw new Error('Only the platform team can grant or remove the Master Administrator role.');
  if (branchOnly && user.branchId !== branchOnly) throw new Error('You can only manage the people of your own branch.');
  if (branchOnly && ADMIN_ROLE_SLUGS.includes(role.slug)) throw new Error('Administrator roles are given by headquarters.');
  if (userId === p.userId) throw new Error('You cannot change your own roles — ask another administrator.');
  // Only an Organisation Administrator gives or takes the Administrator role (an IT administrator, for example, cannot).
  if (role.slug === 'administrator' && !p.isSuperAdmin && !p.roleSlugs.includes('administrator')) throw new Error('Only an Organisation Administrator can give or remove the Administrator role.');
  // Only the Owner / MD (or the platform team) makes someone else an Owner / MD, or takes that role away.
  if (role.slug === 'owner' && !p.isSuperAdmin && !p.roleSlugs.includes('owner')) throw new Error('Only the Owner / MD can give or remove the Owner / MD role.');
  const targetIsPlatform = user.roles.some((r: { role: { isSuperAdmin: boolean } }) => r.role.isSuperAdmin);
  if (targetIsPlatform && !p.isSuperAdmin) throw new Error('That person no longer exists — refresh the page.');
  // The platform OWNER (PLATFORM_OWNER_EMAIL) can only be changed by the owner — not even by other platform-team members.
  const owner = process.env.PLATFORM_OWNER_EMAIL?.trim().toLowerCase();
  if (owner && user.email.toLowerCase() === owner) {
    const actor = await prisma.user.findUnique({ where: { id: p.userId }, select: { email: true } });
    if (actor?.email.toLowerCase() !== owner) throw new Error("The platform owner's account can only be changed by the owner.");
  }
  return { p, user, role };
}

/** Give a person a role. The Master role needs the platform team AND the database marker (v22). */
export async function assignRole(userId: string, roleId: string): Promise<void> {
  await authorize('admin.users.manage', undefined, 'users.assignRole');
  const { p, user, role } = await checkPair(userId, roleId);
  if (!role.isSuperAdmin && !offered(role.slug, await extraRolesOf(role.organisationId))) throw new Error(`${role.name} is switched off. Switch it on first (Roles → Other roles).`);
  const exists = await prisma.userRole.findUnique({ where: { userId_roleId: { userId, roleId } }, select: { id: true } });
  if (exists) return;
  try {
    if (role.isSuperAdmin) {
      // Verified platform team → set the database's platform-owner marker for this one transaction.
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL ejo.platform_owner_grant = 'on'`;
        await tx.userRole.create({ data: { userId, roleId } });
      });
    } else {
      await prisma.userRole.create({ data: { userId, roleId } });
    }
  } catch (err) {
    // Two administrators gave the same role at the same moment: it is given — done.
    if (isUniqueClashOn(err, 'userId') || isUniqueClashOn(err, 'roleId')) return;
    throw err;
  }
  await writeAuditLog({ userId: p.userId, action: 'user.role_assigned', entityType: 'User', entityId: userId, metadata: { person: user.fullName, role: role.name } });
  // The person is told, with their full, current access (after the response).
  after(() => sendStaffAccessEmail(userId, 'updated', `You were given the role ${role.name}.`).then(() => undefined));
  revalidatePath('/users');
  forgetRequestMemo();
}

/** Remove a role from a person. The last platform-team member can never be removed. */
export async function removeRole(userId: string, roleId: string): Promise<void> {
  await authorize('admin.users.manage', undefined, 'users.removeRole');
  const { p, user, role } = await checkPair(userId, roleId);
  // Counted and removed with the role locked: two administrators removing
  // each other at the same moment can never leave the platform with no
  // Master Administrator, or an organisation with no Administrator.
  const removed = await prisma.$transaction(async (tx) => {
    await lockRows(tx, 'role', [roleId]);
    if (role.isSuperAdmin && (await tx.userRole.count({ where: { roleId } })) <= 1) throw new Error('This is the last Master Administrator — the platform must always have one.');
    // Everyone keeps at least one role (it decides what they may do and which lists offer them).
    await lockRows(tx, 'user', [userId]);
    const held = await tx.userRole.findMany({ where: { userId }, select: { roleId: true } });
    if (held.some((h: { roleId: string }) => h.roleId === roleId) && held.length <= 1) throw new Error('Everyone needs at least one role. Add the new role first, then remove this one.');
    // Only when it would leave no ACTIVE Administrator: taking the role from a
    // deactivated former administrator is always fine.
    if (role.slug === 'administrator') {
      const target = await tx.user.findUnique({ where: { id: userId }, select: { isActive: true } });
      const othersActive = await tx.userRole.count({ where: { roleId, userId: { not: userId }, user: { isActive: true } } });
      if (target?.isActive && othersActive === 0) {
        throw new Error('This is the organisation\'s last active Administrator — give the role to someone else first.');
      }
    }
    return (await tx.userRole.deleteMany({ where: { userId, roleId } })).count;
  });
  if (removed === 0) return;
  await writeAuditLog({ userId: p.userId, action: 'user.role_removed', entityType: 'User', entityId: userId, metadata: { person: user.fullName, role: role.name } });
  after(() => sendStaffAccessEmail(userId, 'updated', `The role ${role.name} was removed from your account.`).then(() => undefined));
  revalidatePath('/users');
  forgetRequestMemo();
}

// ── Adding people and switching them off ────────────────────────────────

export type StaffPlacement = { branches: { id: string; name: string }[]; departments: { id: string; name: string; branchId: string }[]; branchLocked: string | null };

/** Where a new person can be placed by this administrator: their
 * organisation's branches (a Branch Administrator: only their own). */
/** The roles an administrator may give a new person (no platform roles; a Branch Administrator: no administrator roles). */
export async function rolesForNewStaff(): Promise<AssignableRole[]> {
  await authorize('admin.users.manage', undefined, 'users.roles_for_new');
  const { organisationId, branchOnly } = await actorOrg();
  const roles = await prisma.role.findMany({ where: { organisationId: organisationId ?? '__none__', isSuperAdmin: false, ...(branchOnly ? { slug: { notIn: ADMIN_ROLE_SLUGS } } : {}) }, orderBy: { name: 'asc' }, select: { id: true, name: true, slug: true } });
  // With Store, Warranty or the plant off, the roles that only do that work are not offered.
  const extra = await extraRolesOf(organisationId);
  return roles.filter((r: { slug: string }) => roleShown(r.slug) && offered(r.slug, extra)).map((r: { id: string; name: string; slug: string }) => ({ id: r.id, name: r.name, slug: r.slug, isPlatform: false }));
}

export async function staffPlacementOptions(): Promise<StaffPlacement> {
  await authorize('admin.users.manage', undefined, 'users.placement');
  const { p, organisationId, branchOnly } = await actorOrg();
  const inOrg = p.isSuperAdmin && !organisationId ? {} : { businessUnit: { organisationId: organisationId ?? '__none__' } };
  const branches = await prisma.branch.findMany({ where: { ...inOrg, ...(branchOnly ? { id: branchOnly } : {}) }, orderBy: { name: 'asc' }, select: { id: true, name: true } });
  const departments = await prisma.department.findMany({ where: { branchId: { in: branches.map((b: { id: string }) => b.id) }, isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, branchId: true } });
  return { branches, departments, branchLocked: branchOnly };
}

export type NewStaffInput = { fullName: string; email?: string; companyEmail?: string; phone?: string; secondPhone?: string; address?: string; jobTitle?: string; branchId?: string; departmentId?: string; roleId?: string;
  /** Several roles at once (a person who does more than one job): each is checked as roleId is. */
  roleIds?: string[];
  /** Give the person a login now (a welcome email with a set-password link). Off: a staff record only. Default on. */
  giveLogin?: boolean;
  /** With a login: show a one-time set-password link on screen now instead of emailing the welcome (no email needed). */
  showLink?: boolean };

/** What adding a person gives back. `setPasswordLink` only when the link was asked for on screen: shown once, never stored or logged. */
export type NewStaffResult = { id: string; employeeId: string; emailSent: boolean; login: boolean; setPasswordLink?: string; linkHours?: number };

/** The placeholder sign-in address of a staff record without a login (never emailed: .invalid is a reserved domain). */
function noLoginEmail(): string {
  return `staff-${randomBytes(9).toString('hex')}@${NO_LOGIN_DOMAIN}`;
}

/**
 * The branch a new record belongs to. One workshop (multiBranch off): the
 * organisation's one branch, whatever was sent. Several branches: the one chosen.
 */
async function branchForNewStaff(organisationId: string | null, chosen: string | undefined): Promise<string | undefined> {
  if (featureOn('multiBranch')) return chosen;
  const b = await prisma.branch.findFirst({ where: { businessUnit: { organisationId: organisationId ?? '__none__' }, isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true } });
  return b?.id ?? chosen;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** A company email as typed: blank is none; otherwise a valid address, lower case. */
function cleanCompanyEmail(raw: string | undefined | null): string | null {
  const v = (raw ?? '').trim().toLowerCase();
  if (!v) return null;
  if (v.length > 200 || !EMAIL.test(v)) throw new Error('Enter a valid company email address, or leave it blank.');
  return v;
}

/**
 * An administrator adds a staff member. The employee ID is issued by the
 * server (ORG-BRANCH-NNNN, lib/employee-id.ts). The account is created with an
 * unusable random password and the person is emailed a welcome — their
 * employee ID, roles, branch, exactly what they may do, the rules, and a
 * one-time link to set their own password (no password is ever sent by email
 * or seen by the administrator).
 * Headquarters places people in any branch of the organisation; a Branch
 * Administrator only in their own branch and never with an administrator role.
 */
export async function createStaffMember(input: NewStaffInput): Promise<NewStaffResult> {
  await authorize('admin.users.manage', undefined, 'users.create');
  return createStaff(input, 'admin');
}

/**
 * Both ways in: the MD on Users ('admin': roles, company email, branch), and
 * the Front Desk's Staff records page ('records': a record with its contact
 * details and department; an email given sends the invitation, and the
 * person gets the workshop's Technician role when it is switched on: the MD
 * changes roles on Users). The caller has checked the permission.
 */
async function createStaff(input: NewStaffInput, mode: 'admin' | 'records'): Promise<NewStaffResult> {
  const { p, organisationId, branchOnly } = await actorOrg();
  // The Front Desk's record: its role is chosen from the list (checked below); the on-screen link is the MD's alone.
  if (mode === 'records') input = { ...input, companyEmail: undefined, branchId: p.branchId ?? undefined, giveLogin: Boolean((input.email ?? '').trim()), showLink: false };
  const fullName = input.fullName.trim().replace(/\s+/g, ' ');
  const giveLogin = input.giveLogin !== false;
  const typedEmail = (input.email ?? '').trim().toLowerCase();
  if (fullName.length < 2) throw new Error('Enter the person\'s full name.');
  if (giveLogin && !typedEmail) throw new Error('A login needs an email address. Enter it, or untick “Give this person a login”.');
  if (typedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typedEmail)) throw new Error('Enter a valid email address.');
  // A staff record without a login and without an email gets a placeholder that is never emailed.
  const email = typedEmail || noLoginEmail();
  const companyEmail = cleanCompanyEmail(input.companyEmail);
  // The branch must be in this organisation (a Branch Administrator: their own). One workshop: its one branch.
  const branchId = branchOnly ?? (await branchForNewStaff(organisationId, input.branchId));
  if (!branchId) throw new Error('Choose a branch.');
  const branch = await prisma.branch.findUnique({ where: { id: branchId }, select: { id: true, businessUnit: { select: { organisationId: true } } } });
  const branchOrg = branch?.businessUnit.organisationId ?? null;
  if (!branch || (!p.isSuperAdmin && branchOrg !== organisationId)) throw new Error('Choose a branch of your organisation.');
  if (branchOnly && branch.id !== branchOnly) throw new Error('You can only add people to your own branch.');
  if (input.departmentId) {
    const dept = await prisma.department.findFirst({ where: { id: input.departmentId, branchId: branch.id, isActive: true }, select: { id: true } });
    if (!dept) throw new Error('That department is not in the chosen branch.');
  }
  // Every role chosen (a person may do more than one job), each from the list and each checked on its own.
  const chosenIds = [...new Set([...(input.roleIds ?? []), ...(input.roleId ? [input.roleId] : [])].map((x) => String(x).slice(0, 60)).filter(Boolean))].slice(0, 12);
  const roles: { id: string; name: string; slug: string }[] = [];
  for (const id of chosenIds) {
    // Chosen from the list, never typed: a forged or switched-off role is refused here, whatever the page sent.
    const r = await prisma.role.findUnique({ where: { id }, select: { id: true, name: true, slug: true, isSuperAdmin: true, organisationId: true, permissions: { select: { permission: { select: { key: true } } } } } });
    if (!r || r.isSuperAdmin || r.organisationId !== branchOrg) throw new Error('Choose a role from the list.');
    if (branchOnly && ADMIN_ROLE_SLUGS.includes(r.slug)) throw new Error('Administrator roles are given by headquarters.');
    if (r.slug === 'administrator' && !p.isSuperAdmin && !p.roleSlugs.includes('administrator')) throw new Error('Only an Organisation Administrator can give the Administrator role.');
    const refusal = roleRefusal({ ...r, grantedKeys: r.permissions.map((x: { permission: { key: string } }) => x.permission.key) }, { organisationId: branchOrg, extraRoles: await extraRolesOf(branchOrg), by: mode === 'records' ? 'front-desk' : 'md', actorIsOwner: p.roleSlugs.includes('owner'), actorIsPlatform: p.isSuperAdmin, shown: roleShown });
    if (refusal) throw new Error(refusal);
    if (mode === 'records') {
      const narrow = await frontDeskRoleRefusal(r, branchOrg, await allows('admin.users.manage'));
      if (narrow) throw new Error(narrow);
    }
    roles.push({ id: r.id, name: r.name, slug: r.slug });
  }
  if (!roles.length && mode === 'records' && (await rolesForRecords(branchOrg, await allows('admin.users.manage'))).length) throw new Error('Choose their role from the list.');
  // From the Front Desk, an invitation without a role chosen: the workshop's Technician role (when switched on), as before.
  if (mode === 'records' && giveLogin && !roles.length) {
    const tech = await workshopStaffRole(branchOrg);
    if (tech) roles.push(tech);
  }
  const role = roles[0] ?? null;
  if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) throw new Error('Someone already has that email address.');
  // Users (the MD): every new person has one real, switched-on role, chosen from the list (it drives the pickers and what they may do).
  if (mode === 'admin' && !role) throw new Error('Choose a role from the list.');
  // A LOGIN from someone who does not manage people (the Front Desk): the Technician role only, every role checked.
  if (giveLogin && mode === 'records') {
    const loginRefusal = loginRoleRefusal(roles, await allows('admin.users.manage'));
    if (loginRefusal) throw new Error(loginRefusal);
  }
  const phone = input.phone?.trim().slice(0, 40) || null;
  // Unusable until the person sets their own password from the email link.
  const unusable = await hashPassword(randomBytes(32).toString('hex'));

  // Two administrators adding people to the same branch at the same moment:
  // the unique employee ID refuses the second, which simply takes the next number.
  const created = await retryOnNumberClash('employeeId', async () => {
    const employeeId = await nextEmployeeId(branch.id);
    return prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { fullName, email, companyEmail, employeeId, phone, organisationId: branchOrg, branchId: branch.id, departmentId: input.departmentId || null, isActive: true, hasLogin: giveLogin, accountType: 'EMPLOYEE' },
        select: { id: true, employeeId: true },
      });
      // A staff record without a login has no sign-in at all (no password, not even an unusable one).
      if (giveLogin) await tx.account.create({ data: { userId: user.id, accountId: user.id, providerId: 'credential', password: unusable } });
      for (const r of roles) await tx.userRole.create({ data: { userId: user.id, roleId: r.id } });
      const profile = staffProfileFields(input);
      if (Object.values(profile).some(Boolean)) await tx.employeeProfile.create({ data: { userId: user.id, ...profile } });
      return user;
    });
  }).catch((err) => {
    if (isUniqueClashOn(err, 'email')) throw new Error('Someone already has that email address.');
    throw err;
  });
  const showLink = giveLogin && input.showLink === true;
  await writeAuditLog({ userId: p.userId, action: 'user.created', entityType: 'User', entityId: created.id, metadata: { person: fullName, email: typedEmail || null, login: giveLogin, employeeId: created.employeeId, branchId: branch.id, role: roles.map((r) => r.name).join(', ') || undefined, ...(showLink ? { setPasswordLink: 'shown on screen' } : {}) } });
  for (const r of roles) await writeAuditLog({ userId: p.userId, action: 'user.role_assigned', entityType: 'User', entityId: created.id, metadata: { person: fullName, role: r.name } });

  if (showLink) {
    // No email: a one-time link shown once on the MD's screen (the link itself is never written to the audit trail or a log).
    const setPasswordLink = await issueSetPasswordLink(created.id);
    await writeAuditLog({ userId: p.userId, action: 'user.set_password_link_issued', entityType: 'User', entityId: created.id, metadata: { person: fullName, email: typedEmail, shown: 'on screen', hours: SET_PASSWORD_HOURS } });
    revalidatePath('/workshop/staff');
    return { id: created.id, employeeId: created.employeeId ?? '', emailSent: false, login: true, setPasswordLink, linkHours: SET_PASSWORD_HOURS };
  }
  // "Sent" means the mail server accepted it; the page says so and points to
  // "Forgot password" (or "Send the welcome email again") if it does not arrive.
  const emailSent = giveLogin ? await sendStaffAccessEmail(created.id, 'welcome') : false;
  revalidatePath('/users');
  forgetRequestMemo();
  revalidatePath('/workshop/staff');
  return { id: created.id, employeeId: created.employeeId ?? '', emailSent, login: giveLogin };
}

/**
 * "Get a new set-password link": a one-time link shown once on screen, for a
 * person with a login who has not signed in yet (no email needed). Any
 * earlier link stops working. People management (the MD in this edition);
 * the link is never stored outside the auth library's own table, never logged.
 */
export async function issueStaffSetPasswordLink(userId: string): Promise<{ link: string; hours: number; name: string }> {
  await authorize('admin.users.manage', undefined, 'users.set_password_link');
  const { p, user } = await manageableStaff(userId);
  const full = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { hasLogin: true, isActive: true, lastLoginAt: true, binnedAt: true, erasedAt: true, roles: { select: { role: { select: { slug: true, isSuperAdmin: true } } } } } });
  if (full.erasedAt || full.binnedAt) throw new Error('That person no longer exists — refresh the page.');
  if (full.roles.some((r: { role: { isSuperAdmin: boolean } }) => r.role.isSuperAdmin)) throw new Error('That person no longer exists — refresh the page.');
  if (!full.hasLogin) throw new Error(`${user.fullName} has no login yet. Use “Give this person a login”.`);
  if (!full.isActive) throw new Error('Switch the account back on first.');
  if (full.lastLoginAt) throw new Error(`${user.fullName} has already signed in. If they forgot their password, they use “Forgot password” on the sign-in page.`);
  if (user.id === p.userId) throw new Error('You cannot do this for your own account.');
  if (!p.isSuperAdmin && !p.roleSlugs.includes('owner') && full.roles.some((r: { role: { slug: string } }) => r.role.slug === 'owner')) throw new Error('Only the Owner / MD can do this for an Owner / MD account.');
  const link = await issueSetPasswordLink(user.id);
  await writeAuditLog({ userId: p.userId, action: 'user.set_password_link_issued', entityType: 'User', entityId: user.id, metadata: { person: user.fullName, email: user.email, shown: 'on screen', hours: SET_PASSWORD_HOURS, earlierLinks: 'withdrawn' } });
  return { link, hours: SET_PASSWORD_HOURS, name: user.fullName };
}

/**
 * "Give this person a login": a staff record becomes an account they sign in
 * to. Needs their email (the welcome email with the set-password link goes
 * there). Their record, department and past work stay as they are.
 */
export async function giveStaffLogin(userId: string, emailRaw: string): Promise<{ emailSent: boolean }> {
  await authorize('admin.users.manage', undefined, 'users.give_login');
  return giveLogin(userId, emailRaw, 'admin');
}

async function giveLogin(userId: string, emailRaw: string, mode: 'admin' | 'records'): Promise<{ emailSent: boolean }> {
  const { p, user } = mode === 'admin' ? await manageableStaff(userId) : await recordOnly(userId);
  const full = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { hasLogin: true, email: true, isActive: true, erasedAt: true } });
  if (full.erasedAt) throw new Error('That person no longer exists — refresh the page.');
  if (full.hasLogin) throw new Error(`${user.fullName} already has a login.`);
  const email = (emailRaw.trim() || (isNoLoginEmail(full.email) ? '' : full.email)).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || isNoLoginEmail(email)) throw new Error('Enter the email address they will sign in with.');
  const clash = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (clash && clash.id !== user.id) throw new Error('Someone already has that email address.');
  const unusable = await hashPassword(randomBytes(32).toString('hex'));
  const role = mode === 'records' ? await workshopStaffRole(user.organisationId) : null;
  const managesPeople = mode === 'records' ? await allows('admin.users.manage') : true;
  // "Send the invitation" from Staff records: a login with the record's role. Without people management, Technician only.
  const loginRoleCheck = async (db: Pick<typeof prisma, 'userRole'>) => {
    if (mode !== 'records') return;
    const held = await db.userRole.findMany({ where: { userId: user.id }, select: { role: { select: { slug: true, name: true } } } });
    const loginRefusal = loginRoleRefusal(held.map((h: { role: { slug: string; name: string } }) => h.role), managesPeople);
    if (loginRefusal) throw new Error(loginRefusal);
  };
  await loginRoleCheck(prisma);
  const given = await prisma.$transaction(async (tx) => {
    // The person's row is locked, then the login and the roles are read again inside: a role changed at the
    // same moment (Staff records "Save details") waits, or is seen here and refused.
    await lockRows(tx, 'user', [user.id]);
    const now = await tx.user.findUnique({ where: { id: user.id }, select: { hasLogin: true } });
    if (!now || now.hasLogin) throw new Error(`${user.fullName} already has a login.`);
    await loginRoleCheck(tx);
    await tx.user.update({ where: { id: user.id }, data: { email, emailVerified: false, hasLogin: true, isActive: true } });
    if (!(await tx.account.count({ where: { userId: user.id, providerId: 'credential' } }))) await tx.account.create({ data: { userId: user.id, accountId: user.id, providerId: 'credential', password: unusable } });
    // From the Front Desk: someone with no role yet gets the workshop's Technician role (when switched on).
    if (role && !(await tx.userRole.count({ where: { userId: user.id } }))) await tx.userRole.create({ data: { userId: user.id, roleId: role.id } });
    // The role(s) the person actually has now, for the audit trail.
    return (await tx.userRole.findMany({ where: { userId: user.id }, select: { role: { select: { name: true } } } })).map((h: { role: { name: string } }) => h.role.name);
  }).catch((err) => {
    if (isUniqueClashOn(err, 'email')) throw new Error('Someone already has that email address.');
    throw err;
  });
  await writeAuditLog({ userId: p.userId, action: 'user.login_given', entityType: 'User', entityId: user.id, metadata: { person: user.fullName, email, ...(given.length ? { role: given.join(', ') } : {}) } });
  const emailSent = await sendStaffAccessEmail(user.id, 'welcome');
  revalidatePath('/users');
  forgetRequestMemo();
  revalidatePath('/workshop/staff');
  return { emailSent };
}

/** The contact details kept on a staff record (trimmed; blank is none). */
function staffProfileFields(input: { secondPhone?: string | null; address?: string | null; jobTitle?: string | null }): { secondPhone: string | null; address: string | null; jobTitle: string | null } {
  const clean = (v: string | null | undefined, max: number) => (v ?? '').replace(/\s+/g, ' ').trim().slice(0, max) || null;
  return { secondPhone: clean(input.secondPhone, 40), address: clean(input.address, 300), jobTitle: clean(input.jobTitle, 120) };
}

export type StaffDetailsInput = { fullName?: string; phone?: string; secondPhone?: string; address?: string; jobTitle?: string };

/** A staff record's name, phones, address and job title. Past records keep the person (same id). */
export async function setStaffDetails(userId: string, input: StaffDetailsInput): Promise<void> {
  await authorize('admin.users.manage', undefined, 'users.details');
  await saveStaffDetails(await manageableStaff(userId), input);
}

async function saveStaffDetails({ p, user }: { p: { userId: string }; user: { id: string; fullName: string } }, input: StaffDetailsInput): Promise<void> {
  const fullName = (input.fullName ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (input.fullName !== undefined && fullName.length < 2) throw new Error('Enter their full name.');
  const phone = (input.phone ?? '').trim().slice(0, 40) || null;
  const profile = staffProfileFields(input);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { ...(input.fullName !== undefined ? { fullName } : {}), phone } });
    await tx.employeeProfile.upsert({ where: { userId: user.id }, create: { userId: user.id, ...profile }, update: profile });
  });
  await writeAuditLog({ userId: p.userId, action: 'user.details_set', entityType: 'User', entityId: user.id, metadata: { person: fullName || user.fullName, phone, ...profile } });
  revalidatePath('/users');
  forgetRequestMemo();
  revalidatePath('/workshop/staff');
}

/** Put a staff member in a department (or none). */
export async function setStaffDepartment(userId: string, departmentId: string | null): Promise<void> {
  await authorize('admin.users.manage', undefined, 'users.department');
  const { p, user } = await manageableStaff(userId);
  const target = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { departmentId: true, branchId: true, department: { select: { name: true } } } });
  let dept: { id: string; name: string } | null = null;
  if (departmentId) {
    dept = await prisma.department.findFirst({ where: { id: departmentId, isActive: true, branch: { businessUnit: { organisationId: user.organisationId ?? '__none__' } }, ...(target.branchId && featureOn('multiBranch') ? { branchId: target.branchId } : {}) }, select: { id: true, name: true } });
    if (!dept) throw new Error('Choose one of the departments.');
  }
  if ((dept?.id ?? null) === target.departmentId) return;
  await prisma.user.update({ where: { id: user.id }, data: { departmentId: dept?.id ?? null } });
  await writeAuditLog({ userId: p.userId, action: 'user.department_set', entityType: 'User', entityId: user.id, metadata: { person: user.fullName, from: target.department?.name ?? null, to: dept?.name ?? null } });
  revalidatePath('/users');
  forgetRequestMemo();
}

/**
 * The MD hands a person extra access beyond their role: Business Analytics,
 * system settings, the IT control room. The MD only (never the platform
 * account, never for themselves: the MD already has everything).
 */
export async function setAccessGrants(userId: string, grants: string[]): Promise<void> {
  await authorize('admin.users.manage', undefined, 'users.access_grants');
  const { p, user } = await manageableStaff(userId);
  if (!p.roleSlugs.includes('owner')) throw new Error('Only the MD can grant extra access.');
  if (user.id === p.userId) throw new Error('As the MD you already have everything.');
  const next = ACCESS_GRANT_KEYS.filter((g) => grants.includes(g));
  const before = (await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { accessGrants: true } })).accessGrants;
  if (before.length === next.length && next.every((g) => before.includes(g))) return;
  await prisma.user.update({ where: { id: user.id }, data: { accessGrants: next } });
  await writeAuditLog({ userId: p.userId, action: 'user.access_granted', entityType: 'User', entityId: user.id, metadata: { person: user.fullName, from: before, to: next } });
  revalidatePath('/users');
  forgetRequestMemo();
}

/** Target of a staff action: in this administrator's organisation (and branch, for a Branch Administrator). */
async function manageableStaff(userId: string) {
  const { p, organisationId, branchOnly } = await actorOrg();
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, fullName: true, email: true, isActive: true, employeeId: true, organisationId: true, branchId: true, roles: { select: { role: { select: { isSuperAdmin: true } } } } } });
  const targetIsPlatform = Boolean(user?.roles.some((r: { role: { isSuperAdmin: boolean } }) => r.role.isSuperAdmin));
  if (!user || (!p.isSuperAdmin && (targetIsPlatform || user.organisationId !== organisationId))) throw new Error('That person no longer exists — refresh the page.');
  if (branchOnly && user.branchId !== branchOnly) throw new Error('You can only manage the people of your own branch.');
  return { p, user };
}

/**
 * Staff records for the Front Desk (Workshop → Staff records): the records
 * without a login only. People with a login, their roles, switching off and
 * deleting stay with the MD on Users.
 */
async function recordOnly(userId: string) {
  const { p, organisationId } = await actorOrg();
  const user = await prisma.user.findFirst({ where: { id: userId, organisationId: organisationId ?? '__none__', accountType: 'EMPLOYEE', binnedAt: null, erasedAt: null, NOT: { roles: { some: { role: { isSuperAdmin: true } } } } }, select: { id: true, fullName: true, email: true, isActive: true, employeeId: true, organisationId: true, branchId: true, hasLogin: true } });
  if (!user) throw new Error('That person no longer exists — refresh the page.');
  if (user.hasLogin) throw new Error(`${user.fullName} has a login: the MD changes their details on Users.`);
  return { p, user };
}

/** The role a workshop staff member gets when the Front Desk sends their invitation: Technician, when it is switched on. */
async function workshopStaffRole(organisationId: string | null): Promise<{ id: string; name: string; slug: string } | null> {
  if (!organisationId || !roleShown('technician') || !offered('technician', await extraRolesOf(organisationId))) return null;
  return prisma.role.findFirst({ where: { organisationId, slug: 'technician', isSuperAdmin: false }, select: { id: true, name: true, slug: true } });
}

export type StaffRecordRow = { id: string; employeeId: string | null; fullName: string; jobTitle: string | null; department: string | null; departmentId: string | null; phone: string | null; secondPhone: string | null; address: string | null; email: string; hasLogin: boolean; verification: { label: 'Verified' | 'Not verified'; hint: string };
  /** The record's role(s), from the organisation's real roles (empty: "Role not set — choose one"). */
  roles: { id: string; name: string; slug: string }[];
  /** Why "Send the invitation" is refused to this person (a login with a role only the MD gives with a login), or null. */
  loginRefusal: string | null;
  /** Whether the Front Desk may change this record's role (no login, and no role only the MD gives). */
  roleEditable: boolean };

/**
 * The roles the Front Desk can put on a staff record: the organisation's
 * switched-on roles, never the Owner / MD, Front Desk (Admin) or a role that
 * runs people or roles (lib/staff-roles.ts).
 */
/** What the organisation's Technician role has been given on the Roles page (on top of its defaults). */
async function technicianGrants(organisationId: string | null): Promise<string[]> {
  if (!organisationId) return [];
  const t = await prisma.role.findFirst({ where: { organisationId, slug: 'technician' }, select: { permissions: { select: { permission: { select: { key: true } } } } } });
  return t?.permissions.map((x: { permission: { key: string } }) => x.permission.key) ?? [];
}

/**
 * Phase 4, round 2: someone who does not manage people (the Front Desk) gives no role wider than Technician,
 * as the main role or under "Also does", with or without a login (lib/staff-roles.ts noWiderThanTechnician).
 * The refusal for one role, or null.
 */
async function frontDeskRoleRefusal(r: { slug: string; name: string; permissions: { permission: { key: string } }[] }, organisationId: string | null, managesPeople: boolean): Promise<string | null> {
  if (managesPeople) return null;
  return noWiderThanTechnician(r.slug, r.permissions.map((x) => x.permission.key), await technicianGrants(organisationId)) ? null : `Only the MD gives the ${r.name} role: it can do more than a Technician.`;
}

async function rolesForRecords(organisationId: string | null, managesPeople = true): Promise<{ id: string; name: string; slug: string }[]> {
  if (!organisationId) return [];
  const [roles, extra, techKeys] = await Promise.all([
    prisma.role.findMany({ where: { organisationId, isSuperAdmin: false }, orderBy: { name: 'asc' }, select: { id: true, name: true, slug: true, permissions: { select: { permission: { select: { key: true } } } } } }),
    extraRolesOf(organisationId),
    technicianGrants(organisationId),
  ]);
  return roles
    .filter((r: { slug: string; permissions: { permission: { key: string } }[] }) => roleShown(r.slug) && offered(r.slug, extra) && frontDeskMayGiveRole(r.slug, r.permissions.map((x) => x.permission.key))
      // The Front Desk is offered only the roles it may give: none wider than Technician.
      && (managesPeople || noWiderThanTechnician(r.slug, r.permissions.map((x) => x.permission.key), techKeys)))
    .map((r: { id: string; name: string; slug: string }) => ({ id: r.id, name: r.name, slug: r.slug }));
}

/** The workshop's staff, for the Front Desk: who is who, and which records have no login yet. */
export async function listStaffRecords(q?: string, pageAsked?: Paging): Promise<{ staff: StaffRecordRow[]; departments: { id: string; name: string }[]; technicianRole: string | null; roles: { id: string; name: string; slug: string }[]; managesPeople: boolean; total: number; paging: Paging | null }> {
  await authorize('staff.records.manage', undefined, 'staff_records.list');
  const { organisationId } = await actorOrg();
  const term = q?.trim().slice(0, 80);
  const org = organisationId ?? '__none__';
  const managesPeople = await allows('admin.users.manage');
  const where: Prisma.UserWhereInput = { organisationId: org, accountType: 'EMPLOYEE', isActive: true, binnedAt: null, erasedAt: null, NOT: { roles: { some: { role: { isSuperAdmin: true } } } }, ...(term ? { OR: [{ fullName: { contains: term, mode: 'insensitive' } }, { phone: { contains: term } }, { employeeId: { contains: term, mode: 'insensitive' } }, { employeeProfile: { jobTitle: { contains: term, mode: 'insensitive' } } }] } : {}) };
  // One page from the database, with the real total.
  const total = await prisma.user.count({ where });
  const paging = pageAsked ? clampPaging(pageAsked, total) : null;
  const [users, departments, role, offeredRoles] = await Promise.all([
    prisma.user.findMany({
      where,
      orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
      skip: paging ? paging.skip : 0,
      take: paging ? paging.take : 300,
      select: { id: true, employeeId: true, fullName: true, email: true, emailVerified: true, phone: true, hasLogin: true, departmentId: true, department: { select: { name: true } }, employeeProfile: { select: { jobTitle: true, secondPhone: true, address: true } }, roles: { select: { role: { select: { id: true, name: true, slug: true } } } } },
    }),
    prisma.department.findMany({ where: { isActive: true, branch: { businessUnit: { organisationId: org } } }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
    workshopStaffRole(organisationId),
    rolesForRecords(organisationId, managesPeople),
  ]);
  const giveable = new Set(offeredRoles.map((r) => r.id));
  return {
    managesPeople,
    total,
    paging,
    technicianRole: role?.name ?? null,
    departments,
    roles: offeredRoles,
    staff: users.map((u: (typeof users)[number]) => ({ id: u.id, employeeId: u.employeeId, fullName: u.fullName, jobTitle: u.employeeProfile?.jobTitle ?? null, department: u.department?.name ?? null, departmentId: u.departmentId, phone: u.phone, secondPhone: u.employeeProfile?.secondPhone ?? null, address: u.employeeProfile?.address ?? null, email: isNoLoginEmail(u.email) ? '' : u.email, hasLogin: u.hasLogin, verification: staffStatusLabel(u),
      roles: u.roles.map((r: { role: { id: string; name: string; slug: string } }) => ({ id: r.role.id, name: r.role.name, slug: r.role.slug })),
      loginRefusal: loginRoleRefusal(u.roles.map((r: { role: { slug: string; name: string } }) => r.role), managesPeople),
      roleEditable: !u.hasLogin && u.roles.every((r: { role: { id: string } }) => giveable.has(r.role.id)) })),
  };
}

export type StaffRecordInput = { fullName: string; phone?: string; secondPhone?: string; address?: string; jobTitle?: string; departmentId?: string; email?: string; roleId?: string; roleIds?: string[] };

/** The Front Desk adds a staff record: its role picked from the list; no email, no login; with an email, the invitation goes out (with the same role). */
export async function addStaffRecord(input: StaffRecordInput): Promise<NewStaffResult> {
  await authorize('staff.records.manage', undefined, 'staff_records.add');
  return createStaff({ ...input, giveLogin: Boolean((input.email ?? '').trim()) }, 'records');
}

/** The Front Desk corrects a record without a login: name, phones, address, job title, department and its role (from the list). */
export async function setStaffRecordDetails(userId: string, input: StaffDetailsInput & { departmentId?: string | null; roleId?: string | null; roleIds?: string[] }): Promise<void> {
  await authorize('staff.records.manage', undefined, 'staff_records.details');
  const target = await recordOnly(userId);
  // The role first: a refused role saves nothing.
  const roleIds = [...new Set([...(input.roleIds ?? []), ...(input.roleId ? [input.roleId] : [])].filter(Boolean))];
  if (roleIds.length) await setRecordRoles(target, roleIds);
  await saveStaffDetails(target, input);
  if (input.departmentId !== undefined) {
    const now = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { departmentId: true, department: { select: { name: true } } } });
    let dept: { id: string; name: string } | null = null;
    if (input.departmentId) {
      dept = await prisma.department.findFirst({ where: { id: input.departmentId, isActive: true, branch: { businessUnit: { organisationId: target.user.organisationId ?? '__none__' } } }, select: { id: true, name: true } });
      if (!dept) throw new Error('Choose one of the departments.');
    }
    if ((dept?.id ?? null) !== now.departmentId) {
      await prisma.user.update({ where: { id: userId }, data: { departmentId: dept?.id ?? null } });
      await writeAuditLog({ userId: target.p.userId, action: 'user.department_set', entityType: 'User', entityId: userId, metadata: { person: target.user.fullName, from: now.department?.name ?? null, to: dept?.name ?? null } });
    }
  }
}

/**
 * A staff record's roles, chosen from the list (never typed): a person who
 * does more than one job holds every role ticked, and may do what any of
 * them allows. Each role is checked on its own; a record holding a role only
 * the MD gives is the MD's to change.
 */
async function setRecordRoles({ p, user }: { p: { userId: string; roleSlugs: string[]; isSuperAdmin: boolean }; user: { id: string; fullName: string; organisationId: string | null } }, roleIdsRaw: string[]): Promise<void> {
  const ids = [...new Set(roleIdsRaw.map((x) => String(x).slice(0, 60)).filter(Boolean))].slice(0, 12);
  const extra = await extraRolesOf(user.organisationId);
  const chosen: { id: string; name: string }[] = [];
  for (const id of ids) {
    const r = await prisma.role.findUnique({ where: { id }, select: { id: true, name: true, slug: true, isSuperAdmin: true, organisationId: true, permissions: { select: { permission: { select: { key: true } } } } } });
    const refusal = roleRefusal(r ? { ...r, grantedKeys: r.permissions.map((x: { permission: { key: string } }) => x.permission.key) } : null, { organisationId: user.organisationId, extraRoles: extra, by: 'front-desk', actorIsOwner: p.roleSlugs.includes('owner'), actorIsPlatform: p.isSuperAdmin, shown: roleShown });
    if (refusal || !r) throw new Error(refusal ?? 'Choose a role from the list.');
    const narrow = await frontDeskRoleRefusal(r, user.organisationId, await allows('admin.users.manage'));
    if (narrow) throw new Error(narrow);
    chosen.push({ id: r.id, name: r.name });
  }
  if (!chosen.length) return;
  const held = await prisma.userRole.findMany({ where: { userId: user.id }, select: { roleId: true, role: { select: { name: true, slug: true, permissions: { select: { permission: { select: { key: true } } } } } } } });
  const same = held.length === chosen.length && chosen.every((c) => held.some((h: { roleId: string }) => h.roleId === c.id));
  if (same) return;
  if (held.some((h: { role: { slug: string; permissions: { permission: { key: string } }[] } }) => !frontDeskMayGiveRole(h.role.slug, h.role.permissions.map((x) => x.permission.key)))) throw new Error(`${user.fullName}'s role is changed by the MD on Users.`);
  await prisma.$transaction(async (tx) => {
    // The person's row is locked, then read again: a login given at the same moment ("Send the invitation")
    // waits for this, or this waits for it and then refuses (a record with a login is the MD's on Users).
    await lockRows(tx, 'user', [user.id]);
    const now = await tx.user.findUnique({ where: { id: user.id }, select: { hasLogin: true } });
    if (!now || now.hasLogin) throw new Error(`${user.fullName} now has a login: the MD changes their role on Users.`);
    await tx.userRole.deleteMany({ where: { userId: user.id } });
    for (const c of chosen) await tx.userRole.create({ data: { userId: user.id, roleId: c.id } });
  });
  await writeAuditLog({ userId: p.userId, action: 'user.role_assigned', entityType: 'User', entityId: user.id, metadata: { person: user.fullName, role: chosen.map((c) => c.name).join(', '), from: held.map((h: { role: { name: string } }) => h.role.name), staffRecord: true } });
  revalidatePath('/workshop/staff');
  revalidatePath('/users');
  forgetRequestMemo(); // roles changed: later checks in this request read them afresh
}

/** The Front Desk adds the email of a record without a login: the invitation goes out (they become Verified once they set their password). */
export async function inviteStaffRecord(userId: string, emailRaw: string): Promise<{ emailSent: boolean }> {
  await authorize('staff.records.manage', undefined, 'staff_records.invite');
  return giveLogin(userId, emailRaw, 'records');
}

/** Send the welcome email again (a fresh set-password link; earlier links still expire on their own). */
export async function resendWelcomeEmail(userId: string): Promise<boolean> {
  await authorize('admin.users.manage', undefined, 'users.resendWelcome');
  const { p, user } = await manageableStaff(userId);
  if (!user.isActive) throw new Error('Switch the account back on first.');
  if (!(await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { hasLogin: true } })).hasLogin) throw new Error(`${user.fullName} has no login yet. Use “Give this person a login”.`);
  const sent = await sendStaffAccessEmail(user.id, 'welcome');
  await writeAuditLog({ userId: p.userId, action: 'user.welcome_resent', entityType: 'User', entityId: user.id, metadata: { person: user.fullName, sent } });
  return sent;
}

/** Roles whose set-password link only the MD sends (never the Front Desk). */
const MD_ONLY_TARGET_ROLES = ['owner', 'executive', 'administrator', 'branch-administrator', 'it-administrator'];

/**
 * Stage 7: "Send on WhatsApp" beside the set-password email. The message
 * carries the SAME single-use, expiring link as the email (lib/staff-onboarding
 * setPasswordLinkForWhatsApp: the current link, or a new one that is emailed
 * too). Nothing is sent by the server: WhatsApp opens on the colleague's own
 * phone or computer with the message written.
 *
 * Who may: the MD (user management, Users), for anyone with a login they
 * manage; the Front Desk (staff records), only for someone they invited who
 * has not set their password yet, and never for an administrator or the MD.
 * Recorded on the audit trail, without the link.
 */
export async function staffSetPasswordOnWhatsApp(input: { userId: string }): Promise<WhatsAppPrepared> {
  try {
    await refuseDuringAssist('users.set_password_whatsapp');
    const userId = typeof input?.userId === 'string' ? input.userId.trim() : '';
    if (!userId) throw new Error('Nothing to send.');
    const p = await getPrincipal();
    const asMd = decide(p, 'admin.users.manage').allowed;
    if (asMd) {
      await authorize('admin.users.manage', undefined, 'users.set_password_whatsapp');
      await manageableStaff(userId);
    } else {
      await authorize('staff.records.manage', undefined, 'staff_records.set_password_whatsapp');
      const { organisationId } = await actorOrg();
      // The true reason first, whoever asks: someone without a login has no set-password link to send.
      const record = await prisma.user.findFirst({ where: { id: userId, organisationId: organisationId ?? '__none__', accountType: 'EMPLOYEE', binnedAt: null, erasedAt: null }, select: { fullName: true, email: true, hasLogin: true } });
      if (record && (!record.hasLogin || isNoLoginEmail(record.email))) throw new Error(`${record.fullName} has no login yet. Send the invitation first.`);
      const invited = await prisma.user.findFirst({
        where: { id: userId, organisationId: organisationId ?? '__none__', accountType: 'EMPLOYEE', binnedAt: null, erasedAt: null, hasLogin: true, emailVerified: false, NOT: { roles: { some: { role: { OR: [{ isSuperAdmin: true }, { slug: { in: MD_ONLY_TARGET_ROLES } }] } } } } },
        select: { id: true },
      });
      if (!invited) throw new Error('Only the MD can send this person a set-password link.');
    }
    const u = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, fullName: true, email: true, phone: true, isActive: true, hasLogin: true, emailVerified: true, organisation: { select: { name: true } }, employeeProfile: { select: { secondPhone: true } } } });
    if (!u.isActive) throw new Error('Switch the account back on first.');
    if (!u.hasLogin || isNoLoginEmail(u.email)) throw new Error(`${u.fullName} has no login yet. Send the invitation first.`);
    const phones = [u.phone, u.employeeProfile?.secondPhone];
    if (!phones.some((ph) => whatsAppNumber(ph))) return { ok: false, message: `There is no mobile number WhatsApp can take on ${u.fullName}'s record. Add their phone number first.` };
    const issued = await setPasswordLinkForWhatsApp(u.id);
    const base = portalBaseUrl();
    const text = staffSetPasswordMessage({
      fullName: u.fullName, organisationName: u.organisation?.name ?? portalConfig.organisationName, email: u.email,
      setPasswordUrl: issued.url, expiresAt: issued.expiresAt, signInUrl: `${base}/login`, installUrl: /^https?:\/\//.test(base) ? `${base}/install` : null, verified: u.emailVerified,
    });
    const url = whatsAppShareUrlFor(phones, text);
    if (!url) return { ok: false, message: `There is no mobile number WhatsApp can take on ${u.fullName}'s record. Add their phone number first.` };
    await writeAuditLog({ userId: p.userId, action: 'user.set_password_whatsapp', entityType: 'User', entityId: u.id, metadata: { person: u.fullName, as: asMd ? 'MD' : 'Front Desk', newOneEmailed: issued.emailed } });
    return {
      ok: true,
      url,
      note: issued.emailed === null
        ? 'The message is ready, with the same set-password link as the email: nothing has been sent yet.'
        : `The message is ready: nothing has been sent yet. The earlier link had run out, so a new one was made${issued.emailed ? ' and emailed' : ''}; the email and this message carry the same link.`,
    };
  } catch (err) {
    return { ok: false, message: friendlyError(err, 'Could not prepare the WhatsApp message.', 'users.set_password_whatsapp') };
  }
}

/** Give an employee ID to everyone in reach who has none yet (people with a branch). */
export async function assignMissingEmployeeIds(): Promise<number> {
  await authorize('admin.users.manage', undefined, 'users.assignEmployeeIds');
  const { p, organisationId, branchOnly } = await actorOrg();
  const missing = await prisma.user.findMany({
    where: { employeeId: null, branchId: branchOnly ?? { not: null }, ...(organisationId ? { organisationId } : {}), ...(p.isSuperAdmin ? {} : { NOT: { roles: { some: { role: { isSuperAdmin: true } } } } }) },
    orderBy: { createdAt: 'asc' },
    select: { id: true, branchId: true },
    take: 500,
  });
  let given = 0;
  try {
    for (const u of missing) {
      // Only where still empty (compare-and-set): a second administrator doing the same never double-issues.
      const ok = await retryOnNumberClash('employeeId', async () => (await prisma.user.updateMany({ where: { id: u.id, employeeId: null }, data: { employeeId: await nextEmployeeId(u.branchId!) } })).count);
      given += ok;
    }
  } finally {
    // Recorded even if it stops part-way (each ID itself is also in the journal).
    if (given) await writeAuditLog({ userId: p.userId, action: 'user.employee_ids_assigned', entityType: 'User', entityId: 'bulk', metadata: { count: given } });
    revalidatePath('/users');
    forgetRequestMemo();
  }
  return given;
}

/**
 * Switch a person off (or back on). Off: they are signed out everywhere at
 * once and cannot sign in; nothing they did is touched. Never yourself, never
 * the platform owner, and never the organisation's last active Administrator.
 */
export async function setStaffActive(userId: string, active: boolean, reason: string): Promise<void> {
  await authorize('admin.users.manage', undefined, active ? 'users.reactivate' : 'users.deactivate');
  const { p, organisationId, branchOnly } = await actorOrg();
  const why = reason.trim();
  if (!active && why.length < 3) throw new Error('Give the reason for switching this account off.');
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, fullName: true, email: true, isActive: true, binnedAt: true, organisationId: true, branchId: true, roles: { select: { role: { select: { id: true, slug: true, isSuperAdmin: true } } } } } });
  if (!user) throw new Error('That person no longer exists — refresh the page.');
  const targetIsPlatform = user.roles.some((r: { role: { isSuperAdmin: boolean } }) => r.role.isSuperAdmin);
  if (!p.isSuperAdmin && (targetIsPlatform || user.organisationId !== organisationId)) throw new Error('That person no longer exists — refresh the page.');
  if (branchOnly && user.branchId !== branchOnly) throw new Error('You can only manage the people of your own branch.');
  // Administrators are switched on and off by headquarters, never from a branch.
  if (branchOnly && user.roles.some((r: { role: { slug: string } }) => ADMIN_ROLE_SLUGS.includes(r.role.slug))) throw new Error('Administrators are managed by headquarters.');
  // An Organisation Administrator is switched on and off only by another one (an IT administrator, for example, cannot).
  if (!p.isSuperAdmin && !p.roleSlugs.includes('administrator') && user.roles.some((r: { role: { slug: string } }) => r.role.slug === 'administrator')) throw new Error('Only an Organisation Administrator can switch another Administrator on or off.');
  // The Owner / MD is switched on and off only by another Owner / MD (or the platform team).
  if (!p.isSuperAdmin && !p.roleSlugs.includes('owner') && user.roles.some((r: { role: { slug: string } }) => r.role.slug === 'owner')) throw new Error('Only the Owner / MD can switch an Owner / MD account on or off.');
  if (user.binnedAt) throw new Error('This account is in the Recycle bin. Restore it there first.');
  if (userId === p.userId) throw new Error('You cannot switch off your own account.');
  const owner = process.env.PLATFORM_OWNER_EMAIL?.trim().toLowerCase();
  if (owner && user.email.toLowerCase() === owner) throw new Error("The platform owner's account cannot be switched off.");
  if (user.isActive === active) return;

  await prisma.$transaction(async (tx) => {
    // Never leave the organisation without an active Administrator, nor the
    // platform without a Master Administrator — EVERY such role the person
    // holds is checked, counted under the role locks.
    const guarded = user.roles.filter((r: { role: { slug: string; isSuperAdmin: boolean } }) => r.role.slug === 'administrator' || r.role.isSuperAdmin).map((r: { role: { id: string; isSuperAdmin: boolean } }) => r.role);
    if (!active && guarded.length) {
      await lockRows(tx, 'role', guarded.map((r: { id: string }) => r.id));
      for (const role of guarded) {
        const othersActive = await tx.userRole.count({ where: { roleId: role.id, userId: { not: userId }, user: { isActive: true } } });
        if (othersActive === 0) throw new Error(role.isSuperAdmin ? 'This is the last active Master Administrator.' : 'This is the organisation\'s last active Administrator — give the role to someone else first.');
      }
    }
    await tx.user.update({ where: { id: userId }, data: { isActive: active } });
    // Signed out everywhere, immediately.
    if (!active) await tx.session.deleteMany({ where: { userId } });
  });
  await writeAuditLog({ userId: p.userId, action: active ? 'user.reactivated' : 'user.deactivated', entityType: 'User', entityId: userId, metadata: { person: user.fullName, reason: why || undefined } });
  revalidatePath('/users');
  forgetRequestMemo();
  // Switched back on: the person is told they can sign in again. (Switched
  // off: nothing is emailed; they are signed out and their administrator
  // speaks to them.)
  if (active) after(() => tellReactivated(user.id));
}

async function tellReactivated(userId: string): Promise<void> {
  try {
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { fullName: true, email: true, organisation: { select: { name: true } } } });
    if (!u) return;
    const base = portalBaseUrl();
    const m = renderWorkflowNoticeEmail({
      companyName: u.organisation?.name ?? portalConfig.organisationName, logoUrl: `${base}/images/logo/email-logo.png`, recipientName: u.fullName,
      subject: 'Your EJO 100 account is switched on again',
      heading: 'You can sign in again',
      intro: 'Your administrator switched your EJO 100 account back on. Your roles are as they were.',
      next: 'Sign in with your usual password. Forgotten it? Use "Forgot password" on the sign-in page.',
      status: { label: 'Account', tone: 'success' }, url: `${base}/sign-in`, ctaLabel: 'Sign in',
    });
    await sendEmail(u.email, m.subject, m.html, undefined, { observer: false });
  } catch (err) {
    logFailure('Could not tell a person their account is switched on again', userId, err);
  }
}

/**
 * Delete a staff member: the MD only, and it goes to the
 * Recycle bin. The account is switched off, signed out everywhere and leaves
 * the Users page; the person's name stays on the work they did. Restoring it
 * from the Recycle bin puts it back, still switched off. Never yourself,
 * never a master administrator, never the platform owner. (The Owner / MD
 * and the Front Desk switch a person off instead: setStaffActive.)
 */
export async function deleteStaffToBin(userId: string, reason: string): Promise<{ name: string }> {
  const { p, organisationId } = await actorOrg();
  if (!p.roleSlugs.includes('owner')) throw new Error('Only the MD can delete a staff member. You can switch the account off instead.');
  if (userId === p.userId) throw new Error('You cannot delete your own account.');
  const why = reason.trim().slice(0, 300);
  if (why.length < 3) throw new Error('Give the reason for deleting this staff member.');
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, fullName: true, email: true, binnedAt: true, organisationId: true, roles: { select: { role: { select: { isSuperAdmin: true, name: true } } } }, employeeId: true } });
  // Only people of the MD's own organisation.
  if (!user || !(await inMyOrganisation(user.organisationId)) || (organisationId && user.organisationId !== organisationId)) throw new Error('That person no longer exists — refresh the page.');
  if (user.roles.some((r) => r.role.isSuperAdmin)) throw new Error('A master administrator cannot be deleted.');
  const owner = process.env.PLATFORM_OWNER_EMAIL?.trim().toLowerCase();
  if (owner && user.email.toLowerCase() === owner) throw new Error("The platform owner's account cannot be deleted.");
  if (user.binnedAt) throw new Error('This account is already in the Recycle bin.');
  const { itemId } = await moveStaffToBin(userId, why, p.userId);
  await writeAuditLog({ userId: p.userId, action: 'user.moved_to_recycle_bin', entityType: 'User', entityId: userId, organisationId: user.organisationId, metadata: { name: user.fullName, employeeId: user.employeeId ?? null, reason: why, recycleBinItemId: itemId, roles: user.roles.map((r) => r.role.name) } });
  revalidatePath('/users');
  forgetRequestMemo();
  revalidatePath('/recycle-bin');
  return { name: user.fullName };
}

/** Give a staff member a company email address (or clear it). Shown with their name; signing in stays with their sign-in email. */
export async function setCompanyEmail(userId: string, companyEmail: string): Promise<void> {
  await authorize('admin.users.manage', undefined, 'users.company_email');
  // manageableStaff: the person is in this administrator's organisation (actorOrg) and, for a branch administrator, their branch.
  const { p, user } = await manageableStaff(userId);
  const next = cleanCompanyEmail(companyEmail);
  const before = (await prisma.user.findUnique({ where: { id: user.id }, select: { companyEmail: true } }))?.companyEmail ?? null;
  if (before === next) return;
  await prisma.user.update({ where: { id: user.id }, data: { companyEmail: next } });
  await writeAuditLog({ userId: p.userId, action: 'user.company_email_set', entityType: 'User', entityId: user.id, metadata: { person: user.fullName, from: before, to: next } });
  revalidatePath('/users');
  forgetRequestMemo();
}

/**
 * The second step after the Recycle bin: delete a staff member permanently.
 * The MD only, only for an account already in the
 * Recycle bin, and only when its email (or, without a login, the name) is typed to confirm. Sign-in,
 * sessions and personal details are erased (lib/staff-delete.ts); the name
 * stays on past job cards, estimates, history and audit records. Who, when
 * and why are recorded. Never yourself, never a master administrator, never
 * the platform owner. (The Owner / MD and the Front Desk switch a person off
 * instead: setStaffActive.)
 */
export async function deleteStaffPermanently(userId: string, confirmEmail: string, reason: string): Promise<{ name: string }> {
  const { p, organisationId } = await actorOrg();
  if (!p.roleSlugs.includes('owner')) throw new Error('Only the MD can delete a staff member permanently. You can switch the account off instead.');
  if (userId === p.userId) throw new Error('You cannot delete your own account.');
  const why = reason.trim().slice(0, 300);
  if (why.length < 3) throw new Error('Give the reason for deleting this staff member permanently.');
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, fullName: true, email: true, hasLogin: true, binnedAt: true, erasedAt: true, organisationId: true, roles: { select: { role: { select: { isSuperAdmin: true, name: true } } } }, employeeId: true } });
  // Only people of the MD's own organisation.
  if (!user || !(await inMyOrganisation(user.organisationId)) || (organisationId && user.organisationId !== organisationId)) throw new Error('That person no longer exists — refresh the page.');
  if (user.erasedAt) throw new Error('This staff member has already been deleted permanently.');
  if (user.roles.some((r) => r.role.isSuperAdmin)) throw new Error('A master administrator cannot be deleted.');
  const owner = process.env.PLATFORM_OWNER_EMAIL?.trim().toLowerCase();
  if (owner && user.email.toLowerCase() === owner) throw new Error("The platform owner's account cannot be deleted.");
  if (!user.binnedAt) throw new Error('Move the account to the Recycle bin first. It can be deleted permanently from there.');
  // Confirmed by typing the email (a person without a login has none: their name instead).
  const typed = confirmEmail.trim().toLowerCase();
  if (typed !== user.email.toLowerCase() && typed !== user.fullName.trim().toLowerCase()) throw new Error(`Type the staff member's email or full name exactly (${user.hasLogin ? user.email : user.fullName}) to confirm.`);
  const { binItemId } = await eraseStaffAccount(userId, { actorId: p.userId, reason: why });
  // The record of the deletion keeps the name, never the erased details.
  await writeAuditLog({ userId: p.userId, action: 'user.deleted_permanently', entityType: 'User', entityId: userId, organisationId: user.organisationId, metadata: { name: user.fullName, employeeId: user.employeeId ?? null, reason: why, recycleBinItemId: binItemId, roles: user.roles.map((r) => r.role.name) } });
  revalidatePath('/users');
  forgetRequestMemo();
  revalidatePath('/recycle-bin');
  return { name: user.fullName };
}
