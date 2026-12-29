'use server';
import { historyActionOf } from '@/lib/started-on-payment-core';
import { logFailure } from '@/lib/log';

import { cache } from 'react';
import { after } from 'next/server';

import { prisma } from '@ejo/database';
import { requireUser } from './workshop';
import { writeAuditLog } from '@/lib/workshop-core';
import { featureOn } from '@/lib/modules';
import { authorize, allows, currentAssist, getPrincipal, refuseDuringAssist, jobReach, jobsAssignedOnly } from '@/lib/authz/server';
import { moneyOnlyActionsWhere, withoutMoneyKeys } from '@/lib/authz/redact';
import { actorLabel } from '@/lib/assist/rules';
import { nameWithRole } from '@/lib/authz/catalogue';
import { scopeFor } from '@/lib/authz/catalogue';
import { getDashboardNotifications, type DashboardNotification } from './dashboard';
import { activityTitle, securityActionDetail } from '@/lib/security-labels';
import { activityHidden } from '@/lib/activity-visibility';
import { activityMayFor } from '@/lib/activity-may';
import {
  entityTypesForRoles, recordUrl, areaOf, HIDDEN_ACTIONS, describeApiEntry, BROADCAST_CATEGORIES, DURATIONS,
  broadcastEnd, durationLabel, broadcastState, reaches, isCustomerAudience, type BroadcastState,
} from '@/lib/notification-rules';
import { deliverDueBroadcastEmails } from '@/lib/broadcast-delivery';
import { resolveRecords } from '@/lib/record-resolver';
import { livePulse } from '@/lib/live-pulse';
import { lagosYear } from '@/lib/utils/format-date';
import { mailUnreadFor } from '@/lib/mail/counts';
import { roleShown } from '@/lib/edition';

class NotificationError extends Error {}

type Me = { id: string; fullName: string; organisationId: string | null; branchId: string | null; departmentId: string | null; roleSlugs: string[]; isMaster: boolean };

const me = cache(meUncached);
async function meUncached(): Promise<Me> {
  const user = await requireUser();
  const u = await prisma.user.findUnique({ where: { id: user.id }, select: { id: true, fullName: true, organisationId: true, branchId: true, departmentId: true, roles: { select: { role: { select: { slug: true, isSuperAdmin: true } } } } } });
  if (!u) throw new NotificationError('Not signed in.');
  const slugs = u.roles.map((r: { role: { slug: string } }) => r.role.slug);
  return { id: u.id, fullName: u.fullName, organisationId: u.organisationId, branchId: u.branchId, departmentId: u.departmentId, roleSlugs: slugs, isMaster: u.roles.some((r: { role: { isSuperAdmin: boolean } }) => r.role.isSuperAdmin) };
}

// ── Activity (from the audit trail) ───────────────────────────────────

export type ActivityItem = { key: string; id: string; title: string; detail: string | null; area: string; url: string; actor: string | null; at: Date; read: boolean };

const FEED_DAYS = 90;

/** Everything this person should see: their area (heads), everything
 * (administrators), plus any record they have acted on themselves. */
