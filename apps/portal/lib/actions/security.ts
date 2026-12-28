'use server';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { canRevealPrivate, presentPrivate, privateSearchFence } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { masterAdminsFor, orMasterAdmins } from '@/lib/master-fallback';
import { cleanForLog } from '@/lib/errors';
import { actorLabel } from '@/lib/assist/rules';
import { portalBaseUrl } from '@/lib/portal-url';
import { logFailure } from '@/lib/log';

import { claimed } from '@/lib/integrity';
import { cache } from 'react';

import { prisma } from '@ejo/database';
import { requireUser, listEligibleManagersForBranch } from './workshop';
import { actingOrgWhere, allows, authorize, branchOwnedByMyOrganisation, canSeeRecord, firstReach, getPrincipal, orgWhere, reachWhere, refuse, seeBranchAnyOf, NOT_AVAILABLE, refuseDuringAssist, currentAssist } from '@/lib/authz/server';
import { decide, type PermissionKey, SENIOR_REQUESTER_SLUGS } from '@/lib/authz/catalogue';
import { jobCardInside, serviceInside } from '@/lib/custody';
import { writeAuditLog, getWorkshopBranchId, getWorkshopOrgContext } from '@/lib/workshop-core';
import { listEligibleStoreManagersForBranch, listEligibleStoreOfficersForBranch } from './store';
import { sendEmail } from '@/lib/email';
import { renderWarrantyStaffNoticeEmail } from '@/lib/email-templates/warranty-staff-notice';
import { visitOverdueMinutes, exitPassOverdueMinutes, roadTestOverdueMinutes, durationText, INCIDENT_TYPES, contractorState, contractorAfterHoursMinutes, lagosDay } from '@/lib/security-rules';
import { billingOf, jobCardTotals, ESTIMATE_TOTALS_SELECT, JOB_CARD_BILLING_SELECT } from '@/lib/estimate-billing';
import { lagosYear } from '@/lib/utils/format-date';
import { PLATFORM } from '@/lib/brand';
import { whatsAppToStaff } from '@/lib/whatsapp/send';

class SecurityError extends Error {}

const HEAD_SLUGS = ['department-head', 'workshop-manager', 'store-manager', 'warranty-hod', 'customer-care-lead', 'executive'];

type Person = { id: string; fullName: string; email: string };

// ── Roles ─────────────────────────────────────────────────────────────

async function slugsOf(userId: string): Promise<{ slugs: string[]; isMaster: boolean }> {
  const rows = await prisma.userRole.findMany({ where: { userId }, select: { role: { select: { slug: true, isSuperAdmin: true } } } });
  return { slugs: rows.map((r: { role: { slug: string } }) => r.role.slug), isMaster: rows.some((r: { role: { isSuperAdmin: boolean } }) => r.role.isSuperAdmin) };
}

export type SecurityRoles = { userId: string; isMaster: boolean; isCso: boolean; isOfficer: boolean; isReceptionist: boolean; isManager: boolean; isGate: boolean; isFrontDesk: boolean };

/** The viewer's place at the gate — from the Authorization Catalogue (role
 * defaults plus any grant added on the Roles page), checked against this
 * branch, so the buttons shown and the actions allowed follow ONE rule:
 *  • isGate      — security.gate.operate (Chief Security Officer, Security Officer)
 *  • isFrontDesk — the gate, or security.reception.operate (Reception)
 *  • isCso       — security.incident.manage (assigns, closes, reopens incidents)
 * isManager stays tied to the branch's approval chain (a workflow step). */
async function getSecurityRolesUncached(): Promise<SecurityRoles> {
  const user = await requireUser();
  const [{ slugs, isMaster }, principal] = await Promise.all([slugsOf(user.id), getPrincipal()]);
  // Gate roles apply on whichever branch the officer is on.
  const here = undefined;
  const isCso = decide(principal, 'security.incident.manage', here).allowed;
  const isOfficer = slugs.includes('security-officer');
  const isReceptionist = slugs.includes('receptionist');
  const isGate = decide(principal, 'security.gate.operate', here).allowed;
  // A real Manager of this branch only — never someone on the fallback list (executives, the platform team).
  const branchManagers = await listEligibleManagersForBranch(await getWorkshopBranchId()).catch(() => ({ supervisors: [] as Person[], usingFallback: true }));
  const isManager = !branchManagers.usingFallback && (branchManagers.supervisors as Person[]).some((m) => m.id === user.id);
  return { userId: user.id, isMaster, isCso, isOfficer, isReceptionist, isManager, isGate, isFrontDesk: isGate || decide(principal, 'security.reception.operate', here).allowed };
}

async function requireGate(): Promise<SecurityRoles> {
  const r = await getSecurityRoles();
  if (!r.isGate) await authorize('security.gate.operate', undefined, 'security.gate', 'Only Security can do this at the gate.');
  return r;
}
async function requireFrontDesk(): Promise<SecurityRoles> {
  const r = await getSecurityRoles();
  if (!r.isFrontDesk) await authorize('security.reception.operate', undefined, 'security.front_desk', 'Only Security or Reception can do this.');
  return r;
}

/** Desk work (the gate, reception, the Chief, the Store at the gate) acts only
 * on records of the person's own branch / organisation — never on another
 * organisation's visit, pass or delivery by its id. */
type DeskModel = 'visit' | 'exitPass' | 'roadTestPermit' | 'securityIncident' | 'gateDelivery' | 'contractorPass' | 'jobCard' | 'vehicleService';
const DESK_KEYS = ['security.gate.operate', 'security.reception.operate', 'security.incident.manage', 'security.view'] as const;
async function onMyDesk(model: DeskModel, id: string, where: string, alsoStore = false): Promise<void> {
  const sel = { where: { id }, select: { branchId: true } } as const;
  const rec =
    model === 'visit' ? await prisma.visit.findUnique(sel)
    : model === 'exitPass' ? await prisma.exitPass.findUnique(sel)
    : model === 'roadTestPermit' ? await prisma.roadTestPermit.findUnique(sel)
    : model === 'securityIncident' ? await prisma.securityIncident.findUnique(sel)
    : model === 'gateDelivery' ? await prisma.gateDelivery.findUnique(sel)
    : model === 'contractorPass' ? await prisma.contractorPass.findUnique(sel)
    : model === 'jobCard' ? await prisma.jobCard.findUnique(sel)
    : await prisma.vehicleService.findUnique(sel);
  if (!rec) return; // the action's own "not found" message follows
  await seeBranchAnyOf(alsoStore ? ['store.view', ...DESK_KEYS] : [...DESK_KEYS], rec.branchId, where);
}

/** Actions people take on their OWN items (a host cancelling their visitor,
 * a requester cancelling their pass, a manager revoking one): whatever the
 * role check says, the record must belong to the person's organisation. */
async function inMyOrganisation(model: DeskModel, id: string): Promise<void> {
  const sel = { where: { id }, select: { branchId: true } } as const;
  const rec =
    model === 'visit' ? await prisma.visit.findUnique(sel)
    : model === 'exitPass' ? await prisma.exitPass.findUnique(sel)
    : model === 'roadTestPermit' ? await prisma.roadTestPermit.findUnique(sel)
    : model === 'securityIncident' ? await prisma.securityIncident.findUnique(sel)
    : model === 'gateDelivery' ? await prisma.gateDelivery.findUnique(sel)
    : model === 'contractorPass' ? await prisma.contractorPass.findUnique(sel)
    : model === 'jobCard' ? await prisma.jobCard.findUnique(sel)
    : await prisma.vehicleService.findUnique(sel);
  if (!rec) return; // the action's own "not found" message follows
  const p = await getPrincipal();
  if (!p.isSuperAdmin && !(p.orgBranchIds ?? []).includes(rec.branchId)) throw new SecurityError(NOT_AVAILABLE);
}

async function usersWithSlugs(slugList: string[], where: Record<string, unknown> = {}): Promise<Person[]> {
  return prisma.user.findMany({
    where: { isActive: true, ...(await actingOrgWhere()), ...where, roles: { some: { role: { slug: { in: slugList } } } } },
    select: { id: true, fullName: true, email: true },
  });
}
async function masterAdmins(): Promise<Person[]> {
  return masterAdminsFor((await getPrincipal()).organisationId);
}
/** The gate: Security officers — or, while nobody holds those roles, the master administrator (lib/master-fallback.ts). */
async function gateStaff(): Promise<Person[]> {
  return orMasterAdmins(await usersWithSlugs(['chief-security-officer', 'security-officer']), (await getPrincipal()).organisationId);
}

/** Security records are visible within the viewer's reach (their branch,
 * unless organisation-wide) — out of reach behaves exactly like "not found". */
async function visibleOrNull<T extends { branchId?: string | null }>(rec: T | null, where: string, also: { keys?: PermissionKey[]; people?: (string | null | undefined)[] } = {}): Promise<T | null> {
  if (!rec) return null;
  const record = { branchId: rec.branchId ?? null };
  // The people a record is about (its requester, host, the people on a pass)
  // always see it — within their own organisation.
  const people = (also.people ?? []).filter(Boolean) as string[];
  if (people.length) {
    const p = await getPrincipal();
    if (people.includes(p.userId) && decide(p, 'security.exit_pass.request', { ...record, ownerIds: [p.userId] }).allowed) return rec;
  }
  for (const key of also.keys ?? ['security.view']) {
    if (decide(await getPrincipal(), key, record).allowed) return rec;
  }
  await canSeeRecord((also.keys ?? ['security.view'])[0]!, record, where);
  return null;
}

// ── Numbering & logged emails ─────────────────────────────────────────

async function nextNumber(prefix: 'VIS' | 'VP' | 'EP' | 'VX' | 'RT' | 'INC' | 'DLV' | 'CTR'): Promise<string> {
  const year = lagosYear();
  const start = `${prefix}-${year}-`;
  const latest =
    prefix === 'VIS'
      ? await prisma.visit.findFirst({ where: { visitNumber: { startsWith: start } }, orderBy: { visitNumber: 'desc' }, select: { visitNumber: true } }).then((r: { visitNumber: string } | null) => r?.visitNumber)
      : prefix === 'VP'
        ? await prisma.visit.findFirst({ where: { passNumber: { startsWith: start } }, orderBy: { passNumber: 'desc' }, select: { passNumber: true } }).then((r: { passNumber: string | null } | null) => r?.passNumber ?? undefined)
        : prefix === 'CTR'
          ? await prisma.contractorPass.findFirst({ where: { passNumber: { startsWith: start } }, orderBy: { passNumber: 'desc' }, select: { passNumber: true } }).then((r: { passNumber: string } | null) => r?.passNumber)
        : prefix === 'INC'
          ? await prisma.securityIncident.findFirst({ where: { incidentNumber: { startsWith: start } }, orderBy: { incidentNumber: 'desc' }, select: { incidentNumber: true } }).then((r: { incidentNumber: string } | null) => r?.incidentNumber)
        : prefix === 'DLV'
          ? await prisma.gateDelivery.findFirst({ where: { deliveryNumber: { startsWith: start } }, orderBy: { deliveryNumber: 'desc' }, select: { deliveryNumber: true } }).then((r: { deliveryNumber: string } | null) => r?.deliveryNumber)
        : prefix === 'RT'
          ? await prisma.roadTestPermit.findFirst({ where: { permitNumber: { startsWith: start } }, orderBy: { permitNumber: 'desc' }, select: { permitNumber: true } }).then((r: { permitNumber: string } | null) => r?.permitNumber)
        : prefix === 'EP'
          ? await prisma.exitPass.findFirst({ where: { passNumber: { startsWith: start } }, orderBy: { passNumber: 'desc' }, select: { passNumber: true } }).then((r: { passNumber: string } | null) => r?.passNumber)
          : await prisma.vehicleGateExit.findFirst({ where: { exitNumber: { startsWith: start } }, orderBy: { exitNumber: 'desc' }, select: { exitNumber: true } }).then((r: { exitNumber: string } | null) => r?.exitNumber);
  const n = latest ? parseInt(latest.slice(start.length), 10) + 1 : 1;
  return `${start}${String(n).padStart(6, '0')}`;
}

/** Sends one email and ALWAYS records it — recipient, subject, success or
 * the error — in the Security email log and the record's audit trail. The
 * same notice goes on WhatsApp to the colleagues who switched it on: "your
 * visitor has arrived" as dpa_staff_visitor, the rest as dpa_staff_update. */
async function sendLogged(entityType: string, entityId: string, recipients: Person[], subject: string, heading: string, lines: string[], path: string, actorId: string | null) {
  const unique = recipients.filter((r, i, a) => r.email && a.findIndex((x) => x.email === r.email) === i);
  if (unique.length === 0) return;
  const org = await getWorkshopOrgContext().catch(() => ({ companyName: PLATFORM.name, branchName: '', departmentName: '' }));
  const portal = portalBaseUrl();
  if (entityType === 'Visit' && /your visitor (has arrived|is at)/i.test(subject)) {
    await whatsAppToStaff({ to: unique, key: 'staff_visitor', related: { type: entityType, id: entityId }, values: { details: lines.join(' · '), link: `${portal}${path}` } });
  } else {
    await whatsAppToStaff({ to: unique, key: 'staff_update', related: { type: entityType, id: entityId }, values: { what: subject, details: lines.join(' · '), link: `${portal}${path}` } });
  }
  for (const r of unique) {
    let sent = true;
    let error: string | null = null;
    try {
      await sendEmail(r.email, subject, renderWarrantyStaffNoticeEmail({ recipientName: r.fullName, heading, lines, actionUrl: `${portal}${path}`, logoUrl: `${portal}/images/logo/email-logo.png`, companyName: org.companyName, branchName: org.branchName }));
    } catch (err) {
      sent = false;
      error = err instanceof Error ? cleanForLog(err.message).slice(0, 300) : 'Unknown error';
    }
    await prisma.securityEmailLog.create({ data: { entityType, entityId, recipient: `${r.fullName} <${r.email}>`, subject, sent, error } });
    await writeAuditLog({ userId: actorId, action: sent ? 'security.email_sent' : 'security.email_failed', entityType, entityId, metadata: { to: r.fullName, subject, ...(error ? { error } : {}) } });
  }
}

// ── Visitors ──────────────────────────────────────────────────────────
//
// Security records the visitor AT THE GATE (they are then on the premises
// and get a pass); Reception RECEIVES them and tells the host. Reception
// or Security can extend a stay; Security checks them out.

const VEHICLE_TYPES = ['ON_FOOT', 'CAR', 'MOTORCYCLE', 'TRUCK', 'BUS', 'OTHER'] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

export type VisitInput = {
  visitorName: string;
  /** Group visits: total people (lead + members) and the members' names. */
  partySize?: number;
  memberNames?: string[];
  company?: string;
  phone?: string;
  idType?: string;
  idNumber?: string;
  vehicleType?: string;
  plates?: string[];
  purpose: string;
  hostUserId: string;
  expectedAt?: Date;
  expectedDurationMinutes: number;
  notes?: string;
};

const t = (v?: string) => v?.trim() || null;

/** People, organisation, purpose, host, stay — common to bookings and arrivals. */
function cleanParty(i: VisitInput) {
  if (!i.visitorName.trim()) throw new SecurityError("Enter the visitor's name.");
  const size = i.partySize ?? 1;
  if (!Number.isInteger(size) || size < 1 || size > 50) throw new SecurityError('A group can have between 2 and 50 people.');
  const members = (i.memberNames ?? []).map((n) => n.trim());
  if (members.length !== size - 1 || members.some((n) => !n)) throw new SecurityError(`Enter a name for every person in the group — ${size} ${size === 1 ? 'name' : 'names'} in total.`);
  if (!i.purpose.trim()) throw new SecurityError('Enter the purpose of the visit.');
  if (!i.hostUserId) throw new SecurityError('Choose who they are visiting.');
  if (!Number.isInteger(i.expectedDurationMinutes) || i.expectedDurationMinutes < 5 || i.expectedDurationMinutes > 24 * 60) throw new SecurityError('Expected stay must be between 5 minutes and 24 hours.');
  return { visitorName: i.visitorName.trim(), partySize: size, memberNames: members, company: t(i.company), phone: t(i.phone), purpose: i.purpose.trim(), hostUserId: i.hostUserId, expectedDurationMinutes: i.expectedDurationMinutes, notes: t(i.notes) };
}

/** How they came and who they are — taken only when they are at the gate. */
function cleanArrival(i: { vehicleType?: string; plates?: string[]; idType?: string; idNumber?: string }) {
  if (!i.vehicleType || !VEHICLE_TYPES.includes(i.vehicleType as VehicleType)) throw new SecurityError('Choose how the visitor came — on foot or by which vehicle.');
  const plates = [...new Set((i.plates ?? []).map((p) => p.trim().toUpperCase()).filter(Boolean))];
  if (i.vehicleType !== 'ON_FOOT' && plates.length === 0) throw new SecurityError('Enter the plate number of the vehicle they came with.');
  if (!t(i.idType)) throw new SecurityError('Choose the kind of ID the visitor showed.');
  if (!t(i.idNumber)) throw new SecurityError('Enter the ID number.');
  return { vehicleType: i.vehicleType, vehiclePlate: i.vehicleType === 'ON_FOOT' ? null : plates.join(', '), idType: t(i.idType), idNumber: t(i.idNumber) };
}

async function activeHost(id: string) {
  // The host must be in the desk's own organisation.
  const host = await prisma.user.findFirst({ where: { id, ...(await orgWhere()) }, select: { id: true, fullName: true, email: true, isActive: true } });
  if (!host?.isActive) throw new SecurityError('That host is not an active member of staff.');
  return host;
}

/** Book a visitor in advance. Anyone can book their own visitor (they are
 * the host); Security / Reception can book one for anybody. A booking is
 * only a booking: how they came and their ID are taken when they arrive. */
export async function preRegisterVisit(input: VisitInput): Promise<{ id: string; visitNumber: string }> {
  const user = await requireUser();
  const roles = await getSecurityRoles();
  const data = cleanParty(input);
  // Visitors are booked at the Security desk or Reception; staff ask them (or add
  // expected visitors to an appointment in their calendar, which tells the gate).
  if (!roles.isFrontDesk) return refuse('security.reception.operate', 'preRegisterVisit', 'Visitors are booked by Security or Reception — ask them, or add the visitor to your appointment.');
  if (!input.expectedAt || Number.isNaN(new Date(input.expectedAt).getTime())) throw new SecurityError('Enter when the visitor is expected.');
  await activeHost(data.hostUserId);
  const visitNumber = await nextNumber('VIS');
  const visit = await prisma.visit.create({ data: { ...data, expectedAt: input.expectedAt, vehicleType: 'ON_FOOT', visitNumber, status: 'EXPECTED', branchId: await getWorkshopBranchId(), registeredById: user.id } });
  await writeAuditLog({ userId: user.id, action: 'visit.pre_registered', entityType: 'Visit', entityId: visit.id, metadata: { visitNumber, visitor: data.visitorName, people: data.partySize, expectedAt: input.expectedAt } });
  await emailGateAboutBooking('new', visit.id, user.id);
  return { id: visit.id, visitNumber };
}

/** Change a booking (before the visitor arrives). */
export async function updateBooking(visitId: string, input: VisitInput): Promise<void> {
  const user = await requireUser();
  await inMyOrganisation('visit', visitId);
  const roles = await getSecurityRoles();
  const v = await prisma.visit.findUnique({ where: { id: visitId }, select: { status: true, visitNumber: true, hostUserId: true, registeredById: true } });
  if (!v) throw new SecurityError('Visit not found.');
  if (v.status !== 'EXPECTED') throw new SecurityError('Only a booking that has not arrived can be changed.');
  // Bookings are made and changed at the desk only, the same as preRegisterVisit.
  if (!roles.isFrontDesk) return refuse('security.reception.operate', 'updateBooking', 'Bookings are changed by Security or Reception. Ask them to update it.');
  await onMyDesk('visit', visitId, 'updateBooking');
  const data = cleanParty(input);
  if (!input.expectedAt || Number.isNaN(new Date(input.expectedAt).getTime())) throw new SecurityError('Enter when the visitor is expected.');
  await activeHost(data.hostUserId);
  claimed(await prisma.visit.updateMany({ where: { id: visitId, status: 'EXPECTED' }, data: { ...data, expectedAt: input.expectedAt } }));
  await writeAuditLog({ userId: user.id, action: 'visit.booking_changed', entityType: 'Visit', entityId: visitId, metadata: { visitNumber: v.visitNumber, visitor: data.visitorName, people: data.partySize, expectedAt: input.expectedAt } });
  await emailGateAboutBooking('changed', visitId, user.id);
}

/** A visitor at the gate who was not booked: recorded complete, with a
 * pass, and on the premises from this moment. */
export async function recordArrival(input: VisitInput): Promise<{ id: string; visitNumber: string; passNumber: string }> {
  const r = await requireGate();
  const data = cleanParty(input);
  const arrival = cleanArrival(input);
  await activeHost(data.hostUserId);
  const [visitNumber, passNumber] = [await nextNumber('VIS'), await nextNumber('VP')];
  const visit = await prisma.visit.create({
    data: { ...data, ...arrival, expectedAt: null, visitNumber, passNumber, status: 'CHECKED_IN', isWalkIn: true, checkedInAt: new Date(), checkedInById: r.userId, branchId: await getWorkshopBranchId(), registeredById: r.userId },
  });
  await writeAuditLog({ userId: r.userId, action: 'visit.arrived', entityType: 'Visit', entityId: visit.id, metadata: { visitNumber, passNumber, visitor: data.visitorName, people: data.partySize, vehicle: arrival.vehiclePlate ?? 'On foot' } });
  await followUpEmail('visit.arrived', visit.id, r.userId);
  return { id: visit.id, visitNumber, passNumber };
}

/** A booked visitor arrives: Security completes how they came and their ID,
 * and issues the pass. */
export async function checkInVisit(visitId: string, arrivalInput: { vehicleType?: string; plates?: string[]; idType?: string; idNumber?: string }): Promise<{ passNumber: string }> {
  const r = await requireGate();
  await onMyDesk('visit', visitId, 'checkInVisit');
  const v = await prisma.visit.findUnique({ where: { id: visitId }, select: { status: true, visitNumber: true } });
  if (!v) throw new SecurityError('Visit not found.');
  if (v.status !== 'EXPECTED') throw new SecurityError('Only an expected visitor can be checked in.');
  const arrival = cleanArrival(arrivalInput);
  const passNumber = await nextNumber('VP');
  claimed(await prisma.visit.updateMany({ where: { id: visitId, status: 'EXPECTED' }, data: { ...arrival, status: 'CHECKED_IN', passNumber, checkedInAt: new Date(), checkedInById: r.userId } }));
  await writeAuditLog({ userId: r.userId, action: 'visit.checked_in', entityType: 'Visit', entityId: visitId, metadata: { visitNumber: v.visitNumber, passNumber, vehicle: arrival.vehiclePlate ?? 'On foot' } });
  await followUpEmail('visit.checked_in', visitId, r.userId);
  return { passNumber };
}

