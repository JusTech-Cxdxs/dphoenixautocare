'use server';

import { revalidatePath } from 'next/cache';
import { prisma } from '@ejo/database';
import { writeAuditLog } from '@/lib/workshop-core';
import { authorize, getPrincipal, inMyOrganisation } from '@/lib/authz/server';
import { CONTINUE_WITHOUT_APPROVAL, DIRECT_INVOICE, INVOICE_ISSUE, CORE_ROLES, PERMISSIONS, ROLE_GRANTS, isPlatformOnlyKey, isOwnerOnlyKey, mayContinueWithoutApprovalBeSwitched, roleInUse, scopeFor, type PermissionKey } from '@/lib/authz/catalogue';
import { permissionShown, roleShown } from '@/lib/edition';

export type RoleForEditor = { id: string; name: string; slug: string; isPlatform: boolean; users: number; defaults: PermissionKey[]; added: PermissionKey[];
  /** Switched on for this organisation (the edition's own two roles always are). */
  inUse: boolean; core: boolean };

/** Roles of the person's organisation, with default and added permissions —
 * as this edition shows them: with Store, Warranty and the plant off, their
 * permissions and the roles that only do that work are left out (the roles
 * stay in the database and their holders keep them). */
export async function listRolesForEditor(): Promise<RoleForEditor[]> {
  await authorize('admin.roles.manage', undefined, 'roles.list');
  const me = await prisma.user.findUnique({ where: { id: (await getPrincipal()).userId }, select: { organisationId: true, organisation: { select: { extraRoles: true } } } });
  const extra = me?.organisation?.extraRoles ?? [];
  const roles = await prisma.role.findMany({
    where: { ...(me?.organisationId ? { organisationId: me.organisationId } : {}), ...((await getPrincipal()).isSuperAdmin ? {} : { isSuperAdmin: false }) },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, slug: true, isSuperAdmin: true, _count: { select: { users: true } }, permissions: { select: { permission: { select: { key: true } } } } },
  });
  return roles.filter((r: (typeof roles)[number]) => roleShown(r.slug)).map((r: (typeof roles)[number]) => ({
    id: r.id, name: r.name, slug: r.slug, isPlatform: r.isSuperAdmin, users: r._count.users,
    // The platform team sees every organisation's roles, so nothing is hidden from them.
    inUse: r.isSuperAdmin || !me?.organisationId || roleInUse(r.slug, extra), core: CORE_ROLES.includes(r.slug),
    defaults: (Object.keys(ROLE_GRANTS[r.slug] ?? {}) as PermissionKey[]).filter((k) => permissionShown(k)),
    added: r.permissions.map((p: { permission: { key: string } }) => p.permission.key).filter((k: string): k is PermissionKey => k in PERMISSIONS && permissionShown(k)),
  }));
}

async function editableRole(roleId: string) {
  const p = await getPrincipal();
  const [me, role] = await Promise.all([
    prisma.user.findUnique({ where: { id: p.userId }, select: { organisationId: true } }),
    prisma.role.findUnique({ where: { id: roleId }, select: { id: true, name: true, slug: true, isSuperAdmin: true, organisationId: true } }),
  ]);
  if (!role) throw new Error('That role no longer exists — refresh the page.');
  if (role.isSuperAdmin) throw new Error('The Master Administrator role belongs to the platform team and already holds everything.');
  if (!p.isSuperAdmin && role.organisationId !== me?.organisationId) throw new Error('You can only change roles in your own organisation.');
  // Nobody widens their own access: a role you hold is changed by another administrator.
  if (!p.isSuperAdmin && p.roleSlugs.includes(role.slug)) throw new Error('You cannot change a role you hold yourself — ask another administrator.');
  return { p, role };
}

