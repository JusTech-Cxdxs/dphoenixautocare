import { cache } from 'react';
import { perRequest } from '@/lib/request-memo';
import { unstable_cache } from 'next/cache';
import { redirect } from 'next/navigation';
import { prisma } from '@ejo/database';
import { requireUser } from '@/lib/actions/workshop';
import { writeAuditLog } from '@/lib/workshop-core';
import { decide as catalogueDecide, worksOwnJobs, grantScopes, roleInUse, hasBranchLens, scopeFor, withheldFor, continuesWithoutApproval, issuesDirectInvoices, DIRECT_INVOICE, CONTINUE_WITHOUT_APPROVAL, issuesInvoices, INVOICE_ISSUE, type Decision, type PermissionKey, type Principal, type RecordContext, PERMISSIONS } from './catalogue';
import { isOffPermission } from '@/lib/edition';
import { featureOn } from '@/lib/modules';
import { signedInContext, type ActiveAssist } from '@/lib/assist/server';
import { AREA_VIEW, moduleInView } from './navigation';
import { vehicleAccessFor, vehicleHrefFor, type VehicleAccess, type VehicleLinkRef } from './vehicle-link';

/**
 * Every server-side check in this file goes through here: a permission that
 * belongs to an area this edition switches off (lib/edition.ts — the Store,
 * Warranty, the assembly plant, outside purchases, news, data requests) is
 * refused for everyone, the platform team included, so a pasted link or a
 * direct call to a switched-off action does nothing. Switching the module
 * back on (lib/modules.ts) restores the catalogue's own decision.
 */
const OFF_IN_EDITION: Decision = { allowed: false, scope: null, reason: 'Switched off in this edition' };
function decide(p: Principal, key: PermissionKey, record?: RecordContext): Decision {
  return isOffPermission(key) ? OFF_IN_EDITION : catalogueDecide(p, key, record);
}

/**
 * Server-side enforcement of the Authorization Catalogue. Server-only (NOT a
 * 'use server' file — nothing here is callable from outside the server).
 */

/** An organisation's branches — shared across requests for five minutes
 * (branches are rarely added; a new one is reachable within minutes). */
const branchesOfOrganisation = unstable_cache(
  async (organisationId: string): Promise<string[]> =>
    (await prisma.branch.findMany({ where: { businessUnit: { organisationId } }, select: { id: true } })).map((b: { id: string }) => b.id),
  ['org-branches-v1'],
  { revalidate: 300, tags: ['org-structure'] },
);

const soleOrganisationId = unstable_cache(
  async (): Promise<string | null> => {
    const orgs = await prisma.organisation.findMany({ select: { id: true }, take: 2 });
    return orgs.length === 1 ? orgs[0]!.id : null;
  },
  ['sole-organisation-v1'],
  { revalidate: 300, tags: ['org-structure'] },
);

