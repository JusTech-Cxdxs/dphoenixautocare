/**
 * Staff roles: a person's role is always chosen from the organisation's real
 * roles (never typed), and it decides which pickers the person appears in.
 * Pure: no database, no framework imports (relative imports only), so the
 * same rules serve the server actions, the pages and the unit tests.
 *
 *  • The job title stays free text ("Panel beater", "Auto electrician"); the
 *    role is the system's own (Technician, Front Desk (Admin)…).
 *  • A role is offered only when the organisation uses it (roleInUse: the
 *    edition's own roles always, any other once switched on in Roles).
 *  • The Front Desk (Workshop → Staff records) never gives a role that runs
 *    people or roles (the Owner / MD, Front Desk (Admin), administrators):
 *    that stays with the MD on Users.
 *  • The technician pickers list the people whose role is Technician or
 *    Workshop Supervisor, and the older records whose role is not set yet
 *    (so nobody disappears from a picker before their role is chosen).
 */
import { ROLE_GRANTS, roleInUse } from './authz/catalogue';

/** Shown for a staff record whose role has not been chosen yet (an older record with a typed role only). */
export const ROLE_NOT_SET = 'Role not set — choose one';

/** The roles whose holders are offered in the technician pickers (a supervisor can do anything a technician can). */
export const TECHNICIAN_PICKER_ROLES: readonly string[] = ['technician', 'workshop-supervisor'];

/** Whether a person with these roles appears in a technician picker: a workshop hand only (never someone whose role is not set). */
export function inTechnicianPicker(roleSlugs: readonly string[]): boolean {
  return roleSlugs.some((s) => TECHNICIAN_PICKER_ROLES.includes(s));
}

/** The same rule as a database filter on users (Prisma `where`). */
export function technicianPickerWhere() {
  return { roles: { some: { role: { slug: { in: [...TECHNICIAN_PICKER_ROLES] } } } } };
}

/** Permissions that make a role one that runs people or roles. */
const PEOPLE_KEYS = ['admin.users.manage', 'admin.roles.manage'];

/**
 * Whether the Front Desk may put this role on a staff record (Workshop →
 * Staff records). Never the Owner / MD or Front Desk (Admin), and never a
 * role that manages people or roles by default or by a grant added on the
 * Roles page (`grantedKeys`).
 */
export function frontDeskMayGiveRole(slug: string, grantedKeys: readonly string[] = []): boolean {
  if (slug === 'owner' || slug === 'front-desk-admin') return false;
  const defaults = ROLE_GRANTS[slug] ?? {};
  return !PEOPLE_KEYS.some((k) => k in defaults || grantedKeys.includes(k));
}

/**
 * Phase 4, round 2: the Front Desk (anyone who does not manage people) gives no role wider than
 * Technician, as a person's main role or under "Also does", with or without a login. A role is no
 * wider than Technician when everything it allows, Technician allows too, as widely: its own defaults
 * (ROLE_GRANTS) and anything added on the Roles page (`grantedKeys`, counted as organisation-wide).
 * Technician's own additions on the Roles page count for Technician the same way.
 */
const SCOPE_RANK: Record<string, number> = { OWN: 1, ASSIGNED: 1, DEPARTMENT: 2, BRANCH: 3, ALL: 4 };
function effectiveGrants(slug: string, grantedKeys: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const [k, scope] of Object.entries(ROLE_GRANTS[slug] ?? {})) out.set(k, SCOPE_RANK[String(scope)] ?? 4);
  for (const k of grantedKeys) out.set(k, 4);
  return out;
}
export function noWiderThanTechnician(slug: string, grantedKeys: readonly string[] = [], technicianGrantedKeys: readonly string[] = []): boolean {
  if (slug === 'technician') return true;
  if (!frontDeskMayGiveRole(slug, grantedKeys)) return false;
  const tech = effectiveGrants('technician', technicianGrantedKeys);
  for (const [k, rank] of effectiveGrants(slug, grantedKeys)) {
    const t = tech.get(k);
    if (t === undefined || rank > t) return false;
  }
  return true;
}

export type CandidateRole = { slug: string; name: string; isSuperAdmin: boolean; organisationId: string | null; grantedKeys?: readonly string[] };