/** Add a catalogue permission to a role (database grant). */
export async function grantRolePermission(roleId: string, key: string): Promise<void> {
  await authorize('admin.roles.manage', undefined, 'roles.grant');
  if (!(key in PERMISSIONS)) throw new Error('That permission does not exist.');
  // The platform account's own steps are never given to an organisation's roles.
  if (isPlatformOnlyKey(key)) throw new Error('That step belongs to the platform account and cannot be given to a role.');
  // The MD's own decisions (OWNER_ONLY_KEYS) are never handed to another role.
  if (isOwnerOnlyKey(key)) throw new Error('That decision is the MD’s alone and cannot be given to another role.');
  // Stage 5: switched for each role in its own place on the Roles page (setContinueWithoutApproval), never added here.
  if (key === CONTINUE_WITHOUT_APPROVAL) throw new Error('Switch this on or off under “Continue a job without the customer” on the Roles page.');
  if (key === DIRECT_INVOICE) throw new Error('Switch this on or off under “Direct invoice” on the Roles page.');
  if (key === INVOICE_ISSUE) throw new Error('Switch this on or off under “Prepare and issue invoices” on the Roles page.');
  const { p, role } = await editableRole(roleId);
  if (key in (ROLE_GRANTS[role.slug] ?? {})) throw new Error('This role already includes that permission by default.');
  // No one hands out more than they hold: outside the Organisation Administrator (and the platform team),
  // a permission can only be added to a role by someone who has it themselves, and never to an administrator role.
  if (!p.isSuperAdmin && !p.roleSlugs.includes('administrator')) {
    if (role.slug === 'administrator' || role.slug === 'branch-administrator') throw new Error('Only an Organisation Administrator can change the administrator roles.');
    if (scopeFor(p, key as PermissionKey) === null) throw new Error('You can only add a permission you hold yourself — ask an Organisation Administrator.');
  }
  const perm = await prisma.permission.upsert({ where: { key }, update: {}, create: { key, description: PERMISSIONS[key as PermissionKey].label } });
  await prisma.rolePermission.upsert({ where: { roleId_permissionId: { roleId, permissionId: perm.id } }, update: {}, create: { roleId, permissionId: perm.id } });
  await writeAuditLog({ userId: p.userId, action: 'role.permission_granted', entityType: 'Role', entityId: roleId, metadata: { role: role.name, permission: PERMISSIONS[key as PermissionKey].label } });
  // Everyone holding the role is emailed their full, current access by the
  // 10-minute job — one email for a batch of changes (lib/access-notices.ts).
  revalidatePath('/roles');
  revalidatePath('/permissions');
}

/** Remove an added permission from a role (defaults cannot be removed here). */
export async function revokeRolePermission(roleId: string, key: string): Promise<void> {
  await authorize('admin.roles.manage', undefined, 'roles.revoke');
  const { p, role } = await editableRole(roleId);
  const perm = await prisma.permission.findUnique({ where: { key }, select: { id: true } });
  const removed = perm ? (await prisma.rolePermission.deleteMany({ where: { roleId, permissionId: perm.id } })).count : 0;
  // Nothing was added, so nothing changed: no audit entry, no access-changed email.
  if (removed === 0) return;
  await writeAuditLog({ userId: p.userId, action: 'role.permission_revoked', entityType: 'Role', entityId: roleId, metadata: { role: role.name, permission: PERMISSIONS[key as PermissionKey]?.label ?? key } });
  revalidatePath('/roles');
  revalidatePath('/permissions');
}

export type RoleHolder = { id: string; fullName: string; branch: string | null; isActive: boolean };

/** Who holds a role (this organisation only), for the role's own page. At most 200. */
export async function listRoleHolders(roleId: string): Promise<RoleHolder[]> {
  await authorize('admin.roles.manage', undefined, 'roles.holders');
  const p = await getPrincipal();
  // The role itself must be this organisation's (out of reach behaves like none).
  const role = await prisma.role.findUnique({ where: { id: String(roleId ?? '') }, select: { id: true, organisationId: true, isSuperAdmin: true } });
  if (!role || (!p.isSuperAdmin && (role.isSuperAdmin || !(await inMyOrganisation(role.organisationId))))) return [];
  const me = await prisma.user.findUnique({ where: { id: p.userId }, select: { organisationId: true } });
  const rows = await prisma.userRole.findMany({
    where: { roleId: role.id, user: me?.organisationId ? { organisationId: me.organisationId } : {} },
    orderBy: { user: { fullName: 'asc' } },
    take: 200,
    select: { user: { select: { id: true, fullName: true, isActive: true, branch: { select: { name: true } } } } },
  });
  return rows.map((r: (typeof rows)[number]) => ({ id: r.user.id, fullName: r.user.fullName, isActive: r.user.isActive, branch: r.user.branch?.name ?? null }));
}