/** Security and Reception hear about every booking: new, moved, cancelled. */
async function emailGateAboutBooking(kind: 'new' | 'changed' | 'cancelled', visitId: string, actorId: string, reason?: string) {
  const v = await prisma.visit.findUnique({ where: { id: visitId }, select: { visitNumber: true, visitorName: true, memberNames: true, partySize: true, company: true, purpose: true, expectedAt: true, host: { select: { fullName: true } } } });
  if (!v) return;
  const who = `${[v.visitorName, ...v.memberNames].join(', ')}${v.company ? ` (${v.company})` : ''}`;
  const when = v.expectedAt ? new Date(v.expectedAt).toLocaleString('en-NG', { timeZone: 'Africa/Lagos', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', hourCycle: 'h12', minute: '2-digit' }) : '';
  const staff = await orMasterAdmins(await usersWithSlugs(['security-officer', 'chief-security-officer', 'receptionist']), (await getPrincipal()).organisationId);
  await sendLogged('Visit', visitId, staff, kind === 'cancelled' ? `Visit cancelled — ${who}` : `${kind === 'new' ? 'Visitor booked' : 'Visit rescheduled'} — ${who}, ${when}`, kind === 'cancelled' ? 'A booked visit was cancelled — do not expect them' : kind === 'new' ? 'Expect a visitor' : 'A booked visit has moved', [who, ...(v.partySize > 1 ? [`${v.partySize} people`] : []), `Visiting: ${v.host.fullName}`, `Purpose: ${v.purpose}`, kind === 'cancelled' ? `Reason: ${reason ?? ''}` : `Expected: ${when}`, v.visitNumber], kind === 'cancelled' ? '/security/visitors' : `/security/visitors/${visitId}`, actorId);
}

/** Bookings whose day has passed without the visitor coming are removed —
 * no dead records. The removal is kept on the audit log. */
async function purgeStaleBookings(actorId: string | null) {
  const startOfToday = new Date(new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' }) + 'T00:00:00+01:00');
  const stale = await prisma.visit.findMany({ where: { status: 'EXPECTED', expectedAt: { lt: startOfToday } }, select: { id: true, visitNumber: true, visitorName: true, expectedAt: true } });
  for (const v of stale) {
    // Only if still just a booking — a visitor checked in at this moment stays.
    const gone = await prisma.visit.deleteMany({ where: { id: v.id, status: 'EXPECTED' } });
    if (gone.count === 0) continue;
    await writeAuditLog({ userId: actorId, action: 'visit.booking_expired', entityType: 'Visit', entityId: v.id, metadata: { visitNumber: v.visitNumber, visitor: v.visitorName, expectedAt: v.expectedAt } });
  }
}

/** Reception receives the visitor and tells the host (email + dashboard). */
export async function receiveVisit(visitId: string): Promise<void> {
  const r = await requireFrontDesk();
  await onMyDesk('visit', visitId, 'receiveVisit');
  const v = await prisma.visit.findUnique({ where: { id: visitId }, select: { status: true, receivedAt: true, visitNumber: true, visitorName: true, company: true, purpose: true, passNumber: true, host: { select: { id: true, fullName: true, email: true } } } });
  if (!v) throw new SecurityError('Visit not found.');
  if (v.status !== 'CHECKED_IN') throw new SecurityError('The visitor must be checked in at the gate first.');
  if (v.receivedAt) throw new SecurityError('This visitor has already been received at reception.');
  claimed(await prisma.visit.updateMany({ where: { id: visitId, status: 'CHECKED_IN' }, data: { receivedAt: new Date(), receivedById: r.userId } }));
  await writeAuditLog({ userId: r.userId, action: 'visit.received', entityType: 'Visit', entityId: visitId, metadata: { visitNumber: v.visitNumber } });
  await sendLogged('Visit', visitId, [v.host], `Your visitor is at reception — ${v.visitorName}`, 'Your visitor is at reception', [`${v.visitorName}${v.company ? ` (${v.company})` : ''}`, `Purpose: ${v.purpose}`, `Visitor pass: ${v.passNumber ?? ''}`], `/security/visitors/${visitId}`, r.userId);
}

/** Give a visitor more time (e.g. the person they are seeing is busy).
 * Reception or Security, with a reason; the overdue alert re-arms. */
export async function extendVisit(visitId: string, extraMinutes: number, reason: string): Promise<void> {
  const r = await requireFrontDesk();
  await onMyDesk('visit', visitId, 'extendVisit');
  if (!Number.isInteger(extraMinutes) || extraMinutes < 5 || extraMinutes > 12 * 60) throw new SecurityError('Choose how much more time — between 5 minutes and 12 hours.');
  if (!reason.trim()) throw new SecurityError('Give the reason for the extra time.');
  const v = await prisma.visit.findUnique({ where: { id: visitId }, select: { status: true, visitNumber: true, expectedDurationMinutes: true, extendedMinutes: true } });
  if (!v) throw new SecurityError('Visit not found.');
  if (v.status !== 'CHECKED_IN') throw new SecurityError('Only a visitor on the premises can be given more time.');
  claimed(await prisma.visit.updateMany({ where: { id: visitId, status: 'CHECKED_IN', expectedDurationMinutes: v.expectedDurationMinutes }, data: { expectedDurationMinutes: v.expectedDurationMinutes + extraMinutes, extendedMinutes: v.extendedMinutes + extraMinutes, overdueNotifiedAt: null } }));
  await writeAuditLog({ userId: r.userId, action: 'visit.extended', entityType: 'Visit', entityId: visitId, metadata: { visitNumber: v.visitNumber, extra: durationText(extraMinutes), newStay: durationText(v.expectedDurationMinutes + extraMinutes), reason: reason.trim() } });
}

export async function checkOutVisit(visitId: string): Promise<void> {
  const r = await requireGate();
  await onMyDesk('visit', visitId, 'checkOutVisit');
  const v = await prisma.visit.findUnique({ where: { id: visitId }, select: { status: true, visitNumber: true, passNumber: true, checkedInAt: true } });
  if (!v) throw new SecurityError('Visit not found.');
  if (v.status !== 'CHECKED_IN') throw new SecurityError('Only a visitor on the premises can be checked out.');
  const out = new Date();
  claimed(await prisma.visit.updateMany({ where: { id: visitId, status: 'CHECKED_IN' }, data: { status: 'CHECKED_OUT', checkedOutAt: out, checkedOutById: r.userId } }));
  await writeAuditLog({ userId: r.userId, action: 'visit.checked_out', entityType: 'Visit', entityId: visitId, metadata: { visitNumber: v.visitNumber, passNumber: v.passNumber, duration: v.checkedInAt ? durationText((out.getTime() - new Date(v.checkedInAt).getTime()) / 60000) : undefined } });
  // The visitors of an appointment have left — the appointment happened.
  // The appointment is done when its LAST visitor group has left (none still
  // expected or on site). Older single-group links are honoured too.
  const own = await prisma.visit.findUnique({ where: { id: visitId }, select: { appointmentId: true } });
  const appt = await prisma.appointment.findFirst({ where: { status: 'SCHEDULED', OR: [{ visitId }, ...(own?.appointmentId ? [{ id: own.appointmentId }] : [])] }, select: { id: true, appointmentNumber: true } });
  const stillComing = appt ? await prisma.visit.count({ where: { appointmentId: appt.id, status: { in: ['EXPECTED', 'CHECKED_IN'] } } }) : 0;
  if (appt && stillComing === 0) {
    const done = await prisma.appointment.updateMany({ where: { id: appt.id, status: 'SCHEDULED' }, data: { status: 'COMPLETED', completedAt: out } });
    if (done.count === 1) await writeAuditLog({ userId: r.userId, action: 'appointment.completed', entityType: 'Appointment', entityId: appt.id, metadata: { appointmentNumber: appt.appointmentNumber, by: 'Visitors checked out at the gate' } });
  }
}

/** Cancel a booking: it is removed (the cancellation stays on the audit
 * log) — a visit that never happened leaves no dead record. */
export async function cancelVisit(visitId: string, reason: string): Promise<void> {
  const user = await requireUser();
  await inMyOrganisation('visit', visitId);
  const roles = await getSecurityRoles();
  const v = await prisma.visit.findUnique({ where: { id: visitId }, select: { status: true, visitNumber: true, visitorName: true, hostUserId: true, registeredById: true } });
  if (!v) throw new SecurityError('Visit not found.');
  if (!roles.isFrontDesk && v.hostUserId !== user.id && v.registeredById !== user.id) throw new SecurityError('Only the host, whoever booked it, Reception or Security can cancel.');
  // Acting as the desk (not as the host or booker): the desk's own branch only.
  if (v.hostUserId !== user.id && v.registeredById !== user.id) await onMyDesk('visit', visitId, 'cancelVisit');
  if (v.status !== 'EXPECTED') throw new SecurityError('Only a booking that has not arrived can be cancelled.');
  if (!reason.trim()) throw new SecurityError('Give a reason for cancelling.');
  // Claim the cancellation first: a visitor checked in at this very moment
  // is never cancelled (and the gate is never told to stop expecting them).
  claimed(await prisma.visit.updateMany({ where: { id: visitId, status: 'EXPECTED' }, data: { status: 'CANCELLED' } }), 'This visitor was just checked in or the booking changed — refresh the page.');
  await writeAuditLog({ userId: user.id, action: 'visit.cancelled', entityType: 'Visit', entityId: visitId, metadata: { visitNumber: v.visitNumber, visitor: v.visitorName, reason: reason.trim() } });
  await emailGateAboutBooking('cancelled', visitId, user.id, reason.trim());
  await prisma.visit.delete({ where: { id: visitId } });
}

// ── Employee Exit Pass ────────────────────────────────────────────────

export type ExitPassInput = {
  reason: string;
  returning: boolean;
  expectedOutAt?: Date;
  /** Returning passes: how long they plan to be out (minutes). */
  expectedDurationMinutes?: number;
  employeeIds: string[];
  others: { name: string; designation?: string }[];
};

/** Who authorises as Department Head for this requester: their reporting
 * manager if set; else heads/managers in their department; else a quiet
 * fallback so a pass can never be stuck. Never the requester. */
async function headApproversFor(requesterId: string, passBranchId?: string | null): Promise<Person[]> {
  const me = await prisma.user.findUnique({ where: { id: requesterId }, select: { departmentId: true, employeeProfile: { select: { reportingManagerId: true } } } });
  const managerId = me?.employeeProfile?.reportingManagerId;
  if (managerId && managerId !== requesterId) {
    const m = await prisma.user.findUnique({ where: { id: managerId }, select: { id: true, fullName: true, email: true, isActive: true } });
    if (m?.isActive) return [{ id: m.id, fullName: m.fullName, email: m.email }];
  }
  if (me?.departmentId) {
    const heads = (await usersWithSlugs(HEAD_SLUGS, { departmentId: me.departmentId })).filter((h) => h.id !== requesterId);
    if (heads.length) return heads;
  }
  // Headquarters people (IT, administrators) and managers: decided above them — in the requester's own organisation.
  const org = (await prisma.user.findUnique({ where: { id: requesterId }, select: { organisationId: true } }))?.organisationId ?? null;
  if (await isSeniorRequester(requesterId)) return seniorApprovers(requesterId, org);
  // No head of their own department: a Department Head of their branch; else the branch's
  // Managers (who then authorise and approve in one step). Never another branch's head.
  // The pass's own branch (where it is decided); else the requester's.
  const branchId = passBranchId ?? (await prisma.user.findUnique({ where: { id: requesterId }, select: { branchId: true } }))?.branchId ?? null;
  const any = branchId ? (await usersWithSlugs(['department-head'], { ...(org ? { organisationId: org } : {}), branchId })).filter((h) => h.id !== requesterId) : [];
  if (any.length) return any;
  return branchId ? managerApprovers(requesterId, branchId) : seniorApprovers(requesterId, org);
}
/** The branch's Managers (the same people Warranty uses as Branch Manager).
 * Uses the record's branch when given: a pass or permit is decided by its
 * own branch's Manager. Falls back quietly so a pass is never stuck. */
async function managerApprovers(excludeId: string | null, branchId?: string | null): Promise<Person[]> {
  const branch = branchId ?? (await getWorkshopBranchId());
  const org = await orgOfBranch(branch);
  // A Manager's or the Executive's own request (one prepared in an assisted session, or made
  // before they approved their own on the spot) is theirs to approve — never a peer's.
  if (excludeId && (await ownApproverRole(excludeId, branch))) {
    const me = await prisma.user.findUnique({ where: { id: excludeId }, select: { id: true, fullName: true, email: true } });
    return me ? [me] : [];
  }
  // A manager's own pass (or a headquarters person's) goes up, to the executives — never back to themselves.
  if (excludeId && (await isSeniorRequester(excludeId))) return seniorApprovers(excludeId, org);
  const m = await listEligibleManagersForBranch(branch);
  const list = (m.usingFallback ? [] : (m.supervisors as Person[])).filter((x) => x.id !== excludeId);
  return list.length ? list : seniorApprovers(excludeId, org);
}
const branchOrg = new Map<string, string | null>();
async function orgOfBranch(branchId: string): Promise<string | null> {
  if (!branchOrg.has(branchId)) {
    const b = await prisma.branch.findUnique({ where: { id: branchId }, select: { businessUnit: { select: { organisationId: true } } } });
    if (branchOrg.size > 500) branchOrg.clear();
    branchOrg.set(branchId, b?.businessUnit?.organisationId ?? null);
  }
  return branchOrg.get(branchId) ?? null;
}

/** Headquarters and managers: their passes are decided above them. */
const SENIOR_SLUGS = SENIOR_REQUESTER_SLUGS;
async function isSeniorRequester(userId: string): Promise<boolean> {
  const { slugs } = await slugsOf(userId);
  return SENIOR_SLUGS.some((s) => slugs.includes(s));
}
/**
 * Above the branch: the organisation's executives (e.g. the director grants
 * the IT administrator's pass); with none, its administrators; only then the
 * platform team. Never the person who asked.
 */
async function seniorApprovers(excludeId: string | null, organisationId?: string | null): Promise<Person[]> {
  // The record's own organisation (not the viewer's — the platform team may be working in another one).
  const org = organisationId ? { organisationId } : {};
  const exec = (await usersWithSlugs(['executive'], org)).filter((x) => x.id !== excludeId);
  if (exec.length) return exec;
  const admins = (await usersWithSlugs(['administrator'], org)).filter((x) => x.id !== excludeId);
  if (admins.length) return admins;
  return (await masterAdmins()).filter((x) => x.id !== excludeId);
}

const FINAL_SLUGS = ['workshop-manager', 'executive', 'administrator'];
/** Which of these records waiting for the final decision this person may decide (their own approvers: see managerApprovers). */
async function finalDecidable(rows: { id: string; status: string; requestedById: string | null; branchId: string | null }[], userId: string, isMaster: boolean): Promise<Set<string>> {
  const out = new Set<string>();
  // Only Managers, executives, administrators and the platform team are ever on a final-approver list.
  if (!isMaster && !(await slugsOf(userId)).slugs.some((s) => FINAL_SLUGS.includes(s))) return out;
  const memo = new Map<string, boolean>();
  for (const r of rows) {
    if (r.status !== 'PENDING_MANAGER') continue;
    const key = `${r.requestedById}|${r.branchId}`;
    if (!memo.has(key)) memo.set(key, isMaster || (await managerApprovers(r.requestedById, r.branchId)).some((m) => m.id === userId));
    if (memo.get(key)) out.add(r.id);
  }
  return out;
}

/**
 * Who approves their own request on the spot (exit pass, road test, contractor
 * pass): the branch's Manager (for anyone they book, themselves included), the
 * Executive, and the platform team. Recorded as approved on request, by name and
 * role; everyone else's request goes to the person above them.
 */
async function ownApproverRole(userId: string, branchId: string | null): Promise<'Manager' | 'Executive' | 'Master Administrator' | null> {
  const { slugs, isMaster } = await slugsOf(userId);
  if (isMaster) return 'Master Administrator';
  if (slugs.includes('executive')) return 'Executive';
  if (!slugs.includes('workshop-manager')) return null;
  if (!branchId) return 'Manager';
  // A Manager of the pass's branch — or of their own branch in the same organisation (a branch
  // without a workshop records its passes at the organisation's workshop branch).
  const [me, org] = await Promise.all([prisma.user.findUnique({ where: { id: userId }, select: { branchId: true, organisationId: true } }), orgOfBranch(branchId)]);
  return me && (me.branchId === branchId || (Boolean(org) && me.organisationId === org)) ? 'Manager' : null;
}
async function approvesOwn(userId: string, branchId: string | null): Promise<'Manager' | 'Executive' | 'Master Administrator' | null> {
  // Nothing is approved during an assisted session — the assistant only prepares the request,
  // and it waits for its owner (no one else) to approve it.
  if (await currentAssist()) return null;
  return ownApproverRole(userId, branchId);
}

/** Request a pass for yourself and/or others — several employees and named
 * non-staff (e.g. an intern) can leave on one pass. */
export async function createExitPass(input: ExitPassInput): Promise<{ id: string; passNumber: string; status: 'APPROVED' | 'PENDING_MANAGER' | 'PENDING_HEAD' }> {
  const user = await requireUser();
  const reason = input.reason.trim();
  if (!reason) throw new SecurityError('Enter the reason for going out.');
  const ids = [...new Set(input.employeeIds.filter(Boolean))];
  const others = input.others.map((o) => ({ name: o.name.trim(), designation: o.designation?.trim() || null })).filter((o) => o.name);
  if (ids.length + others.length === 0) throw new SecurityError('Add at least one person going out.');
  const out = input.expectedOutAt ? new Date(input.expectedOutAt) : null;
  if (out && Number.isNaN(out.getTime())) throw new SecurityError('Enter a valid time for leaving.');
  const minutes = input.expectedDurationMinutes;
  if (input.returning && (!Number.isInteger(minutes) || minutes! < 15 || minutes! > 600)) throw new SecurityError('Choose how long you will be out — between 15 minutes and 10 hours.');
  // Provisional return time; reset from the actual time out at the gate.
  const back = input.returning ? new Date((out ?? new Date()).getTime() + minutes! * 60000) : null;
  const employees = ids.length
    ? await prisma.user.findMany({ where: { id: { in: ids }, isActive: true, ...(await orgWhere()) }, select: { id: true, fullName: true, employeeId: true, department: { select: { name: true } }, employeeProfile: { select: { jobTitle: true } } } })
    : [];
  if (employees.length !== ids.length) throw new SecurityError('One of the employees chosen is not an active member of staff.');
  const branchId = await getWorkshopBranchId();
  // The Manager (for anyone they book, themselves included), the Executive and the platform
  // team approve on the spot. A Department Head has already authorised their own step.
  // Headquarters people (IT, administrators) skip the head step and go to the Executive.
  const own = await approvesOwn(user.id, branchId);
  const { slugs } = await slugsOf(user.id);
  // A Branch Administrator, like a head of department, needs no head step.
  const requesterIsHead = HEAD_SLUGS.some((sl) => slugs.includes(sl)) || slugs.includes('branch-administrator');
  const hq = !own && (await isSeniorRequester(user.id));
  // A Manager books on the spot for their own branch's staff; another branch's staff go through their own branch.
  if (own === 'Manager' && employees.length) {
    const homes = await prisma.user.findMany({ where: { id: { in: employees.map((e: (typeof employees)[number]) => e.id) } }, select: { fullName: true, branchId: true } });
    const mine = await prisma.user.findUnique({ where: { id: user.id }, select: { branchId: true } });
    const away = homes.find((h) => h.branchId && h.branchId !== branchId && h.branchId !== mine?.branchId);
    if (away) throw new SecurityError(`${away.fullName} works at another branch — their own branch books their pass.`);
  }
  // Numbered only once every check has passed (no gaps in the register).
  const passNumber = await nextNumber('EP');
  const now = new Date();
  const pass = await prisma.exitPass.create({
    data: {
      passNumber, branchId, requestedById: user.id, reason, returning: input.returning,
      expectedOutAt: out, expectedReturnAt: back, expectedDurationMinutes: input.returning ? minutes! : null,
      status: own ? 'APPROVED' : requesterIsHead || hq ? 'PENDING_MANAGER' : 'PENDING_HEAD',
      ...(own ? { headApprovedById: user.id, headApprovedAt: now, managerApprovedById: user.id, managerApprovedAt: now } : requesterIsHead ? { headApprovedById: user.id, headApprovedAt: now } : {}),
      people: {
        create: [
          ...employees.map((e: (typeof employees)[number]) => ({ userId: e.id, name: e.fullName, employeeId: e.employeeId, designation: e.employeeProfile?.jobTitle ?? null, department: e.department?.name ?? null })),
          ...others.map((o) => ({ name: o.name, designation: o.designation })),
        ],
      },
    },
  });
  const names = [...employees.map((e: (typeof employees)[number]) => e.fullName), ...others.map((o) => o.name)];
  await writeAuditLog({ userId: user.id, action: 'exit_pass.requested', entityType: 'ExitPass', entityId: pass.id, metadata: { passNumber, people: names, returning: input.returning, reason } });
  if (own) {
    // Approved on request: the gate is told it is ready, and so is everyone on it (other than the requester).
    await writeAuditLog({ userId: user.id, action: 'exit_pass.manager_approved', entityType: 'ExitPass', entityId: pass.id, metadata: { passNumber, onRequest: true, as: own } });
    const onIt = employees.filter((e: (typeof employees)[number]) => e.id !== user.id).map((e: (typeof employees)[number]) => e.id);
    const colleagues = onIt.length ? await prisma.user.findMany({ where: { id: { in: onIt } }, select: { id: true, fullName: true, email: true } }) : [];
    await sendLogged('ExitPass', pass.id, [...colleagues, ...(await gateStaff())], `Exit pass ${passNumber} approved`, 'Exit pass approved', [`${passNumber} — ${names.join(', ')}`, `Approved on request by the ${own}.`, 'Security will record the time out at the gate.'], `/security/exit-passes/${pass.id}`, user.id);
    return { id: pass.id, passNumber, status: 'APPROVED' };
  }
  const approvers = requesterIsHead || hq ? await managerApprovers(user.id, branchId) : await headApproversFor(user.id, branchId);
  await sendLogged('ExitPass', pass.id, approvers, `Exit pass ${passNumber} needs your ${requesterIsHead || hq ? 'approval' : 'authorisation'}`, 'An exit pass needs your decision', [`${passNumber} — ${names.join(', ')}`, `Reason: ${reason}`, input.returning ? `Out for about ${durationText(minutes!)}` : 'Not returning today'], `/security/exit-passes/${pass.id}`, user.id);
  return { id: pass.id, passNumber, status: requesterIsHead || hq ? 'PENDING_MANAGER' : 'PENDING_HEAD' };
}

export async function decideExitPass(passId: string, approve: boolean, reason: string): Promise<void> {
  // Decisions are never taken during an assisted session (the assistant approves nothing).
  await refuseDuringAssist('decideExitPass');
  const user = await requireUser();
  await inMyOrganisation('exitPass', passId);
  const roles = await getSecurityRoles();
  const p = await prisma.exitPass.findUnique({ where: { id: passId }, select: { status: true, branchId: true, passNumber: true, requestedById: true, reason: true, requestedBy: { select: { id: true, fullName: true, email: true } } } });
  if (!p) throw new SecurityError('Exit pass not found.');
  if (p.status !== 'PENDING_HEAD' && p.status !== 'PENDING_MANAGER') throw new SecurityError('This pass is not waiting for a decision.');
  // Your own pass: only someone who approves their own on the spot (the Manager, the Executive) — and they approve it, not decline it.
  const own = p.requestedById === user.id ? await approvesOwn(user.id, p.branchId) : null;
  if (p.requestedById === user.id && !own) throw new SecurityError('You cannot approve your own exit pass.');
  if (own && !approve) throw new SecurityError('To withdraw your own pass, cancel it.');
  if (own) {
    // nothing more to check
  } else if (p.status === 'PENDING_HEAD') {
    const heads = await headApproversFor(p.requestedById, p.branchId);
    if (!heads.some((h) => h.id === user.id) && !roles.isMaster) throw new SecurityError('This pass is waiting for the Department Head.');
  } else if (!roles.isMaster && !(await managerApprovers(p.requestedById, p.branchId)).some((h) => h.id === user.id)) {
    throw new SecurityError('This pass is waiting for the Manager.');
  }
  if (!approve && !reason.trim()) throw new SecurityError('Give a reason for declining.');
  const now = new Date();
  const atHead = p.status === 'PENDING_HEAD';
  if (!approve) {
    claimed(await prisma.exitPass.updateMany({ where: { id: passId, status: p.status }, data: { status: 'DECLINED', declinedById: user.id, declinedAt: now, declineReason: reason.trim() } }));
    await writeAuditLog({ userId: user.id, action: 'exit_pass.declined', entityType: 'ExitPass', entityId: passId, metadata: { passNumber: p.passNumber, step: atHead ? 'Department Head' : 'Manager', reason: reason.trim() } });
    await sendLogged('ExitPass', passId, [p.requestedBy], `Exit pass ${p.passNumber} declined`, 'Your exit pass was declined', [p.passNumber, `Reason: ${reason.trim()}`], `/security/exit-passes/${passId}`, user.id);
    return;
  }
  const managers = await managerApprovers(p.requestedById, p.branchId);
  // A Department Head who is also a Manager approves both steps at once.
  const alsoManager = atHead && (Boolean(own) || managers.some((m) => m.id === user.id));
  if (atHead && !alsoManager) {
    claimed(await prisma.exitPass.updateMany({ where: { id: passId, status: 'PENDING_HEAD' }, data: { status: 'PENDING_MANAGER', headApprovedById: user.id, headApprovedAt: now } }));
    await writeAuditLog({ userId: user.id, action: 'exit_pass.head_authorised', entityType: 'ExitPass', entityId: passId, metadata: { passNumber: p.passNumber } });
    await sendLogged('ExitPass', passId, managers, `Exit pass ${p.passNumber} needs your approval`, 'An exit pass needs the Manager\'s approval', [p.passNumber, `Reason: ${p.reason}`, 'Authorised by the Department Head.'], `/security/exit-passes/${passId}`, user.id);
    // The person who asked hears how far it has got.
    await sendLogged('ExitPass', passId, [p.requestedBy], `Exit pass ${p.passNumber}: Department Head authorised`, 'Your exit pass is with the Manager', [p.passNumber, 'Authorised by your Department Head. It now needs the Manager\'s approval.'], `/security/exit-passes/${passId}`, user.id);
    return;
  }
  claimed(await prisma.exitPass.updateMany({ where: { id: passId, status: p.status }, data: { status: 'APPROVED', managerApprovedById: user.id, managerApprovedAt: now, ...(alsoManager ? { headApprovedById: user.id, headApprovedAt: now } : {}) } }));
  if (alsoManager) await writeAuditLog({ userId: user.id, action: 'exit_pass.head_authorised', entityType: 'ExitPass', entityId: passId, metadata: { passNumber: p.passNumber } });
  await writeAuditLog({ userId: user.id, action: 'exit_pass.manager_approved', entityType: 'ExitPass', entityId: passId, metadata: { passNumber: p.passNumber, ...(own ? { onRequest: true, as: own } : {}) } });
  await sendLogged('ExitPass', passId, [p.requestedBy, ...(await gateStaff())], `Exit pass ${p.passNumber} approved`, 'Exit pass approved', [p.passNumber, 'Approved — Security will record the time out at the gate.'], `/security/exit-passes/${passId}`, user.id);
}

export async function cancelExitPass(passId: string, reason: string): Promise<void> {
  const user = await requireUser();
  await inMyOrganisation('exitPass', passId);
  const p = await prisma.exitPass.findUnique({ where: { id: passId }, select: { status: true, passNumber: true, requestedById: true } });
  if (!p) throw new SecurityError('Exit pass not found.');
  if (p.requestedById !== user.id) throw new SecurityError('Only the person who requested it can cancel it.');
  if (!['PENDING_HEAD', 'PENDING_MANAGER', 'APPROVED'].includes(p.status)) throw new SecurityError('A pass already used at the gate cannot be cancelled.');
  if (!reason.trim()) throw new SecurityError('Give a reason for cancelling.');
  claimed(await prisma.exitPass.updateMany({ where: { id: passId, status: p.status }, data: { status: 'CANCELLED', cancelReason: reason.trim() } }));
  await writeAuditLog({ userId: user.id, action: 'exit_pass.cancelled', entityType: 'ExitPass', entityId: passId, metadata: { passNumber: p.passNumber, reason: reason.trim() } });
  await followUpEmail('exit_pass.cancelled', passId, user.id);
}

/** Time out at the gate — only on an approved pass. A no-return pass
 * closes as they leave. */
export async function exitPassGateOut(passId: string): Promise<void> {
  const r = await requireGate();
  await onMyDesk('exitPass', passId, 'exitPassGateOut');
  const p = await prisma.exitPass.findUnique({ where: { id: passId }, select: { status: true, passNumber: true, returning: true, expectedDurationMinutes: true } });
  if (!p) throw new SecurityError('Exit pass not found.');
  if (p.status !== 'APPROVED') throw new SecurityError('Only an approved exit pass can be used to leave — Security will not permit exit without approval.');
  const now = new Date();
  // Expected back = actual time out + how long they said they'd be.
  const expectedReturnAt = p.returning && p.expectedDurationMinutes ? new Date(now.getTime() + p.expectedDurationMinutes * 60000) : undefined;
  claimed(await prisma.exitPass.updateMany({ where: { id: passId, status: 'APPROVED' }, data: { status: p.returning ? 'OUT' : 'CLOSED', gateOutAt: now, gateOutById: r.userId, ...(expectedReturnAt ? { expectedReturnAt } : {}) } }));
  await writeAuditLog({ userId: r.userId, action: 'exit_pass.gate_out', entityType: 'ExitPass', entityId: passId, metadata: { passNumber: p.passNumber, returning: p.returning } });
  await followUpEmail('exit_pass.gate_out', passId, r.userId);
}

export async function exitPassGateIn(passId: string): Promise<void> {
  const r = await requireGate();
  await onMyDesk('exitPass', passId, 'exitPassGateIn');
  const p = await prisma.exitPass.findUnique({ where: { id: passId }, select: { status: true, passNumber: true, gateOutAt: true, expectedReturnAt: true } });
  if (!p) throw new SecurityError('Exit pass not found.');
  if (p.status !== 'OUT') throw new SecurityError('Only someone who went out on a returning pass can be recorded back in.');
  const now = new Date();
  claimed(await prisma.exitPass.updateMany({ where: { id: passId, status: 'OUT' }, data: { status: 'RETURNED', gateInAt: now, gateInById: r.userId } }));
  const late = p.expectedReturnAt && now.getTime() > new Date(p.expectedReturnAt).getTime() ? durationText((now.getTime() - new Date(p.expectedReturnAt).getTime()) / 60000) : null;
  await writeAuditLog({ userId: r.userId, action: 'exit_pass.gate_in', entityType: 'ExitPass', entityId: passId, metadata: { passNumber: p.passNumber, away: p.gateOutAt ? durationText((now.getTime() - new Date(p.gateOutAt).getTime()) / 60000) : undefined, late: late ?? undefined } });
  await followUpEmail('exit_pass.gate_in', passId, r.userId);
}

// ── Vehicles cleared to leave (from the Workshop) ─────────────────────

/** Vehicles the Workshop has released (Job Card checked out, Vehicle
 * Service collected / handed back) that security has not yet seen out. */
export async function listVehiclesClearedToLeave() {
  const reveal = await canRevealPrivate();
  await requireUser();
  const reach = await reachWhere('security.view');
  const since = new Date(Date.now() - 30 * 86400000);
  const [jcs, vss] = await Promise.all([
    prisma.jobCard.findMany({
      where: { ...reach, status: 'CHECKED_OUT', checkedOutAt: { gte: since }, gateExit: null },
      orderBy: { checkedOutAt: 'desc' },
      select: { id: true, jobNumber: true, checkedOutAt: true, collectedByName: true, vehicle: { select: { workshopNumber: true, isPrivate: true, id: true, make: true, model: true, plateNumber: true, chassisNumber: true } }, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } } },
    }),
    prisma.vehicleService.findMany({
      where: { ...reach, collectedAt: { gte: since }, status: { in: ['COLLECTED', 'CANCELLED'] }, escalatedToJobCardId: null, gateExit: null },
      orderBy: { collectedAt: 'desc' },
      select: { id: true, serviceNumber: true, collectedAt: true, collectedByName: true, status: true, vehicle: { select: { workshopNumber: true, isPrivate: true, id: true, make: true, model: true, plateNumber: true, chassisNumber: true } }, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } } },
    }),
  ]);
  return [
    ...jcs.map((j: (typeof jcs)[number]) => ({ kind: 'JOB_CARD' as const, id: j.id, number: j.jobNumber, releasedAt: j.checkedOutAt, collectedBy: j.collectedByName, vehicle: j.vehicle, customer: customerName(j.customer, reveal), isPrivate: Boolean(j.customer.isPrivate || j.vehicle.isPrivate), privateNumber: j.customer.privateNumber ?? null, cancelled: false })),
    ...vss.map((v: (typeof vss)[number]) => ({ kind: 'VEHICLE_SERVICE' as const, id: v.id, number: v.serviceNumber, releasedAt: v.collectedAt, collectedBy: v.collectedByName, vehicle: v.vehicle, customer: customerName(v.customer, reveal), isPrivate: Boolean(v.customer.isPrivate || v.vehicle.isPrivate), privateNumber: v.customer.privateNumber ?? null, cancelled: v.status === 'CANCELLED' })),
  ].sort((a, b) => (b.releasedAt?.getTime() ?? 0) - (a.releasedAt?.getTime() ?? 0));
}