/** A person's principal, loaded once per request. */
const principalFor = perRequest('principalFor', async (userId: string): Promise<Principal> => {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, branchId: true, departmentId: true, organisationId: true, accessGrants: true, organisation: { select: { frontDeskSeesMoney: true, extraRoles: true, continueWithoutApprovalRoles: true, directInvoiceRoles: true, invoiceRoles: true } }, roles: { select: { role: { select: { slug: true, isSuperAdmin: true, permissions: { select: { permission: { select: { key: true } } } } } } } } },
  });
  const isSuperAdmin = (u?.roles ?? []).some((r: { role: { isSuperAdmin: boolean } }) => r.role.isSuperAdmin);
  // The tenant fence: every branch of this person's organisation.
  // A staff account not yet placed in an organisation, while the platform has
  // exactly one: it belongs to that one (the v23 SQL makes this permanent).
  const organisationId = u?.organisationId ?? (isSuperAdmin ? null : await soleOrganisationId());
  // Fails CLOSED: a staff account with no organisation (once there is more than
  // one organisation) reaches no branch at all — never "every branch".
  const orgBranchIds = isSuperAdmin ? undefined : organisationId ? await branchesOfOrganisation(organisationId) : [];
  // A role the organisation has switched off (Settings → Roles → Other roles) gives its holder nothing.
  const roles = (u?.roles ?? []).filter((r: { role: { slug: string; isSuperAdmin: boolean } }) => isSuperAdmin || !u?.organisation || roleInUse(r.role.slug, u.organisation.extraRoles));
  // Database grants can ADD permissions the catalogue defines (scope: branch).
  const extra: Partial<Record<PermissionKey, 'BRANCH'>> = {};
  for (const r of roles) for (const rp of r.role.permissions) if (rp.permission.key in PERMISSIONS) extra[rp.permission.key as PermissionKey] = 'BRANCH';
  // What the MD granted this person (Business Analytics, system settings, IT control room).
  const granted = isSuperAdmin ? {} : grantScopes(u?.accessGrants);
  // Stage 5: continuing a job without the customer's approval, for the roles the organisation lists (the MD switches
  // them on the Roles screen; the Front Desk by default). Never a technician's (lib/authz/catalogue).
  if (!isSuperAdmin && u?.organisation && continuesWithoutApproval(roles.map((r: { role: { slug: string } }) => r.role.slug), u.organisation.continueWithoutApprovalRoles)) {
    granted[CONTINUE_WITHOUT_APPROVAL] = 'ALL';
  }
  // Phase 5: the direct invoice, for the roles the organisation lists (the Front Desk by default; never a technician's).
  // Its own switch, beside "Prepare and issue invoices" on the Roles page (a role need not handle a job's money for it).
  if (!isSuperAdmin && u?.organisation && issuesDirectInvoices(roles.map((r: { role: { slug: string } }) => r.role.slug), u.organisation.directInvoiceRoles)) {
    granted[DIRECT_INVOICE] = 'ALL';
  }
  // Stage 5: preparing and issuing invoices, for the roles the organisation lists (Accounts, the Manager and the Front
  // Desk by default; the MD switches them). On top of the money permissions each route already asks for.
  if (!isSuperAdmin && u?.organisation && issuesInvoices(roles.map((r: { role: { slug: string } }) => r.role.slug), u.organisation.invoiceRoles)) {
    granted[INVOICE_ISSUE] = 'ALL';
  }
  return {
    userId,
    isSuperAdmin,
    organisationId,
    orgBranchIds,
    roleSlugs: roles.map((r: { role: { slug: string } }) => r.role.slug),
    branchId: u?.branchId ?? null,
    departmentId: u?.departmentId ?? null,
    extraGrants: { ...extra, ...granted },
    // "Front Desk sees money totals" switched off (Organisation → How the workshop runs).
    withheld: isSuperAdmin ? undefined : withheldFor(roles.map((r: { role: { slug: string } }) => r.role.slug), u?.organisation, u?.accessGrants),
  };
});

/**
 * Another colleague's principal — ONLY to tailor what is shown to that
 * colleague (the how-to guides that fit their own permissions in a help
 * request). Never use it to authorise the signed-in person.
 */
export async function colleaguePrincipal(userId: string): Promise<Principal> {
  return principalFor(userId);
}

/**
 * The person the business rules run as, loaded once per request. During an
 * assisted session this is the colleague being helped (see requireUser), so
 * every check below applies the colleague's own permissions, never more.
 */
export const getPrincipal = perRequest('getPrincipal', async (): Promise<Principal> => {
  const user = await requireUser();
  const p = await principalFor(user.id);
  // The branch lens (headquarters roles): one branch of their own organisation, for now.
  const lens = await readBranchLens();
  if (!lens || !hasBranchLens(p) || !featureOn('multiBranch')) return p;
  // Not while working for a colleague (their view is theirs), and only an active branch of the person's own organisation.
  if (await signedInContext().then((c) => Boolean(c?.assist)).catch(() => true)) return p;
  if (!p.isSuperAdmin && !(p.orgBranchIds ?? []).includes(lens)) return p;
  if (await prisma.branch.count({ where: { id: lens, isActive: true } })) return { ...p, lensBranchId: lens };
  return p;
});

/**
 * Logs follow the branch lens by WHO acted: with one branch chosen, only the
 * entries of that branch's people (logs have no branch of their own).
 * Organisation-wide view: no filter.
 */
export async function lensPeopleWhere(): Promise<{ userId?: { in: string[] } }> {
  const p = await getPrincipal();
  if (!p.lensBranchId) return {};
  const people = await prisma.user.findMany({ where: { branchId: p.lensBranchId, ...(p.organisationId ? { organisationId: p.organisationId } : {}) }, select: { id: true }, take: 5000 });
  return { userId: { in: people.map((u: { id: string }) => u.id) } };
}

/**
 * The kind of branch this person belongs to, and the kind they are looking at
 * through the branch bar — for the menu (lib/authz/navigation: a plant has no
 * Inventory, a workshop has no line). Read once per request.
 */
export const getBranchView = perRequest('getBranchView', async (): Promise<{ ownBranchType: string | null; lensBranchType: string | null }> => {
  const p = await getPrincipal();
  const ids = [p.branchId, p.lensBranchId].filter((x): x is string => Boolean(x));
  if (!ids.length) return { ownBranchType: null, lensBranchType: null };
  const rows = await prisma.branch.findMany({ where: { id: { in: ids } }, select: { id: true, type: true } });
  const typeOf = (id: string | null | undefined) => rows.find((b: { id: string }) => b.id === id)?.type ?? null;
  return { ownBranchType: typeOf(p.branchId), lensBranchType: typeOf(p.lensBranchId) };
});