/**
 * Switch a role on or off for the organisation. This edition runs on two
 * roles (Owner / MD and Front Desk (Admin)); every other role is switched off
 * and hidden until it is switched on here. Nothing is deleted: the role and
 * what it allows stay as they are. A role people still hold cannot be
 * switched off (move them to another role first).
 */
export async function setRoleInUse(roleId: string, on: boolean): Promise<void> {
  await authorize('admin.roles.manage', undefined, on ? 'roles.switch_on' : 'roles.switch_off');
  const p = await getPrincipal();
  const role = await prisma.role.findUnique({ where: { id: String(roleId ?? '') }, select: { id: true, name: true, slug: true, isSuperAdmin: true, organisationId: true } });
  if (!role || role.isSuperAdmin || !role.organisationId || !(await inMyOrganisation(role.organisationId))) throw new Error('That role no longer exists — refresh the page.');
  if (CORE_ROLES.includes(role.slug)) throw new Error('This role is always on: the workshop runs on it.');
  if (!on) {
    const holders = await prisma.userRole.count({ where: { roleId: role.id, user: { isActive: true, binnedAt: null } } });
    if (holders) throw new Error(`${holders} ${holders === 1 ? 'person still has' : 'people still have'} this role. Give them another role first, then switch it off.`);
  }
  const org = await prisma.organisation.findUnique({ where: { id: role.organisationId }, select: { extraRoles: true } });
  if (!org) throw new Error('That role no longer exists — refresh the page.');
  const has = org.extraRoles.includes(role.slug);
  if (has === on) return;
  const next = on ? [...org.extraRoles, role.slug] : org.extraRoles.filter((s: string) => s !== role.slug);
  await prisma.organisation.update({ where: { id: role.organisationId }, data: { extraRoles: next } });
  await writeAuditLog({ userId: p.userId, action: on ? 'role.switched_on' : 'role.switched_off', entityType: 'Role', entityId: role.id, organisationId: role.organisationId, metadata: { role: role.name } });
  revalidatePath('/roles');
  revalidatePath('/users');
}

export type ContinueRole = { id: string; slug: string; name: string; on: boolean };

/** The per-role switches the MD holds: continuing a job without the customer, preparing and issuing invoices, and the direct invoice. */
type RoleSwitch = 'continue' | 'invoice' | 'direct';
const SWITCH = {
  continue: { column: 'continueWithoutApprovalRoles', key: CONTINUE_WITHOUT_APPROVAL, mdAlways: 'The MD can always continue a job without the customer.', never: 'A role that works on the vehicle never continues a job without the customer’s approval.' },
  invoice: { column: 'invoiceRoles', key: INVOICE_ISSUE, mdAlways: 'The MD can always prepare and issue invoices.', never: 'A role that works on the vehicle never prepares or issues invoices.' },
  direct: { column: 'directInvoiceRoles', key: DIRECT_INVOICE, mdAlways: 'The MD can always issue a direct invoice.', never: 'A role that works on the vehicle never issues a direct invoice.' },
} as const;

/** A role that handles a job's money (by role, or given on the Roles screen): the roles the invoice switch is for. */
function handlesMoney(slug: string, dbKeys: string[]): boolean {
  const g = ROLE_GRANTS[slug];
  return Boolean(g?.['workshop.payment.record'] || g?.['workshop.close.approve']) || dbKeys.includes('workshop.payment.record') || dbKeys.includes('workshop.close.approve');
}