export async function confirmVehicleExit(kind: 'JOB_CARD' | 'VEHICLE_SERVICE', recordId: string, collectedBy: string, notes: string): Promise<{ id: string; exitNumber: string }> {
  const r = await requireGate();
  await onMyDesk(kind === 'JOB_CARD' ? 'jobCard' : 'vehicleService', recordId, 'confirmVehicleExit');
  const rec =
    kind === 'JOB_CARD'
      ? await prisma.jobCard.findUnique({ where: { id: recordId }, select: { status: true, vehicleId: true, jobNumber: true, gateExit: { select: { id: true } } } }).then((j: { status: string; vehicleId: string; jobNumber: string; gateExit: { id: string } | null } | null) => j && { released: j.status === 'CHECKED_OUT', vehicleId: j.vehicleId, number: j.jobNumber, done: Boolean(j.gateExit) })
      : await prisma.vehicleService.findUnique({ where: { id: recordId }, select: { status: true, collectedAt: true, vehicleId: true, serviceNumber: true, gateExit: { select: { id: true } } } }).then((v: { status: string; collectedAt: Date | null; vehicleId: string; serviceNumber: string; gateExit: { id: string } | null } | null) => v && { released: Boolean(v.collectedAt) && ['COLLECTED', 'CANCELLED'].includes(v.status), vehicleId: v.vehicleId, number: v.serviceNumber, done: Boolean(v.gateExit) });
  if (!rec) throw new SecurityError('Record not found.');
  if (!rec.released) throw new SecurityError('This vehicle has not been released by the Workshop — it may not leave.');
  if (rec.done) throw new SecurityError('This vehicle has already been recorded leaving.');
  const exitNumber = await nextNumber('VX');
  const row = await prisma.vehicleGateExit.create({
    data: { exitNumber, branchId: await getWorkshopBranchId(), vehicleId: rec.vehicleId, exitedById: r.userId, driverName: collectedBy.trim() || null, notes: notes.trim() || null, ...(kind === 'JOB_CARD' ? { jobCardId: recordId } : { vehicleServiceId: recordId }) },
  });
  const meta = { exitNumber, number: rec.number, collectedBy: collectedBy.trim() || undefined };
  await writeAuditLog({ userId: r.userId, action: 'vehicle.gate_exit', entityType: 'VehicleGateExit', entityId: row.id, metadata: meta });
  await followUpEmail('vehicle.gate_exit', row.id, r.userId);
  await writeAuditLog({ userId: r.userId, action: 'vehicle.gate_exit', entityType: kind === 'JOB_CARD' ? 'JobCard' : 'VehicleService', entityId: recordId, metadata: meta });
  await writeAuditLog({ userId: r.userId, action: 'vehicle.gate_exit', entityType: 'CustomerVehicle', entityId: rec.vehicleId, metadata: { exitNumber, number: rec.number } });
  return { id: row.id, exitNumber: row.exitNumber };
}

// ── Dashboard ─────────────────────────────────────────────────────────