export async function getActivityFeed(opts: { unreadOnly?: boolean; take?: number; q?: string } = {}): Promise<ActivityItem[]> {
  const m = await me();
  const scope = m.isMaster ? 'ALL' : entityTypesForRoles(m.roleSlugs);
  const since = new Date(Date.now() - FEED_DAYS * 86400000);
  // Records I have acted on (my "chains").
  // Business events only — the low-level data journal ("db:…") is the
  // complete record for the audit dashboard, never shown as activity.
  // …and records I am PART OF even before acting: the technician assigned,
  // the supervisor, the person who opened the Job Card / service, and the
  // person who raised a parts request or outside purchase.
  const recent = new Date(Date.now() - 90 * 86400000);
  const [mine, jcs, svs, prss, eprs, assisted] = await Promise.all([
    prisma.auditLog.findMany({ where: { userId: m.id, createdAt: { gte: recent }, NOT: { entityType: { startsWith: 'db:' } } }, distinct: ['entityType', 'entityId'], select: { entityType: true, entityId: true }, take: 2000 }),
    prisma.jobCard.findMany({ where: { updatedAt: { gte: recent }, OR: [{ assignedTechnicianId: m.id }, { supervisorId: m.id }, { createdById: m.id }] }, select: { id: true }, take: 500 }),
    prisma.vehicleService.findMany({ where: { createdAt: { gte: new Date(Date.now() - 180 * 86400000) }, OR: [{ assignedTechnicianId: m.id }, { supervisorId: m.id }, { createdById: m.id }] }, select: { id: true }, take: 500 }),
    prisma.partRequestSlip.findMany({ where: { updatedAt: { gte: recent }, requestedById: m.id }, select: { id: true }, take: 500 }),
    prisma.externalProcurementRequest.findMany({ where: { updatedAt: { gte: recent }, requestedById: m.id }, select: { id: true }, take: 500 }),
    // Sessions a Branch Assistant held on my behalf ("… helped you with your work").
    prisma.assistSession.findMany({ where: { subjectId: m.id, startedAt: { gte: recent } }, select: { id: true }, take: 200 }),
  ]);
  // Support tickets I own, and the unowned ones of the support queues I work (new, late, urgent).
  const myQueues = (await prisma.supportQueueMember.findMany({ where: { userId: m.id }, select: { queueId: true } }).catch(() => [])).map((q: { queueId: string }) => q.queueId);
  const tickets = await prisma.supportTicket.findMany({
    where: { organisationId: m.organisationId ?? '__no_organisation__', updatedAt: { gte: recent }, OR: [{ assignedToId: m.id }, ...(myQueues.length ? [{ queueId: { in: myQueues }, assignedToId: null }] : [])] },
    select: { id: true }, take: 500,
  }).catch(() => []);
  // My own requests for help: their replies come to me, linked to my help page.
  const requested = await prisma.supportTicket.findMany({ where: { requesterUserId: m.id, updatedAt: { gte: recent } }, select: { id: true }, take: 200 }).catch(() => []);
  const myHelp = new Set(requested.map((t: { id: string }) => t.id));
  // Colleagues' own help requests are private: unless I manage support or work their team, their events are not news for me.
  const canManageSupport = m.isMaster || (await allows('support.manage').catch(() => false));
  const privateHelp = canManageSupport ? [] : (await prisma.supportTicket.findMany({
    where: { organisationId: m.organisationId ?? '__no_organisation__', updatedAt: { gte: recent }, requesterUserId: { not: null }, NOT: { requesterUserId: m.id }, ...(myQueues.length ? { OR: [{ queueId: null }, { queueId: { notIn: myQueues } }] } : {}) },
    select: { id: true }, take: 2000,
  }).catch(() => [])).map((t: { id: string }) => t.id);
  const byType = new Map<string, string[]>();
  for (const r of mine) if (r.entityId) byType.set(r.entityType, [...(byType.get(r.entityType) ?? []), r.entityId]);
  const add = (t: string, ids: { id: string }[]) => { if (ids.length) byType.set(t, [...new Set([...(byType.get(t) ?? []), ...ids.map((x) => x.id)])]); };
  add('JobCard', jcs); add('VehicleService', svs); add('PartRequestSlip', prss); add('ExternalProcurementRequest', eprs); add('AssistSession', assisted); add('SupportTicket', tickets); add('SupportTicket', requested);
  // Finance hears about every payment, refund, customer notification and
  // outside purchase — so they know when money is expected or moves.
  const financeWatch = m.roleSlugs.includes('finance-officer') ? [{ action: { contains: 'payment' } }, { action: { contains: 'refund' } }, { action: { contains: 'customer_notified' } }, { entityType: 'ExternalProcurementRequest' }] : [];
  const involved = [...byType.entries()].map(([entityType, ids]) => ({ entityType, entityId: { in: ids } }));
  // Someone who may not see money is never told it moved (a payment, a refund, the MD's release with less paid or over a
  // credit limit…), here, in the bell, the Latest ticker or the morning brief: the shared rule of lib/authz/redact.
  const seesMoney = m.isMaster || (await allows('workshop.job_card.money').catch(() => false));
  const where = {
    // Only this organisation's events (the platform team sees every organisation).
    ...(m.isMaster ? {} : { organisationId: m.organisationId ?? '__no_organisation__' }),
    createdAt: { gte: since },
    action: { notIn: HIDDEN_ACTIONS },
    // Not the low-level data journal, and not failed API attempts.
    NOT: [{ entityType: { startsWith: 'db:' } }, { action: { endsWith: '.failed' } }, ...(privateHelp.length ? [{ entityType: 'SupportTicket', entityId: { in: privateHelp } }] : []), ...(seesMoney ? [] : [moneyOnlyActionsWhere()])],
    OR: [{ userId: null }, { userId: { not: m.id } }],
    ...(scope === 'ALL' ? {} : { AND: [{ OR: [...(scope.length ? [{ entityType: { in: scope } }] : []), ...involved, ...financeWatch] }] }),
  };
  if (scope !== 'ALL' && scope.length === 0 && involved.length === 0 && financeWatch.length === 0) return [];
  const rows = await prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, take: Math.min(opts.take ?? 150, 1000), select: { id: true, action: true, entityType: true, entityId: true, metadata: true, createdAt: true, userId: true } });
  const keys = rows.map((r: { id: string }) => `audit:${r.id}`);
  const [reads, actors] = await Promise.all([
    prisma.notificationRead.findMany({ where: { userId: m.id, key: { in: keys } }, select: { key: true } }),
    prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r: { userId: string | null }) => r.userId).filter((v: string | null): v is string => Boolean(v)))] } }, select: { id: true, fullName: true, roles: { select: { role: { select: { isSuperAdmin: true, slug: true } } } } } }),
  ]);
  const read = new Set(reads.map((r: { key: string }) => r.key));
  // Exact pages (an estimate line → its Job Card, a payment → its service…).
  const resolved = await resolveRecords(rows.filter((r: { entityId: string | null; entityType: string }) => r.entityId && !r.entityType.startsWith('api:')).map((r: { entityType: string; entityId: string | null }) => ({ type: r.entityType, id: r.entityId! })));
  // The platform team is shown to organisations as "Platform support".
  // Each actor with the role they acted in: "Justice Enefola (Manager)" — two managers in one branch are never confused.
  const name = new Map(actors.map((a: { id: string; fullName: string; roles: { role: { isSuperAdmin: boolean; slug: string } }[] }) => {
    const sa = a.roles.some((r) => r.role.isSuperAdmin);
    return [a.id, !m.isMaster && sa ? 'Platform support' : nameWithRole(a.fullName, a.roles.map((r) => r.role.slug), { isSuperAdmin: sa })];
  }));
  // Reach: a branch-scoped person is never told about another branch's records
  // (the same rule as the pages the links open).
  const principal = await getPrincipal();
  const myBranch = !principal.isSuperAdmin && scopeFor(principal, 'workshop.job_card.view') !== 'ALL' ? principal.branchId : null;
  // Money stays with the people who hold it: a technician on a job hears about its work, not its
  // cost or selling prices, Purchase Requests, profit, payments or credit (activity-visibility.ts).
  const may = await activityMayFor(m.isMaster);
  const items = rows.flatMap((r: (typeof rows)[number]) => {
    if (activityHidden(r.action, may)) return [];
    if (myBranch && r.entityId) {
      const b = resolved.get(`${r.entityType}:${r.entityId}`)?.branchId;
      if (b && b !== myBranch) return [];
    }
    // API request records (users, roles, branches…) read as plain events.
    if (r.entityType.startsWith('api:')) {
      const d = describeApiEntry(r.action, r.entityType);
      if (!d) return [];
      return [{ key: `audit:${r.id}`, id: r.id, title: d.title, detail: null, area: 'SYSTEM', url: d.url, actor: r.userId ? name.get(r.userId) ?? null : 'System', at: r.createdAt, read: read.has(`audit:${r.id}`) }];
    }
    const meta = r.metadata && typeof r.metadata === 'object' ? ((seesMoney ? r.metadata : withoutMoneyKeys(r.metadata)) as Record<string, unknown>) : null;
    const number = meta && typeof meta === 'object' ? (['jobNumber', 'serviceNumber', 'visitNumber', 'passNumber', 'permitNumber', 'exitNumber', 'incidentNumber', 'deliveryNumber', 'appointmentNumber', 'warrantyNumber', 'claimNumber', 'slipNumber', 'referenceNumber', 'broadcastNumber'].map((k) => meta[k]).find((v) => typeof v === 'string') as string | undefined) : undefined;
    return [{
      key: `audit:${r.id}`,
      id: r.id,
      title: activityTitle(historyActionOf(r), number),
      detail: securityActionDetail(historyActionOf(r), meta),
      area: areaOf(r.entityType),
      url: r.entityId && r.entityType === 'SupportTicket' && myHelp.has(r.entityId) ? `/support/help/${r.entityId}` : r.entityId ? resolved.get(`${r.entityType}:${r.entityId}`)?.url ?? recordUrl(r.entityType, r.entityId) : '/audit-logs',
      actor: r.userId ? actorLabel(name.get(r.userId) ?? null, meta) : 'System',
      at: r.createdAt,
      read: read.has(`audit:${r.id}`),
    }];
  });
  // A person who works only their own jobs is no longer told about a job that stopped being theirs (a supervisor who was
  // replaced, a technician who turned it down): its link would now say "Page not found", so the notice is not listed.
  let listed: ActivityItem[] = items;
  if (await jobsAssignedOnly()) {
    const jobUrl = /^\/workshop\/job-cards\/([^/?#]+)/;
    const serviceUrl = /^\/workshop\/vehicle-service\/([^/?#]+)/;
    const jobIds = [...new Set(items.map((i: ActivityItem) => jobUrl.exec(i.url)?.[1]).filter((v: string | undefined): v is string => Boolean(v)))];
    const serviceIds = [...new Set(items.map((i: ActivityItem) => serviceUrl.exec(i.url)?.[1]).filter((v: string | undefined): v is string => Boolean(v)))];
    const reach = await jobReach();
    const [okJobs, okServices] = await Promise.all([
      jobIds.length ? prisma.jobCard.findMany({ where: { id: { in: jobIds }, ...reach }, select: { id: true } }) : [],
      serviceIds.length ? prisma.vehicleService.findMany({ where: { id: { in: serviceIds }, ...reach }, select: { id: true } }) : [],
    ]);
    const okJob = new Set(okJobs.map((j: { id: string }) => j.id));
    const okService = new Set(okServices.map((j: { id: string }) => j.id));
    listed = items.filter((i: ActivityItem) => {
      const j = jobUrl.exec(i.url)?.[1];
      if (j) return okJob.has(j);
      const v = serviceUrl.exec(i.url)?.[1];
      return v ? okService.has(v) : true;
    });
  }
  const term = opts.q?.trim().toLowerCase();
  const found = term ? listed.filter((i: ActivityItem) => [i.title, i.detail, i.actor, i.area].some((x) => (x ?? '').toLowerCase().includes(term))) : listed;
  return opts.unreadOnly ? found.filter((i: ActivityItem) => !i.read) : found;
}

// ── Broadcasts for me ─────────────────────────────────────────────────

export type MyBroadcast = { key: string; id: string; number: string; category: string; title: string; message: string; startsAt: Date; endsAt: Date | null; read: boolean };

export async function getMyBroadcasts(): Promise<MyBroadcast[]> {
  const m = await me();
  if (!m.organisationId) return [];
  const now = new Date();
  const live = await prisma.broadcast.findMany({
    where: { organisationId: m.organisationId, isActive: true, startsAt: { lte: now }, OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
    orderBy: { startsAt: 'desc' },
    select: { id: true, broadcastNumber: true, category: true, title: true, message: true, audience: true, audienceIds: true, startsAt: true, endsAt: true },
  });
  const mineOnly = live.filter((b: (typeof live)[number]) => reaches(b, m));
  const reads = await prisma.notificationRead.findMany({ where: { userId: m.id, key: { in: mineOnly.map((b: { id: string }) => `bc:${b.id}`) } }, select: { key: true } });
  const read = new Set(reads.map((r: { key: string }) => r.key));
  return mineOnly.map((b: (typeof mineOnly)[number]) => ({ key: `bc:${b.id}`, id: b.id, number: b.broadcastNumber, category: b.category, title: b.title, message: b.message, startsAt: b.startsAt, endsAt: b.endsAt, read: read.has(`bc:${b.id}`) }));
}

// ── The live summary (bell, marquee) ──────────────────────────────────

export type NotificationSummary = {
  actions: DashboardNotification[];
  unreadActivity: ActivityItem[];
  unreadBroadcasts: MyBroadcast[];
  total: number;
  /** Changes whenever something new arrives — the bell plays a sound. */
  signature: string;
  muted: boolean;
  /** Unread messages in the person's own connected work mailbox (never during an assisted session). */
  mailUnread?: number;
};

// Per-user summary cache (per server instance): if nothing has changed since
// this person's last summary (same change signal) and it is under a minute old,
// return it instantly instead of recomputing (~70–100 queries). Own read / unread /
// mute actions clear it; the minute limit covers time-based items (overdue…).
const SUMMARY_TTL_MS = 60_000;
const SUMMARY_MIN_AGE_MS = 20_000;
const summaryCache = new Map<string, { pulse: string; at: number; value: NotificationSummary }>();
function forgetSummary(userId: string) { summaryCache.delete(userId); }

/** The person's unread mail right now (the menu badge): cheap, never cached, 0 during an assisted session. */
export async function getMailUnreadNow(): Promise<number> {
  try {
    const m = await me();
    if (await currentAssist().catch(() => null)) return 0;
    return await mailUnreadFor(m.id);
  } catch {
    return 0;
  }
}

export async function getNotificationSummary(): Promise<NotificationSummary> {
  try {
    const m = await me();
    const pulse = await livePulse(m.organisationId).catch(() => '');
    const hit = summaryCache.get(m.id);
    // Unchanged organisation → the cached summary (up to a minute). Changed →
    // recomputed, but never more than once every 20 s per person: one busy
    // organisation can't make every open tab recompute on every click.
    if (hit && pulse && ((hit.pulse === pulse && Date.now() - hit.at < SUMMARY_TTL_MS) || Date.now() - hit.at < SUMMARY_MIN_AGE_MS)) {
      // The cache is per person; during an assisted session the colleague's mail count stays theirs.
      if (hit.value.mailUnread && (await currentAssist().catch(() => null))) return { ...hit.value, mailUnread: 0 };
      return hit.value;
    }
    const value = await computeSummary(m);
    if (pulse) {
      if (summaryCache.size > 2000) summaryCache.clear();
      summaryCache.set(m.id, { pulse, at: Date.now(), value });
    }
    return value;
  } catch (err) {
    logFailure('Notification summary failed', err);
    return { actions: [], unreadActivity: [], unreadBroadcasts: [], total: 0, signature: '', muted: false };
  }
}

async function computeSummary(m: Me): Promise<NotificationSummary> {
  {
    const [actions, activity, broadcasts, pref, mailUnread] = await Promise.all([
      getDashboardNotifications(),
      getActivityFeed({ unreadOnly: true, take: 100 }),
      getMyBroadcasts(),
      prisma.notificationPreference.findUnique({ where: { userId: m.id }, select: { muted: true } }),
      // A person's mail is theirs alone: an assistant never sees a colleague's count.
      currentAssist().then((a) => (a ? 0 : mailUnreadFor(m.id))).catch(() => 0),
    ]);
    const unreadBroadcasts = broadcasts.filter((b) => !b.read);
    const signature = [actions.map((a) => a.id).join(','), activity[0]?.key ?? '', unreadBroadcasts[0]?.key ?? ''].join('|');
    return { actions, unreadActivity: activity, unreadBroadcasts, total: actions.length + activity.length + unreadBroadcasts.length, signature, muted: pref?.muted ?? false, mailUnread };
  }
}

export async function markNotificationsRead(keys: string[]): Promise<void> {
  // An assistant looking at a colleague's notifications leaves them unread for the colleague.
  if (await currentAssist()) return;
  const m = await me();
  forgetSummary(m.id);
  const clean = [...new Set(keys.filter((k) => /^(audit|bc):[A-Za-z0-9_-]+$/.test(k)))].slice(0, 500);
  if (clean.length) await prisma.notificationRead.createMany({ data: clean.map((key) => ({ userId: m.id, key })), skipDuplicates: true });
}

/** Undo "read" — removes only THIS person's own read markers. */
export async function markNotificationsUnread(keys: string[]): Promise<void> {
  if (await currentAssist()) return;
  const m = await me();
  forgetSummary(m.id);
  const clean = [...new Set(keys.filter((k) => /^(audit|bc):[A-Za-z0-9_-]+$/.test(k)))].slice(0, 500);
  if (clean.length) await prisma.notificationRead.deleteMany({ where: { userId: m.id, key: { in: clean } } });
}

export async function markAllRead(kind: 'activity' | 'broadcasts' | 'all'): Promise<void> {
  const keys = [
    ...(kind !== 'broadcasts' ? (await getActivityFeed({ unreadOnly: true, take: 300 })).map((a) => a.key) : []),
    ...(kind !== 'activity' ? (await getMyBroadcasts()).filter((b) => !b.read).map((b) => b.key) : []),
  ];
  await markNotificationsRead(keys);
}

export async function setNotificationsMuted(muted: boolean): Promise<void> {
  await refuseDuringAssist('notifications.mute');
  const m = await me();
  forgetSummary(m.id);
  await prisma.notificationPreference.upsert({ where: { userId: m.id }, create: { userId: m.id, muted }, update: { muted } });
}

// ── Broadcast management ──────────────────────────────────────────────

/** Broadcasting is a catalogue permission (Broadcaster / Administrator by
 * default, plus any grant added on the Roles page). */
async function requireBroadcaster(): Promise<Me> {
  const m = await me();
  await authorize('notifications.broadcast.send', undefined, 'broadcast.manage', 'Only a Broadcaster or an administrator can manage broadcasts.');
  if (!m.organisationId) throw new NotificationError('No organisation.');
  return m;
}

/** A broadcast is only ever managed inside the organisation that sent it —
 * another organisation's broadcast behaves as "not found". */
async function ownBroadcast<T extends object>(m: Me, id: string, select: T) {
  const b = await prisma.broadcast.findFirst({ where: { id, organisationId: m.organisationId ?? '__none__' }, select: select as never });
  if (!b) throw new NotificationError('Broadcast not found.');
  return b as Record<string, unknown>;
}

/**
 * Messages to staff (all staff, a department, a role) are for the MD and the
 * Administrator only, e.g. payroll or a holiday. Customer broadcasts keep the
 * broadcast permission.
 */
export async function canMessageStaff(): Promise<boolean> {
  try {
    const p = await getPrincipal();
    return !p.isSuperAdmin && (p.roleSlugs.includes('owner') || p.roleSlugs.includes('front-desk-admin')) && (await allows('notifications.broadcast.send'));
  } catch {
    return false;
  }
}

export async function canBroadcast(): Promise<boolean> {
  try {
    const m = await me();
    return !!m.organisationId && (await allows('notifications.broadcast.send'));
  } catch {
    return false;
  }
}

async function nextBroadcastNumber(): Promise<string> {
  const start = `BC-${lagosYear()}-`;
  const last = await prisma.broadcast.findFirst({ where: { broadcastNumber: { startsWith: start } }, orderBy: { broadcastNumber: 'desc' }, select: { broadcastNumber: true } });
  return `${start}${String(last ? parseInt(last.broadcastNumber.slice(start.length), 10) + 1 : 1).padStart(6, '0')}`;
}

/** Staff emails go out before the page answers. Customer emails can be
 * many, so they go out right after the response (the scheduled delivery run
 * picks up anything left). */
async function deliverEmails(audience: string): Promise<void> {
  if (!isCustomerAudience(audience)) { await deliverDueBroadcastEmails(); return; }
  try {
    after(() => deliverDueBroadcastEmails().catch(() => 0));
  } catch {
    void deliverDueBroadcastEmails().catch(() => 0);
  }
}

export type BroadcastInput = { category: string; title: string; message: string; audience: string; audienceIds: string[]; startsAt: Date; duration: string; sendEmail: boolean };

export async function createBroadcast(input: BroadcastInput): Promise<{ id: string; broadcastNumber: string }> {
  const m = await requireBroadcaster();
  if (!BROADCAST_CATEGORIES.includes(input.category)) throw new NotificationError('Choose the kind of broadcast.');
  if (!input.title.trim()) throw new NotificationError('Give the broadcast a title.');
  if (!input.message.trim()) throw new NotificationError('Write the message.');
  if (!['ALL', 'BRANCH', 'DEPARTMENT', 'ROLE', 'CUSTOMERS_ALL', 'CUSTOMERS_SELECTED'].includes(input.audience)) throw new NotificationError('Choose who it is for.');
  if (input.audience === 'BRANCH' && !featureOn('multiBranch')) throw new NotificationError('Choose who it is for.');
  if (!isCustomerAudience(input.audience) && !(await canMessageStaff())) throw new NotificationError('Only the MD and the Administrator can message staff.');
  const ids = [...new Set(input.audienceIds.filter(Boolean))];
  const noIds = input.audience === 'ALL' || input.audience === 'CUSTOMERS_ALL';
  if (!noIds && ids.length === 0) throw new NotificationError(`Choose at least one ${input.audience === 'BRANCH' ? 'branch' : input.audience === 'DEPARTMENT' ? 'department' : input.audience === 'CUSTOMERS_SELECTED' ? 'customer' : 'role'}.`);
  if (input.audience === 'CUSTOMERS_SELECTED') {
    if (ids.length > 1000) throw new NotificationError('Choose at most 1,000 customers — or send it to all customers.');
    // Only this organisation's own customers — never anyone else's.
    const mine = await prisma.customer.count({ where: { id: { in: ids }, organisationId: m.organisationId! } });
    if (mine !== ids.length) throw new NotificationError('Some of the chosen customers are not available — refresh the page and choose again.');
  }
  if (!DURATIONS.some((d) => d.value === input.duration)) throw new NotificationError('Choose how long it runs.');
  const start = Number.isNaN(new Date(input.startsAt).getTime()) ? new Date() : new Date(input.startsAt);
  if (start.getTime() < Date.now() - 5 * 60000) throw new NotificationError('The start time has already passed — choose "now" or a later time.');
  const endsAt = broadcastEnd(start, input.duration);
  const broadcastNumber = await nextBroadcastNumber();
  const b = await prisma.broadcast.create({ data: { broadcastNumber, organisationId: m.organisationId!, category: input.category as never, title: input.title.trim(), message: input.message.trim(), audience: input.audience as never, audienceIds: noIds ? [] : ids, startsAt: start, endsAt, durationLabel: durationLabel(input.duration), sendEmail: input.sendEmail, createdById: m.id } });
  await writeAuditLog({ userId: m.id, action: 'broadcast.created', entityType: 'Broadcast', entityId: b.id, metadata: { broadcastNumber, category: input.category, title: input.title.trim(), audience: input.audience, duration: durationLabel(input.duration), email: input.sendEmail } });
  if (input.sendEmail) await deliverEmails(input.audience);
  return { id: b.id, broadcastNumber };
}

export async function stopBroadcast(id: string): Promise<void> {
  const m = await requireBroadcaster();
  const b = (await ownBroadcast(m, id, { broadcastNumber: true, isActive: true })) as { broadcastNumber: string; isActive: boolean };
  if (!b.isActive) throw new NotificationError('It is already off.');
  await prisma.broadcast.update({ where: { id }, data: { isActive: false, stoppedAt: new Date(), stoppedById: m.id } });
  await writeAuditLog({ userId: m.id, action: 'broadcast.stopped', entityType: 'Broadcast', entityId: id, metadata: { broadcastNumber: b.broadcastNumber } });
}

/** Run an ended / stopped broadcast again, from now, for a new duration. */
export async function reactivateBroadcast(id: string, duration: string, resendEmail: boolean): Promise<void> {
  const m = await requireBroadcaster();
  if (!DURATIONS.some((d) => d.value === duration)) throw new NotificationError('Choose how long it runs.');
  const b = (await ownBroadcast(m, id, { broadcastNumber: true, isActive: true, startsAt: true, endsAt: true, stoppedAt: true, audience: true })) as { broadcastNumber: string; isActive: boolean; startsAt: Date; endsAt: Date | null; stoppedAt: Date | null; audience: string };
  if (broadcastState(b) === 'LIVE' || broadcastState(b) === 'SCHEDULED') throw new NotificationError('It is still running.');
  const now = new Date();
  await prisma.broadcast.update({ where: { id }, data: { isActive: true, startsAt: now, endsAt: broadcastEnd(now, duration), durationLabel: durationLabel(duration), stoppedAt: null, stoppedById: null, ...(resendEmail ? { sendEmail: true, emailedAt: null } : {}) } });
  // Everyone sees it again as new (staff and, for customer broadcasts, customers).
  await prisma.notificationRead.deleteMany({ where: { key: `bc:${id}` } });
  await prisma.customerNotificationRead.deleteMany({ where: { key: `bc:${id}` } });
  await writeAuditLog({ userId: m.id, action: 'broadcast.reactivated', entityType: 'Broadcast', entityId: id, metadata: { broadcastNumber: b.broadcastNumber, duration: durationLabel(duration), email: resendEmail } });
  if (resendEmail) await deliverEmails(String((b as { audience?: string }).audience ?? ''));
}

export async function deleteBroadcast(id: string): Promise<void> {
  const m = await requireBroadcaster();
  const b = (await ownBroadcast(m, id, { broadcastNumber: true, title: true })) as { broadcastNumber: string; title: string };
  await writeAuditLog({ userId: m.id, action: 'broadcast.deleted', entityType: 'Broadcast', entityId: id, metadata: { broadcastNumber: b.broadcastNumber, title: b.title } });
  await prisma.notificationRead.deleteMany({ where: { key: `bc:${id}` } });
  await prisma.customerNotificationRead.deleteMany({ where: { key: `bc:${id}` } });
  await prisma.broadcast.delete({ where: { id } });
}

const BC_TABS = ['live', 'scheduled', 'ended', 'all'] as const;
export async function listBroadcasts(q?: string, tab?: string, category?: string) {
  // The full list (every audience, scheduled and stopped ones too) is for the
  // people who send broadcasts; everyone else sees theirs in the bell (E2E-02).
  const m = await requireBroadcaster();
  const t = q?.trim();
  const rows = await prisma.broadcast.findMany({
    where: { organisationId: m.organisationId ?? '', ...(category && BROADCAST_CATEGORIES.includes(category) ? { category: category as never } : {}), ...(t ? { OR: [{ broadcastNumber: { contains: t, mode: 'insensitive' } }, { title: { contains: t, mode: 'insensitive' } }, { message: { contains: t, mode: 'insensitive' } }] } : {}) },
    orderBy: { createdAt: 'desc' },
    take: 500,
    include: { createdBy: { select: { fullName: true } } },
  });
  const now = new Date();
  const withState = rows.map((b: (typeof rows)[number]) => ({ ...b, state: broadcastState(b, now) as BroadcastState }));
  const is: Record<(typeof BC_TABS)[number], (b: (typeof withState)[number]) => boolean> = { live: (b) => b.state === 'LIVE', scheduled: (b) => b.state === 'SCHEDULED', ended: (b) => b.state === 'ENDED' || b.state === 'STOPPED', all: () => true };
  const current = ((BC_TABS as readonly string[]).includes(tab ?? '') ? tab : 'live') as (typeof BC_TABS)[number];
  return { tab: current, counts: Object.fromEntries(BC_TABS.map((k) => [k, withState.filter(is[k]).length])) as Record<(typeof BC_TABS)[number], number>, rows: withState.filter(is[current]) };
}

export async function getBroadcast(id: string) {
  // Broadcasters only (E2E-02), and only their own organisation's broadcast.
  await requireBroadcaster();
  const m = await me();
  const b = await prisma.broadcast.findUnique({ where: { id }, include: { createdBy: { select: { fullName: true } }, stoppedBy: { select: { fullName: true } } } });
  if (!b || b.organisationId !== m.organisationId) return null;
  const readCount = isCustomerAudience(b.audience)
    ? await prisma.customerNotificationRead.count({ where: { key: `bc:${id}`, customer: { organisationId: b.organisationId } } })
    : await prisma.notificationRead.count({ where: { key: `bc:${id}` } });
  return { ...b, state: broadcastState(b), readCount };
}

/** Choices for the audience picker. */
export async function listAudienceOptions() {
  const m = await me();
  const [branches, departments, roles] = await Promise.all([
    prisma.branch.findMany({ where: m.isMaster ? {} : { businessUnit: { organisationId: m.organisationId ?? '__none__' } }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
    prisma.department.findMany({ where: m.isMaster ? {} : { branch: { businessUnit: { organisationId: m.organisationId ?? '__none__' } } }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
    prisma.role.findMany({ where: { organisationId: m.organisationId ?? '' }, orderBy: { name: 'asc' }, select: { slug: true, name: true } }),
  ]);
  // This edition's roles only: a role that only does Store, Warranty or plant work is not offered as an audience (lib/edition.ts).
  return { branches, departments, roles: roles.filter((r: { slug: string }, i: number, a: { slug: string }[]) => a.findIndex((x) => x.slug === r.slug) === i && roleShown(r.slug)) };
}

/** The cheap "has anything changed?" signal for this person's organisation:
 * the newest audit entry and broadcast change (two indexed single-row
 * reads). The browser polls GET /api/live/pulse (lib/live-pulse); this is
 * for callers already inside a server action. */
export async function getNotificationPulse(): Promise<string> {
  try {
    const m = await me();
    return await livePulse(m.organisationId);
  } catch {
    return '';
  }
}

// ── Broadcast analytics ───────────────────────────────────────────────

/** Everything the broadcast dashboard shows (last 12 months). */
export async function getBroadcastAnalytics() {
  // Reach, read rates and email failures are for the people who send broadcasts.
  await authorize('notifications.broadcast.send', undefined, 'broadcasts.analytics');
  const m = await me();
  const since = new Date(Date.now() - 365 * 86400000);
  const [rows, users, emails] = await Promise.all([
    prisma.broadcast.findMany({ where: { organisationId: m.organisationId ?? '', createdAt: { gte: since } }, orderBy: { createdAt: 'desc' }, select: { id: true, broadcastNumber: true, category: true, title: true, audience: true, audienceIds: true, startsAt: true, endsAt: true, isActive: true, stoppedAt: true, sendEmail: true, createdAt: true } }),
    prisma.user.findMany({ where: { organisationId: m.organisationId ?? '', isActive: true, hasLogin: true }, select: { branchId: true, departmentId: true, roles: { select: { role: { select: { slug: true } } } } } }),
    // Delivery records of THIS organisation's broadcasts only (by broadcast id —
    // scheduled deliveries may carry no organisation of their own).
    prisma.broadcast.findMany({ where: { organisationId: m.organisationId ?? '', createdAt: { gte: since } }, select: { id: true } })
      .then((own: { id: string }[]) => prisma.auditLog.findMany({ where: { action: 'broadcast.emailed', createdAt: { gte: since }, entityId: { in: own.map((b) => b.id) } }, select: { entityId: true, metadata: true } })),
  ]);
  const people = users.map((u: (typeof users)[number]) => ({ branchId: u.branchId, departmentId: u.departmentId, roleSlugs: u.roles.map((r: { role: { slug: string } }) => r.role.slug) }));
  const staffRows = rows.filter((r: (typeof rows)[number]) => !isCustomerAudience(r.audience));
  const customerRows = rows.filter((r: (typeof rows)[number]) => isCustomerAudience(r.audience));
  const [readRows, customerReadRows, activeCustomers] = await Promise.all([
    staffRows.length ? prisma.notificationRead.groupBy({ by: ['key'], where: { key: { in: staffRows.map((r: { id: string }) => `bc:${r.id}`) } }, _count: { key: true } }) : Promise.resolve([]),
    customerRows.length ? prisma.customerNotificationRead.groupBy({ by: ['key'], where: { key: { in: customerRows.map((r: { id: string }) => `bc:${r.id}`) }, customer: { organisationId: m.organisationId ?? '' } }, _count: { key: true } }) : Promise.resolve([]),
    // Customer broadcasts reach the organisation's active customers (all, or those chosen).
    customerRows.length ? prisma.customer.findMany({ where: { organisationId: m.organisationId ?? '', isActive: true }, select: { id: true } }) : Promise.resolve([]),
  ]);
  const reads = new Map([...readRows, ...customerReadRows].map((r: { key: string; _count: { key: number } }) => [r.key, r._count.key]));
  const activeCustomerIds = new Set(activeCustomers.map((c: { id: string }) => c.id));
  const customerReach = (b: { audience: string; audienceIds: string[] }) => (b.audience === 'CUSTOMERS_ALL' ? activeCustomerIds.size : b.audienceIds.filter((id) => activeCustomerIds.has(id)).length);
  const emailed = new Map<string, { sent: number; failed: number }>();
  for (const e of emails) {
    const meta = (e.metadata ?? {}) as { sent?: number; failed?: number };
    if (e.entityId) emailed.set(e.entityId, { sent: meta.sent ?? 0, failed: meta.failed ?? 0 });
  }
  const now = new Date();
  const list = rows.map((b: (typeof rows)[number]) => {
    const reach = isCustomerAudience(b.audience) ? customerReach(b) : people.filter((p: (typeof people)[number]) => reaches(b, p)).length;
    const read = Math.min(reach, Number(reads.get(`bc:${b.id}`) ?? 0));
    const state = broadcastState(b, now);
    const started = +new Date(b.startsAt) <= +now;
    return { ...b, state, reach, read, readRate: reach && started ? Math.round((read / reach) * 1000) / 10 : null, email: emailed.get(b.id) ?? null };
  });
  const started = list.filter((b: (typeof list)[number]) => +new Date(b.startsAt) <= +now);
  const sumBy = (xs: typeof list, f: (b: (typeof list)[number]) => number) => xs.reduce((s: number, b: (typeof list)[number]) => s + f(b), 0);
  const reach = sumBy(started, (b) => b.reach);
  const read = sumBy(started, (b) => b.read);
  const sent = sumBy(list, (b) => b.email?.sent ?? 0);
  const failed = sumBy(list, (b) => b.email?.failed ?? 0);
  const rate = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
  const byCategory = BROADCAST_CATEGORIES.map((c) => {
    const xs = started.filter((b: (typeof list)[number]) => b.category === c);
    const r = sumBy(xs, (b) => b.reach), rd = sumBy(xs, (b) => b.read);
    return { category: c, count: list.filter((b: (typeof list)[number]) => b.category === c).length, reach: r, read: rd, readRate: rate(rd, r) };
  });
  const byAudience = ['ALL', 'BRANCH', 'DEPARTMENT', 'ROLE', 'CUSTOMERS_ALL', 'CUSTOMERS_SELECTED'].map((a) => ({ audience: a, count: list.filter((b: (typeof list)[number]) => b.audience === a).length }));
  // Lagos calendar months (UTC+1) — a broadcast at 00:30 on the 1st is the new month's.
  const lagosMonth = (d: Date) => new Date(new Date(d).getTime() + 3600000).toISOString().slice(0, 7);
  const nowL = new Date(now.getTime() + 3600000);
  const months = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(Date.UTC(nowL.getUTCFullYear(), nowL.getUTCMonth() - (5 - i), 1));
    const key = d.toISOString().slice(0, 7);
    return { label: d.toLocaleDateString('en-NG', { month: 'short', year: '2-digit', timeZone: 'UTC' }), count: list.filter((b: (typeof list)[number]) => lagosMonth(b.createdAt) === key).length };
  });
  const rated = started.filter((b: (typeof list)[number]) => b.readRate !== null && b.reach > 0);
  const actions: { priority: 1 | 2 | 3; title: string; detail: string; href: string }[] = [];
  for (const b of list.filter((x: (typeof list)[number]) => x.state === 'LIVE' && ['URGENT', 'SECURITY_ALERT'].includes(x.category) && x.read < x.reach)) {
    actions.push({ priority: 1, title: `${b.title}: ${b.reach - b.read} ${b.reach - b.read === 1 ? 'person has' : 'people have'} not read this alert`, detail: `${b.broadcastNumber} — consider calling or messaging them directly.`, href: `/notifications/broadcasts/${b.id}` });
  }
  for (const b of list.filter((x: (typeof list)[number]) => (x.email?.failed ?? 0) > 0)) {
    actions.push({ priority: 2, title: `${b.email!.failed} ${b.email!.failed === 1 ? 'email' : 'emails'} failed for ${b.broadcastNumber}`, detail: isCustomerAudience(b.audience) ? 'Check those customers\' email addresses in Customers (Settings → Email delivery shows each failure).' : 'Check those staff email addresses in Users.', href: `/notifications/broadcasts/${b.id}` });
  }
  for (const b of list.filter((x: (typeof list)[number]) => x.state === 'LIVE' && x.readRate !== null && x.readRate < 30 && (+now - +new Date(x.startsAt)) > 86400000)) {
    actions.push({ priority: 3, title: `${b.title}: only ${b.readRate}% have read it`, detail: `Live for more than a day — consider emailing it, or making it Important.`, href: `/notifications/broadcasts/${b.id}` });
  }
  actions.sort((a, b) => a.priority - b.priority);
  return {
    totals: { total: list.length, live: list.filter((b: (typeof list)[number]) => b.state === 'LIVE').length, scheduled: list.filter((b: (typeof list)[number]) => b.state === 'SCHEDULED').length, ended: list.filter((b: (typeof list)[number]) => b.state === 'ENDED').length, stopped: list.filter((b: (typeof list)[number]) => b.state === 'STOPPED').length, reach, read, readRate: rate(read, reach), emailsSent: sent, emailsFailed: failed, deliveryRate: rate(sent, sent + failed) },
    byCategory, byAudience, months,
    best: [...rated].sort((a, b) => (b.readRate ?? 0) - (a.readRate ?? 0)).slice(0, 5),
    worst: [...rated].sort((a, b) => (a.readRate ?? 0) - (b.readRate ?? 0)).slice(0, 5),
    actions,
  };
}