/**
 * An area a person's own branch does not have, opened by a pasted link or a
 * bookmark (the menu never offers it): null when the area is theirs to open,
 * otherwise their branch, so the page explains it in plain words. The same
 * rule as the menu (moduleInView). It applies to someone whose access is to
 * their own branch; a person who sees the whole organisation and has chosen
 * one branch in the branch bar is told so by the bar, with the way back.
 */
export async function areaNotAtMyBranch(moduleKey: 'workshop' | 'inventory' | 'warranty'): Promise<{ branchName: string; branchType: string; hasPlant: boolean } | null> {
  const p = await getPrincipal();
  const view = await getBranchView();
  if (view.lensBranchType || !view.ownBranchType || !p.branchId) return null;
  if (moduleInView(p, moduleKey, [AREA_VIEW[moduleKey]!], view)) return null;
  const b = await prisma.branch.findUnique({ where: { id: p.branchId }, select: { name: true } });
  return { branchName: b?.name ?? 'Your branch', branchType: view.ownBranchType, hasPlant: view.ownBranchType === 'ASSEMBLY_PLANT' && decide(p, 'plant.view').allowed };
}

/** The cookie holding the branch lens (a branch id; empty = all branches). */
export const LENS_COOKIE = 'ejo-branch-lens';

/** The lens cookie for this request; none outside a request (scheduled jobs, after()). */
async function readBranchLens(): Promise<string | null> {
  try {
    const { cookies } = await import('next/headers');
    const v = (await cookies()).get(LENS_COOKIE)?.value ?? '';
    return /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * The person who actually signed in — the assistant during an assisted
 * session. Only for starting, ending and listing assisted sessions.
 */
export const getSignedInPrincipal = perRequest('getSignedInPrincipal', async (): Promise<Principal> => {
  const ctx = await signedInContext();
  if (!ctx) throw new Error('Not authenticated.');
  return principalFor(ctx.userId);
});

/** authorize(), checked against the signed-in person rather than the colleague being assisted. */
export async function authorizeAsSignedIn(key: PermissionKey, record: RecordContext | undefined, where: string, message = 'You do not have permission to do this.'): Promise<Principal> {
  const p = await getSignedInPrincipal();
  const d = decide(p, key, record);
  if (!d.allowed) {
    await logDenied(p.userId, key, where, d.reason);
    throw new Error(message);
  }
  return p;
}

/** The assisted session running in this browser, if any (null when working alone). */
export async function currentAssist(): Promise<ActiveAssist | null> {
  return (await signedInContext())?.assist ?? null;
}

/** Pages and actions that only make sense for one's own account (password,
 * profile, notification settings) refuse during an assisted session. */
export const NOT_DURING_ASSIST = 'This is not available during an assisted session. End the session first.';
export async function refuseDuringAssist(where: string): Promise<void> {
  const a = await currentAssist();
  if (a) {
    await writeAuditLog({ userId: a.subject.id, action: 'access.denied', entityType: 'Access', entityId: where.slice(0, 120), metadata: { reason: 'Not available during an assisted session' } }).catch(() => undefined);
    throw new Error(NOT_DURING_ASSIST);
  }
}

export async function can(key: PermissionKey, record?: RecordContext): Promise<Decision> {
  return decide(await getPrincipal(), key, record);
}

/** Record a refusal in the audit trail — a security signal, never noise for users. */
// Once per request: a page and its layout both guard, and render together.
const logDenied = cache(async (userId: string, key: PermissionKey, where: string, reason: string) => {
  await writeAuditLog({ userId, action: 'access.denied', entityType: 'Access', entityId: where.slice(0, 120), metadata: { permission: key, reason } }).catch(() => undefined);
});

/** Where a refused person is sent: the access-denied page, naming what was needed. */
const deniedAddress = (key: PermissionKey) => `/access-denied?area=${encodeURIComponent(PERMISSIONS[key].label)}`;

/**
 * The check behind guardPage, without the redirect: null when allowed,
 * otherwise the access-denied address (the refusal is recorded). Layouts use
 * it through lib/authz/layout-guard, which shows the refusal in place of the
 * section and moves to that address in the browser: a redirect thrown by a
 * layout while the page streams in breaks the router in the browser (React
 * error #310, "rendered more hooks"); a page's redirect does not.
 */
export async function pageRefusal(key: PermissionKey, where: string): Promise<string | null> {
  const p = await getPrincipal();
  const d = decide(p, key);
  if (d.allowed) return null;
  await logDenied(p.userId, key, where, d.reason);
  return deniedAddress(key);
}

/** Pages: refuse on the SERVER (pasted links included). Layouts use layoutGuard (lib/authz/layout-guard). */
export async function guardPage(key: PermissionKey, where: string): Promise<void> {
  const to = await pageRefusal(key, where);
  if (to) redirect(to);
}

/**
 * Pages that are about the whole organisation (Headquarters: every branch
 * side by side). Holding the permission for one's own branch is not enough —
 * the same rule as the menu, so typing the address never opens what the menu
 * does not offer.
 */
export async function organisationWideRefusal(key: PermissionKey, where: string): Promise<string | null> {
  const p = await getPrincipal();
  if (!isOffPermission(key) && (p.isSuperAdmin || scopeFor(p, key) === 'ALL')) return null;
  await logDenied(p.userId, key, where, 'This page is for people who see the whole organisation');
  return `/access-denied?area=${encodeURIComponent('Headquarters (the whole organisation)')}`;
}

export async function guardOrganisationWide(key: PermissionKey, where: string): Promise<void> {
  const to = await organisationWideRefusal(key, where);
  if (to) redirect(to);
}

/** pageRefusal for pages open to people with ANY of several permissions. */
export async function anyPageRefusal(keys: PermissionKey[], where: string): Promise<string | null> {
  const p = await getPrincipal();
  if (keys.some((k) => decide(p, k).allowed)) return null;
  await logDenied(p.userId, keys[0]!, where, 'No role grants any of the permissions this page needs');
  return deniedAddress(keys[0]!);
}

/** Pages open to people with ANY of several permissions (e.g. Deliveries:
 * the gate or the Store). Refuses on the server like guardPage. */
export async function guardAnyPage(keys: PermissionKey[], where: string): Promise<void> {
  const to = await anyPageRefusal(keys, where);
  if (to) redirect(to);
}

/**
 * Finance's own corner of Data Exchange: confirming the value of opening
 * stock and invoice history after an import. Never for someone whose Data
 * Exchange access is held back (the Front Desk in this edition: Data Exchange
 * is the MD's), however much they do with payments.
 */
export async function financeConfirmsImports(): Promise<boolean> {
  const p = await getPrincipal();
  if (p.withheld?.includes('dataexchange.import.run')) return false;
  return decide(p, 'workshop.payment.record').allowed;
}

/** The reach of the FIRST permission this person holds — for lists shared by
 * two departments (Deliveries: the gate and the Store). */
export async function firstReach(keys: PermissionKey[]): Promise<{ branchId?: string | { in: string[] } }> {
  const p = await getPrincipal();
  const k = keys.find((x) => decide(p, x).allowed);
  return k ? reachWhere(k) : { branchId: '__no_access__' };
}

/** Server actions: throw a plain message when not allowed. A module may pass
 * its own wording (e.g. "Only Store staff can record a goods receipt."). */
export async function authorize(key: PermissionKey, record?: RecordContext, where = 'action', message = 'You do not have permission to do this.'): Promise<void> {
  const p = await getPrincipal();
  const d = decide(p, key, record);
  if (!d.allowed) {
    await logDenied(p.userId, key, where, d.reason);
    throw new Error(message);
  }
}

/**
 * Workflow helpers that check ASSIGNMENT (the job's own supervisor, the
 * branch's manager for this step…) call this when they refuse, so every
 * refusal — catalogue or workflow — lands in the audit trail as
 * access.denied with the permission it was about. Always throws.
 */
export async function refuse(key: PermissionKey, where: string, message: string): Promise<never> {
  const p = await getPrincipal().catch(() => null);
  if (p) await logDenied(p.userId, key, where, 'Not the person this step is waiting on');
  throw new Error(message);
}

/** Quiet yes/no for showing or hiding a button — the SAME rule the action
 * enforces, so the screen never offers what the server would refuse. */
export async function allows(key: PermissionKey, record?: RecordContext): Promise<boolean> {
  return decide(await getPrincipal(), key, record).allowed;
}

/** Records: out of scope behaves exactly like "not found" (no existence leak). */
export async function canSeeRecord(key: PermissionKey, record: RecordContext, where: string): Promise<boolean> {
  const p = await getPrincipal();
  const d = decide(p, key, record);
  if (!d.allowed) await logDenied(p.userId, key, where, d.reason);
  return d.allowed;
}

/**
 * Lists, search and exports: turn the person's reach into a database filter,
 * so a list can never show more than the record pages would. Branch-scoped
 * people get their branch; organisation-wide people get no extra filter.
 */
/**
 * `lens: false` for one record, a write, or a person's own work: the branch
 * lens is a way of LOOKING at lists and analytics, so a record opened from a
 * link (or acted on) is never hidden by it.
 */
export async function reachWhere(key: PermissionKey, opts: { lens?: boolean } = {}): Promise<{ branchId?: string | { in: string[] } }> {
  const p = await getPrincipal();
  const d = decide(p, key);
  if (!d.allowed) return { branchId: '__no_access__' };
  if (d.scope === 'BRANCH' && p.branchId) return { branchId: p.branchId };
  // Organisation-wide, looking at one branch for now (the branch lens): that branch only.
  if (d.scope === 'ALL' && p.lensBranchId && opts.lens !== false) return { branchId: p.lensBranchId };
  // Organisation-wide (or a person with no branch): every branch of THEIR
  // organisation — never another organisation's. The platform team: all.
  return p.orgBranchIds ? { branchId: { in: p.orgBranchIds } } : {};
}

/**
 * The branches of one kind within the person's reach (lib/branch-types.ts):
 * the plant pages see only assembly-plant branches, the workshop only
 * workshop branches. `branchIds` is what the lists filter on (empty: nothing
 * is shown, never someone else's data); `reason` says why it is empty, in
 * plain words, so a page can explain instead of looking broken; `lensOff`
 * is the plant branch the person could switch their lens to.
 */
export type TypedReach = {
  where: { branchId: { in: string[] } };
  branchIds: string[];
  branches: { id: string; name: string; sapPlant: string | null }[];
  reason: 'ok' | 'no-access' | 'no-branch-of-type' | 'lens-elsewhere';
  /** When the lens points at a branch of another kind: the branches of this kind the person could look at instead. */
  elsewhere: { id: string; name: string }[];
};
export async function typedReach(key: PermissionKey, types: readonly string[], opts: { lens?: boolean } = {}): Promise<TypedReach> {
  const p = await getPrincipal();
  const d = decide(p, key);
  const none = (reason: TypedReach['reason'], elsewhere: { id: string; name: string }[] = []): TypedReach => ({ where: { branchId: { in: [] } }, branchIds: [], branches: [], reason, elsewhere });
  if (!d.allowed) return none('no-access');
  const sel = { id: true, name: true, sapPlant: true } as const;
  const ofType = { type: { in: types as BranchTypeName[] }, isActive: true } as const;
  if (d.scope === 'BRANCH' && p.branchId) {
    const b = await prisma.branch.findMany({ where: { id: p.branchId, ...ofType }, select: sel });
    return b.length ? { where: { branchId: { in: b.map((x) => x.id) } }, branchIds: b.map((x) => x.id), branches: b, reason: 'ok', elsewhere: [] } : none('no-branch-of-type');
  }
  const mine = p.orgBranchIds ? { id: { in: p.orgBranchIds } } : {};
  const all = await prisma.branch.findMany({ where: { ...mine, ...ofType }, orderBy: { name: 'asc' }, select: sel, take: 200 });
  if (!all.length) return none('no-branch-of-type');
  if (d.scope === 'ALL' && p.lensBranchId && opts.lens !== false) {
    const b = all.filter((x) => x.id === p.lensBranchId);
    if (!b.length) return none('lens-elsewhere', all.map((x) => ({ id: x.id, name: x.name })));
    return { where: { branchId: { in: b.map((x) => x.id) } }, branchIds: b.map((x) => x.id), branches: b, reason: 'ok', elsewhere: [] };
  }
  return { where: { branchId: { in: all.map((x) => x.id) } }, branchIds: all.map((x) => x.id), branches: all, reason: 'ok', elsewhere: [] };
}
type BranchTypeName = 'WORKSHOP' | 'ASSEMBLY_PLANT' | 'SALES' | 'HEAD_OFFICE' | 'WAREHOUSE';

/** A branch id from a request is usable for this area only if it is in the person's reach AND of a fitting kind. */
export async function typedBranchWithinReach(key: PermissionKey, types: readonly string[], branchId: string | null | undefined): Promise<{ id: string; name: string; sapPlant: string | null } | null> {
  if (!branchId) return null;
  const r = await typedReach(key, types, { lens: false });
  return r.branches.find((b) => b.id === branchId) ?? null;
}

/** Records owned by an organisation directly (customers, staff, roles,
 * broadcasts, warranty providers and policies): the person's own
 * organisation; the platform team sees all. */
export async function orgWhere(): Promise<{ organisationId?: string }> {
  const p = await getPrincipal();
  if (p.isSuperAdmin) return {};
  return { organisationId: p.organisationId ?? '__no_organisation__' };
}

/** Organisation-owned reference data that existed before multi-organisation
 * support (warranty providers and policies): the person's organisation, or
 * not yet assigned (filled in by the v23 SQL — no row stays unassigned once a
 * second organisation exists). Wrapped in AND so it never clashes with a
 * query's own OR. */
export async function orgOwned(): Promise<{ AND?: { OR: ({ organisationId: string } | { organisationId: null })[] }[] }> {
  const p = await getPrincipal();
  if (p.isSuperAdmin) return {};
  return { AND: [{ OR: [{ organisationId: p.organisationId ?? '__no_organisation__' }, { organisationId: null }] }] };
}

/** The organisation a new record belongs to: the person's own (for the
 * platform team, the organisation of the branch they are working in). */
export async function myOrganisationId(): Promise<string | null> {
  const p = await getPrincipal();
  if (p.organisationId) return p.organisationId;
  const { getWorkshopBranchId } = await import('@/lib/workshop-core');
  const b = await prisma.branch.findUnique({ where: { id: await getWorkshopBranchId() }, select: { businessUnit: { select: { organisationId: true } } } }).catch(() => null);
  return b?.businessUnit.organisationId ?? null;
}

/** People of the organisation this person is ACTING for — their own; for
 * the platform team, the organisation of the branch they are working in.
 * Used for "who gets told" (gate staff, heads), never to widen what is seen. */
export async function actingOrgWhere(): Promise<{ organisationId?: string }> {
  const org = await myOrganisationId();
  return org ? { organisationId: org } : {};
}

/** Whether a directly-owned record belongs to the person's organisation. */
export async function inMyOrganisation(organisationId: string | null | undefined): Promise<boolean> {
  const p = await getPrincipal();
  return p.isSuperAdmin || (Boolean(organisationId) && organisationId === p.organisationId);
}

/** A record (with its branch) — or null when it is outside this person's reach. */
export async function seeOrNull<T extends { branchId?: string | null }>(key: PermissionKey, rec: T | null, where: string): Promise<T | null> {
  if (!rec) return null;
  return (await canSeeRecord(key, { branchId: rec.branchId ?? null }, where)) ? rec : null;
}

/** A list asked for one branch: honoured only when that branch is within
 * reach — a branch-scoped person asking for another branch gets nothing. */
export async function branchWithinReach(key: PermissionKey, branchId: string): Promise<string> {
  return decide(await getPrincipal(), key, { branchId }).allowed ? branchId : '__no_access__';
}

/** The parent record's branch and people — read once per request, however
 * many panels of a page check it (a Job Card page asks ~10 times). */
const jobCardParent = cache(async (id: string) => prisma.jobCard.findUnique({ where: { id }, select: { branchId: true, supervisorId: true, assignedTechnicianId: true, createdById: true, approvalStatus: true, approvedById: true } }));
const serviceParent = cache(async (id: string) => prisma.vehicleService.findUnique({ where: { id }, select: { branchId: true, supervisorId: true, assignedTechnicianId: true, createdById: true, approvalStatus: true, approvedById: true } }));

/** Assignment-aware check on a Vehicle Service, using the record itself (never the browser's word). */
export async function authorizeOnService(key: PermissionKey, serviceId: string, where: string): Promise<void> {
  const v = await serviceParent(serviceId);
  if (!v) throw new Error('This record no longer exists — refresh the page.');
  await authorize(key, onTheJob(v, key !== 'workshop.job_card.view'), where);
}

/** Assignment-aware check on a Job Card, using the record itself. */
export async function authorizeOnJobCard(key: PermissionKey, jobCardId: string, where: string): Promise<void> {
  const j = await jobCardParent(jobCardId);
  if (!j) throw new Error('This record no longer exists — refresh the page.');
  await authorize(key, onTheJob(j, key !== 'workshop.job_card.view'), where);
}

/** The message for a record the person may not see. Deliberately the same
 * as "not found": it never confirms that someone else's record exists. */
export const NOT_AVAILABLE = 'This record is not available — it may have been removed, or it is outside what you can see.';

/**
 * Reads of anything that hangs off a Job Card / Vehicle Service (payments,
 * refunds, estimates, requests, audit trails …) check the PARENT record:
 * its branch must be within the person's reach for `key` (default: viewing
 * Job Cards / Vehicle Services). Refusals are audited as access.denied.
 */
export async function seeJobCard(jobCardId: string, where: string, key: PermissionKey = 'workshop.job_card.view'): Promise<void> {
  const j = jobCardId ? await jobCardParent(jobCardId) : null;
  if (!j || !(await canSeeRecord(key, onTheJob(j), where))) throw new Error(NOT_AVAILABLE);
}

export async function seeService(serviceId: string, where: string, key: PermissionKey = 'workshop.job_card.view'): Promise<void> {
  const v = serviceId ? await serviceParent(serviceId) : null;
  if (!v || !(await canSeeRecord(key, onTheJob(v), where))) throw new Error(NOT_AVAILABLE);
}

/** A job's branch and the people on it: the supervisor and technician (assigned), and whoever opened it. */
function onTheJob(j: { branchId: string | null; supervisorId: string | null; assignedTechnicianId: string | null; createdById: string | null; approvalStatus?: string | null; approvedById?: string | null }, actingOnly = false): RecordContext {
  // The supervisor who turned the job down still SEES it while the approval stays REJECTED (same rule as jobReach); it gives no right to act on it.
  const turnedDown = !actingOnly && j.approvalStatus === 'REJECTED' ? j.approvedById : null;
  return { branchId: j.branchId, assigneeIds: [j.supervisorId, j.assignedTechnicianId, turnedDown], ownerIds: [j.createdById] };
}

/** The same check for a Job Card by id (pages call it before loading the record's parts). */
export async function mayOpenJobCard(jobCardId: string, where: string): Promise<boolean> {
  const j = jobCardId ? await jobCardParent(jobCardId) : null;
  return Boolean(j) && canSeeRecord('workshop.job_card.view', onTheJob(j!), where);
}

/**
 * Lists, counts and search of Job Cards and Vehicle Services: the person's
 * reach, and for a person who sees only the jobs they are on (a technician:
 * 'workshop.job_card.view' with the ASSIGNED scope) only the jobs assigned
 * to them (or that they supervise or opened). Use it on the JobCard and
 * VehicleService models (directly or through a relation), never on others.
 */
/** Whether this person sees only the jobs they are on (a technician), not the workshop's other jobs. */
export async function jobsAssignedOnly(): Promise<boolean> {
  return decide(await getPrincipal(), 'workshop.job_card.view').scope === 'ASSIGNED';
}

/**
 * For a person whose work is assignment-scoped (a technician): only customers
 * and vehicles attached to their assigned Job Cards OR Vehicle Services.
 * Null for everyone else (no extra filter).
 */
export async function onMyJobsOnly(): Promise<{
  AND: [{
    OR: [
      { jobCards: { some: JobReach } },
      { vehicleServices: { some: JobReach } },
    ];
  }];
} | null> {
  if (!(await jobsAssignedOnly())) return null;
  const reach = await jobReach({ lens: false });
  // Wrapped in AND so that a query's own OR (a search box) can never overwrite it.
  return {
    AND: [{
      OR: [
        { jobCards: { some: reach } },
        { vehicleServices: { some: reach } },
      ],
    }],
  };
}

export type JobReach = { branchId?: string | { in: string[] }; AND?: { OR: ({ assignedTechnicianId: string } | { supervisorId: string } | { createdById: string } | { approvalStatus: 'REJECTED'; approvedById: string })[] }[] };
export async function jobReach(opts: { lens?: boolean } = {}): Promise<JobReach> {
  const p = await getPrincipal();
  const reach = await reachWhere('workshop.job_card.view', opts);
  if (decide(p, 'workshop.job_card.view').scope !== 'ASSIGNED') return reach;
  // Their own jobs: assigned to them, supervised by them, or opened by them. A supervisor who turned a job
  // down keeps seeing it, with the reason, while its approval stays REJECTED (until the Front Desk routes it on).
  return { ...reach, AND: [{ OR: [{ assignedTechnicianId: p.userId }, { supervisorId: p.userId }, { createdById: p.userId }, { approvalStatus: 'REJECTED', approvedById: p.userId }] }] };
}

/**
 * The vehicles on this person's OWN jobs (assigned to them, supervised or opened by them), for the vehicle page
 * of someone whose roles reach vehicles only that way (vehicleAccess 'own-jobs'). Unlike onMyJobsOnly, it holds
 * for a technician who also has a wider role (Accounts): the jobs are their own, whatever else they may see.
 */
export async function onMyOwnJobs(): Promise<{ AND: [{ OR: [{ jobCards: { some: JobReach } }, { vehicleServices: { some: JobReach } }] }] }> {
  const p = await getPrincipal();
  const reach = await reachWhere('workshop.job_card.view', { lens: false });
  const own: JobReach = { ...reach, AND: [{ OR: [{ assignedTechnicianId: p.userId }, { supervisorId: p.userId }, { createdById: p.userId }] }] };
  return { AND: [{ OR: [{ jobCards: { some: own } }, { vehicleServices: { some: own } }] }] };
}

/** Records that belong to a branch directly (parts, goods receipts, slips …). */
export async function seeBranch(key: PermissionKey, branchId: string | null | undefined, where: string): Promise<void> {
  if (!(await canSeeRecord(key, { branchId: branchId ?? null }, where))) throw new Error(NOT_AVAILABLE);
}

/** A list of things that hang off Job Cards OR Vehicle Services, fenced to
 * the person's reach (e.g. the refunds register). */
type Reach = JobReach;
export async function jobOrServiceReach(key: PermissionKey = 'workshop.job_card.view'): Promise<{ OR: [{ jobCard: Reach }, { vehicleService: Reach }] }> {
  const reach = key === 'workshop.job_card.view' ? await jobReach() : await reachWhere(key);
  return { OR: [{ jobCard: reach }, { vehicleService: reach }] };
}

/** A customer's vehicle: it must belong to the organisation and, for a technician,
 * be attached to one of their assigned Job Cards or Vehicle Services. */
export async function seeVehicle(vehicleId: string, where: string): Promise<void> {
  const principal = await getPrincipal();
  const v = vehicleId ? await prisma.customerVehicle.findUnique({ where: { id: vehicleId }, select: { customer: { select: { organisationId: true } } } }) : null;
  if (!v || !(await inMyOrganisation(v.customer.organisationId))) {
    if (v) await logDenied(principal.userId, 'workshop.view', where, 'outside organisation');
    throw new Error(NOT_AVAILABLE);
  }

  const mine = await onMyJobsOnly();
  if (mine && !(await prisma.customerVehicle.count({ where: { id: vehicleId, ...mine } }))) {
    await logDenied(principal.userId, 'workshop.job_card.view', where, 'outside assigned jobs');
    throw new Error(NOT_AVAILABLE);
  }
}

/** How the signed-in person reaches vehicles (lib/authz/vehicle-link): their workshop record, a vehicle's page by VIN, only vehicles on their own jobs, or none. */
export const vehicleAccess = perRequest('vehicleAccess', async (): Promise<VehicleAccess> => {
  const p = await getPrincipal();
  const allowed = (k: PermissionKey) => decide(p, k).allowed;
  return vehicleAccessFor(allowed, worksOwnJobs(p));
});

/** The address of a vehicle for the signed-in person, or null when they may not open it (so no link is drawn). */
export async function vehicleHref(v: VehicleLinkRef): Promise<string | null> {
  const access = await vehicleAccess();
  // Someone who opens vehicles only through their own jobs but sees more jobs than their own (a technician who is
  // also in Accounts): a link only for a vehicle on one of THEIR jobs, so no link leads to a refusal.
  if (access === 'own-jobs' && !(await jobsAssignedOnly()) && !(await myOwnJobVehicleIds()).has(v.id)) return null;
  return vehicleHrefFor(access, v);
}
const myOwnJobVehicleIds = perRequest('myOwnJobVehicleIds', async (): Promise<Set<string>> => {
  const rows = await prisma.customerVehicle.findMany({ where: await onMyOwnJobs(), select: { id: true }, take: 2000 });
  return new Set(rows.map((r: { id: string }) => r.id));
});

/** A Store part: its branch must be within reach for viewing the Store. */
export async function seePart(partId: string, where: string): Promise<void> {
  const p = partId ? await prisma.part.findUnique({ where: { id: partId }, select: { branchId: true } }) : null;
  if (!p) throw new Error(NOT_AVAILABLE);
  await seeBranch('store.view', p.branchId, where);
}

/** Records more than one department legitimately opens (a parts request: the
 * workshop and the Store; an outside purchase: the workshop, Store and
 * Finance) — visible when ANY of the keys reaches its branch. */
export async function seeBranchAnyOf(keys: PermissionKey[], branchId: string | null | undefined, where: string): Promise<void> {
  for (const key of keys.slice(0, -1)) if (await allows(key, { branchId: branchId ?? null })) return;
  await seeBranch(keys[keys.length - 1]!, branchId, where);
}

/** Branch-owned records (parts, rooms, goods receipts …) of the person's own
 * organisation; the platform team: all. */
export async function partsOfMyOrganisation(): Promise<{ branch?: { businessUnit: { organisationId: string } } }> {
  const p = await getPrincipal();
  if (p.isSuperAdmin) return {};
  return { branch: { businessUnit: { organisationId: p.organisationId ?? '__no_organisation__' } } };
}

/** Same filter, named for what it is when it is not about parts. */
export const branchOwnedByMyOrganisation = partsOfMyOrganisation;

/** For pages: is this Job Card / Vehicle Service there AND within reach?
 * Lets a page show "not found" up front for a stale, mistyped or
 * out-of-reach id, before loading its parts (each of which checks again). */
export async function jobCardVisible(id: string, where: string): Promise<boolean> {
  return mayOpenJobCard(id, where);
}

export async function serviceVisible(id: string, where: string): Promise<boolean> {
  const v = id ? await serviceParent(id) : null;
  return Boolean(v) && canSeeRecord('workshop.job_card.view', onTheJob(v!), where);
}