export async function getSecurityDashboard() {
  const me = await requireUser();
  const reach = await reachWhere('security.view');
  await purgeStaleBookings(me.id);
  const startOfDay = new Date(new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' }) + 'T00:00:00+01:00');
  const endOfDay = new Date(startOfDay.getTime() + 86400000);
  const visitSelect = { id: true, visitNumber: true, passNumber: true, status: true, visitorName: true, partySize: true, memberNames: true, company: true, purpose: true, vehicleType: true, vehiclePlate: true, expectedAt: true, expectedDurationMinutes: true, checkedInAt: true, receivedAt: true, isWalkIn: true, host: { select: { fullName: true } } } as const;
  const passSelect = { id: true, passNumber: true, status: true, reason: true, returning: true, expectedOutAt: true, expectedReturnAt: true, gateOutAt: true, people: { select: { name: true } } } as const;
  const [onPremises, expectedToday, passesReady, passesOut, vehicles, jobCardsIn, servicesIn, roadTestsOut, roadTestsReady] = await Promise.all([
    prisma.visit.findMany({ where: { ...reach, status: 'CHECKED_IN' }, orderBy: { checkedInAt: 'asc' }, select: visitSelect }),
    prisma.visit.findMany({ where: { ...reach, status: 'EXPECTED', expectedAt: { gte: startOfDay, lt: endOfDay } }, orderBy: { expectedAt: 'asc' }, select: visitSelect }),
    prisma.exitPass.findMany({ where: { ...reach, status: 'APPROVED' }, orderBy: { managerApprovedAt: 'asc' }, select: passSelect }),
    prisma.exitPass.findMany({ where: { ...reach, status: 'OUT' }, orderBy: { expectedReturnAt: 'asc' }, select: passSelect }),
    listVehiclesClearedToLeave(),
    // Workshop vehicles physically inside: work not yet released.
    // Same "still inside" as the main dashboard and custody pages (lib/custody.ts):
    // a cancelled job whose vehicle has not been collected is still on the premises.
    prisma.jobCard.count({ where: { ...reach, ...jobCardInside() } }),
    prisma.vehicleService.count({ where: { ...reach, ...serviceInside() } }),
    prisma.roadTestPermit.findMany({ where: { ...reach, status: 'OUT' }, orderBy: { gateOutAt: 'asc' }, select: RT_ROW }),
    prisma.roadTestPermit.findMany({ where: { ...reach, status: 'APPROVED' }, orderBy: { managerApprovedAt: 'asc' }, select: RT_ROW }),
  ]);
  const [openIncidents, deliveriesOnSite] = await Promise.all([
    prisma.securityIncident.count({ where: { ...reach, status: { in: ['OPEN', 'UNDER_REVIEW'] } } }),
    prisma.gateDelivery.findMany({ where: { ...reach, status: { in: ['AT_GATE', 'RECEIVED'] } }, select: { vehiclePlate: true } }),
  ]);
  const deliveryVehicles = deliveriesOnSite.filter((d: { vehiclePlate: string | null }) => d.vehiclePlate).length;
  const contractorsIn = await prisma.contractorAttendance.findMany({ where: { signedOutAt: null, pass: reach }, select: { workersPresent: true, signedInAt: true } });
  const contractorPeopleOnSite = contractorsIn.reduce((n: number, a: { workersPresent: number }) => n + a.workersPresent, 0);
  const contractorsAfterHours = contractorsIn.filter((a: { signedInAt: Date }) => contractorAfterHoursMinutes(a.signedInAt) > 0).length;
  // A workshop vehicle out on a road test is not inside the compound.
  const workshopInside = Math.max(0, jobCardsIn + servicesIn - roadTestsOut.length);
  // People, not visits (a group of 5 is 5); vehicles, not visits (every plate).
  const plateCount = (v: { vehicleType: string; vehiclePlate: string | null }) => (v.vehicleType === 'ON_FOOT' ? 0 : Math.max(1, (v.vehiclePlate ?? '').split(',').filter((x) => x.trim()).length));
  const visitorVehicles = onPremises.reduce((n: number, v: (typeof onPremises)[number]) => n + plateCount(v), 0);
  const visitorPeople = onPremises.reduce((n: number, v: (typeof onPremises)[number]) => n + v.partySize, 0);
  const peopleOut = passesOut.reduce((s: number, p: (typeof passesOut)[number]) => s + p.people.length, 0);
  return {
    onPremises,
    atGateNotReceived: onPremises.filter((v: (typeof onPremises)[number]) => !v.receivedAt),
    expectedToday,
    passesReady,
    passesOut,
    vehicles,
    roadTestsOut,
    roadTestsReady,
    compound: {
      visitors: visitorPeople,
      visits: onPremises.length,
      peopleOut,
      visitorVehicles,
      workshopVehicles: workshopInside,
      awaitingExit: vehicles.length,
      onRoadTest: roadTestsOut.length,
      deliveriesOnSite: deliveriesOnSite.length,
      deliveryVehicles,
      openIncidents,
      contractorsOnSite: contractorPeopleOnSite,
      contractorTeamsOnSite: contractorsIn.length,
      contractorsAfterHours,
      vehiclesInside: visitorVehicles + workshopInside + vehicles.length + deliveryVehicles,
    },
  };
}

// ── Queries ───────────────────────────────────────────────────────────

export async function listVisits(q?: string) {
  const me = await requireUser();
  const reach = await reachWhere('security.view');
  await purgeStaleBookings(me.id);
  const t = q?.trim();
  return prisma.visit.findMany({
    where: { ...reach, ...(t ? { OR: [{ visitNumber: { contains: t, mode: 'insensitive' } }, { passNumber: { contains: t, mode: 'insensitive' } }, { visitorName: { contains: t, mode: 'insensitive' } }, { company: { contains: t, mode: 'insensitive' } }, { vehiclePlate: { contains: t, mode: 'insensitive' } }] } : {}) },
    orderBy: { createdAt: 'desc' },
    take: 300,
    select: { id: true, visitNumber: true, passNumber: true, status: true, visitorName: true, partySize: true, memberNames: true, company: true, purpose: true, vehicleType: true, vehiclePlate: true, expectedAt: true, expectedDurationMinutes: true, checkedInAt: true, checkedOutAt: true, receivedAt: true, isWalkIn: true, host: { select: { fullName: true } } },
  });
}

export async function getVisit(id: string) {
  await requireUser();
  const v = await prisma.visit.findUnique({
    where: { id },
    include: { host: { select: { id: true, fullName: true } }, registeredBy: { select: { fullName: true } }, checkedInBy: { select: { fullName: true } }, checkedOutBy: { select: { fullName: true } }, receivedBy: { select: { fullName: true } }, branch: true },
  });
  // The Security desk, or the member of staff the visitor came to see.
  return visibleOrNull(v, `Visit:${id}`, { people: [v?.host?.id] });
}

/** The signed-in person's own visitors: booked for today or later, on site
 * now, and the last 90 days. Filtered by the session's user id (never an id
 * from the page) and fenced to their organisation's branches. */
export async function listMyVisits() {
  const user = await requireUser();
  const reach = await reachWhere('security.exit_pass.request');
  const startOfToday = new Date(`${new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' })}T00:00:00+01:00`);
  const since = new Date(Date.now() - 90 * 86400000);
  const rows = await prisma.visit.findMany({
    where: {
      ...reach,
      hostUserId: user.id,
      OR: [
        { status: 'EXPECTED', expectedAt: { gte: startOfToday } },
        { status: 'CHECKED_IN' },
        { status: 'CHECKED_OUT', createdAt: { gte: since } },
      ],
    },
    orderBy: { createdAt: 'desc' },
    take: 200,
    select: { id: true, visitNumber: true, passNumber: true, status: true, visitorName: true, partySize: true, company: true, purpose: true, expectedAt: true, expectedDurationMinutes: true, extendedMinutes: true, checkedInAt: true, checkedOutAt: true, receivedAt: true, isWalkIn: true },
  });
  type Row = (typeof rows)[number];
  const at = (d: Date | null) => (d ? new Date(d).getTime() : 0);
  return {
    expected: rows.filter((v: Row) => v.status === 'EXPECTED').sort((a: Row, b: Row) => at(a.expectedAt) - at(b.expectedAt)),
    onSite: rows.filter((v: Row) => v.status === 'CHECKED_IN').sort((a: Row, b: Row) => at(a.checkedInAt) - at(b.checkedInAt)),
    recent: rows.filter((v: Row) => v.status === 'CHECKED_OUT'),
  };
}

export async function listExitPasses(scope: 'mine' | 'to_decide' | 'all', q?: string) {
  const user = await requireUser();
  // Own passes and the ones waiting on me: anywhere in my organisation; the whole list: the Security desk.
  const reach = scope === 'all' ? await reachWhere('security.view') : await reachWhere('security.exit_pass.request');
  const roles = await getSecurityRoles();
  const t = q?.trim();
  const rows = await prisma.exitPass.findMany({
    where: { ...reach,
      ...(scope === 'mine' ? { OR: [{ requestedById: user.id }, { people: { some: { userId: user.id } } }] } : {}),
      ...(scope === 'to_decide' ? { status: { in: ['PENDING_HEAD', 'PENDING_MANAGER'] } } : {}),
      ...(t ? { OR: [{ passNumber: { contains: t, mode: 'insensitive' } }, { reason: { contains: t, mode: 'insensitive' } }, { people: { some: { name: { contains: t, mode: 'insensitive' } } } }] } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: 300,
    select: { id: true, passNumber: true, status: true, reason: true, returning: true, expectedOutAt: true, expectedReturnAt: true, gateOutAt: true, gateInAt: true, requestedById: true, branchId: true, createdAt: true, requestedBy: { select: { fullName: true } }, people: { select: { name: true } } },
  });
  if (scope !== 'to_decide') return rows;
  // Only the passes waiting at THIS viewer's step.
  const out: typeof rows = [];
  // The final step belongs to the pass's own approvers: its branch's Managers, or — for a
  // manager's or headquarters person's own pass — the executives above them.
  const finals = await finalDecidable(rows, user.id, roles.isMaster);
  // The head step: only a head of department, a reporting manager, a Manager, an executive or
  // an administrator can ever be asked — anyone else is done here (one query, not one per row).
  const { slugs } = await slugsOf(user.id);
  const reportsToMe = roles.isMaster ? false : (await prisma.employeeProfile.count({ where: { reportingManagerId: user.id } })) > 0;
  const mayHead = roles.isMaster || reportsToMe || [...HEAD_SLUGS, ...FINAL_SLUGS].some((x) => slugs.includes(x));
  const headMemo = new Map<string, boolean>();
  for (const p of rows) {
    if (p.status === 'PENDING_MANAGER') {
      if (finals.has(p.id)) out.push(p);
    } else if (p.status === 'PENDING_HEAD' && mayHead) {
      const key = `${p.requestedById}|${p.branchId}`;
      if (!headMemo.has(key)) headMemo.set(key, roles.isMaster || (await headApproversFor(p.requestedById, p.branchId)).some((h) => h.id === user.id));
      if (headMemo.get(key)) out.push(p);
    }
  }
  return out;
}

export async function getExitPass(id: string) {
  await requireUser();
  const pass = await prisma.exitPass.findUnique({
    where: { id },
    include: {
      people: { include: { user: { select: { id: true } } } },
      requestedBy: { select: { id: true, fullName: true } },
      headApprovedBy: { select: { id: true, fullName: true } },
      managerApprovedBy: { select: { id: true, fullName: true } },
      declinedBy: { select: { fullName: true } },
      gateOutBy: { select: { fullName: true } },
      gateInBy: { select: { fullName: true } },
      branch: true,
    },
  });
  if (!pass) return null;
  // The Security desk, whoever asked for it, anyone on it, or whoever must decide it now.
  const people = [pass.requestedBy?.id, ...pass.people.map((x: { user: { id: string } | null }) => x.user?.id), pass.headApprovedById, pass.managerApprovedById, pass.declinedById];
  const p = await getPrincipal();
  if (!people.includes(p.userId) && (await canDecideExitPass(id))) people.push(p.userId);
  const seen = await visibleOrNull(pass, `ExitPass:${id}`, { people });
  // Who the final step waits for: the Executive for headquarters people's own passes, else the Manager.
  return seen ? { ...seen, finalStep: (pass.requestedBy && (await isSeniorRequester(pass.requestedBy.id)) ? 'Executive' : 'Manager') as 'Executive' | 'Manager' } : null;
}

/** Can this viewer decide this pass right now? (for the pass page) */
export async function canDecideExitPass(passId: string): Promise<boolean> {
  if (await currentAssist()) return false;
  const user = await requireUser();
  const roles = await getSecurityRoles();
  const p = await prisma.exitPass.findUnique({ where: { id: passId }, select: { status: true, requestedById: true, branchId: true } });
  if (!p || (p.status !== 'PENDING_HEAD' && p.status !== 'PENDING_MANAGER')) return false;
  // Your own: only the Manager / Executive / platform team, who approve their own on the spot.
  if (p.requestedById === user.id) return Boolean(await approvesOwn(user.id, p.branchId));
  // The same people the decision itself accepts (decideExitPass): never a different list.
  if (p.status === 'PENDING_MANAGER') return roles.isMaster || (await managerApprovers(p.requestedById, p.branchId)).some((m) => m.id === user.id);
  if (p.status === 'PENDING_HEAD') return roles.isMaster || (await headApproversFor(p.requestedById, p.branchId)).some((h) => h.id === user.id);
  return false;
}

async function historyVisible(entityType: string, id: string, userId: string): Promise<boolean> {
  const sel = { select: { branchId: true } } as const;
  if (entityType === 'Broadcast') {
    const [b, u] = await Promise.all([prisma.broadcast.findUnique({ where: { id }, select: { organisationId: true } }), prisma.user.findUnique({ where: { id: userId }, select: { organisationId: true } })]);
    return Boolean(b && b.organisationId === u?.organisationId);
  }
  // Same rule as the record page itself (people on it, the desk, the departments involved).
  if (entityType === 'Visit') return Boolean(await getVisit(id));
  if (entityType === 'ExitPass') return Boolean(await getExitPass(id));
  if (entityType === 'RoadTestPermit') return Boolean(await getRoadTest(id));
  if (entityType === 'GateDelivery') return Boolean(await getDelivery(id));
  if (entityType === 'ContractorPass') return Boolean(await getContractorPass(id));
  const rec: { branchId: string | null } | null =
    entityType === 'VehicleGateExit' ? await prisma.vehicleGateExit.findUnique({ where: { id }, ...sel })
    : entityType === 'SecurityIncident' ? await prisma.securityIncident.findUnique({ where: { id }, ...sel })
    : null;
  return Boolean(await visibleOrNull(rec, `${entityType}:${id}`));
}

/** Trail + every email for one Visit / Exit Pass. */
export async function getSecurityHistory(entityType: 'Visit' | 'ExitPass' | 'VehicleGateExit' | 'RoadTestPermit' | 'SecurityIncident' | 'GateDelivery' | 'ContractorPass' | 'Broadcast', entityId: string) {
  const user = await requireUser();
  // The history is only as visible as the record itself (no reading by id).
  const visible = await historyVisible(entityType, entityId, user.id);
  const key = visible ? entityId : '__no_access__';
  const [entries, emails] = await Promise.all([
    prisma.auditLog.findMany({ where: { entityType, entityId: key }, orderBy: { createdAt: 'desc' }, select: { id: true, action: true, createdAt: true, metadata: true, userId: true } }),
    prisma.securityEmailLog.findMany({ where: { entityType, entityId: key }, orderBy: { createdAt: 'desc' } }),
  ]);
  const ids = [...new Set(entries.map((e: { userId: string | null }) => e.userId).filter((x: string | null): x is string => Boolean(x)))];
  const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true } }) : [];
  const name = new Map(users.map((u: { id: string; fullName: string }) => [u.id, u.fullName]));
  return { entries: entries.map((e: (typeof entries)[number]) => ({ ...e, userName: e.userId ? actorLabel(name.get(e.userId) ?? null, e.metadata) : null })), emails };
}

/** Staff for pickers (hosts, people on a pass). */
export async function listActiveStaff() {
  await requireUser();
  return prisma.user.findMany({
    where: { isActive: true, ...(await orgWhere()) },
    orderBy: { fullName: 'asc' },
    select: { id: true, fullName: true, employeeId: true, department: { select: { name: true } }, employeeProfile: { select: { jobTitle: true } } },
  });
}

/** Dashboard notifications: walk-in visitors waiting on this host; exit
 * passes waiting at this viewer's step. */
export async function getSecurityDashboardItems(): Promise<{ id: string; title: string; detail: string; url: string; createdAt: Date }[]> {
  const reveal = await canRevealPrivate();
  const user = await requireUser();
  const reach = await reachWhere('security.view');
  // Personal items (my visitor, deliveries for my Store) — anywhere in my organisation.
  const mine = await reachWhere('security.exit_pass.request');
  const storeReach = await firstReach(['store.grn.record']);
  const roles = await getSecurityRoles();
  const dayStart = new Date(`${new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' })}T00:00:00+01:00`);
  // Everything below is independent — one parallel round instead of five.
  const [store, ctr, newIncidents, atGateAll, expectedDeliveries, atReception, passes, tests] = await Promise.all([
    isStore(user.id, roles.isMaster),
    roles.isManager || roles.isMaster || roles.isGate || (await getPrincipal()).roleSlugs.some((s) => s === 'executive' || s === 'administrator') ? listContractorPasses(undefined, 'all') : Promise.resolve({ rows: [] as Awaited<ReturnType<typeof listContractorPasses>>['rows'], decidableIds: [] as string[] }),
    roles.isCso || roles.isMaster ? prisma.securityIncident.findMany({ where: { ...reach, status: 'OPEN' }, select: { id: true, incidentNumber: true, type: true, severity: true, createdAt: true } }) : Promise.resolve([]),
    prisma.gateDelivery.findMany({ where: { ...storeReach, status: 'AT_GATE' }, select: { id: true, deliveryNumber: true, supplierName: true, arrivedAt: true } }),
    roles.isGate ? prisma.gateDelivery.findMany({ where: { ...reach, status: 'EXPECTED', expectedAt: { gte: dayStart, lt: new Date(dayStart.getTime() + 86400000) } }, select: { id: true, deliveryNumber: true, supplierName: true, expectedAt: true } }) : Promise.resolve([]),
    prisma.visit.findMany({ where: { ...mine, status: 'CHECKED_IN', hostUserId: user.id }, select: { id: true, visitorName: true, purpose: true, receivedAt: true, checkedInAt: true } }),
    listExitPasses('to_decide'),
    listRoadTests('to_decide'),
  ]);
  const atGateForStore = store ? atGateAll : [];
  const today = lagosDay(new Date());
  const contractorItems = [
    ...ctr.rows.filter((c) => ctr.decidableIds.includes(c.id)).map((c) => ({ id: `ctr-d-${c.id}`, title: `Contractor pass ${c.passNumber} needs your approval`, detail: `${c.company} — ${c.work}`, url: `/security/contractors/${c.id}`, createdAt: c.createdAt })),
    ...ctr.rows.filter((c) => roles.isGate && c.state === 'ACTIVE' && lagosDay(c.validFrom) <= today).map((c) => ({ id: `ctr-t-${c.id}`, title: `Contractors due today — ${c.company}`, detail: `${c.passNumber} · team of ${c.teamSize} · ${c.workArea}`, url: `/security/contractors/${c.id}`, createdAt: new Date() })),
    ...ctr.rows.filter((c) => roles.isGate && c.afterHours > 0).map((c) => ({ id: `ctr-l-${c.id}`, title: `Contractors still on site after 5 pm — ${c.company}`, detail: `${c.passNumber} · ${durationText(c.afterHours)} past closing`, url: `/security/contractors/${c.id}`, createdAt: new Date() })),
  ];
  return [
    ...atReception.map((v: (typeof atReception)[number]) => ({ id: `visit-${v.id}`, title: v.receivedAt ? `Your visitor is at reception — ${v.visitorName}` : `Your visitor has arrived — ${v.visitorName}`, detail: v.purpose, url: `/security/visitors/${v.id}`, createdAt: (v.receivedAt ?? v.checkedInAt ?? new Date()) as Date })),
    ...contractorItems,
    ...newIncidents.map((i: { id: string; incidentNumber: string; type: string; severity: string; createdAt: Date }) => ({ id: `inc-${i.id}`, title: `Incident ${i.incidentNumber}: ${i.type}`, detail: `${i.severity.toLowerCase()} — needs review`, url: `/security/incidents/${i.id}`, createdAt: i.createdAt })),
    ...atGateForStore.map((d: { id: string; deliveryNumber: string; supplierName: string; arrivedAt: Date | null }) => ({ id: `dlv-${d.id}`, title: `Delivery at the gate — ${d.supplierName}`, detail: `${d.deliveryNumber} — please receive it`, url: `/security/deliveries/${d.id}`, createdAt: d.arrivedAt ?? new Date() })),
    ...expectedDeliveries.map((d: { id: string; deliveryNumber: string; supplierName: string; expectedAt: Date | null }) => ({ id: `dlvx-${d.id}`, title: `Delivery expected today — ${d.supplierName}`, detail: d.deliveryNumber, url: `/security/deliveries/${d.id}`, createdAt: d.expectedAt ?? new Date() })),
    ...tests.map((r: (typeof tests)[number]) => ({ id: `roadtest-${r.id}`, title: `Road test ${r.permitNumber} needs your approval`, detail: `${r.jobCard?.jobNumber ?? r.vehicleService?.serviceNumber ?? ''} · ${vehicleTag(r.vehicle, reveal) ?? ''} · driver ${r.driver.fullName}`, url: `/security/road-tests/${r.id}`, createdAt: r.createdAt })),
    ...passes.map((p: (typeof passes)[number]) => ({ id: `exitpass-${p.id}`, title: `Exit pass ${p.passNumber} needs your decision`, detail: p.people.map((x: { name: string }) => x.name).join(', '), url: `/security/exit-passes/${p.id}`, createdAt: p.createdAt })),
  ];
}

/** Searchable staff options (hosts, people on a pass). */
export async function searchStaffOptions(query: string): Promise<{ value: string; label: string; sublabel?: string }[]> {
  await requireUser();
  const q = query.trim();
  const rows = await prisma.user.findMany({
    where: { isActive: true, ...(await orgWhere()), ...((await viewerIsPlatform()) ? {} : { NOT: { roles: { some: { role: { isSuperAdmin: true } } } } }), ...(q ? { OR: [{ fullName: { contains: q, mode: 'insensitive' } }, { employeeId: { contains: q, mode: 'insensitive' } }, { email: { contains: q, mode: 'insensitive' } }] } : {}) },
    orderBy: { fullName: 'asc' },
    take: 25,
    select: { id: true, fullName: true, employeeId: true, department: { select: { name: true } }, employeeProfile: { select: { jobTitle: true } } },
  });
  return rows.map((u: (typeof rows)[number]) => ({ value: u.id, label: u.fullName, sublabel: [u.employeeId, u.employeeProfile?.jobTitle, u.department?.name].filter(Boolean).join(' · ') || undefined }));
}
export async function loadStaffOptions() {
  return searchStaffOptions('');
}

/** The signed-in person's id and name (forms). */
export async function getMe(): Promise<{ id: string; fullName: string }> {
  const user = await requireUser();
  const u = await prisma.user.findUnique({ where: { id: user.id }, select: { id: true, fullName: true } });
  if (!u) throw new SecurityError('Not signed in.');
  return u;
}

/** The latest vehicles recorded leaving through the gate. */
export async function listRecentVehicleExits() {
  await requireUser();
  const reach = await reachWhere('security.view');
  return prisma.vehicleGateExit.findMany({ where: reach,
    orderBy: { exitedAt: 'desc' },
    take: 50,
    select: {
      id: true, exitNumber: true, exitedAt: true, driverName: true, notes: true,
      exitedBy: { select: { fullName: true } },
      vehicle: { select: { workshopNumber: true, isPrivate: true, id: true, make: true, model: true, plateNumber: true } },
      jobCard: { select: { id: true, jobNumber: true } },
      vehicleService: { select: { id: true, serviceNumber: true } },
    },
  });
}

/** One vehicle gate exit, for its printed slip. */
export async function getVehicleGateExit(id: string) {
  await requireUser();
  return visibleOrNull(await prisma.vehicleGateExit.findUnique({
    where: { id },
    include: {
      branch: true,
      exitedBy: { select: { fullName: true } },
      vehicle: { select: { workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true, chassisNumber: true } },
      jobCard: { select: { jobNumber: true, checkedOutAt: true, collectedByName: true, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } } } },
      vehicleService: { select: { serviceNumber: true, collectedAt: true, collectedByName: true, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } } } },
    },
  }), `VehicleGateExit:${id}`);
}

// ── Individual pages behind each dashboard number ─────────────────────

const VISIT_ROW = { id: true, visitNumber: true, passNumber: true, status: true, visitorName: true, partySize: true, memberNames: true, company: true, phone: true, purpose: true, vehicleType: true, vehiclePlate: true, expectedAt: true, expectedDurationMinutes: true, extendedMinutes: true, checkedInAt: true, receivedAt: true, isWalkIn: true, host: { select: { fullName: true } } } as const;
const PASS_ROW = { id: true, passNumber: true, status: true, reason: true, returning: true, expectedOutAt: true, expectedReturnAt: true, expectedDurationMinutes: true, gateOutAt: true, requestedBy: { select: { fullName: true } }, people: { select: { name: true, employeeId: true, department: true } } } as const;

/** Visitors on the premises now. */
export async function listOnPremises() {
  await requireUser();
  const reach = await reachWhere('security.view');
  return prisma.visit.findMany({ where: { ...reach, status: 'CHECKED_IN' }, orderBy: { checkedInAt: 'asc' }, select: VISIT_ROW });
}

/** Everyone out on an exit pass now. */
export async function listPeopleOut() {
  await requireUser();
  const reach = await reachWhere('security.view');
  return prisma.exitPass.findMany({ where: { ...reach, status: 'OUT' }, orderBy: { expectedReturnAt: 'asc' }, select: PASS_ROW });
}

/** Overdue now — visitors past their stay, people past their return time.
 * Managed on the Overdue page (follow up, extend); no automatic emails. */
export async function listOverdue() {
  await requireUser();
  const reach = await reachWhere('security.view');
  const now = new Date();
  const [visits, passes, tests] = await Promise.all([
    prisma.visit.findMany({ where: { ...reach, status: 'CHECKED_IN' }, select: VISIT_ROW }),
    prisma.exitPass.findMany({ where: { ...reach, status: 'OUT', returning: true }, select: PASS_ROW }),
    prisma.roadTestPermit.findMany({ where: { ...reach, status: 'OUT' }, select: RT_ROW }),
  ]);
  return {
    contractors: (await listContractorPasses(undefined, 'on_site')).rows.filter((c) => c.afterHours > 0).map((c) => ({ ...c, overdueMinutes: c.afterHours })),
    roadTests: tests.map((r: (typeof tests)[number]) => ({ ...r, overdueMinutes: roadTestOverdueMinutes(r, now) })).filter((r: { overdueMinutes: number }) => r.overdueMinutes > 0).sort((a: { overdueMinutes: number }, b: { overdueMinutes: number }) => b.overdueMinutes - a.overdueMinutes),
    visits: visits.map((v: (typeof visits)[number]) => ({ ...v, overdueMinutes: visitOverdueMinutes(v, now) })).filter((v: { overdueMinutes: number }) => v.overdueMinutes > 0).sort((a: { overdueMinutes: number }, b: { overdueMinutes: number }) => b.overdueMinutes - a.overdueMinutes),
    passes: passes.map((p: (typeof passes)[number]) => ({ ...p, overdueMinutes: exitPassOverdueMinutes(p, now) })).filter((p: { overdueMinutes: number }) => p.overdueMinutes > 0).sort((a: { overdueMinutes: number }, b: { overdueMinutes: number }) => b.overdueMinutes - a.overdueMinutes),
  };
}

export type InsideVehicle = { kind: 'VISITOR' | 'JOB_CARD' | 'VEHICLE_SERVICE' | 'DELIVERY'; stage: 'VISITOR' | 'WORKSHOP' | 'CLEARED' | 'DELIVERY'; id: string; number: string; plate: string | null; description: string; who: string; since: Date | null; href: string };

/** Every vehicle inside the compound now: visitors' vehicles, workshop
 * vehicles still being worked on, and released vehicles not yet out. */
export async function listVehiclesInside(): Promise<InsideVehicle[]> {
  const reveal = await canRevealPrivate();
  await requireUser();
  const reach = await reachWhere('security.view');
  const outOnTest = new Set((await prisma.roadTestPermit.findMany({ where: { ...reach, status: 'OUT' }, select: { vehicleId: true } })).map((r: { vehicleId: string }) => r.vehicleId));
  const [visits, jcs, vss, cleared] = await Promise.all([
    prisma.visit.findMany({ where: { ...reach, status: 'CHECKED_IN', vehicleType: { not: 'ON_FOOT' } }, select: { id: true, passNumber: true, visitorName: true, vehicleType: true, vehiclePlate: true, checkedInAt: true } }),
    prisma.jobCard.findMany({ where: { ...reach, ...jobCardInside() }, select: { id: true, jobNumber: true, createdAt: true, vehicleId: true, vehicle: { select: { workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true } }, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } } } }).then((r) => r.filter((x) => !outOnTest.has(x.vehicleId))),
    prisma.vehicleService.findMany({ where: { ...reach, ...serviceInside() }, select: { id: true, serviceNumber: true, createdAt: true, vehicleId: true, vehicle: { select: { workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true } }, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } } } }).then((r) => r.filter((x) => !outOnTest.has(x.vehicleId))),
    listVehiclesClearedToLeave(),
  ]);
  const deliveries = await prisma.gateDelivery.findMany({ where: { ...reach, status: { in: ['AT_GATE', 'RECEIVED'] }, vehiclePlate: { not: null } }, select: { id: true, deliveryNumber: true, supplierName: true, vehicleType: true, vehiclePlate: true, arrivedAt: true } });
  // The Security desk sees which job a vehicle is on, but opens the job only if allowed.
  const jobs = await allows('workshop.job_card.view');
  const car = (v: { make: string | null; model: string | null }) => [v.make, v.model].filter(Boolean).join(' ') || 'Vehicle';
  return [
    ...visits.flatMap((v: (typeof visits)[number]) =>
      (v.vehiclePlate ?? '').split(',').map((x: string) => x.trim()).filter(Boolean).map((plate: string) => ({ kind: 'VISITOR' as const, stage: 'VISITOR' as const, id: v.id, number: v.passNumber ?? '', plate, description: v.vehicleType, who: v.visitorName, since: v.checkedInAt, href: `/security/visitors/${v.id}` })),
    ),
    ...jcs.map((j: (typeof jcs)[number]) => ({ kind: 'JOB_CARD' as const, stage: 'WORKSHOP' as const, id: j.id, number: j.jobNumber, plate: vehicleTag(j.vehicle, reveal), description: car(j.vehicle), who: customerName(j.customer, reveal), since: j.createdAt, href: jobs ? `/workshop/job-cards/${j.id}` : '' })),
    ...vss.map((v: (typeof vss)[number]) => ({ kind: 'VEHICLE_SERVICE' as const, stage: 'WORKSHOP' as const, id: v.id, number: v.serviceNumber, plate: vehicleTag(v.vehicle, reveal), description: car(v.vehicle), who: customerName(v.customer, reveal), since: v.createdAt, href: jobs ? `/workshop/vehicle-service/${v.id}` : '' })),
    ...deliveries.map((d: (typeof deliveries)[number]) => ({ kind: 'DELIVERY' as const, stage: 'DELIVERY' as const, id: d.id, number: d.deliveryNumber, plate: d.vehiclePlate, description: d.vehicleType ?? 'OTHER', who: d.supplierName, since: d.arrivedAt, href: `/security/deliveries/${d.id}` })),
    ...cleared.map((c) => ({ kind: c.kind, stage: 'CLEARED' as const, id: c.id, number: c.number, plate: vehicleTag(c.vehicle, reveal), description: car(c.vehicle), who: c.customer, since: c.releasedAt, href: `/security/vehicles/release/${c.kind === 'JOB_CARD' ? 'job-card' : 'vehicle-service'}/${c.id}` })),
  ].sort((a, b) => (b.since?.getTime() ?? 0) - (a.since?.getTime() ?? 0));
}