/**
 * Why a role may not be given here (a plain sentence), or null when it may.
 *  • by 'md': the MD on Users (any of the organisation's switched-on roles;
 *    the Owner / MD role only by an Owner / MD or the platform account).
 *  • by 'front-desk': Workshop → Staff records (frontDeskMayGiveRole too).
 * `shown` is the edition's filter (lib/edition.ts roleShown).
 */
export function roleRefusal(
  role: CandidateRole | null | undefined,
  ctx: { organisationId: string | null; extraRoles: readonly string[] | null | undefined; by: 'md' | 'front-desk'; actorIsOwner: boolean; actorIsPlatform?: boolean; shown?: (slug: string) => boolean },
): string | null {
  if (!role || role.isSuperAdmin || !ctx.organisationId || role.organisationId !== ctx.organisationId) return 'Choose a role from the list.';
  if (ctx.shown && !ctx.shown(role.slug)) return 'Choose a role from the list.';
  if (!roleInUse(role.slug, ctx.extraRoles)) return `${role.name} is switched off. The MD switches it on first (Roles → Other roles).`;
  if (ctx.by === 'front-desk' && !frontDeskMayGiveRole(role.slug, role.grantedKeys)) return `Only the MD gives the ${role.name} role, on Users.`;
  if (role.slug === 'owner' && !ctx.actorIsOwner && !ctx.actorIsPlatform) return 'Only the Owner / MD can give the Owner / MD role.';
  return null;
}

/** The test-leftover hint of the Organisation check: an address or a name that looks like a test. A hint only. */
const TEST_DOMAINS = ['@e2e.test', '@example.com', '@example.org'];
export function looksLikeTestLeftover(email: string | null | undefined, name: string | null | undefined): boolean {
  const e = (email ?? '').trim().toLowerCase();
  const n = (name ?? '').toLowerCase();
  if (e && (TEST_DOMAINS.some((d) => e.endsWith(d)) || e.endsWith('.invalid'))) return true;
  // Whole words only: "Ademola", "Demola" or "Testimony" are real names, not tests.
  return /(^|[^a-z0-9])(test|demo|e2e)($|[^a-z0-9])/.test(n);
}

/** A whole-word test, demo or e2e in a name (not "Ademola", "Testimony"). */
export function nameLooksLikeTest(name: string | null | undefined): boolean {
  return /(^|[^a-z0-9])(test|demo|e2e)($|[^a-z0-9])/.test((name ?? '').toLowerCase());
}

/**
 * Customers, vehicles and job cards on the Organisation check: listed only
 * when clearly test data — a test word in the name, or an @e2e.test /
 * @no-login.invalid address. An example.com / example.org address alone is
 * NOT enough (staff may type one as a placeholder for a real customer):
 * such customers are counted, never listed.
 */
export function customerLooksLikeTest(email: string | null | undefined, name: string | null | undefined): boolean {
  const e = (email ?? '').trim().toLowerCase();
  if (e.endsWith('@e2e.test') || e.endsWith('@no-login.invalid')) return true;
  return nameLooksLikeTest(name);
}
export function hasExampleAddress(email: string | null | undefined): boolean {
  const e = (email ?? '').trim().toLowerCase();
  return e.endsWith('@example.com') || e.endsWith('@example.org');
}

/**
 * The roles a LOGIN may be given with by someone who does not manage people
 * (the Front Desk on Workshop → Staff records). Before Part A an invitation
 * from Staff records always gave Technician, so that is the set. A staff
 * record WITHOUT a login may hold any switched-on operational role (it only
 * decides which pickers offer the person); people-managing roles stay the
 * MD's (frontDeskMayGiveRole). The MD (admin.users.manage) gives any role.
 */
export const LOGIN_ROLES_WITHOUT_PEOPLE_MANAGEMENT: readonly string[] = ['technician'];
export function loginRoleAllowed(roleSlugs: readonly string[], actorManagesPeople: boolean): boolean {
  if (actorManagesPeople) return true;
  return roleSlugs.every((s) => LOGIN_ROLES_WITHOUT_PEOPLE_MANAGEMENT.includes(s));
}
export function loginRoleRefusal(roles: readonly { slug: string; name: string }[], actorManagesPeople: boolean): string | null {
  if (actorManagesPeople) return null;
  const bad = roles.find((r) => !LOGIN_ROLES_WITHOUT_PEOPLE_MANAGEMENT.includes(r.slug));
  return bad ? `Only the MD can give a login with the ${bad.name} role — ask the MD to do it under Users.` : null;
}