async function listSwitch(which: RoleSwitch): Promise<ContinueRole[]> {
  await authorize('admin.approval_switches.set', undefined, `roles.${which}_list`);
  const me = await prisma.user.findUnique({ where: { id: (await getPrincipal()).userId }, select: { organisationId: true, organisation: { select: { extraRoles: true, continueWithoutApprovalRoles: true, invoiceRoles: true, directInvoiceRoles: true } } } });
  if (!me?.organisationId || !me.organisation) return [];
  const roles = await prisma.role.findMany({ where: { organisationId: me.organisationId, isSuperAdmin: false }, orderBy: { name: 'asc' }, select: { id: true, slug: true, name: true, permissions: { select: { permission: { select: { key: true } } } } } });
  const on: string[] = me.organisation[SWITCH[which].column];
  return roles
    .filter((r: { slug: string }) => roleShown(r.slug) && roleInUse(r.slug, me.organisation!.extraRoles) && mayContinueWithoutApprovalBeSwitched(r.slug))
    // Invoices: for the roles that handle a job's money (the switch sits on top of that, it does not replace it).
    .filter((r: { slug: string; permissions: { permission: { key: string } }[] }) => which !== 'invoice' || handlesMoney(r.slug, r.permissions.map((x) => x.permission.key)))
    .map((r: { id: string; slug: string; name: string }) => ({ id: r.id, slug: r.slug, name: r.name, on: on.includes(r.slug) }));
}

/**
 * The MD switches one of them on or off for a role. Recorded; nothing already recorded changes. The MD's own role
 * always holds them; a role that works on the vehicle never can. The MD's alone (admin.approval_switches.set): the
 * Front Desk and the Organisation Administrator, who may hold the rest of the Roles screen, cannot switch these, not
 * even with the key added to their role.
 */
async function setSwitch(which: RoleSwitch, roleId: string, on: boolean): Promise<void> {
  await authorize('admin.approval_switches.set', undefined, `roles.${which}_switch`, 'Only the MD switches this for a role.');
  const p = await getPrincipal();
  const role = await prisma.role.findUnique({ where: { id: String(roleId ?? '') }, select: { id: true, name: true, slug: true, isSuperAdmin: true, organisationId: true } });
  if (!role || role.isSuperAdmin || !role.organisationId || !(await inMyOrganisation(role.organisationId))) throw new Error('That role no longer exists — refresh the page.');
  if (role.slug === 'owner') throw new Error(SWITCH[which].mdAlways);
  if (!mayContinueWithoutApprovalBeSwitched(role.slug)) throw new Error(SWITCH[which].never);
  const column = SWITCH[which].column;
  const org = await prisma.organisation.findUnique({ where: { id: role.organisationId }, select: { continueWithoutApprovalRoles: true, invoiceRoles: true, directInvoiceRoles: true } });
  if (!org) throw new Error('That role no longer exists — refresh the page.');
  const list: string[] = org[column];
  if (list.includes(role.slug) === on) return;
  const next = on ? [...list, role.slug] : list.filter((s: string) => s !== role.slug);
  // Compare-and-set on the list read, so two changes at once never lose one.
  const moved = await prisma.organisation.updateMany({ where: { id: role.organisationId, [column]: { equals: list } }, data: { [column]: next } });
  if (moved.count !== 1) throw new Error('This was changed by someone else just now — refresh the page.');
  await writeAuditLog({ userId: p.userId, action: on ? 'role.permission_granted' : 'role.permission_revoked', entityType: 'Role', entityId: role.id, organisationId: role.organisationId, metadata: { role: role.name, permission: PERMISSIONS[SWITCH[which].key].label, key: SWITCH[which].key } });
  revalidatePath('/roles');
}

/** Stage 5: the roles the MD may switch for continuing a job without the customer's approval, and whether each is on. */
export async function listContinueWithoutApprovalRoles(): Promise<ContinueRole[]> { return listSwitch('continue'); }
/** Stage 5: "continue a job without the customer" on or off for a role (the MD's). */
export async function setContinueWithoutApproval(roleId: string, on: boolean): Promise<void> { return setSwitch('continue', roleId, on); }
/** Stage 5: the roles the MD may switch for preparing and issuing invoices (those that handle a job's money). */
export async function listInvoiceRoles(): Promise<ContinueRole[]> { return listSwitch('invoice'); }
/** Stage 5: preparing and issuing invoices on or off for a role (the MD's). */
export async function setInvoiceRole(roleId: string, on: boolean): Promise<void> { return setSwitch('invoice', roleId, on); }
/** Phase 5: the roles the MD may switch for the direct invoice. */
export async function listDirectInvoiceRoles(): Promise<ContinueRole[]> { return listSwitch('direct'); }
/** Phase 5: the direct invoice on or off for a role (the MD's). */
export async function setDirectInvoice(roleId: string, on: boolean): Promise<void> { return setSwitch('direct', roleId, on); }