/** Payments minus refunds. */
function netPaid(payments: { amount: unknown }[], refunds: { amount: unknown }[]): number {
  const sum = (xs: { amount: unknown }[]) => xs.reduce((n, x) => n + Number(x.amount), 0);
  return Math.round((sum(payments) - sum(refunds)) * 100) / 100;
}

/** One released vehicle, for its release (confirm exit) page. */
/** getClearedVehicle: a private customer's contact details and a private vehicle's plate and VIN are blank for a person who may not see them. */
export async function getClearedVehicle(kind: 'JOB_CARD' | 'VEHICLE_SERVICE', id: string) {
  return presentPrivate(await getClearedVehicleRaw(kind, id));
}

async function getClearedVehicleRaw(kind: 'JOB_CARD' | 'VEHICLE_SERVICE', id: string) {
  await requireUser();
  const reach = await reachWhere('security.view', { lens: false });
  if (kind === 'JOB_CARD') {
    const j = await prisma.jobCard.findFirst({
      where: { id, ...reach },
      select: { id: true, jobNumber: true, status: true, checkedOutAt: true, collectedByName: true, gateExit: { select: { id: true, exitNumber: true } }, vehicle: { select: { workshopNumber: true, isPrivate: true, id: true, make: true, model: true, plateNumber: true, chassisNumber: true, mileage: true } }, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, phone: true } }, payments: { select: { amount: true } }, refunds: { select: { amount: true } }, estimate: { select: ESTIMATE_TOTALS_SELECT }, ...JOB_CARD_BILLING_SELECT },
    });
    if (!j) return null;
    // Net of refunds — a fully refunded job shows ₦0 paid, not the original payment.
    const paid = netPaid(j.payments, j.refunds);
    return { kind, id: j.id, number: j.jobNumber, released: j.status === 'CHECKED_OUT', releasedAt: j.checkedOutAt, collectedBy: j.collectedByName, exit: j.gateExit, vehicle: j.vehicle, customer: j.customer, cancelled: false, total: jobCardTotals(j.estimate, billingOf(j)).total, paid };
  }
  const v = await prisma.vehicleService.findFirst({
    where: { id, ...reach },
    select: { id: true, serviceNumber: true, status: true, collectedAt: true, collectedByName: true, gateExit: { select: { id: true, exitNumber: true } }, vehicle: { select: { workshopNumber: true, isPrivate: true, id: true, make: true, model: true, plateNumber: true, chassisNumber: true, mileage: true } }, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, phone: true } }, payments: { select: { amount: true } }, refunds: { select: { amount: true } } },
  });
  if (!v) return null;
  return { kind, id: v.id, number: v.serviceNumber, released: Boolean(v.collectedAt) && ['COLLECTED', 'CANCELLED'].includes(v.status), releasedAt: v.collectedAt, collectedBy: v.collectedByName, exit: v.gateExit, vehicle: v.vehicle, customer: v.customer, cancelled: v.status === 'CANCELLED', total: null, paid: netPaid(v.payments, v.refunds) };
}

/** Vehicle exit history, newest first, searchable. */
export async function listVehicleExits(q?: string) {
  await requireUser();
  const reach = await reachWhere('security.view');
  const t = q?.trim();
  return prisma.vehicleGateExit.findMany({
    where: { ...reach, ...(t ? { OR: [{ exitNumber: { contains: t, mode: 'insensitive' } }, { driverName: { contains: t, mode: 'insensitive' } }, { vehicle: { plateNumber: { contains: t, mode: 'insensitive' }, ...(await privateSearchFence()).vehicle } }, { jobCard: { jobNumber: { contains: t, mode: 'insensitive' } } }, { vehicleService: { serviceNumber: { contains: t, mode: 'insensitive' } } }] } : {}) },
    orderBy: { exitedAt: 'desc' },
    take: 300,
    select: {
      id: true, exitNumber: true, exitedAt: true, driverName: true, notes: true,
      exitedBy: { select: { fullName: true } },
      vehicle: { select: { workshopNumber: true, isPrivate: true, id: true, make: true, model: true, plateNumber: true } },
      jobCard: { select: { id: true, jobNumber: true, customer: { select: { title: true, isPrivate: true, privateNumber: true, customerType: true, id: true, fullName: true } } } },
      vehicleService: { select: { id: true, serviceNumber: true, customer: { select: { title: true, isPrivate: true, privateNumber: true, customerType: true, id: true, fullName: true } } } },
    },
  });
}

/** Give someone out on a pass more time to return (CSO / Security, with
 * a reason). */
export async function extendExitPassReturn(passId: string, extraMinutes: number, reason: string): Promise<void> {
  const r = await requireGate();
  await onMyDesk('exitPass', passId, 'extendExitPassReturn');
  if (!Number.isInteger(extraMinutes) || extraMinutes < 5 || extraMinutes > 12 * 60) throw new SecurityError('Choose how much more time — between 5 minutes and 12 hours.');
  if (!reason.trim()) throw new SecurityError('Give the reason for the extra time.');
  const p = await prisma.exitPass.findUnique({ where: { id: passId }, select: { status: true, returning: true, passNumber: true, expectedReturnAt: true } });
  if (!p) throw new SecurityError('Exit pass not found.');
  if (p.status !== 'OUT' || !p.returning || !p.expectedReturnAt) throw new SecurityError('Only someone out on a returning pass can be given more time.');
  const next = new Date(new Date(p.expectedReturnAt).getTime() + extraMinutes * 60000);
  claimed(await prisma.exitPass.updateMany({ where: { id: passId, status: 'OUT', expectedReturnAt: p.expectedReturnAt }, data: { expectedReturnAt: next } }));
  await writeAuditLog({ userId: r.userId, action: 'exit_pass.extended', entityType: 'ExitPass', entityId: passId, metadata: { passNumber: p.passNumber, extra: durationText(extraMinutes), newReturn: next.toISOString(), reason: reason.trim() } });
  await followUpEmail('exit_pass.extended', passId, r.userId);
}

/** A follow-up note on a visitor or exit pass (e.g. "called — on the way
 * back"), kept on its audit trail. */
export async function addSecurityFollowUp(entityType: 'Visit' | 'ExitPass' | 'RoadTestPermit' | 'SecurityIncident' | 'GateDelivery' | 'ContractorPass', id: string, note: string): Promise<void> {
  const r = await requireFrontDesk();
  const deskModel: Record<typeof entityType, DeskModel> = { Visit: 'visit', ExitPass: 'exitPass', RoadTestPermit: 'roadTestPermit', SecurityIncident: 'securityIncident', GateDelivery: 'gateDelivery', ContractorPass: 'contractorPass' };
  await onMyDesk(deskModel[entityType], id, 'addSecurityFollowUp');
  if (!note.trim()) throw new SecurityError('Write the follow-up note.');
  const exists =
    entityType === 'Visit'
      ? await prisma.visit.findUnique({ where: { id }, select: { id: true } })
      : entityType === 'ExitPass'
        ? await prisma.exitPass.findUnique({ where: { id }, select: { id: true } })
        : entityType === 'RoadTestPermit'
          ? await prisma.roadTestPermit.findUnique({ where: { id }, select: { id: true } })
          : entityType === 'SecurityIncident'
            ? await prisma.securityIncident.findUnique({ where: { id }, select: { id: true } })
            : entityType === 'GateDelivery'
              ? await prisma.gateDelivery.findUnique({ where: { id }, select: { id: true } })
              : await prisma.contractorPass.findUnique({ where: { id }, select: { id: true } });
  if (!exists) throw new SecurityError('Record not found.');
  await writeAuditLog({ userId: r.userId, action: 'security.follow_up', entityType, entityId: id, metadata: { note: note.trim() } });
}

export type SecurityRecord = { type: 'VISIT' | 'EXIT_PASS' | 'VEHICLE_EXIT' | 'ROAD_TEST' | 'INCIDENT' | 'DELIVERY' | 'CONTRACTOR'; id: string; number: string; title: string; detail: string; status: string; at: Date; href: string };

/** The Security register: every visit, exit pass and vehicle exit, newest
 * first, searchable by any number, name or plate. */
export async function searchSecurityRecords(q?: string, type?: string): Promise<SecurityRecord[]> {
  const reveal = await canRevealPrivate();
  await requireUser();
  const t = q?.trim();
  const want = (x: string) => !type || type === x;
  const [visits, passes, exits, tests] = await Promise.all([
    want('VISIT') ? listVisits(t) : Promise.resolve([]),
    want('EXIT_PASS') ? listExitPasses('all', t) : Promise.resolve([]),
    want('VEHICLE_EXIT') ? listVehicleExits(t) : Promise.resolve([]),
    want('ROAD_TEST') ? listRoadTests('all', t) : Promise.resolve([]),
  ]);
  const [incidents, deliveries, contractors] = await Promise.all([want('INCIDENT') ? listIncidents(t, 'all') : Promise.resolve({ rows: [] }), want('DELIVERY') ? listDeliveries(t, 'all') : Promise.resolve({ rows: [] }), want('CONTRACTOR') ? listContractorPasses(t, 'all') : Promise.resolve({ rows: [] })]);
  return [
    ...visits.map((v: Awaited<ReturnType<typeof listVisits>>[number]) => ({ type: 'VISIT' as const, id: v.id, number: [v.visitNumber, v.passNumber].filter(Boolean).join(' · '), title: v.visitorName, detail: `${v.company ? `${v.company} · ` : ''}${v.purpose} · visiting ${v.host.fullName}`, status: v.status, at: v.checkedInAt ?? v.expectedAt ?? new Date(0), href: `/security/visitors/${v.id}` })),
    ...passes.map((p: Awaited<ReturnType<typeof listExitPasses>>[number]) => ({ type: 'EXIT_PASS' as const, id: p.id, number: p.passNumber, title: p.people.map((x: { name: string }) => x.name).join(', '), detail: p.reason, status: p.status, at: p.createdAt, href: `/security/exit-passes/${p.id}` })),
    ...contractors.rows.map((c: { id: string; passNumber: string; company: string; work: string; teamSize: number; state: string; createdAt: Date }) => ({ type: 'CONTRACTOR' as const, id: c.id, number: c.passNumber, title: c.company, detail: `${c.work} · team of ${c.teamSize}`, status: c.state, at: c.createdAt, href: `/security/contractors/${c.id}` })),
    ...incidents.rows.map((r: { id: string; incidentNumber: string; type: string; location: string; status: string; occurredAt: Date; severity: string }) => ({ type: 'INCIDENT' as const, id: r.id, number: r.incidentNumber, title: r.type, detail: `${r.severity.toLowerCase()} · ${r.location}`, status: r.status, at: r.occurredAt, href: `/security/incidents/${r.id}` })),
    ...deliveries.rows.map((d: { id: string; deliveryNumber: string; supplierName: string; items: string; status: string; arrivedAt: Date | null; expectedAt: Date | null }) => ({ type: 'DELIVERY' as const, id: d.id, number: d.deliveryNumber, title: d.supplierName, detail: d.items, status: d.status, at: d.arrivedAt ?? d.expectedAt ?? new Date(0), href: `/security/deliveries/${d.id}` })),
    ...tests.map((r: Awaited<ReturnType<typeof listRoadTests>>[number]) => ({ type: 'ROAD_TEST' as const, id: r.id, number: r.permitNumber, title: `${[r.vehicle.make, r.vehicle.model].filter(Boolean).join(' ') || 'Vehicle'}${vehicleTag(r.vehicle, reveal) ? ` — ${vehicleTag(r.vehicle, reveal)}` : ''}`, detail: `${r.jobCard?.jobNumber ?? r.vehicleService?.serviceNumber ?? ''} · driver ${r.driver.fullName} · ${r.purpose}`, status: r.status, at: r.gateOutAt ?? r.createdAt, href: `/security/road-tests/${r.id}` })),
    ...exits.map((x: Awaited<ReturnType<typeof listVehicleExits>>[number]) => ({ type: 'VEHICLE_EXIT' as const, id: x.id, number: x.exitNumber, title: `${[x.vehicle.make, x.vehicle.model].filter(Boolean).join(' ') || 'Vehicle'}${vehicleTag(x.vehicle, reveal) ? ` — ${vehicleTag(x.vehicle, reveal)}` : ''}`, detail: `${x.jobCard?.jobNumber ?? x.vehicleService?.serviceNumber ?? ''} · ${(x.jobCard ? customerName(x.jobCard.customer, reveal) : undefined) ?? (x.vehicleService ? customerName(x.vehicleService.customer, reveal) : undefined) ?? ''}`, status: 'LEFT', at: x.exitedAt, href: `/security/vehicles/exits/${x.id}` })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());
}

// ── Road Test Permits ─────────────────────────────────────────────────
//
// A workshop vehicle leaving for a road test: requested on its Job Card /
// Vehicle Service, approved by the Manager, and timed + odometer-read out
// and back in by Security. The vehicle's odometer is updated on return.

const JC_ACTIVE = ['CHECKED_IN', 'IN_PROGRESS', 'AWAITING_PARTS', 'QUALITY_CHECK', 'AWAITING_CUSTOMER_APPROVAL', 'COMPLETED', 'READY_FOR_COLLECTION', 'CLOSED'];
const VS_ACTIVE = ['CHECKED_IN', 'IN_SERVICE', 'COMPLETED', 'READY_FOR_COLLECTION', 'CLOSED'];
const RT_OPEN: ('PENDING_MANAGER' | 'APPROVED' | 'OUT')[] = ['PENDING_MANAGER', 'APPROVED', 'OUT'];

export type RoadTestInput = { jobCardId?: string; vehicleServiceId?: string; driverId: string; purpose: string; route?: string; expectedDurationMinutes: number; companionIds?: string[]; otherCompanions?: string[] };

/** Road tests are requested by the people working on the job (its supervisor,
 * technician or whoever opened it) or the branch's Manager — the
 * same rule decides whether the page offers the button. */
export async function canRequestRoadTestOn(kind: 'JOB_CARD' | 'VEHICLE_SERVICE', id: string): Promise<boolean> {
  await requireUser();
  const sel = { select: { branchId: true, supervisorId: true, assignedTechnicianId: true, createdById: true } } as const;
  const job = kind === 'JOB_CARD' ? await prisma.jobCard.findUnique({ where: { id }, ...sel }) : await prisma.vehicleService.findUnique({ where: { id }, ...sel });
  if (!job) return false;
  const onJob = { branchId: job.branchId, assigneeIds: [job.supervisorId, job.assignedTechnicianId], ownerIds: [job.createdById] };
  // The supervisor / technician working on it, or the front desk that opened it.
  if ((await allows('workshop.job.work', onJob)) || (await allows('workshop.close.request', onJob))) return true;
  return allows('workshop.close.approve', { branchId: job.branchId, homeBranch: true });
}

export async function requestRoadTest(input: RoadTestInput): Promise<{ id: string; permitNumber: string; status: 'APPROVED' | 'PENDING_MANAGER' }> {
  const user = await requireUser();
  if (!input.jobCardId === !input.vehicleServiceId) throw new SecurityError('A road test belongs to one Job Card or one Vehicle Service.');
  if (!input.purpose.trim()) throw new SecurityError('Say what the road test is checking.');
  if (!input.driverId) throw new SecurityError('Choose who will drive.');
  if (!Number.isInteger(input.expectedDurationMinutes) || input.expectedDurationMinutes < 5 || input.expectedDurationMinutes > 480) throw new SecurityError('Expected duration must be between 5 minutes and 8 hours.');
  const rec = input.jobCardId
    ? await prisma.jobCard.findUnique({ where: { id: input.jobCardId }, select: { status: true, jobNumber: true, vehicleId: true, directInvoice: true } }).then((j: { status: string; jobNumber: string; vehicleId: string; directInvoice: boolean } | null) => j && { active: JC_ACTIVE.includes(j.status) && !j.directInvoice, number: j.jobNumber, vehicleId: j.vehicleId })
    : await prisma.vehicleService.findUnique({ where: { id: input.vehicleServiceId! }, select: { status: true, serviceNumber: true, vehicleId: true } }).then((v: { status: string; serviceNumber: string; vehicleId: string } | null) => v && { active: VS_ACTIVE.includes(v.status), number: v.serviceNumber, vehicleId: v.vehicleId });
  if (!rec) throw new SecurityError('Record not found.');
  if (!(await canRequestRoadTestOn(input.jobCardId ? 'JOB_CARD' : 'VEHICLE_SERVICE', (input.jobCardId ?? input.vehicleServiceId)!))) {
    return refuse('workshop.job.work', 'requestRoadTest', 'Only the people working on this job or a Manager can request a road test.');
  }
  if (!rec.active) throw new SecurityError('This vehicle is not in the workshop — a road test can only be requested while it is being worked on.');
  const open = await prisma.roadTestPermit.findFirst({ where: { vehicleId: rec.vehicleId, status: { in: RT_OPEN } }, select: { permitNumber: true } });
  if (open) throw new SecurityError(`This vehicle already has an open road test (${open.permitNumber}).`);
  const driver = await prisma.user.findUnique({ where: { id: input.driverId }, select: { isActive: true, fullName: true } });
  if (!driver?.isActive) throw new SecurityError('The driver must be an active member of staff.');
  // Companions: staff (any number) and other people by name — like the exit pass.
  const companionIds = [...new Set((input.companionIds ?? []).filter((id) => id && id !== input.driverId))].slice(0, 20);
  const companions = companionIds.length ? await prisma.user.findMany({ where: { id: { in: companionIds }, isActive: true }, select: { id: true, fullName: true, employeeId: true } }) : [];
  if (companions.length !== companionIds.length) throw new SecurityError('Every staff companion must be an active member of staff.');
  const others = (input.otherCompanions ?? []).map((n) => n.trim()).filter(Boolean).slice(0, 20);
  const permitNumber = await nextNumber('RT');
  const rtBranch = await getWorkshopBranchId();
  // The Manager (and the Executive, the platform team) approve their own request on the spot.
  const own = await approvesOwn(user.id, rtBranch);
  const permit = await prisma.roadTestPermit.create({
    data: {
      ...(own ? { status: 'APPROVED' as const, managerApprovedById: user.id, managerApprovedAt: new Date() } : {}),
      permitNumber, branchId: rtBranch, jobCardId: input.jobCardId ?? null, vehicleServiceId: input.vehicleServiceId ?? null, vehicleId: rec.vehicleId,
      requestedById: user.id, driverId: input.driverId, purpose: input.purpose.trim(), route: input.route?.trim() || null, expectedDurationMinutes: input.expectedDurationMinutes,
      people: { create: [...companions.map((c: (typeof companions)[number]) => ({ userId: c.id, name: c.fullName, employeeId: c.employeeId })), ...others.map((name) => ({ name }))] },
    },
  });
  const withNames = [...companions.map((c: (typeof companions)[number]) => c.fullName), ...others];
  const meta = { permitNumber, number: rec.number, driver: driver.fullName, ...(withNames.length ? { with: withNames.join(', ') } : {}) };
  await writeAuditLog({ userId: user.id, action: 'road_test.requested', entityType: 'RoadTestPermit', entityId: permit.id, metadata: meta });
  await writeAuditLog({ userId: user.id, action: 'road_test.requested', entityType: input.jobCardId ? 'JobCard' : 'VehicleService', entityId: (input.jobCardId ?? input.vehicleServiceId)!, metadata: meta });
  if (own) {
    const okMeta = { permitNumber, onRequest: true, as: own };
    await writeAuditLog({ userId: user.id, action: 'road_test.approved', entityType: 'RoadTestPermit', entityId: permit.id, metadata: okMeta });
    await roadTestRecordAudit({ jobCardId: input.jobCardId ?? null, vehicleServiceId: input.vehicleServiceId ?? null }, user.id, 'road_test.approved', okMeta);
    const driverPerson = input.driverId !== user.id ? await prisma.user.findUnique({ where: { id: input.driverId }, select: { id: true, fullName: true, email: true } }) : null;
    await sendLogged('RoadTestPermit', permit.id, [...(driverPerson ? [driverPerson] : []), ...(await gateStaff())], `Road test ${permitNumber} approved`, 'Road test approved', [`${permitNumber} — ${rec.number}`, `Driver: ${driver.fullName}`, `Approved on request by the ${own}.`, 'Security will record the time out and odometer at the gate.'], `/security/road-tests/${permit.id}`, user.id);
    return { id: permit.id, permitNumber, status: 'APPROVED' };
  }
  await sendLogged('RoadTestPermit', permit.id, await managerApprovers(user.id, rtBranch), `Road test ${permitNumber} needs your approval`, 'A road test needs your approval', [`${permitNumber} — ${rec.number}`, `Driver: ${driver.fullName}`, `Checking: ${input.purpose.trim()}`, `Expected: ${durationText(input.expectedDurationMinutes)}`], `/security/road-tests/${permit.id}`, user.id);
  return { id: permit.id, permitNumber, status: 'PENDING_MANAGER' };
}

async function roadTestRecordAudit(p: { jobCardId: string | null; vehicleServiceId: string | null }, userId: string, action: string, metadata: Record<string, unknown>) {
  const entityType = p.jobCardId ? 'JobCard' : 'VehicleService';
  const entityId = p.jobCardId ?? p.vehicleServiceId;
  if (entityId) await writeAuditLog({ userId, action, entityType, entityId, metadata });
}

export async function decideRoadTest(id: string, approve: boolean, reason: string): Promise<void> {
  // Decisions are never taken during an assisted session (the assistant approves nothing).
  await refuseDuringAssist('decideRoadTest');
  const user = await requireUser();
  await inMyOrganisation('roadTestPermit', id);
  const roles = await getSecurityRoles();
  const p = await prisma.roadTestPermit.findUnique({ where: { id }, select: { status: true, branchId: true, permitNumber: true, requestedById: true, jobCardId: true, vehicleServiceId: true, requestedBy: { select: { id: true, fullName: true, email: true } } } });
  if (!p) throw new SecurityError('Road test not found.');
  if (p.status !== 'PENDING_MANAGER') throw new SecurityError('This road test is not waiting for a decision.');
  const own = p.requestedById === user.id ? await approvesOwn(user.id, p.branchId) : null;
  if (p.requestedById === user.id && !own) throw new SecurityError('You cannot approve your own road test.');
  if (own && !approve) throw new SecurityError('To withdraw your own road test, cancel it.');
  if (!own && !roles.isMaster && !(await managerApprovers(p.requestedById, p.branchId)).some((m) => m.id === user.id)) throw new SecurityError('Only the Manager can decide a road test.');
  if (!approve && !reason.trim()) throw new SecurityError('Give a reason for declining.');
  const now = new Date();
  claimed(await prisma.roadTestPermit.updateMany({ where: { id, status: 'PENDING_MANAGER' }, data: approve ? { status: 'APPROVED', managerApprovedById: user.id, managerApprovedAt: now } : { status: 'DECLINED', declinedById: user.id, declinedAt: now, declineReason: reason.trim() } }));
  const action = approve ? 'road_test.approved' : 'road_test.declined';
  const meta = { permitNumber: p.permitNumber, reason: reason.trim() || undefined };
  await writeAuditLog({ userId: user.id, action, entityType: 'RoadTestPermit', entityId: id, metadata: meta });
  await roadTestRecordAudit(p, user.id, action, meta);
  await sendLogged('RoadTestPermit', id, approve ? [p.requestedBy, ...(await gateStaff())] : [p.requestedBy], `Road test ${p.permitNumber} ${approve ? 'approved' : 'declined'}`, approve ? 'Road test approved' : 'Road test declined', approve ? [p.permitNumber, 'Security will record the time out and odometer at the gate.'] : [p.permitNumber, `Reason: ${reason.trim()}`], `/security/road-tests/${id}`, user.id);
}

export async function cancelRoadTest(id: string, reason: string): Promise<void> {
  const user = await requireUser();
  await inMyOrganisation('roadTestPermit', id);
  const roles = await getSecurityRoles();
  const p = await prisma.roadTestPermit.findUnique({ where: { id }, select: { status: true, branchId: true, permitNumber: true, requestedById: true, jobCardId: true, vehicleServiceId: true } });
  if (!p) throw new SecurityError('Road test not found.');
  if (p.requestedById !== user.id && !roles.isManager && !roles.isMaster) throw new SecurityError('Only the requester or the Manager can cancel.');
  if (!['PENDING_MANAGER', 'APPROVED'].includes(p.status)) throw new SecurityError('A road test already out cannot be cancelled — record its return.');
  if (!reason.trim()) throw new SecurityError('Give a reason for cancelling.');
  claimed(await prisma.roadTestPermit.updateMany({ where: { id, status: p.status }, data: { status: 'CANCELLED', cancelReason: reason.trim() } }));
  const meta = { permitNumber: p.permitNumber, reason: reason.trim() };
  await writeAuditLog({ userId: user.id, action: 'road_test.cancelled', entityType: 'RoadTestPermit', entityId: id, metadata: meta });
  await followUpEmail('road_test.cancelled', id, user.id);
  await roadTestRecordAudit(p, user.id, 'road_test.cancelled', meta);
}

/** Out through the gate — approved permits only, with the odometer. */
export async function roadTestGateOut(id: string, startOdometer: number): Promise<void> {
  const r = await requireGate();
  await onMyDesk('roadTestPermit', id, 'roadTestGateOut');
  const p = await prisma.roadTestPermit.findUnique({ where: { id }, select: { status: true, permitNumber: true, jobCardId: true, vehicleServiceId: true, vehicle: { select: { mileage: true } } } });
  if (!p) throw new SecurityError('Road test not found.');
  if (p.status !== 'APPROVED') throw new SecurityError('Only an approved road test can go out — Security will not permit it without the Manager\'s approval.');
  if (!Number.isInteger(startOdometer) || startOdometer < 0) throw new SecurityError('Enter the odometer reading (km) as a whole number.');
  if (p.vehicle.mileage !== null && startOdometer < p.vehicle.mileage) throw new SecurityError(`That is below the vehicle's last recorded reading (${p.vehicle.mileage.toLocaleString('en-NG')} km) — check the odometer.`);
  if (p.vehicle.mileage !== null && startOdometer > p.vehicle.mileage + 2000) throw new SecurityError(`That is ${(startOdometer - p.vehicle.mileage).toLocaleString('en-NG')} km more than the vehicle's last recorded reading (${p.vehicle.mileage.toLocaleString('en-NG')} km) — check you read the odometer, not the trip meter.`);
  claimed(await prisma.roadTestPermit.updateMany({ where: { id, status: 'APPROVED' }, data: { status: 'OUT', gateOutAt: new Date(), gateOutById: r.userId, startOdometer } }));
  const meta = { permitNumber: p.permitNumber, odometer: startOdometer };
  await writeAuditLog({ userId: r.userId, action: 'road_test.gate_out', entityType: 'RoadTestPermit', entityId: id, metadata: meta });
  await roadTestRecordAudit(p, r.userId, 'road_test.gate_out', meta);
  const who = await prisma.roadTestPermit.findUnique({ where: { id }, select: { expectedDurationMinutes: true, requestedBy: { select: { id: true, fullName: true, email: true } }, driver: { select: { fullName: true } } } });
  if (who) await sendLogged('RoadTestPermit', id, [who.requestedBy], `Road test ${p.permitNumber} — the vehicle has gone out`, 'Your road test has started', [`${p.permitNumber} — out at the gate with ${who.driver.fullName}`, `Odometer out: ${startOdometer.toLocaleString('en-NG')} km`, `Expected back in about ${durationText(who.expectedDurationMinutes)}`], `/security/road-tests/${id}`, r.userId);
}

/** Back through the gate — end odometer (never below the start); the
 * vehicle's odometer is updated so every page stays in sync. */
export async function roadTestGateIn(id: string, endOdometer: number, notes: string): Promise<void> {
  const r = await requireGate();
  await onMyDesk('roadTestPermit', id, 'roadTestGateIn');
  const p = await prisma.roadTestPermit.findUnique({ where: { id }, select: { status: true, permitNumber: true, startOdometer: true, gateOutAt: true, vehicleId: true, jobCardId: true, vehicleServiceId: true, vehicle: { select: { mileage: true } } } });
  if (!p) throw new SecurityError('Road test not found.');
  if (p.status !== 'OUT') throw new SecurityError('Only a vehicle out on a road test can be recorded back in.');
  if (!Number.isInteger(endOdometer) || endOdometer < 0) throw new SecurityError('Enter the odometer reading (km) as a whole number.');
  if (p.startOdometer !== null && endOdometer < p.startOdometer) throw new SecurityError(`The reading can't be lower than when it went out (${p.startOdometer.toLocaleString('en-NG')} km).`);
  if (p.startOdometer !== null && endOdometer - p.startOdometer > 500) throw new SecurityError(`That is ${(endOdometer - p.startOdometer).toLocaleString('en-NG')} km for one road test (it went out at ${p.startOdometer.toLocaleString('en-NG')} km) — check the reading.`);
  const now = new Date();
  claimed(await prisma.roadTestPermit.updateMany({ where: { id, status: 'OUT' }, data: { status: 'RETURNED', gateInAt: now, gateInById: r.userId, endOdometer, returnNotes: notes.trim() || null } }));
  // Only ever raises the recorded mileage (atomic — a higher reading saved
  // at the same moment by another desk is never lowered).
  await prisma.customerVehicle.updateMany({ where: { id: p.vehicleId, OR: [{ mileage: null }, { mileage: { lt: endOdometer } }] }, data: { mileage: endOdometer } });
  const meta = { permitNumber: p.permitNumber, odometer: endOdometer, distance: p.startOdometer !== null ? endOdometer - p.startOdometer : undefined, away: p.gateOutAt ? durationText((now.getTime() - new Date(p.gateOutAt).getTime()) / 60000) : undefined, notes: notes.trim() || undefined };
  await writeAuditLog({ userId: r.userId, action: 'road_test.gate_in', entityType: 'RoadTestPermit', entityId: id, metadata: meta });
  await roadTestRecordAudit(p, r.userId, 'road_test.gate_in', meta);
  const who = await prisma.roadTestPermit.findUnique({ where: { id }, select: { requestedBy: { select: { id: true, fullName: true, email: true } } } });
  if (who) await sendLogged('RoadTestPermit', id, [who.requestedBy], `Road test ${p.permitNumber} — the vehicle is back`, 'Your road test vehicle is back', [`${p.permitNumber} — back at the gate`, `Odometer in: ${endOdometer.toLocaleString('en-NG')} km${typeof meta.distance === 'number' ? ` (${meta.distance.toLocaleString('en-NG')} km driven)` : ''}`, ...(meta.away ? [`Time out: ${meta.away}`] : []), ...(notes.trim() ? [`Notes: ${notes.trim()}`] : [])], `/security/road-tests/${id}`, r.userId);
}

export async function extendRoadTest(id: string, extraMinutes: number, reason: string): Promise<void> {
  const r = await requireGate();
  await onMyDesk('roadTestPermit', id, 'extendRoadTest');
  if (!Number.isInteger(extraMinutes) || extraMinutes < 5 || extraMinutes > 240) throw new SecurityError('Choose how much more time — between 5 minutes and 4 hours.');
  if (!reason.trim()) throw new SecurityError('Give the reason for the extra time.');
  const p = await prisma.roadTestPermit.findUnique({ where: { id }, select: { status: true, permitNumber: true, expectedDurationMinutes: true } });
  if (!p) throw new SecurityError('Road test not found.');
  if (p.status !== 'OUT') throw new SecurityError('Only a vehicle out on a road test can be given more time.');
  claimed(await prisma.roadTestPermit.updateMany({ where: { id, status: 'OUT', expectedDurationMinutes: p.expectedDurationMinutes }, data: { expectedDurationMinutes: p.expectedDurationMinutes + extraMinutes } }));
  await writeAuditLog({ userId: r.userId, action: 'road_test.extended', entityType: 'RoadTestPermit', entityId: id, metadata: { permitNumber: p.permitNumber, extra: durationText(extraMinutes), reason: reason.trim() } });
  await followUpEmail('road_test.extended', id, r.userId);
}

const RT_ROW = {
  id: true, permitNumber: true, status: true, purpose: true, route: true, expectedDurationMinutes: true, gateOutAt: true, gateInAt: true, startOdometer: true, endOdometer: true, createdAt: true, requestedById: true, branchId: true,
  jobCard: { select: { id: true, jobNumber: true } }, vehicleService: { select: { id: true, serviceNumber: true } },
  vehicle: { select: { workshopNumber: true, isPrivate: true, id: true, make: true, model: true, plateNumber: true } }, driver: { select: { fullName: true } }, requestedBy: { select: { fullName: true } },
} as const;

export async function listRoadTests(scope: 'to_decide' | 'approved' | 'out' | 'all', q?: string) {
  const user = await requireUser();
  const reach = await firstReach(['security.view', 'workshop.job_card.view']);
  const roles = await getSecurityRoles();
  const t = q?.trim();
  const status = scope === 'to_decide' ? 'PENDING_MANAGER' : scope === 'approved' ? 'APPROVED' : scope === 'out' ? 'OUT' : undefined;
  const rows = await prisma.roadTestPermit.findMany({
    where: { ...reach,
      ...(status ? { status } : {}),
      ...(t ? { OR: [{ permitNumber: { contains: t, mode: 'insensitive' } }, { purpose: { contains: t, mode: 'insensitive' } }, { vehicle: { plateNumber: { contains: t, mode: 'insensitive' }, ...(await privateSearchFence()).vehicle } }, { jobCard: { jobNumber: { contains: t, mode: 'insensitive' } } }, { vehicleService: { serviceNumber: { contains: t, mode: 'insensitive' } } }, { driver: { fullName: { contains: t, mode: 'insensitive' } } }] } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: 300,
    select: RT_ROW,
  });
  if (scope !== 'to_decide') return rows;
  // Only the permits this person decides (a manager's own permit goes to the executives).
  const mine = await finalDecidable(rows, user.id, roles.isMaster);
  return rows.filter((r) => mine.has(r.id));
}

export async function listRoadTestsFor(opts: { jobCardId?: string; vehicleServiceId?: string }) {
  await requireUser();
  const reach = await firstReach(['workshop.job_card.view', 'security.view']);
  return prisma.roadTestPermit.findMany({ where: { ...reach, ...(opts.jobCardId ? { jobCardId: opts.jobCardId } : { vehicleServiceId: opts.vehicleServiceId }) }, orderBy: { createdAt: 'desc' }, select: RT_ROW });
}

export async function getRoadTest(id: string) {
  await requireUser();
  return visibleOrNull(await prisma.roadTestPermit.findUnique({
    where: { id },
    include: {
      branch: true,
      jobCard: { select: { id: true, jobNumber: true, customer: { select: { title: true, isPrivate: true, privateNumber: true, customerType: true, id: true, fullName: true } } } },
      vehicleService: { select: { id: true, serviceNumber: true, customer: { select: { title: true, isPrivate: true, privateNumber: true, customerType: true, id: true, fullName: true } } } },
      vehicle: { select: { workshopNumber: true, isPrivate: true, id: true, make: true, model: true, plateNumber: true, chassisNumber: true, mileage: true } },
      requestedBy: { select: { id: true, fullName: true } }, driver: { select: { fullName: true, phone: true } }, people: { select: { id: true, name: true, employeeId: true, userId: true } },
      managerApprovedBy: { select: { fullName: true } }, declinedBy: { select: { fullName: true } }, gateOutBy: { select: { fullName: true } }, gateInBy: { select: { fullName: true } },
    },
  }), `RoadTest:${id}`, { keys: ['security.view', 'workshop.job_card.view'] });
}

export async function canDecideRoadTest(id: string): Promise<boolean> {
  if (await currentAssist()) return false;
  const user = await requireUser();
  const roles = await getSecurityRoles();
  const p = await prisma.roadTestPermit.findUnique({ where: { id }, select: { status: true, requestedById: true, branchId: true } });
  if (!p || p.status !== 'PENDING_MANAGER') return false;
  if (p.requestedById === user.id) return Boolean(await approvesOwn(user.id, p.branchId));
  return roles.isMaster || (await managerApprovers(p.requestedById, p.branchId)).some((m) => m.id === user.id);
}

/** An exit's whole story: its own trail, plus — from its Job Card /
 * Vehicle Service — the release email(s) to Security and the gate-exit
 * entries (older exits were only recorded there). */
export async function getVehicleExitHistory(exitId: string) {
  await requireUser();
  const x = await visibleOrNull(await prisma.vehicleGateExit.findUnique({ where: { id: exitId }, select: { jobCardId: true, vehicleServiceId: true, branchId: true } }), `VehicleGateExit:${exitId}`);
  if (!x) return { entries: [], emails: [] };
  const recType = x.jobCardId ? 'JobCard' : 'VehicleService';
  const recId = (x.jobCardId ?? x.vehicleServiceId)!;
  const [entries, emails] = await Promise.all([
    prisma.auditLog.findMany({
      where: { OR: [{ entityType: 'VehicleGateExit', entityId: exitId }, { entityType: recType, entityId: recId, action: { in: ['vehicle.gate_exit', 'security.email_sent', 'security.email_failed'] } }] },
      orderBy: { createdAt: 'desc' },
      select: { id: true, action: true, createdAt: true, metadata: true, userId: true, entityType: true },
    }),
    prisma.securityEmailLog.findMany({ where: { OR: [{ entityType: 'VehicleGateExit', entityId: exitId }, { entityType: recType, entityId: recId }] }, orderBy: { createdAt: 'desc' } }),
  ]);
  // The same gate exit is written on the exit AND the record — show it once.
  const seen = new Set<string>();
  const unique = entries.filter((e: (typeof entries)[number]) => {
    if (e.action !== 'vehicle.gate_exit') return true;
    const key = `${(e.metadata as { exitNumber?: string } | null)?.exitNumber ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const ids = [...new Set(unique.map((e: { userId: string | null }) => e.userId).filter((v: string | null): v is string => Boolean(v)))];
  const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true } }) : [];
  const name = new Map(users.map((u: { id: string; fullName: string }) => [u.id, u.fullName]));
  return { entries: unique.map((e: (typeof unique)[number]) => ({ ...e, userName: e.userId ? actorLabel(name.get(e.userId) ?? null, e.metadata) : null })), emails };
}

// ── Security incidents ────────────────────────────────────────────────

export type IncidentInput = { type: string; severity: string; occurredAt: Date; location: string; description: string; peopleInvolved?: string; vehiclePlate?: string; actionTaken?: string; relatedNumber?: string };
const SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;

/** Find the record an incident concerns from any gate number. */
async function resolveRelated(raw?: string): Promise<{ relatedType: string; relatedId: string; relatedNumber: string } | null> {
  const n = raw?.trim().toUpperCase();
  if (!n) return null;
  const hit =
    (await prisma.visit.findFirst({ where: { OR: [{ visitNumber: n }, { passNumber: n }] }, select: { id: true } }).then((r: { id: string } | null) => r && { relatedType: 'Visit', relatedId: r.id })) ??
    (await prisma.exitPass.findUnique({ where: { passNumber: n }, select: { id: true } }).then((r: { id: string } | null) => r && { relatedType: 'ExitPass', relatedId: r.id })) ??
    (await prisma.roadTestPermit.findUnique({ where: { permitNumber: n }, select: { id: true } }).then((r: { id: string } | null) => r && { relatedType: 'RoadTestPermit', relatedId: r.id })) ??
    (await prisma.vehicleGateExit.findUnique({ where: { exitNumber: n }, select: { id: true } }).then((r: { id: string } | null) => r && { relatedType: 'VehicleGateExit', relatedId: r.id })) ??
    (await prisma.gateDelivery.findUnique({ where: { deliveryNumber: n }, select: { id: true } }).then((r: { id: string } | null) => r && { relatedType: 'GateDelivery', relatedId: r.id })) ??
    (await prisma.contractorPass.findUnique({ where: { passNumber: n }, select: { id: true } }).then((r: { id: string } | null) => r && { relatedType: 'ContractorPass', relatedId: r.id }));
  if (!hit) throw new SecurityError(`No visit, pass, road test, vehicle exit, delivery or contractor pass numbered ${n} — check the number.`);
  return { ...hit, relatedNumber: n };
}

export async function reportIncident(input: IncidentInput): Promise<{ id: string; incidentNumber: string }> {
  const r = await requireFrontDesk();
  if (!(INCIDENT_TYPES as readonly string[]).includes(input.type)) throw new SecurityError('Choose what kind of incident it was.');
  if (!(SEVERITIES as readonly string[]).includes(input.severity)) throw new SecurityError('Choose how serious it is.');
  const when = new Date(input.occurredAt);
  if (Number.isNaN(when.getTime())) throw new SecurityError('Enter when it happened.');
  if (when.getTime() > Date.now() + 5 * 60000) throw new SecurityError('An incident cannot be in the future.');
  if (!input.location.trim()) throw new SecurityError('Enter where it happened.');
  if (input.description.trim().length < 10) throw new SecurityError('Describe what happened (at least a sentence).');
  const related = await resolveRelated(input.relatedNumber);
  const incidentNumber = await nextNumber('INC');
  const t2 = (v?: string) => v?.trim() || null;
  const inc = await prisma.securityIncident.create({
    data: {
      incidentNumber, branchId: await getWorkshopBranchId(), type: input.type, severity: input.severity as (typeof SEVERITIES)[number], occurredAt: when, location: input.location.trim(), description: input.description.trim(),
      peopleInvolved: t2(input.peopleInvolved), vehiclePlate: t2(input.vehiclePlate)?.toUpperCase() ?? null, actionTaken: t2(input.actionTaken), reportedById: r.userId, ...(related ?? {}),
    },
  });
  await writeAuditLog({ userId: r.userId, action: 'incident.reported', entityType: 'SecurityIncident', entityId: inc.id, metadata: { incidentNumber, type: input.type, severity: input.severity, related: related?.relatedNumber } });
  if (related) await writeAuditLog({ userId: r.userId, action: 'incident.linked', entityType: related.relatedType, entityId: related.relatedId, metadata: { incidentNumber, type: input.type } });
  const serious = input.severity === 'HIGH' || input.severity === 'CRITICAL';
  const chiefs = await usersWithSlugs(['chief-security-officer']);
  const recipients = [...(chiefs.length ? chiefs : await masterAdmins()), ...(serious ? await managerApprovers(null) : [])];
  await sendLogged('SecurityIncident', inc.id, recipients, `${serious ? `${input.severity === 'CRITICAL' ? 'CRITICAL' : 'HIGH'} — ` : ''}Security incident ${incidentNumber}: ${input.type}`, 'A security incident has been reported', [`${incidentNumber} — ${input.type} (${input.severity.toLowerCase()})`, `Where: ${input.location.trim()}`, `When: ${when.toLocaleString('en-NG', { timeZone: 'Africa/Lagos' })}`, input.description.trim(), ...(input.actionTaken?.trim() ? [`Action taken: ${input.actionTaken.trim()}`] : [])], `/security/incidents/${inc.id}`, r.userId);
  return { id: inc.id, incidentNumber };
}

async function requireChief(): Promise<SecurityRoles> {
  const r = await getSecurityRoles();
  if (!r.isCso) await authorize('security.incident.manage', undefined, 'security.incidents', 'Only the Chief Security Officer can do this.');
  return r;
}

export async function assignIncident(id: string, assigneeId: string): Promise<void> {
  const r = await requireChief();
  await onMyDesk('securityIncident', id, 'assignIncident');
  const inc = await prisma.securityIncident.findUnique({ where: { id }, select: { status: true, incidentNumber: true, type: true } });
  if (!inc) throw new SecurityError('Incident not found.');
  if (inc.status === 'CLOSED') throw new SecurityError('This incident is closed — reopen it first.');
  const staff = await gateStaff();
  const who = staff.find((s) => s.id === assigneeId);
  if (!who) throw new SecurityError('Assign it to a Security Officer or the Chief Security Officer.');
  claimed(await prisma.securityIncident.updateMany({ where: { id, status: inc.status }, data: { assignedToId: assigneeId, status: 'UNDER_REVIEW' } }));
  await writeAuditLog({ userId: r.userId, action: 'incident.assigned', entityType: 'SecurityIncident', entityId: id, metadata: { incidentNumber: inc.incidentNumber, to: who.fullName } });
  await sendLogged('SecurityIncident', id, [who], `Incident ${inc.incidentNumber} assigned to you`, 'An incident has been assigned to you', [`${inc.incidentNumber} — ${inc.type}`, 'Please follow it up and record your notes on the incident.'], `/security/incidents/${id}`, r.userId);
}

export async function closeIncident(id: string, resolution: string): Promise<void> {
  const r = await requireChief();
  await onMyDesk('securityIncident', id, 'closeIncident');
  if (resolution.trim().length < 5) throw new SecurityError('Write how the incident was resolved.');
  const inc = await prisma.securityIncident.findUnique({ where: { id }, select: { status: true, incidentNumber: true } });
  if (!inc) throw new SecurityError('Incident not found.');
  if (inc.status === 'CLOSED') throw new SecurityError('This incident is already closed.');
  claimed(await prisma.securityIncident.updateMany({ where: { id, status: inc.status }, data: { status: 'CLOSED', resolution: resolution.trim(), closedAt: new Date(), closedById: r.userId } }));
  await writeAuditLog({ userId: r.userId, action: 'incident.closed', entityType: 'SecurityIncident', entityId: id, metadata: { incidentNumber: inc.incidentNumber, resolution: resolution.trim() } });
  await followUpEmail('incident.closed', id, r.userId);
}

export async function reopenIncident(id: string, reason: string): Promise<void> {
  const r = await requireChief();
  await onMyDesk('securityIncident', id, 'reopenIncident');
  if (!reason.trim()) throw new SecurityError('Give the reason for reopening.');
  const inc = await prisma.securityIncident.findUnique({ where: { id }, select: { status: true, incidentNumber: true } });
  if (!inc) throw new SecurityError('Incident not found.');
  if (inc.status !== 'CLOSED') throw new SecurityError('Only a closed incident can be reopened.');
  claimed(await prisma.securityIncident.updateMany({ where: { id, status: 'CLOSED' }, data: { status: 'UNDER_REVIEW', closedAt: null, closedById: null } }));
  await writeAuditLog({ userId: r.userId, action: 'incident.reopened', entityType: 'SecurityIncident', entityId: id, metadata: { incidentNumber: inc.incidentNumber, reason: reason.trim() } });
  await followUpEmail('incident.reopened', id, r.userId);
}

const INCIDENT_TABS = ['open', 'under_review', 'closed', 'all'] as const;
export async function listIncidents(q?: string, tab?: string, severity?: string) {
  await requireUser();
  const reach = await reachWhere('security.view');
  const t2 = q?.trim();
  const rows = await prisma.securityIncident.findMany({
    where: { ...reach,
      ...(severity && (SEVERITIES as readonly string[]).includes(severity) ? { severity: severity as (typeof SEVERITIES)[number] } : {}),
      ...(t2 ? { OR: [{ incidentNumber: { contains: t2, mode: 'insensitive' } }, { type: { contains: t2, mode: 'insensitive' } }, { location: { contains: t2, mode: 'insensitive' } }, { description: { contains: t2, mode: 'insensitive' } }, { peopleInvolved: { contains: t2, mode: 'insensitive' } }, { vehiclePlate: { contains: t2, mode: 'insensitive' } }, { relatedNumber: { contains: t2, mode: 'insensitive' } }] } : {}),
    },
    orderBy: { occurredAt: 'desc' },
    take: 500,
    select: { id: true, incidentNumber: true, type: true, severity: true, status: true, occurredAt: true, location: true, relatedNumber: true, reportedBy: { select: { fullName: true } }, assignedTo: { select: { fullName: true } } },
  });
  const is: Record<(typeof INCIDENT_TABS)[number], (r: (typeof rows)[number]) => boolean> = { open: (r) => r.status === 'OPEN', under_review: (r) => r.status === 'UNDER_REVIEW', closed: (r) => r.status === 'CLOSED', all: () => true };
  const current = ((INCIDENT_TABS as readonly string[]).includes(tab ?? '') ? tab : 'open') as (typeof INCIDENT_TABS)[number];
  return { tab: current, counts: Object.fromEntries(INCIDENT_TABS.map((k) => [k, rows.filter(is[k]).length])) as Record<(typeof INCIDENT_TABS)[number], number>, rows: rows.filter(is[current]) };
}

export async function getIncident(id: string) {
  await requireUser();
  return visibleOrNull(await prisma.securityIncident.findUnique({ where: { id }, include: { branch: true, reportedBy: { select: { fullName: true } }, assignedTo: { select: { id: true, fullName: true } }, closedBy: { select: { fullName: true } } } }), `Incident:${id}`);
}

export async function listGateStaffOptions() {
  await requireUser();
  return gateStaff();
}

// ── Deliveries ────────────────────────────────────────────────────────

async function storeStaff(): Promise<Person[]> {
  const branchId = await getWorkshopBranchId();
  const [m, o] = await Promise.all([listEligibleStoreManagersForBranch(branchId), listEligibleStoreOfficersForBranch(branchId)]);
  const all = [...m.staff, ...o.staff] as Person[];
  return all.filter((p, i) => all.findIndex((x) => x.id === p.id) === i);
}
/** Acting for the Store at the gate = receiving goods (store.grn.record in this branch). */
async function isStore(_userId: string, isMaster: boolean) {
  if (isMaster) return true;
  return decide(await getPrincipal(), 'store.grn.record', { branchId: await getWorkshopBranchId(), homeBranch: true }).allowed;
}

export type DeliveryInput = { supplierName: string; reference?: string; items: string; expectedAt?: Date; driverName?: string; driverPhone?: string; vehicleType?: string; vehiclePlate?: string; notes?: string };

/** The Store (or Security) announces a delivery before it arrives. */
export async function expectDelivery(input: DeliveryInput): Promise<{ id: string; deliveryNumber: string }> {
  const user = await requireUser();
  const roles = await getSecurityRoles();
  if (!roles.isFrontDesk && !(await isStore(user.id, roles.isMaster))) throw new SecurityError('Only the Store or Security can announce a delivery.');
  if (!input.supplierName.trim()) throw new SecurityError('Enter the supplier.');
  if (!input.items.trim()) throw new SecurityError('Say what is being delivered.');
  if (!input.expectedAt || Number.isNaN(new Date(input.expectedAt).getTime())) throw new SecurityError('Enter when it is expected.');
  const deliveryNumber = await nextNumber('DLV');
  const d = await prisma.gateDelivery.create({ data: { deliveryNumber, branchId: await getWorkshopBranchId(), status: 'EXPECTED', supplierName: input.supplierName.trim(), reference: input.reference?.trim() || null, items: input.items.trim(), expectedAt: input.expectedAt, notes: input.notes?.trim() || null, registeredById: user.id } });
  await writeAuditLog({ userId: user.id, action: 'delivery.expected', entityType: 'GateDelivery', entityId: d.id, metadata: { deliveryNumber, supplier: input.supplierName.trim(), reference: input.reference?.trim() || undefined } });
  await sendLogged('GateDelivery', d.id, await gateStaff(), `Delivery expected — ${input.supplierName.trim()}`, 'Expect a delivery', [`${deliveryNumber} — ${input.supplierName.trim()}`, `Items: ${input.items.trim()}`, ...(input.reference?.trim() ? [`Reference: ${input.reference.trim()}`] : []), `Expected: ${new Date(input.expectedAt).toLocaleString('en-NG', { timeZone: 'Africa/Lagos' })}`], `/security/deliveries/${d.id}`, user.id);
  return { id: d.id, deliveryNumber };
}

function cleanArrivalDelivery(i: DeliveryInput) {
  if (!i.driverName?.trim()) throw new SecurityError("Enter the driver's name.");
  if (!i.vehicleType || !VEHICLE_TYPES.includes(i.vehicleType as VehicleType)) throw new SecurityError('Choose how the delivery came.');
  const plate = i.vehiclePlate?.trim().toUpperCase() || null;
  if (i.vehicleType !== 'ON_FOOT' && !plate) throw new SecurityError('Enter the plate number of the delivery vehicle.');
  return { driverName: i.driverName.trim(), driverPhone: i.driverPhone?.trim() || null, vehicleType: i.vehicleType, vehiclePlate: i.vehicleType === 'ON_FOOT' ? null : plate };
}

/** A delivery arrives at the gate — announced (id) or not. The Store is told. */
export async function recordDeliveryArrival(input: DeliveryInput, deliveryId?: string): Promise<{ id: string; deliveryNumber: string }> {
  const r = await requireGate();
  if (deliveryId) await onMyDesk('gateDelivery', deliveryId, 'recordDeliveryArrival');
  const arrival = cleanArrivalDelivery(input);
  let id: string, deliveryNumber: string, supplier: string, items: string, reference: string | null;
  if (deliveryId) {
    const d = await prisma.gateDelivery.findUnique({ where: { id: deliveryId }, select: { status: true, deliveryNumber: true, supplierName: true, items: true, reference: true } });
    if (!d) throw new SecurityError('Delivery not found.');
    if (d.status !== 'EXPECTED') throw new SecurityError('Only an expected delivery can be recorded as arriving.');
    claimed(await prisma.gateDelivery.updateMany({ where: { id: deliveryId, status: 'EXPECTED' }, data: { ...arrival, status: 'AT_GATE', arrivedAt: new Date(), arrivedById: r.userId } }));
    id = deliveryId; deliveryNumber = d.deliveryNumber; supplier = d.supplierName; items = d.items; reference = d.reference;
  } else {
    if (!input.supplierName.trim()) throw new SecurityError('Enter the supplier.');
    if (!input.items.trim()) throw new SecurityError('Say what is being delivered.');
    deliveryNumber = await nextNumber('DLV');
    const d = await prisma.gateDelivery.create({ data: { deliveryNumber, branchId: await getWorkshopBranchId(), status: 'AT_GATE', supplierName: input.supplierName.trim(), reference: input.reference?.trim() || null, items: input.items.trim(), notes: input.notes?.trim() || null, ...arrival, arrivedAt: new Date(), arrivedById: r.userId, registeredById: r.userId } });
    id = d.id; supplier = d.supplierName; items = d.items; reference = d.reference;
  }
  await writeAuditLog({ userId: r.userId, action: 'delivery.arrived', entityType: 'GateDelivery', entityId: id, metadata: { deliveryNumber, supplier, vehicle: arrival.vehiclePlate ?? 'On foot', driver: arrival.driverName } });
  await sendLogged('GateDelivery', id, await storeStaff(), `Delivery at the gate — ${supplier}`, 'A delivery is at the gate for the Store', [`${deliveryNumber} — ${supplier}`, `Items: ${items}`, ...(reference ? [`Reference: ${reference}`] : []), `Driver: ${arrival.driverName}${arrival.vehiclePlate ? ` · ${arrival.vehiclePlate}` : ''}`, 'Please receive it and record the goods receipt.'], `/security/deliveries/${id}`, r.userId);
  return { id, deliveryNumber };
}

/** The Store confirms it has received the goods (optionally its GRN). */
export async function confirmDeliveryReceived(id: string, note: string, goodsReceiptId?: string): Promise<void> {
  const user = await requireUser();
  const roles = await getSecurityRoles();
  await onMyDesk('gateDelivery', id, 'confirmDeliveryReceived', true);
  if (!(await isStore(user.id, roles.isMaster))) throw new SecurityError('Only Store staff can confirm a delivery was received.');
  const d = await prisma.gateDelivery.findUnique({ where: { id }, select: { status: true, deliveryNumber: true } });
  if (!d) throw new SecurityError('Delivery not found.');
  if (d.status !== 'AT_GATE') throw new SecurityError('Only a delivery at the gate can be received.');
  let grn: { id: string; referenceNumber: string } | null = null;
  if (goodsReceiptId) {
    grn = await prisma.goodsReceipt.findUnique({ where: { id: goodsReceiptId }, select: { id: true, referenceNumber: true } });
    if (!grn) throw new SecurityError('That goods receipt was not found.');
  }
  claimed(await prisma.gateDelivery.updateMany({ where: { id, status: 'AT_GATE' }, data: { status: 'RECEIVED', receivedAt: new Date(), receivedById: user.id, receiptNote: note.trim() || null, goodsReceiptId: grn?.id ?? null } }));
  await writeAuditLog({ userId: user.id, action: 'delivery.received', entityType: 'GateDelivery', entityId: id, metadata: { deliveryNumber: d.deliveryNumber, grn: grn?.referenceNumber, note: note.trim() || undefined } });
  await followUpEmail('delivery.received', id, user.id);
}

/** The delivery vehicle leaves. Turned away without receipt → a reason. */
export async function recordDeliveryLeft(id: string, reason: string): Promise<void> {
  const r = await requireGate();
  await onMyDesk('gateDelivery', id, 'recordDeliveryLeft');
  const d = await prisma.gateDelivery.findUnique({ where: { id }, select: { status: true, deliveryNumber: true } });
  if (!d) throw new SecurityError('Delivery not found.');
  if (d.status !== 'AT_GATE' && d.status !== 'RECEIVED') throw new SecurityError('Only a delivery on site can leave.');
  if (d.status === 'AT_GATE' && !reason.trim()) throw new SecurityError('The Store has not received it — give the reason it is leaving (e.g. turned away, wrong items).');
  claimed(await prisma.gateDelivery.updateMany({ where: { id, status: d.status }, data: { status: 'LEFT', leftAt: new Date(), leftById: r.userId, ...(reason.trim() ? { notes: reason.trim() } : {}) } }));
  await writeAuditLog({ userId: r.userId, action: 'delivery.left', entityType: 'GateDelivery', entityId: id, metadata: { deliveryNumber: d.deliveryNumber, received: d.status === 'RECEIVED', reason: reason.trim() || undefined } });
}

export async function cancelDelivery(id: string, reason: string): Promise<void> {
  const user = await requireUser();
  const roles = await getSecurityRoles();
  await onMyDesk('gateDelivery', id, 'cancelDelivery', true);
  if (!roles.isFrontDesk && !(await isStore(user.id, roles.isMaster))) throw new SecurityError('Only the Store or Security can cancel a delivery.');
  if (!reason.trim()) throw new SecurityError('Give a reason for cancelling.');
  const d = await prisma.gateDelivery.findUnique({ where: { id }, select: { status: true, deliveryNumber: true, supplierName: true } });
  if (!d) throw new SecurityError('Delivery not found.');
  if (d.status !== 'EXPECTED') throw new SecurityError('Only an expected delivery can be cancelled.');
  claimed(await prisma.gateDelivery.updateMany({ where: { id, status: 'EXPECTED' }, data: { status: 'CANCELLED', cancelReason: reason.trim() } }));
  await writeAuditLog({ userId: user.id, action: 'delivery.cancelled', entityType: 'GateDelivery', entityId: id, metadata: { deliveryNumber: d.deliveryNumber, reason: reason.trim() } });
  await sendLogged('GateDelivery', id, await gateStaff(), `Delivery cancelled — ${d.supplierName}`, 'An expected delivery was cancelled', [`${d.deliveryNumber} — ${d.supplierName}`, `Reason: ${reason.trim()}`], `/security/deliveries/${id}`, user.id);
}

const DELIVERY_TABS = ['expected', 'at_gate', 'received', 'left', 'cancelled', 'all'] as const;
export async function listDeliveries(q?: string, tab?: string) {
  await requireUser();
  const reach = await firstReach(['security.view', 'store.grn.record']);
  const t2 = q?.trim();
  const rows = await prisma.gateDelivery.findMany({
    where: { ...reach, ...(t2 ? { OR: [{ deliveryNumber: { contains: t2, mode: 'insensitive' } }, { supplierName: { contains: t2, mode: 'insensitive' } }, { reference: { contains: t2, mode: 'insensitive' } }, { items: { contains: t2, mode: 'insensitive' } }, { vehiclePlate: { contains: t2, mode: 'insensitive' } }, { driverName: { contains: t2, mode: 'insensitive' } }] } : {}) },
    orderBy: { createdAt: 'desc' },
    take: 500,
    select: { id: true, deliveryNumber: true, status: true, supplierName: true, reference: true, items: true, expectedAt: true, arrivedAt: true, receivedAt: true, leftAt: true, vehiclePlate: true, driverName: true, goodsReceipt: { select: { id: true, referenceNumber: true } } },
  });
  const is: Record<(typeof DELIVERY_TABS)[number], (r: (typeof rows)[number]) => boolean> = { expected: (r) => r.status === 'EXPECTED', at_gate: (r) => r.status === 'AT_GATE', received: (r) => r.status === 'RECEIVED', left: (r) => r.status === 'LEFT', cancelled: (r) => r.status === 'CANCELLED', all: () => true };
  const current = ((DELIVERY_TABS as readonly string[]).includes(tab ?? '') ? tab : 'at_gate') as (typeof DELIVERY_TABS)[number];
  return { tab: current, counts: Object.fromEntries(DELIVERY_TABS.map((k) => [k, rows.filter(is[k]).length])) as Record<(typeof DELIVERY_TABS)[number], number>, rows: rows.filter(is[current]) };
}

export async function getDelivery(id: string) {
  await requireUser();
  return visibleOrNull(await prisma.gateDelivery.findUnique({ where: { id }, include: { registeredBy: { select: { fullName: true } }, arrivedBy: { select: { fullName: true } }, receivedBy: { select: { fullName: true } }, leftBy: { select: { fullName: true } }, goodsReceipt: { select: { id: true, referenceNumber: true, supplierName: true, receivedAt: true } } } }), `Delivery:${id}`, { keys: ['security.view', 'store.grn.record'] });
}

/** Can this person act for the Store? (for the delivery page) */
export async function canActForStore(): Promise<boolean> {
  const user = await requireUser();
  const roles = await getSecurityRoles();
  return isStore(user.id, roles.isMaster);
}

/** Recent goods receipts to link a received delivery to. */
export async function listRecentGoodsReceipts() {
  await requireUser();
  return prisma.goodsReceipt.findMany({ where: { receivedAt: { gte: new Date(Date.now() - 30 * 86400000) }, ...(await branchOwnedByMyOrganisation()) }, orderBy: { receivedAt: 'desc' }, take: 50, select: { id: true, referenceNumber: true, supplierName: true, receivedAt: true } });
}

// ── Contractors ───────────────────────────────────────────────────────

export type ContractorInput = { company: string; work: string; workArea: string; leadName: string; memberNames: string[]; phone?: string; validFrom: string; validUntil: string; hostUserId?: string };
const dayStartOf = (ymd: string) => new Date(`${ymd}T00:00:00+01:00`);

export async function requestContractorPass(input: ContractorInput): Promise<{ id: string; passNumber: string; status: 'APPROVED' | 'PENDING_MANAGER' }> {
  const user = await requireUser();
  const roles = await getSecurityRoles();
  const hostUserId = roles.isFrontDesk && input.hostUserId ? input.hostUserId : user.id;
  if (!roles.isFrontDesk && !(await allows('security.pass.approve'))) return refuse('security.pass.approve', 'requestContractorPass', 'Contractor passes are requested by a head of department, the manager, Security or Reception.');
  if (!input.company.trim()) throw new SecurityError('Enter the contractor company.');
  if (!input.work.trim()) throw new SecurityError('Describe the work to be done.');
  if (!input.workArea.trim()) throw new SecurityError('Say where on site they will work.');
  if (!input.leadName.trim()) throw new SecurityError("Enter the team lead's name.");
  const members = input.memberNames.map((n) => n.trim());
  if (members.some((n) => !n)) throw new SecurityError('Enter a name for every member of the team.');
  if (members.length > 49) throw new SecurityError('A team can have at most 50 people.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.validFrom) || !/^\d{4}-\d{2}-\d{2}$/.test(input.validUntil)) throw new SecurityError('Choose the first and last day of the work.');
  const today = lagosDay(new Date());
  if (input.validFrom < today) throw new SecurityError('The first day cannot be in the past.');
  if (input.validUntil < input.validFrom) throw new SecurityError('The last day cannot be before the first day.');
  if ((dayStartOf(input.validUntil).getTime() - dayStartOf(input.validFrom).getTime()) / 86400000 > 89) throw new SecurityError('A pass can cover at most 90 days — request a new one after that.');
  const host = await prisma.user.findUnique({ where: { id: hostUserId }, select: { fullName: true, isActive: true } });
  if (!host?.isActive) throw new SecurityError('The staff member responsible must be active.');
  const passNumber = await nextNumber('CTR');
  const ctrBranch = await getWorkshopBranchId();
  // The Manager (and the Executive, the platform team) approve their own request on the spot.
  const own = await approvesOwn(user.id, ctrBranch);
  const pass = await prisma.contractorPass.create({
    data: { ...(own ? { status: 'APPROVED' as const, managerApprovedById: user.id, managerApprovedAt: new Date() } : {}), passNumber, branchId: ctrBranch, company: input.company.trim(), work: input.work.trim(), workArea: input.workArea.trim(), leadName: input.leadName.trim(), memberNames: members, teamSize: members.length + 1, phone: input.phone?.trim() || null, validFrom: dayStartOf(input.validFrom), validUntil: dayStartOf(input.validUntil), hostUserId, requestedById: user.id },
  });
  const days = Math.round((dayStartOf(input.validUntil).getTime() - dayStartOf(input.validFrom).getTime()) / 86400000) + 1;
  await writeAuditLog({ userId: user.id, action: 'contractor.requested', entityType: 'ContractorPass', entityId: pass.id, metadata: { passNumber, company: input.company.trim(), people: members.length + 1, days, host: host.fullName } });
  if (own) {
    await writeAuditLog({ userId: user.id, action: 'contractor.approved', entityType: 'ContractorPass', entityId: pass.id, metadata: { passNumber, onRequest: true, as: own } });
    const hostPerson = hostUserId !== user.id ? await prisma.user.findUnique({ where: { id: hostUserId }, select: { id: true, fullName: true, email: true } }) : null;
    await sendLogged('ContractorPass', pass.id, [...(hostPerson ? [hostPerson] : []), ...(await gateStaff())], `Contractor pass ${passNumber} approved — ${input.company.trim()}`, 'Contractor pass approved', [`${passNumber} — ${input.company.trim()}`, `Valid ${input.validFrom} to ${input.validUntil}`, `Approved on request by the ${own}.`, 'Security signs the team in and out at the gate each day.'], `/security/contractors/${pass.id}`, user.id);
    return { id: pass.id, passNumber, status: 'APPROVED' };
  }
  await sendLogged('ContractorPass', pass.id, await managerApprovers(user.id, ctrBranch), `Contractor pass ${passNumber} needs your approval`, 'A contractor pass needs your approval', [`${passNumber} — ${input.company.trim()}`, `Work: ${input.work.trim()} (${input.workArea.trim()})`, `Team: ${members.length + 1} ${members.length + 1 === 1 ? 'person' : 'people'}, led by ${input.leadName.trim()}`, `Days: ${input.validFrom} to ${input.validUntil} (${days} ${days === 1 ? 'day' : 'days'})`, `Responsible: ${host.fullName}`], `/security/contractors/${pass.id}`, user.id);
  return { id: pass.id, passNumber, status: 'PENDING_MANAGER' };
}

async function contractorPeople(passId: string) {
  return prisma.contractorPass.findUnique({ where: { id: passId }, select: { passNumber: true, company: true, status: true, branchId: true, requestedById: true, hostUserId: true, validFrom: true, validUntil: true, teamSize: true, host: { select: { id: true, fullName: true, email: true } }, requestedBy: { select: { id: true, fullName: true, email: true } } } });
}

export async function decideContractorPass(id: string, approve: boolean, reason: string): Promise<void> {
  // Decisions are never taken during an assisted session (the assistant approves nothing).
  await refuseDuringAssist('decideContractorPass');
  const user = await requireUser();
  await inMyOrganisation('contractorPass', id);
  const roles = await getSecurityRoles();
  const p = await contractorPeople(id);
  if (!p) throw new SecurityError('Contractor pass not found.');
  if (p.status !== 'PENDING_MANAGER') throw new SecurityError('This pass is not waiting for a decision.');
  const own = p.requestedById === user.id ? await approvesOwn(user.id, p.branchId) : null;
  if (p.requestedById === user.id && !own) throw new SecurityError('You cannot approve your own request.');
  if (own && !approve) throw new SecurityError('To withdraw your own request, cancel it.');
  if (!own && !roles.isMaster && !(await managerApprovers(p.requestedById, p.branchId)).some((m) => m.id === user.id)) throw new SecurityError('Only the Manager can decide a contractor pass.');
  if (!approve && !reason.trim()) throw new SecurityError('Give a reason for declining.');
  claimed(await prisma.contractorPass.updateMany({ where: { id, status: 'PENDING_MANAGER' }, data: approve ? { status: 'APPROVED', managerApprovedById: user.id, managerApprovedAt: new Date() } : { status: 'DECLINED', declineReason: reason.trim() } }));
  await writeAuditLog({ userId: user.id, action: approve ? 'contractor.approved' : 'contractor.declined', entityType: 'ContractorPass', entityId: id, metadata: { passNumber: p.passNumber, reason: reason.trim() || undefined } });
  const people = [p.host, p.requestedBy, ...(approve ? await gateStaff() : [])];
  await sendLogged('ContractorPass', id, people, `Contractor pass ${p.passNumber} ${approve ? 'approved' : 'declined'} — ${p.company}`, approve ? 'Contractor pass approved' : 'Contractor pass declined', approve ? [`${p.passNumber} — ${p.company}`, `Valid ${lagosDay(p.validFrom)} to ${lagosDay(p.validUntil)}`, 'Security signs the team in and out at the gate each day.'] : [`${p.passNumber} — ${p.company}`, `Reason: ${reason.trim()}`], `/security/contractors/${id}`, user.id);
}

async function openAttendance(passId: string) {
  return prisma.contractorAttendance.findFirst({ where: { passId, signedOutAt: null }, select: { id: true, signedInAt: true, workersPresent: true } });
}

export async function cancelContractorPass(id: string, reason: string): Promise<void> {
  const user = await requireUser();
  await inMyOrganisation('contractorPass', id);
  const roles = await getSecurityRoles();
  const p = await contractorPeople(id);
  if (!p) throw new SecurityError('Contractor pass not found.');
  if (p.requestedById !== user.id && p.hostUserId !== user.id && !roles.isFrontDesk && !roles.isMaster) throw new SecurityError('Only whoever requested it, the staff member responsible or Security can cancel it.');
  // Acting as the desk (not as requester or host): the desk's own branch only.
  if (p.requestedById !== user.id && p.hostUserId !== user.id) await onMyDesk('contractorPass', id, 'cancelContractorPass');
  if (!['PENDING_MANAGER', 'APPROVED'].includes(p.status)) throw new SecurityError('This pass is already closed.');
  if (await openAttendance(id)) throw new SecurityError('The team is on site — sign them out first.');
  if (!reason.trim()) throw new SecurityError('Give a reason for cancelling.');
  claimed(await prisma.contractorPass.updateMany({ where: { id, status: p.status }, data: { status: 'CANCELLED', cancelReason: reason.trim() } }));
  await writeAuditLog({ userId: user.id, action: 'contractor.cancelled', entityType: 'ContractorPass', entityId: id, metadata: { passNumber: p.passNumber, reason: reason.trim() } });
  if (p.status === 'APPROVED') await sendLogged('ContractorPass', id, [p.host, ...(await gateStaff())], `Contractor pass ${p.passNumber} cancelled — ${p.company}`, 'A contractor pass was cancelled', [`${p.passNumber} — ${p.company}`, `Reason: ${reason.trim()}`, 'Do not admit this team on this pass.'], `/security/contractors/${id}`, user.id);
}

/** CSO or Manager withdraws an approved pass (e.g. misconduct). */
export async function revokeContractorPass(id: string, reason: string): Promise<void> {
  const user = await requireUser();
  await inMyOrganisation('contractorPass', id);
  const roles = await getSecurityRoles();
  if (!roles.isCso && !roles.isManager && !roles.isMaster) throw new SecurityError('Only the Chief Security Officer or the Manager can revoke a pass.');
  const p = await contractorPeople(id);
  if (!p) throw new SecurityError('Contractor pass not found.');
  if (p.status !== 'APPROVED') throw new SecurityError('Only an approved pass can be revoked.');
  if (await openAttendance(id)) throw new SecurityError('The team is on site — sign them out first.');
  if (!reason.trim()) throw new SecurityError('Give the reason for revoking it.');
  claimed(await prisma.contractorPass.updateMany({ where: { id, status: 'APPROVED' }, data: { status: 'REVOKED', revokedById: user.id, revokedAt: new Date(), revokeReason: reason.trim() } }));
  await writeAuditLog({ userId: user.id, action: 'contractor.revoked', entityType: 'ContractorPass', entityId: id, metadata: { passNumber: p.passNumber, reason: reason.trim() } });
  await sendLogged('ContractorPass', id, [p.host, p.requestedBy, ...(await gateStaff())], `Contractor pass ${p.passNumber} REVOKED — ${p.company}`, 'A contractor pass has been revoked', [`${p.passNumber} — ${p.company}`, `Reason: ${reason.trim()}`, 'Do not admit this team on this pass.'], `/security/contractors/${id}`, user.id);
}

/** The team arrives for the day — approved pass, within its dates. */
export async function contractorSignIn(id: string, workersPresent: number): Promise<void> {
  const r = await requireGate();
  await onMyDesk('contractorPass', id, 'contractorSignIn');
  const p = await contractorPeople(id);
  if (!p) throw new SecurityError('Contractor pass not found.');
  if (p.status !== 'APPROVED') throw new SecurityError('This pass is not approved — the team cannot be let in on it.');
  const today = lagosDay(new Date());
  if (today < lagosDay(p.validFrom)) throw new SecurityError(`This pass starts on ${lagosDay(p.validFrom)} — not today.`);
  if (today > lagosDay(p.validUntil)) throw new SecurityError(`This pass ended on ${lagosDay(p.validUntil)} — a new pass is needed.`);
  if (await openAttendance(id)) throw new SecurityError('The team is already signed in — sign them out first.');
  if (!Number.isInteger(workersPresent) || workersPresent < 1 || workersPresent > p.teamSize) throw new SecurityError(`Choose how many came today — between 1 and ${p.teamSize}.`);
  const a = await prisma.contractorAttendance.create({ data: { passId: id, workersPresent, signedInAt: new Date(), signedInById: r.userId } });
  await writeAuditLog({ userId: r.userId, action: 'contractor.signed_in', entityType: 'ContractorPass', entityId: id, metadata: { passNumber: p.passNumber, people: workersPresent, of: p.teamSize, attendanceId: a.id } });
  await followUpEmail('contractor.signed_in', id, r.userId);
}

export async function contractorSignOut(id: string, note: string): Promise<void> {
  const r = await requireGate();
  await onMyDesk('contractorPass', id, 'contractorSignOut');
  const p = await contractorPeople(id);
  if (!p) throw new SecurityError('Contractor pass not found.');
  const open = await openAttendance(id);
  if (!open) throw new SecurityError('The team is not signed in.');
  const now = new Date();
  claimed(await prisma.contractorAttendance.updateMany({ where: { id: open.id, signedOutAt: null }, data: { signedOutAt: now, signedOutById: r.userId, note: note.trim() || null } }));
  await writeAuditLog({ userId: r.userId, action: 'contractor.signed_out', entityType: 'ContractorPass', entityId: id, metadata: { passNumber: p.passNumber, people: open.workersPresent, onSite: durationText((now.getTime() - new Date(open.signedInAt).getTime()) / 60000), note: note.trim() || undefined } });
}

const CTR_ROW = {
  id: true, passNumber: true, status: true, company: true, work: true, workArea: true, leadName: true, teamSize: true, validFrom: true, validUntil: true, requestedById: true, branchId: true, createdAt: true,
  host: { select: { fullName: true } }, attendance: { where: { signedOutAt: null }, select: { id: true, signedInAt: true, workersPresent: true } },
} as const;
const CTR_TABS = ['on_site', 'active', 'to_decide', 'upcoming', 'ended', 'all'] as const;

export async function listContractorPasses(q?: string, tab?: string) {
  const user = await requireUser();
  const reach = await firstReach(['security.view', 'security.pass.approve']);
  const roles = await getSecurityRoles();
  // Heads who approve only for their department are not the branch's contractor
  // desk: they see the passes they asked for or are responsible for.
  const desk = roles.isMaster || roles.isManager || (await allows('security.view'));
  const own = desk ? {} : { AND: [{ OR: [{ requestedById: user.id }, { hostUserId: user.id }] }] };
  const t2 = q?.trim();
  const raw = await prisma.contractorPass.findMany({
    where: { ...reach, ...own, ...(t2 ? { OR: [{ passNumber: { contains: t2, mode: 'insensitive' } }, { company: { contains: t2, mode: 'insensitive' } }, { work: { contains: t2, mode: 'insensitive' } }, { workArea: { contains: t2, mode: 'insensitive' } }, { leadName: { contains: t2, mode: 'insensitive' } }, { memberNames: { has: t2 } }] } : {}) },
    orderBy: { createdAt: 'desc' },
    take: 500,
    select: CTR_ROW,
  });
  const now = new Date();
  const rows = raw.map((p: (typeof raw)[number]) => {
    const open = p.attendance[0] ?? null;
    return { ...p, onSite: open, state: contractorState(p, Boolean(open), now), afterHours: open ? contractorAfterHoursMinutes(open.signedInAt, now) : 0 };
  });
  // Decided by the pass's own approvers: its branch's Managers, or the executives for a manager's own pass.
  const decidable = await finalDecidable(rows, user.id, roles.isMaster);
  const canDecide = roles.isManager || roles.isMaster || decidable.size > 0;
  const is: Record<(typeof CTR_TABS)[number], (r: (typeof rows)[number]) => boolean> = {
    on_site: (r) => r.state === 'ON_SITE',
    active: (r) => r.state === 'ACTIVE' || r.state === 'ON_SITE',
    to_decide: (r) => decidable.has(r.id),
    upcoming: (r) => r.state === 'UPCOMING' || r.state === 'PENDING_MANAGER',
    ended: (r) => ['ENDED', 'DECLINED', 'REVOKED', 'CANCELLED'].includes(r.state),
    all: () => true,
  };
  const current = ((CTR_TABS as readonly string[]).includes(tab ?? '') ? tab : 'on_site') as (typeof CTR_TABS)[number];
  return { tab: current, canDecide, decidableIds: [...decidable], counts: Object.fromEntries(CTR_TABS.map((k) => [k, rows.filter(is[k]).length])) as Record<(typeof CTR_TABS)[number], number>, rows: rows.filter(is[current]) };
}

export async function getContractorPass(id: string) {
  await requireUser();
  const p = await prisma.contractorPass.findUnique({
    where: { id },
    include: {
      branch: true, host: { select: { id: true, fullName: true, phone: true } }, requestedBy: { select: { id: true, fullName: true } }, managerApprovedBy: { select: { fullName: true } }, revokedBy: { select: { fullName: true } },
      attendance: { orderBy: { signedInAt: 'desc' }, include: { signedInBy: { select: { fullName: true } }, signedOutBy: { select: { fullName: true } } } },
    },
  });
  if (!p || !(await visibleOrNull(p, `ContractorPass:${id}`, { keys: ['security.view', 'security.pass.approve'], people: [p.host?.id, p.requestedBy?.id] }))) return null;
  const open = p.attendance.find((a: { signedOutAt: Date | null }) => !a.signedOutAt) ?? null;
  return { ...p, onSite: open, state: contractorState(p, Boolean(open)), afterHours: open ? contractorAfterHoursMinutes(open.signedInAt) : 0 };
}

export async function canDecideContractorPass(id: string): Promise<boolean> {
  if (await currentAssist()) return false;
  const user = await requireUser();
  const roles = await getSecurityRoles();
  const p = await prisma.contractorPass.findUnique({ where: { id }, select: { status: true, requestedById: true, branchId: true } });
  if (!p || p.status !== 'PENDING_MANAGER') return false;
  if (p.requestedById === user.id) return Boolean(await approvesOwn(user.id, p.branchId));
  return roles.isMaster || (await managerApprovers(p.requestedById, p.branchId)).some((m) => m.id === user.id);
}


// Cached per request.
const getSecurityRolesCached = cache(getSecurityRolesUncached);
export async function getSecurityRoles(): Promise<SecurityRoles> {
  return getSecurityRolesCached();
}

// ── Follow-up emails: who must hear about each gate / security step ────
// One place for "who gets told what" after an action. Loads exactly the
// people and numbers it needs; never lets an email failure undo the action.
type FollowUp = 'visit.arrived' | 'visit.checked_in' | 'exit_pass.cancelled' | 'exit_pass.gate_out' | 'exit_pass.gate_in' | 'exit_pass.extended' | 'vehicle.gate_exit' | 'road_test.cancelled' | 'road_test.extended' | 'incident.closed' | 'incident.reopened' | 'delivery.received' | 'contractor.signed_in';
async function followUpEmail(kind: FollowUp, id: string, actorId: string | null): Promise<void> {
  const P = { select: { id: true, fullName: true, email: true } } as const;
  const uniq = (xs: (Person | null | undefined)[]) => xs.filter((x): x is Person => Boolean(x?.email)).filter((x, i, a) => a.findIndex((y) => y.id === x.id) === i);
  try {
    if (kind === 'visit.arrived' || kind === 'visit.checked_in') {
      const v = await prisma.visit.findUnique({ where: { id }, select: { visitNumber: true, visitorName: true, company: true, partySize: true, host: P } });
      if (!v?.host) return;
      const who = `${v.visitorName}${v.company ? ` (${v.company})` : ''}${v.partySize > 1 ? ` + ${v.partySize - 1} more` : ''}`;
      await sendLogged('Visit', id, uniq([v.host]), kind === 'visit.arrived' ? `Your visitor has arrived — ${v.visitorName}` : `Your visitor is at reception — ${v.visitorName}`, kind === 'visit.arrived' ? 'Your visitor is at the gate' : 'Your visitor is at reception', [`${v.visitNumber} — ${who}`, kind === 'visit.arrived' ? 'Security has let them in; reception will receive them.' : 'Please come and receive them.'], `/security/visitors/${id}`, actorId);
    } else if (kind.startsWith('exit_pass.')) {
      const p = await prisma.exitPass.findUnique({ where: { id }, select: { passNumber: true, branchId: true, requestedById: true, headApprovedAt: true, managerApprovedAt: true, expectedReturnAt: true, requestedBy: P } });
      if (!p) return;
      if (kind === 'exit_pass.cancelled') {
        const deciding = p.managerApprovedAt ? await gateStaff() : p.headApprovedAt ? await managerApprovers(p.requestedById, p.branchId) : await headApproversFor(p.requestedById, p.branchId);
        await sendLogged('ExitPass', id, uniq(deciding), `Exit pass ${p.passNumber} was cancelled`, 'An exit pass was cancelled', [p.passNumber, p.managerApprovedAt ? 'Do not let anyone out on this pass.' : 'No decision is needed any more.'], `/security/exit-passes/${id}`, actorId);
      } else {
        const back = p.expectedReturnAt ? new Date(p.expectedReturnAt).toLocaleString('en-NG', { timeZone: 'Africa/Lagos', hour: 'numeric', hourCycle: 'h12', minute: '2-digit', day: 'numeric', month: 'short' }) : null;
        const text = kind === 'exit_pass.gate_out' ? ['Security recorded you going out.', ...(back ? [`Expected back by ${back}.`] : [])] : kind === 'exit_pass.gate_in' ? ['Security recorded you back in. Welcome back.'] : [`More time was given${back ? ` — now expected back by ${back}` : ''}.`];
        await sendLogged('ExitPass', id, uniq([p.requestedBy]), `Exit pass ${p.passNumber} — ${kind === 'exit_pass.gate_out' ? 'out through the gate' : kind === 'exit_pass.gate_in' ? 'back through the gate' : 'more time given'}`, 'Your exit pass', [p.passNumber, ...text], `/security/exit-passes/${id}`, actorId);
      }
    } else if (kind === 'vehicle.gate_exit') {
      const x = await prisma.vehicleGateExit.findUnique({ where: { id }, select: { exitNumber: true, jobCard: { select: { jobNumber: true, createdBy: P, supervisor: P } }, vehicleService: { select: { serviceNumber: true, createdBy: P, supervisor: P } } } });
      const rec = x?.jobCard ?? x?.vehicleService;
      if (!x || !rec) return;
      const number = x.jobCard?.jobNumber ?? x.vehicleService?.serviceNumber ?? '';
      await sendLogged('VehicleGateExit', id, uniq([rec.createdBy, rec.supervisor]), `Vehicle has left the premises — ${number}`, 'The vehicle has left through the gate', [`${x.exitNumber} — ${number}`, 'Security confirmed the vehicle left with the customer.'], `/security/vehicles/exits/${id}`, actorId);
    } else if (kind.startsWith('road_test.')) {
      const p = await prisma.roadTestPermit.findUnique({ where: { id }, select: { permitNumber: true, branchId: true, requestedById: true, managerApprovedAt: true, expectedDurationMinutes: true, requestedBy: P } });
      if (!p) return;
      if (kind === 'road_test.cancelled') {
        const to = p.managerApprovedAt ? await gateStaff() : await managerApprovers(p.requestedById, p.branchId);
        await sendLogged('RoadTestPermit', id, uniq(to), `Road test ${p.permitNumber} was cancelled`, 'A road test was cancelled', [p.permitNumber, p.managerApprovedAt ? 'Do not let the vehicle out on this permit.' : 'No decision is needed any more.'], `/security/road-tests/${id}`, actorId);
      } else {
        await sendLogged('RoadTestPermit', id, uniq([p.requestedBy]), `Road test ${p.permitNumber} — more time given`, 'Your road test has more time', [p.permitNumber, `Now expected to take ${durationText(p.expectedDurationMinutes)} in total.`], `/security/road-tests/${id}`, actorId);
      }
    } else if (kind === 'incident.closed' || kind === 'incident.reopened') {
      const i = await prisma.securityIncident.findUnique({ where: { id }, select: { incidentNumber: true, type: true, resolution: true, reportedBy: P, assignedTo: P } });
      if (!i) return;
      await sendLogged('SecurityIncident', id, uniq([i.reportedBy, i.assignedTo]), `Incident ${i.incidentNumber} ${kind === 'incident.closed' ? 'closed' : 'reopened'}`, kind === 'incident.closed' ? 'An incident was closed' : 'An incident was reopened', [`${i.incidentNumber} — ${i.type}`, ...(kind === 'incident.closed' && i.resolution ? [`Resolution: ${i.resolution}`] : [])], `/security/incidents/${id}`, actorId);
    } else if (kind === 'delivery.received') {
      const d = await prisma.gateDelivery.findUnique({ where: { id }, select: { deliveryNumber: true, supplierName: true } });
      if (!d) return;
      await sendLogged('GateDelivery', id, uniq(await gateStaff()), `Delivery received by the Store — ${d.supplierName}`, 'The Store has received the delivery', [`${d.deliveryNumber} — ${d.supplierName}`, 'The delivery vehicle may now leave — record it at the gate.'], `/security/deliveries/${id}`, actorId);
    } else if (kind === 'contractor.signed_in') {
      const c = await prisma.contractorPass.findUnique({ where: { id }, select: { passNumber: true, company: true, host: P } });
      if (!c) return;
      await sendLogged('ContractorPass', id, uniq([c.host]), `Your contractors have arrived — ${c.company}`, 'Your contractor team is on site', [`${c.passNumber} — ${c.company}`, 'Security has signed them in for today.'], `/security/contractors/${id}`, actorId);
    }
  } catch (err) {
    logFailure('Follow-up email failed', kind, id, err);
  }
}

/** Is the person looking at this part of the platform team? (Platform team is invisible to organisations.) */
async function viewerIsPlatform(): Promise<boolean> {
  const user = await requireUser();
  return Boolean(await prisma.userRole.findFirst({ where: { userId: user.id, role: { isSuperAdmin: true } }, select: { id: true } }));
}
