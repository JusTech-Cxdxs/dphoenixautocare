'use server';

import { looksLikePhone, plateKey } from '@ejo/utils/match-keys';
import { customerIdsByPhone, vehicleIdsByPlate } from '@/lib/match-keys-server';
import { prisma, Prisma } from '@ejo/database';
import { isFiltered, parseSourceFilter, type SOURCE_PARAMS } from '@/lib/source-filter';
import { importIdsFor } from '@/lib/source-filter-server';
import { requireUser } from './workshop';
import { allows, authorize, getPrincipal, orgWhere, reachWhere, myOrganisationId, NOT_AVAILABLE, refuseDuringAssist } from '@/lib/authz/server';
import { moneyOnlyActionsWhere, withoutMoneyKeys } from '@/lib/authz/redact';
import { owedOnInvoices } from '@/lib/credit';
import { awaitingCreditLimit, creditLimitOf, isOnCredit } from '@/lib/credit-core';
import { writeAuditLog } from '@/lib/workshop-core';
import { canFindPrivate, canRevealPrivate, nextPrivateNumber, withoutPrivateCustomers, privateNumberMatch, privateContactRefusal, type ContactRefused } from '@/lib/private-customers';
import { cleanTitle } from '@ejo/utils/customer-name';
import { vehicleRef } from '@ejo/utils/vehicle-ref';
import { billingOf, jobCardTotals, ESTIMATE_TOTALS_SELECT, JOB_CARD_BILLING_SELECT } from '@/lib/estimate-billing';
import { prepareCustomerAccessWhatsApp, sendCustomerAccessEmail, withdrawCustomerSetPasswordLinks, type CustomerWhatsAppResult } from '@/lib/customer-access';
import {
  cleanEmail, cleanName, cleanOptional, cleanOptionalEmail, cleanPhone, cleanPrimaryAddress, crmJobOwed, customerMoney, diffChanges, isOpenJob, lagosMonthStart,
  lagosYearStart, monthlySpend, normaliseTags, profileGaps, CRM_PAGE_SIZE, CRM_SORTS, type CrmJob, type CrmRow,
} from '@/lib/crm';

/**
 * Customers (CRM). Every read and write is fenced to the person's own
 * organisation (the platform team sees all), as in the Workshop customer
 * lists. Jobs, payments and spend are fenced to the person's reach (their
 * branch for branch staff, the whole organisation for headquarters).
 *
 *  • crm.view   — the hub and the 360 pages.
 *  • crm.manage — edit details, contacts, addresses, notes, tags, portal access.
 */

class CrmError extends Error {}

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

/** A customer of the person's own organisation — or "not available". */
async function fencedCustomer(id: string) {
  const c = id ? await prisma.customer.findFirst({ where: { id, ...(await orgWhere()) } }) : null;
  // A private customer behaves as "not found" for anyone who may not see them.
  if (!c || (c.isPrivate && !(await canRevealPrivate()))) throw new CrmError(NOT_AVAILABLE);
  return c;
}

/** The cars of this customer that an earlier, private owner sold (privacy stays with those cars). */
async function carsOfAPrivateSeller(tx: Prisma.TransactionClient, customerId: string): Promise<string[]> {
  const changes = await tx.vehicleOwnerChange.findMany({ where: { vehicle: { customerId }, fromCustomerId: { not: customerId } }, select: { vehicleId: true, fromCustomerId: true } });
  if (!changes.length) return [];
  const priv = new Set((await tx.customer.findMany({ where: { id: { in: [...new Set(changes.map((x) => x.fromCustomerId))] }, isPrivate: true }, select: { id: true } })).map((x) => x.id));
  return [...new Set(changes.filter((x) => priv.has(x.fromCustomerId)).map((x) => x.vehicleId))];
}

export async function canSeeCrm(): Promise<boolean> {
  try {
    await requireUser();
    return await allows('crm.view');
  } catch {
    return false;
  }
}

/** Single-branch reach, as a branch id (null = organisation-wide). */
async function singleBranch(): Promise<string | null> {
  const reach = await reachWhere('crm.view');
  return typeof reach.branchId === 'string' ? reach.branchId : null;
}

// ── The hub ────────────────────────────────────────────────────────────

/** Per-customer figures for one organisation in one statement (the list,
 * the filters and the KPIs). Jobs and money limited to `branchId` if given. */
function hubStatsSql(organisationId: string | null, branchId: string | null, yearStart: Date, history = true): Prisma.Sql {
  const org = organisationId ? Prisma.sql`c."organisationId" = ${organisationId}` : Prisma.sql`TRUE`;
  const jb = branchId ? Prisma.sql`AND j."branchId" = ${branchId}` : Prisma.empty;
  const vb = branchId ? Prisma.sql`AND v."branchId" = ${branchId}` : Prisma.empty;
  const mb = branchId ? Prisma.sql`AND COALESCE(j."branchId", v."branchId") = ${branchId}` : Prisma.empty;
  const hb = branchId ? Prisma.sql`AND h."branchId" = ${branchId}` : Prisma.empty;
  return Prisma.sql`
    WITH cust AS (SELECT c.id FROM customers c WHERE ${org}),
    jc AS (
      SELECT j."customerId" AS cid,
             COUNT(*) FILTER (WHERE j.status::text NOT IN ('CLOSED','CHECKED_OUT','CANCELLED'))::int AS open,
             MAX(j."createdAt") AS last
      FROM job_cards j WHERE j."customerId" IN (SELECT id FROM cust) AND NOT j."directInvoice" ${jb} GROUP BY 1
    ),
    vs AS (
      SELECT v."customerId" AS cid,
             COUNT(*) FILTER (WHERE v.status::text NOT IN ('SCHEDULED','CLOSED','COLLECTED','CANCELLED','ESCALATED'))::int AS open,
             MAX(v."checkedInAt") AS last
      FROM vehicle_services v WHERE v."customerId" IN (SELECT id FROM cust) ${vb} GROUP BY 1
    ),
    moves AS (
      SELECT p."jobCardId" AS jid, p."vehicleServiceId" AS vid, p.amount AS amount, p."recordedAt" AS at FROM payments p
      UNION ALL
      SELECT r."jobCardId", r."vehicleServiceId", -r.amount, r."recordedAt" FROM refunds r
    ),
    money AS (
      SELECT COALESCE(j."customerId", v."customerId") AS cid,
             SUM(m.amount) AS net,
             SUM(m.amount) FILTER (WHERE m.at >= ${yearStart}) AS year
      FROM moves m
      LEFT JOIN job_cards j ON j.id = m.jid
      LEFT JOIN vehicle_services v ON v.id = m.vid
      WHERE COALESCE(j."customerId", v."customerId") IN (SELECT id FROM cust) ${mb}
      GROUP BY 1
    ),
    -- Invoices from SAP before EJO 100 (v-A3): read-only history, counted as spend and as visits on their dates.
    hist AS (
      SELECT h."customerId" AS cid,
             SUM(h.amount) AS net,
             SUM(h.amount) FILTER (WHERE h."invoiceDate" >= (${yearStart}::timestamptz AT TIME ZONE 'Africa/Lagos')::date) AS year,
             MAX(h."invoiceDate")::timestamp AS last
      FROM historical_invoices h
      WHERE ${history} AND h."voidedAt" IS NULL AND h."customerId" IN (SELECT id FROM cust) ${hb}
      GROUP BY 1
    ),
    veh AS (SELECT "customerId" AS cid, COUNT(*)::int AS n FROM customer_vehicles WHERE "customerId" IN (SELECT id FROM cust) GROUP BY 1),
    sess AS (SELECT "customerId" AS cid, MAX("createdAt") AS last FROM customer_sessions WHERE "customerId" IN (SELECT id FROM cust) GROUP BY 1),
    acc AS (SELECT DISTINCT "customerId" AS cid FROM customer_accounts WHERE "providerId" = 'credential' AND "customerId" IN (SELECT id FROM cust))
    SELECT cust.id,
           (COALESCE(jc.open, 0) + COALESCE(vs.open, 0))::int AS "openJobs",
           GREATEST(jc.last, vs.last, hist.last) AS "lastVisit",
           (COALESCE(money.net, 0) + COALESCE(hist.net, 0))::float8 AS "netPaid",
           (COALESCE(money.year, 0) + COALESCE(hist.year, 0))::float8 AS "netYear",
           COALESCE(veh.n, 0)::int AS vehicles,
           sess.last AS "lastSession",
           (acc.cid IS NOT NULL) AS "hasAccount"
    FROM cust
    LEFT JOIN jc ON jc.cid = cust.id
    LEFT JOIN vs ON vs.cid = cust.id
    LEFT JOIN money ON money.cid = cust.id
    LEFT JOIN hist ON hist.cid = cust.id
    LEFT JOIN veh ON veh.cid = cust.id
    LEFT JOIN sess ON sess.cid = cust.id
    LEFT JOIN acc ON acc.cid = cust.id`;
}

export type CrmHubParams = { q?: string; type?: string; tag?: string; status?: string; open?: string; portal?: string; gaps?: string; sort?: string; page?: string; history?: string } & Partial<Record<(typeof SOURCE_PARAMS)[number], string>>;

/** The hub: KPIs, and the filtered list a page at a time (`opts.all`: every matching row, for an export). */
export async function getCrmHub(params: CrmHubParams = {}, opts: { all?: boolean } = {}) {
  await authorize('crm.view', undefined, 'getCrmHub');
  const p = await getPrincipal();
  const fence = await orgWhere();
  const branchId = await singleBranch();
  const now = new Date();
  const q = params.q?.trim().slice(0, 100) ?? '';

  // A phone or plate typed in another spacing still finds its customer (what it says, not how it was typed).
  const keyOrg = fence.organisationId ?? null;
  const allowPrivate = await canFindPrivate();
  const [phoneIds, plateIds] = q ? await Promise.all([
    looksLikePhone(q) ? customerIdsByPhone(q, keyOrg, allowPrivate, 200) : [],
    /^[A-Za-z0-9 -]+$/.test(q) && plateKey(q).length >= 3 ? vehicleIdsByPlate(q, keyOrg, allowPrivate, 200) : [],
  ]) : [[], []];
  const [matches, branch] = await Promise.all([
    // Search runs in the database: name, email, either phone, or a vehicle's plate / chassis.
    q
      ? prisma.customer.findMany({
          where: {
            ...fence,
            OR: [
              // A private customer's name, phone, email or plate never matches for anyone who may not find them (round 2).
              { AND: [await withoutPrivateCustomers(), { OR: [
                { fullName: { contains: q, mode: 'insensitive' } },
                { email: { contains: q, mode: 'insensitive' } },
                { phone: { contains: q, mode: 'insensitive' } },
                { altPhone: { contains: q, mode: 'insensitive' } },
                { vehicles: { some: { OR: [{ plateNumber: { contains: q, mode: 'insensitive' } }, { chassisNumber: { contains: q, mode: 'insensitive' } }] } } },
                ...(phoneIds.length ? [{ id: { in: phoneIds } }] : []),
                ...(plateIds.length ? [{ vehicles: { some: { id: { in: plateIds } } } }] : []),
              ] }] },
              // The MD finds a private customer by their number: "P-0001" (anyone else sees no private customer here).
              ...(allowPrivate ? privateNumberMatch(q) : []),
            ],
          },
          select: { id: true },
          take: 2000,
        })
      : Promise.resolve(null),
    branchId ? prisma.branch.findUnique({ where: { id: branchId }, select: { name: true } }) : Promise.resolve(null),
  ]);

  // Phase 4, round 2: the list is filtered, sorted and paged by the database (one page of rows, never every
  // customer), with the real total; the KPIs are worked out there too, over every customer (filters never change them).
  type Row = CrmRow & { title: string | null; isPrivate: boolean; privateNumber: number | null; email: string | null; altPhone: string | null; lastSignIn: Date | null; netYear: number; importJobId: string | null; externalId: string | null };
  const stats = hubStatsSql(fence.organisationId ?? null, branchId, lagosYearStart(now), params.history !== 'exclude');
  const base = Prisma.sql`FROM (${stats}) s JOIN customers c ON c.id = s.id`;
  const lastSignIn = Prisma.sql`GREATEST(c."lastLoginAt", s."lastSession")`;
  const conds: Prisma.Sql[] = [];
  // Private customers are left out of the Customers list unless the person may find them (the MD).
  if (!allowPrivate) conds.push(Prisma.sql`c."isPrivate" = false`);
  const kpiWhere = conds.length ? Prisma.sql`WHERE ${Prisma.join(conds, ' AND ')}` : Prisma.empty;
  if (matches) conds.push(matches.length ? Prisma.sql`c.id IN (${Prisma.join(matches.map((m: { id: string }) => m.id))})` : Prisma.sql`FALSE`);
  if (params.type === 'INDIVIDUAL' || params.type === 'ORGANIZATION') conds.push(Prisma.sql`c."customerType"::text = ${params.type}`);
  if (params.tag) conds.push(Prisma.sql`EXISTS (SELECT 1 FROM unnest(c.tags) t WHERE lower(t) = lower(${params.tag.slice(0, 60)}))`);
  if (params.status === 'active') conds.push(Prisma.sql`c."isActive"`);
  if (params.status === 'off') conds.push(Prisma.sql`NOT c."isActive"`);
  if (params.open === 'yes') conds.push(Prisma.sql`s."openJobs" > 0`);
  if (params.open === 'no') conds.push(Prisma.sql`s."openJobs" = 0`);
  if (params.portal === 'signed_in') conds.push(Prisma.sql`${lastSignIn} IS NOT NULL`);
  if (params.portal === 'never') conds.push(Prisma.sql`${lastSignIn} IS NULL AND c."isActive"`);
  if (params.portal === 'off') conds.push(Prisma.sql`NOT c."isActive"`);
  if (params.gaps === 'yes') conds.push(Prisma.sql`COALESCE(btrim(c.phone), '') = ''`);
  // Where each customer came from, and when (created in EJO or imported; entered EJO; customer since).
  const sf = parseSourceFilter(params);
  if (isFiltered(sf)) {
    const ids = await importIdsFor(fence.organisationId ?? (await myOrganisationId()), sf);
    const inIds = (list: string[] | null) => (list && list.length ? Prisma.sql`c."importJobId" IN (${Prisma.join(list)})` : Prisma.sql`FALSE`);
    if (sf.source === 'ejo') conds.push(Prisma.sql`c."importJobId" IS NULL`);
    if (sf.source === 'sap' || sf.source === 'legacy') conds.push(inIds(ids.bySource));
    if (sf.imp) conds.push(inIds(ids.byNumber));
    if (sf.enteredFrom) conds.push(Prisma.sql`c."createdAt" >= ${sf.enteredFrom}`);
    if (sf.enteredTo) conds.push(Prisma.sql`c."createdAt" < ${sf.enteredTo}`);
    if (sf.originalFrom) conds.push(Prisma.sql`c."customerSince" IS NOT NULL AND c."customerSince" >= ${sf.originalFrom}`);
    if (sf.originalTo) conds.push(Prisma.sql`c."customerSince" IS NOT NULL AND c."customerSince" < ${sf.originalTo}`);
  }
  const where = conds.length ? Prisma.sql`WHERE ${Prisma.join(conds, ' AND ')}` : Prisma.empty;
  const sortKey = (CRM_SORTS as readonly string[]).includes(params.sort ?? '') ? params.sort : 'recent';
  const order = sortKey === 'name' ? Prisma.sql`lower(c."fullName"), c.id`
    : sortKey === 'spend' ? Prisma.sql`s."netPaid" DESC, lower(c."fullName"), c.id`
    : sortKey === 'last_visit' ? Prisma.sql`s."lastVisit" DESC NULLS LAST, lower(c."fullName"), c.id`
    : Prisma.sql`COALESCE(c."customerSince", c."createdAt") DESC, c.id`;

  const d90 = new Date(+now - 90 * 86400000);
  const monthStart = lagosMonthStart(now);
  type KpiRow = { total: number; active90: number; newThisMonth: number; withPortal: number; signedIn: number; neverSignedIn: number; portalOff: number; profileGaps: number; spendThisYear: number; withOpenJobs: number };
  const [[matchingRow], [k], top, tagRows] = await Promise.all([
    prisma.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n ${base} ${where}`,
    prisma.$queryRaw<KpiRow[]>`SELECT COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE s."lastVisit" >= ${d90})::int AS "active90",
        COUNT(*) FILTER (WHERE COALESCE(c."customerSince", c."createdAt") >= ${monthStart})::int AS "newThisMonth",
        COUNT(*) FILTER (WHERE c."isActive" AND s."hasAccount")::int AS "withPortal",
        COUNT(*) FILTER (WHERE ${lastSignIn} IS NOT NULL)::int AS "signedIn",
        COUNT(*) FILTER (WHERE c."isActive" AND ${lastSignIn} IS NULL)::int AS "neverSignedIn",
        COUNT(*) FILTER (WHERE NOT c."isActive")::int AS "portalOff",
        COUNT(*) FILTER (WHERE COALESCE(btrim(c.phone), '') = '' OR COALESCE(btrim(c.address), '') = '')::int AS "profileGaps",
        COALESCE(SUM(s."netYear"), 0)::float8 AS "spendThisYear",
        COUNT(*) FILTER (WHERE s."openJobs" > 0)::int AS "withOpenJobs"
      ${base} ${kpiWhere}`,
    prisma.$queryRaw<{ id: string; title: string | null; fullName: string; isPrivate: boolean; privateNumber: number | null; netYear: number }[]>`SELECT c.id, c.title, c."fullName", c."isPrivate", c."privateNumber", s."netYear" ${base} WHERE ${allowPrivate ? Prisma.sql`TRUE` : Prisma.sql`c."isPrivate" = false`} AND s."netYear" > 0 ORDER BY s."netYear" DESC, c.id LIMIT 5`,
    prisma.$queryRaw<{ tag: string }[]>`SELECT DISTINCT unnest(c.tags) AS tag ${base} ${kpiWhere}`,
  ]);
  const matching = matchingRow?.n ?? 0;
  const pages = Math.max(1, Math.ceil(matching / CRM_PAGE_SIZE));
  const pageNo = Math.min(pages, Math.max(1, Math.floor(Number(params.page) || 1)));
  const limit = opts.all ? Prisma.empty : Prisma.sql`LIMIT ${CRM_PAGE_SIZE} OFFSET ${(pageNo - 1) * CRM_PAGE_SIZE}`;
  type RawRow = { id: string; title: string | null; isPrivate: boolean; privateNumber: number | null; fullName: string; email: string | null; phone: string | null; altPhone: string | null; address: string | null; customerType: string; tags: string[] | null; isActive: boolean; createdAt: Date; customerSince: Date | null; importJobId: string | null; externalId: string | null; lastSignIn: Date | null; hasAccount: boolean; vehicles: number; openJobs: number; netPaid: number; netYear: number; lastVisit: Date | null };
  const raw = await prisma.$queryRaw<RawRow[]>`SELECT c.id, c.title, c."isPrivate", c."privateNumber", c."fullName", c.email, c.phone, c."altPhone", c.address, c."customerType"::text AS "customerType", c.tags, c."isActive", c."createdAt", c."customerSince", c."importJobId", c."externalId",
      ${lastSignIn} AS "lastSignIn", s."hasAccount", s.vehicles, s."openJobs", s."netPaid", s."netYear", s."lastVisit"
    ${base} ${where} ORDER BY ${order} ${limit}`;
  const rows: Row[] = raw.map((c) => {
    const signedIn = c.lastSignIn ? new Date(c.lastSignIn) : null;
    return {
      id: c.id, title: c.title, isPrivate: c.isPrivate, privateNumber: c.privateNumber, fullName: c.fullName, email: c.email, customerType: c.customerType, tags: c.tags ?? [], isActive: c.isActive, createdAt: c.createdAt, customerSince: c.customerSince, importJobId: c.importJobId, externalId: c.externalId,
      address: c.address, phone: c.phone, altPhone: c.altPhone, hasPortalAccount: Boolean(c.hasAccount), lastLoginAt: signedIn, lastSignIn: signedIn,
      vehicles: num(c.vehicles), openJobs: num(c.openJobs), netPaid: num(c.netPaid), netYear: num(c.netYear), lastVisit: c.lastVisit ? new Date(c.lastVisit) : null,
    };
  });
  const kpis = {
    total: num(k?.total), active90: num(k?.active90), newThisMonth: num(k?.newThisMonth), withPortal: num(k?.withPortal), signedIn: num(k?.signedIn),
    neverSignedIn: num(k?.neverSignedIn), portalOff: num(k?.portalOff), profileGaps: num(k?.profileGaps),
    spendThisYear: Math.round(num(k?.spendThisYear) * 100) / 100, withOpenJobs: num(k?.withOpenJobs),
  };
  const topSpenders = top.map((r) => ({ id: r.id, title: r.title, fullName: r.fullName, isPrivate: r.isPrivate, privateNumber: r.privateNumber, netYear: num(r.netYear) }));
  const tags = [...new Set(tagRows.map((t) => t.tag).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const page = { page: pageNo, pages, total: matching };

  const [canManage, canRegister] = await Promise.all([allows('crm.manage'), allows('workshop.customer.manage')]);
  return {
    kpis, topSpenders, tags,
    rows, page: page.page, pages: page.pages, matching: page.total,
    scope: branchId ? { branchOnly: true as const, branchName: branch?.name ?? 'your branch' } : { branchOnly: false as const, branchName: null },
    canManage, canRegister: canRegister || canManage, isPlatformTeam: p.isSuperAdmin,
  };
}

/** Customer picker for broadcasts and the CRM (search as you type). */
export async function searchCrmCustomers(query: string): Promise<{ id: string; title: string | null; fullName: string; email: string | null; phone: string | null }[]> {
  if (!(await allows('notifications.broadcast.send'))) await authorize('crm.view', undefined, 'searchCrmCustomers');
  const q = query.trim().slice(0, 100);
  if (!q) return [];
  return prisma.customer.findMany({
    where: {
      ...(await orgWhere()),
      // Never a broadcast's audience, and found in the Customers picker only by someone who may find them.
      isPrivate: false,
      OR: [
        { fullName: { contains: q, mode: 'insensitive' } },
        { email: { contains: q, mode: 'insensitive' } },
        { phone: { contains: q, mode: 'insensitive' } },
        { vehicles: { some: { OR: [{ plateNumber: { contains: q, mode: 'insensitive' } }, { workshopNumber: { contains: q, mode: 'insensitive' } }] } } },
      ],
    },
    orderBy: { fullName: 'asc' },
    take: 20,
    select: { id: true, title: true, fullName: true, email: true, phone: true },
  });
}

/** Names for a set of customer ids (e.g. a broadcast's audience) — own organisation only. */
export async function getCustomerNames(customerIds: string[]): Promise<{ id: string; title: string | null; fullName: string }[]> {
  // Broadcasters (choosing customers) or people who may see the CRM.
  if (!(await allows('notifications.broadcast.send'))) await authorize('crm.view', undefined, 'getCustomerNames');
  const ids = [...new Set(customerIds.filter(Boolean))].slice(0, 1000);
  if (!ids.length) return [];
  return prisma.customer.findMany({ where: { id: { in: ids }, isPrivate: false, ...(await orgWhere()) }, select: { id: true, title: true, fullName: true }, orderBy: { fullName: 'asc' } });
}

// ── The customer 360 ───────────────────────────────────────────────────

export async function getCustomer360(customerId: string) {
  await authorize('crm.view', undefined, 'getCustomer360');
  // A private customer's page is for the MD and the Administrator only: anyone else gets "not found".
  const reveal = await canRevealPrivate();
  const customer = await prisma.customer.findFirst({
    where: { id: customerId, ...(await orgWhere()), ...(reveal ? {} : { isPrivate: false }) },
    include: {
      createdBy: { select: { fullName: true } },
      customerCompany: { select: { companyName: true, taxId: true, creditLimit: true, paymentTermsDays: true, creditApprovedAt: true, creditApprovedBy: { select: { fullName: true } } } },
      addresses: { orderBy: { createdAt: 'asc' } },
      contacts: { orderBy: { createdAt: 'asc' } },
      notes: { orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }], take: 200, include: { author: { select: { id: true, fullName: true } } } },
      accounts: { where: { providerId: 'credential' }, select: { createdAt: true }, take: 1 },
      sessions: { orderBy: { createdAt: 'desc' }, select: { createdAt: true }, take: 1 },
    },
  });
  if (!customer) return null;
  const me = await getPrincipal();
  const reach = await reachWhere('crm.view', { lens: false });
  const branchId = typeof reach.branchId === 'string' ? reach.branchId : null;
  const jobWhere = { customerId: customer.id, ...reach };
  const pay = { select: { id: true, amount: true, method: true, notes: true, recordedAt: true, recordedBy: { select: { fullName: true } } } } as const;
  const ref = { select: { id: true, referenceNumber: true, amount: true, method: true, reason: true, recordedAt: true, recordedBy: { select: { fullName: true } } } } as const;

  const [vehicles, jcs, svs, warranties, claims, link, branch, sapRows, pastRows] = await Promise.all([
    prisma.customerVehicle.findMany({ where: { customerId: customer.id }, orderBy: { createdAt: 'desc' }, select: { id: true, plateNumber: true, workshopNumber: true, isPrivate: true, chassisNumber: true, make: true, model: true, year: true, vehicleType: true, mileage: true, createdAt: true } }),
    prisma.jobCard.findMany({
      where: jobWhere,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, jobNumber: true, status: true, vehicleId: true, createdAt: true, completedAt: true, checkedOutAt: true, closedAt: true, directInvoice: true,
        branch: { select: { name: true, ...JOB_CARD_BILLING_SELECT.branch.select } },
        cancellationRequests: { where: { status: 'APPROVED' }, orderBy: { decidedAt: 'desc' }, take: 1, select: { decidedAt: true } },
        estimate: { select: ESTIMATE_TOTALS_SELECT },
        payments: pay, refunds: ref,
        invoice: { select: { total: true, creditNotes: { where: { status: 'APPROVED' }, select: { amount: true } } } },
      },
    }),
    prisma.vehicleService.findMany({
      where: jobWhere,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, serviceNumber: true, status: true, vehicleId: true, createdAt: true, checkedInAt: true, completedAt: true, collectedAt: true, closedAt: true, cancelledAt: true,
        branch: { select: { name: true } },
        serviceEstimate: { select: { lineItems: { select: { amount: true } } } },
        payments: pay, refunds: ref,
      },
    }),
    prisma.warranty.findMany({ where: { customerId: customer.id, customer: await orgWhere() }, orderBy: { issuedAt: 'desc' }, take: 200, select: { id: true, warrantyNumber: true, kind: true, status: true, subjectDescription: true, startsAt: true, endsAt: true, vehicleId: true } }),
    prisma.warrantyClaim.findMany({ where: { customerId: customer.id, customer: await orgWhere() }, orderBy: { createdAt: 'desc' }, take: 200, select: { id: true, claimNumber: true, status: true, createdAt: true, warranty: { select: { warrantyNumber: true } } } }),
    prisma.customerVerification.findFirst({ where: { value: customer.id, identifier: { startsWith: 'reset-password:' }, expiresAt: { gt: new Date() } }, orderBy: { expiresAt: 'desc' }, select: { expiresAt: true, createdAt: true } }),
    branchId ? prisma.branch.findUnique({ where: { id: branchId }, select: { name: true } }) : Promise.resolve(null),
    // Invoices from SAP before EJO (read-only history), within the same branch scope as the jobs.
    prisma.historicalInvoice.findMany({
      where: { customerId: customer.id, organisationId: customer.organisationId, voidedAt: null, ...(branchId ? { branchId } : {}) },
      orderBy: { invoiceDate: 'desc' },
      take: 2000,
      select: { id: true, invoiceNumber: true, invoiceDate: true, amount: true, vehicleId: true, vin: true, documentType: true, description: true, branchId: true, fiscalYear: true, companyCode: true },
    }),
    // Job cards from before EJO (P4): read-only history, each a visit.
    prisma.historicalJob.findMany({
      where: { customerId: customer.id, organisationId: customer.organisationId, voidedAt: null, status: 'CLOSED', ...(branchId ? { branchId } : {}) },
      orderBy: { openedAt: 'desc' },
      take: 2000,
      select: { id: true, jobNumber: true, kind: true, openedAt: true, completedAt: true, mileage: true, vehicleId: true, vin: true, plateNumber: true, description: true, workDone: true, totalAmount: true, invoiceNumber: true, technician: true },
    }),
  ]);

  const plate = new Map(vehicles.map((v: (typeof vehicles)[number]) => [v.id, vehicleRef(v, true) !== 'No plate' ? vehicleRef(v, true) : [v.make, v.model].filter(Boolean).join(' ') || 'Vehicle']));
  const moneyRows = (xs: { amount: unknown; recordedAt: Date }[]) => xs.map((x) => ({ at: x.recordedAt, amount: num(x.amount) }));
  const jcCancelled = (j: (typeof jcs)[number]) => {
    if (j.status === 'CANCELLED') return true;
    const c = j.cancellationRequests[0]?.decidedAt;
    return Boolean(c && (!j.completedAt || +new Date(c) > +new Date(j.completedAt)));
  };
  type JobRow = CrmJob & { number: string; status: string; vehicleId: string; vehicleLabel: string; branchName: string; openedAt: Date; href: string; open: boolean };
  const jobs: JobRow[] = [
    ...jcs.map((j: (typeof jcs)[number]) => ({
      kind: 'JC' as const, id: j.id, number: j.jobNumber, status: j.status, vehicleId: j.vehicleId, vehicleLabel: plate.get(j.vehicleId) ?? 'Vehicle', branchName: j.branch?.name ?? '',
      // Phase 5: a direct invoice is money (billed, owed, paid) but never a visit: no vehicle came in, no turnaround.
      openedAt: j.createdAt, receivedAt: j.directInvoice ? null : j.createdAt, finishedAt: jcCancelled(j) ? null : j.completedAt ?? j.checkedOutAt ?? j.closedAt ?? null, cancelled: jcCancelled(j),
      customerBilled: jobCardTotals(j.estimate, billingOf(j)).total,
      invoice: j.invoice ? { total: num(j.invoice.total), credited: j.invoice.creditNotes.reduce((s: number, c: { amount: unknown }) => s + num(c.amount), 0) } : null,
      payments: moneyRows(j.payments), refunds: moneyRows(j.refunds), href: `/workshop/job-cards/${j.id}`, open: isOpenJob('JC', j.status),
    })),
    ...svs.map((v: (typeof svs)[number]) => ({
      kind: 'SV' as const, id: v.id, number: v.serviceNumber, status: v.status, vehicleId: v.vehicleId, vehicleLabel: plate.get(v.vehicleId) ?? 'Vehicle', branchName: v.branch?.name ?? '',
      openedAt: v.createdAt,
      // An escalated service's work and money continue on its Job Card — it is not a visit of its own.
      receivedAt: v.status === 'ESCALATED' ? null : v.checkedInAt,
      finishedAt: v.status === 'CANCELLED' || v.cancelledAt || v.status === 'ESCALATED' ? null : v.completedAt ?? v.collectedAt ?? v.closedAt ?? null,
      cancelled: v.status === 'CANCELLED' || Boolean(v.cancelledAt),
      customerBilled: (v.serviceEstimate?.lineItems ?? []).reduce((s: number, l: { amount: unknown }) => s + num(l.amount), 0),
      payments: moneyRows(v.payments), refunds: moneyRows(v.refunds), href: `/workshop/vehicle-service/${v.id}`, open: isOpenJob('SV', v.status),
    })),
  ].sort((a, b) => +b.openedAt - +a.openedAt);

  const now = new Date();
  // A date-only invoice day counts at midday Lagos time (never the evening before in UTC).
  const midday = (d: Date) => new Date(`${d.toISOString().slice(0, 10)}T12:00:00+01:00`);
  const sap = sapRows.map((h: (typeof sapRows)[number]) => ({ at: midday(h.invoiceDate), amount: num(h.amount), invoiceNumber: h.invoiceNumber }));
  const past = pastRows.map((j: (typeof pastRows)[number]) => ({ at: midday(j.completedAt ?? j.openedAt), invoiceNumber: j.invoiceNumber }));
  const money = customerMoney(jobs, now, sap, past);
  const months = monthlySpend(jobs, now, 12, sap);
  const jobPaid = (j: JobRow) => j.payments.reduce((s, x) => s + x.amount, 0) - j.refunds.reduce((s, x) => s + x.amount, 0);

  const ledger = [
    ...jcs.flatMap((j: (typeof jcs)[number]) => [
      ...j.payments.map((p: (typeof j.payments)[number]) => ({ kind: 'payment' as const, id: p.id, at: p.recordedAt, amount: num(p.amount), method: p.method, note: p.notes, by: p.recordedBy?.fullName ?? null, reference: null as string | null, jobNumber: j.jobNumber, href: `/workshop/job-cards/${j.id}` })),
      ...j.refunds.map((r: (typeof j.refunds)[number]) => ({ kind: 'refund' as const, id: r.id, at: r.recordedAt, amount: num(r.amount), method: r.method, note: r.reason, by: r.recordedBy?.fullName ?? null, reference: r.referenceNumber, jobNumber: j.jobNumber, href: `/workshop/job-cards/${j.id}` })),
    ]),
    ...svs.flatMap((v: (typeof svs)[number]) => [
      ...v.payments.map((p: (typeof v.payments)[number]) => ({ kind: 'payment' as const, id: p.id, at: p.recordedAt, amount: num(p.amount), method: p.method, note: p.notes, by: p.recordedBy?.fullName ?? null, reference: null as string | null, jobNumber: v.serviceNumber, href: `/workshop/vehicle-service/${v.id}` })),
      ...v.refunds.map((r: (typeof v.refunds)[number]) => ({ kind: 'refund' as const, id: r.id, at: r.recordedAt, amount: num(r.amount), method: r.method, note: r.reason, by: r.recordedBy?.fullName ?? null, reference: r.referenceNumber, jobNumber: v.serviceNumber, href: `/workshop/vehicle-service/${v.id}` })),
    ]),
  ].sort((a, b) => +b.at - +a.at);

  const lastSignIn = [customer.lastLoginAt, customer.sessions[0]?.createdAt].filter((d): d is Date => Boolean(d)).sort((a, b) => +b - +a)[0] ?? null;
  const vehicleStats = vehicles.map((v: (typeof vehicles)[number]) => {
    const mine = jobs.filter((j) => j.vehicleId === v.id);
    const visited = mine.filter((j) => j.receivedAt).map((j) => j.receivedAt!) as Date[];
    const hist = sapRows.filter((h: (typeof sapRows)[number]) => h.vehicleId === v.id);
    const pastMine = pastRows.filter((j: (typeof pastRows)[number]) => j.vehicleId === v.id);
    const histVisits = [...hist.map((h: (typeof sapRows)[number]) => midday(h.invoiceDate)), ...pastMine.map((j: (typeof pastRows)[number]) => midday(j.completedAt ?? j.openedAt))];
    return {
      ...v, jobs: mine.length, openJobs: mine.filter((j) => j.open).length, pastJobs: pastMine.length,
      lastVisit: [...visited, ...histVisits].sort((a, b) => +b - +a)[0] ?? null,
      netPaid: Math.round((mine.reduce((s, j) => s + jobPaid(j), 0) + hist.reduce((s: number, h: (typeof sapRows)[number]) => s + num(h.amount), 0)) * 100) / 100,
      sapInvoices: hist.length,
    };
  });
  const activeWarranties = warranties.filter((w: (typeof warranties)[number]) => w.status === 'ACTIVE' && +new Date(w.endsAt) > +now).length;

  const [canManage, canOpenJobs, canWarranty, canBroadcast, canCredit] = await Promise.all([allows('crm.manage'), allows('workshop.job_card.create'), allows('warranty.view'), allows('notifications.broadcast.send'), mayGrantCredit()]);
  // An organisation customer's account: its credit terms, what it owes on its invoices now and how much is overdue.
  const company = customer.customerCompany;
  const account = customer.customerType === 'ORGANIZATION'
    ? {
        onCredit: isOnCredit(String(customer.customerType), company),
        // Days with no limit (from before the MD-only rule): no credit until the MD enters a limit.
        awaitingLimit: awaitingCreditLimit(String(customer.customerType), company),
        paymentTermsDays: company?.paymentTermsDays ?? null,
        creditLimit: creditLimitOf(company),
        approvedAt: company?.creditApprovedAt ?? null,
        approvedBy: company?.creditApprovedBy?.fullName ?? null,
        hasCompany: Boolean(company),
        // The MD reads every change here, not only in the audit trail.
        creditHistory: canCredit ? await creditTermsHistory(customer.id) : [],
        ...(await owedOnInvoices(customer.id, now)),
      }
    : null;
  return {
    customer: {
      id: customer.id, title: customer.title, isPrivate: customer.isPrivate, privateNumber: customer.privateNumber, privateReminders: customer.privateReminders, fullName: customer.fullName, customerType: customer.customerType, email: customer.email, phone: customer.phone, altPhone: customer.altPhone,
      address: customer.address, tags: customer.tags ?? [], isActive: customer.isActive, notifyByEmail: customer.notifyByEmail, whatsappOptIn: customer.whatsappOptIn, whatsappOptInAt: customer.whatsappOptInAt, createdAt: customer.createdAt, updatedAt: customer.updatedAt,
      customerSince: customer.customerSince, externalId: customer.externalId, externalSource: customer.externalSource, importJobId: customer.importJobId, organisationId: customer.organisationId,
      createdBy: customer.createdBy?.fullName ?? null, company: company ? { companyName: company.companyName, taxId: company.taxId } : null, gaps: profileGaps(customer),
    },
    portal: { hasAccount: customer.accounts.length > 0, lastSignIn, pendingLinkExpiresAt: link?.expiresAt ?? null, linkSentAt: link?.createdAt ?? null },
    addresses: customer.addresses,
    contacts: customer.contacts,
    notes: customer.notes.map((n: (typeof customer.notes)[number]) => ({ id: n.id, body: n.body, pinned: n.pinned, createdAt: n.createdAt, author: n.author?.fullName ?? 'Former staff member', mine: n.authorId === me.userId })),
    vehicles: vehicleStats,
    jobs: jobs.map((j) => ({ kind: j.kind, id: j.id, number: j.number, status: j.status, vehicleId: j.vehicleId, vehicleLabel: j.vehicleLabel, branchName: j.branchName, openedAt: j.openedAt, finishedAt: j.finishedAt, cancelled: j.cancelled, open: j.open, href: j.href, customerBilled: Math.round(j.customerBilled * 100) / 100, paid: Math.round(jobPaid(j) * 100) / 100, owed: !j.cancelled && j.finishedAt ? crmJobOwed(j) : 0 })),
    ledger,
    /** Job cards from before EJO 100 (P4) — read-only history; a job card whose work was a service is marked so. */
    pastJobs: pastRows.map((j: (typeof pastRows)[number]) => ({ id: j.id, number: j.jobNumber, service: j.kind === 'SERVICE', openedAt: j.openedAt.toISOString().slice(0, 10), completedAt: j.completedAt ? j.completedAt.toISOString().slice(0, 10) : null, mileage: j.mileage, vehicleLabel: j.vehicleId ? plate.get(j.vehicleId) ?? j.vin ?? j.plateNumber : j.vin ?? j.plateNumber, description: j.description, workDone: j.workDone, total: j.totalAmount === null ? null : num(j.totalAmount), invoiceNumber: j.invoiceNumber, technician: j.technician })),
    /** Invoices from SAP before EJO 100 — read-only history (v-A3). */
    sapInvoices: sapRows.map((h: (typeof sapRows)[number]) => ({ id: h.id, number: h.invoiceNumber, date: h.invoiceDate.toISOString().slice(0, 10), amount: num(h.amount), vehicleLabel: h.vehicleId ? plate.get(h.vehicleId) ?? h.vin : h.vin, documentType: h.documentType, description: h.description, fiscalYear: h.fiscalYear, companyCode: h.companyCode })),
    warranties,
    claims,
    money: { ...money, activeWarranties },
    months,
    scope: branchId ? { branchOnly: true as const, branchName: branch?.name ?? 'your branch' } : { branchOnly: false as const, branchName: null },
    account,
    can: { manage: canManage, openJobs: canOpenJobs, warranty: canWarranty, broadcast: canBroadcast && !customer.isPrivate, credit: canCredit, private: reveal, findPrivate: await canFindPrivate(), owed: await allows('finance.receivables.view') },
  };
}
export type Customer360 = NonNullable<Awaited<ReturnType<typeof getCustomer360>>>;

export type CustomerActivityEntry = { id: string; at: Date; action: string; entityType: string; entityId: string | null; actor: 'staff' | 'customer' | 'system'; who: string | null; metadata: Record<string, unknown> | null };

/** The customer's own audit trail (staff and customer actions), plus the
 * business events of their Job Cards and Vehicle Services within reach. */
export async function getCustomerActivity(customerId: string, take = 150): Promise<CustomerActivityEntry[]> {
  await authorize('crm.view', undefined, 'getCustomerActivity');
  const customer = await fencedCustomer(customerId);
  const reach = await reachWhere('crm.view', { lens: false });
  const [jcIds, svIds] = await Promise.all([
    prisma.jobCard.findMany({ where: { customerId: customer.id, ...reach }, select: { id: true }, take: 300 }),
    prisma.vehicleService.findMany({ where: { customerId: customer.id, ...reach }, select: { id: true }, take: 300 }),
  ]);
  // Without the money right: no money-only entry and no figure (the shared rule of lib/authz/redact).
  const seesMoney = await allows('workshop.job_card.money');
  const found = await prisma.auditLog.findMany({
    where: {
      action: { not: 'access.denied' },
      ...(seesMoney ? {} : { NOT: moneyOnlyActionsWhere() }),
      OR: [
        { entityType: 'Customer', entityId: customer.id },
        ...(jcIds.length ? [{ entityType: 'JobCard', entityId: { in: jcIds.map((j: { id: string }) => j.id) } }] : []),
        ...(svIds.length ? [{ entityType: 'VehicleService', entityId: { in: svIds.map((v: { id: string }) => v.id) } }] : []),
      ],
    },
    orderBy: { createdAt: 'desc' },
    take: Math.min(Math.max(take, 10), 400),
  });
  const rows = seesMoney ? found : found.map((r: (typeof found)[number]) => ({ ...r, metadata: withoutMoneyKeys(r.metadata) as typeof r.metadata }));
  const userIds = [...new Set(rows.map((r: (typeof rows)[number]) => r.userId).filter((x: string | null): x is string => Boolean(x)))];
  const users = userIds.length ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } }) : [];
  const name = new Map(users.map((u: (typeof users)[number]) => [u.id, u.fullName]));
  return rows.map((r: (typeof rows)[number]) => {
    const meta = (r.metadata && typeof r.metadata === 'object' && !Array.isArray(r.metadata) ? r.metadata : null) as Record<string, unknown> | null;
    const actor = meta?.actor === 'customer' ? 'customer' : r.userId ? 'staff' : 'system';
    return { id: r.id, at: r.createdAt, action: r.action, entityType: r.entityType, entityId: r.entityId, actor, who: actor === 'customer' ? customer.fullName : r.userId ? name.get(r.userId) ?? 'Former staff member' : null, metadata: meta };
  });
}

// ── Changes (crm.manage) ───────────────────────────────────────────────

async function audit(actorId: string, customer: { id: string; organisationId: string }, verb: string, metadata: Record<string, unknown> = {}) {
  await writeAuditLog({ userId: actorId, organisationId: customer.organisationId, action: `customer.${verb}`, entityType: 'Customer', entityId: customer.id, metadata: { actor: 'staff', ...metadata } });
}

export type UpdateCustomerInput = {
  customerId: string;
  title?: string;
  fullName: string;
  customerType: 'INDIVIDUAL' | 'ORGANIZATION';
  email: string;
  phone: string;
  altPhone?: string;
  address: string;
  tags: string[] | string;
  notifyByEmail?: boolean;
  /** The customer agrees to receive updates on WhatsApp (recorded with who changed it and when; audited). */
  whatsappOptIn?: boolean;
  companyName?: string;
  taxId?: string;
};

/** Who may set, change or remove an organisation's credit terms: the MD alone (finance.credit_terms.set, OWNER_ONLY_KEYS). */
async function mayGrantCredit(): Promise<boolean> {
  return allows('finance.credit_terms.set');
}

export type CreditTermsInput = {
  /** Days to pay after the invoice date: a whole number from 1 to MAX_TERMS_DAYS. */
  paymentTermsDays: number | null;
  /** The most it may owe on unpaid invoices, above ₦0: required (no limit = no credit). */
  creditLimit: number | null;
  /** Take the company off credit (its own choice: days and limit are then ignored). */
  remove?: boolean;
};

/** The owner's prompt: payment days "up to about 31 days". Rows set before this rule (more days) stay as they are until changed. */
const MAX_TERMS_DAYS = 31;

/**
 * Credit terms for an organisation (company or fleet) customer: payment
 * terms in days and a credit limit. On credit, its Job Cards need no deposit
 * and can leave with a balance once invoiced, within the limit.
 *
 * The MD alone (finance.credit_terms.set; the owner's decision, Stage 5):
 * the server refuses everyone else, Accounts, the Administrator and the
 * Manager included, and never during an assisted session. Days above 0 need
 * a limit. Every set, change and removal is saved together with its history
 * row (who, when, both fields before and after) in one transaction, and
 * audited. Days are 1 to 31 and the limit above ₦0; removing credit is its
 * own choice (`remove`).
 */
export async function setCustomerCreditTerms(customerId: string, input: CreditTermsInput): Promise<void> {
  // A money decision: never taken during an assisted session.
  await refuseDuringAssist('setCustomerCreditTerms');
  await authorize('finance.credit_terms.set', undefined, 'setCustomerCreditTerms', 'Only the MD sets a company’s payment days and credit limit.');
  const me = await requireUser();
  const c = await fencedCustomer(customerId);
  if (c.customerType !== 'ORGANIZATION') throw new CrmError('Only an organisation (company or fleet customer) can be on credit.');
  // Removing credit is its own choice; anything else is credit, with days from 1 to 31 and a limit above ₦0.
  const on = !input.remove;
  const days = input.paymentTermsDays;
  if (on && (days === null || !Number.isInteger(days) || days < 1 || days > MAX_TERMS_DAYS)) throw new CrmError(`Enter the payment days as a whole number from 1 to ${MAX_TERMS_DAYS}, in digits.`);
  const limit = !on || input.creditLimit === null ? null : Math.round(Number(input.creditLimit) * 100) / 100;
  if (on && limit === null) throw new CrmError('Enter the credit limit: a company gets credit only up to a limit.');
  if (limit !== null && (!Number.isFinite(limit) || limit < 0 || limit > 999_999_999_999)) throw new CrmError('Enter the credit limit in naira, in digits.');
  if (on && limit === 0) throw new CrmError('A credit limit of ₦0 gives no credit. Enter the most the company may owe, or remove its credit.');
  const who = (await prisma.user.findUnique({ where: { id: me.id }, select: { fullName: true } }))?.fullName ?? 'The MD';
  const toDays = on ? days : null;
  const toLimit = on ? limit : null;
  // The change and its history row together, on the company row locked (updateCustomer takes the same lock): the
  // values before are read under the lock, so no edit can slip between them and the change.
  const saved = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "customer_companies" WHERE "customerId" = ${c.id} FOR UPDATE`;
    if (!row) throw new CrmError('Add the company name first (Edit details), then set its credit terms.');
    const before = await tx.customerCompany.findUniqueOrThrow({ where: { id: row.id }, select: { paymentTermsDays: true, creditLimit: true } });
    const fromDays = before.paymentTermsDays ?? null;
    const fromLimit = before.creditLimit === null ? null : Number(before.creditLimit);
    if (fromDays === toDays && fromLimit === toLimit) return null;
    const kind = !on ? 'REMOVED' : fromDays ? 'CHANGED' : 'SET';
    const now = new Date();
    await tx.customerCompany.update({
      where: { id: row.id },
      data: { paymentTermsDays: toDays, creditLimit: toLimit, creditApprovedById: on ? me.id : null, creditApprovedAt: on ? now : null },
    });
    await tx.creditTermsChange.create({ data: { customerId: c.id, changedById: me.id, changedByName: who, changedAt: now, kind, fromDays, toDays, fromLimit, toLimit } });
    return { fromDays, fromLimit };
  });
  if (!saved) return;
  await audit(me.id, c, on ? 'credit_terms_set' : 'credit_terms_removed', {
    changes: { paymentTermsDays: { from: saved.fromDays, to: toDays }, creditLimit: { from: saved.fromLimit, to: toLimit } },
  });
}

export type CreditTermsChangeRow = { id: string; kind: string; by: string; at: Date; fromDays: number | null; toDays: number | null; fromLimit: number | null; toLimit: number | null };

/** The history of a company's credit terms, newest first, for the MD (the customer and fleet pages). */
export async function creditTermsHistory(customerId: string, take = 20): Promise<CreditTermsChangeRow[]> {
  if (!(await allows('finance.credit_terms.set'))) return [];
  const c = await fencedCustomer(customerId);
  const rows = await prisma.creditTermsChange.findMany({ where: { customerId: c.id }, orderBy: { changedAt: 'desc' }, take: Math.min(Math.max(1, take), 100) });
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return rows.map((r) => ({ id: r.id, kind: r.kind, by: r.changedByName, at: r.changedAt, fromDays: r.fromDays, toDays: r.toDays, fromLimit: n(r.fromLimit), toLimit: n(r.toLimit) }));
}

/** Any credit terms at all (days or a limit, even one left from before the MD-only rule, or 0 days). */
function keepsCreditTerms(t: { paymentTermsDays: number | null; creditLimit: unknown }): boolean {
  return t.paymentTermsDays !== null || (t.creditLimit !== null && t.creditLimit !== undefined);
}
const KEEPS_CREDIT_TERMS = 'This company has credit terms, so it stays a company with its company name. The MD removes the credit terms first (on its fleet or customer page); then it can be changed.';

/** Edit a customer's details. Email stays unique across the platform; the
 * sign-in account is keyed by the customer id, so changing the email needs
 * nothing else. Every changed field is audited as { from, to }. */
export async function updateCustomer(input: UpdateCustomerInput): Promise<{ changed: number }> {
  await authorize('crm.manage', undefined, 'updateCustomer', 'Only front desk, managers and administrators can edit customers.');
  const me = await requireUser();
  const before = await fencedCustomer(input.customerId);
  const customerType: 'INDIVIDUAL' | 'ORGANIZATION' = input.customerType === 'ORGANIZATION' ? 'ORGANIZATION' : 'INDIVIDUAL';
  const next = {
    title: cleanTitle(input.title),
    fullName: cleanName(input.fullName, customerType === 'ORGANIZATION' ? 'Organisation name' : 'Customer name'),
    customerType,
    // A customer without an email may stay without one (or get one now); an email already on
    // file can be changed but never removed, since the customer signs in to the portal with it.
    email: before.email ? cleanEmail(input.email) : cleanOptionalEmail(input.email),
    // Only the name is compulsory: a phone can be removed or added later ("details missing" shows until it is).
    phone: cleanPhone(input.phone, { required: false, label: 'Phone number' }),
    altPhone: cleanPhone(input.altPhone, { required: false, label: 'Second phone number' }),
    address: cleanPrimaryAddress(input.address),
    tags: normaliseTags(input.tags),
    ...(typeof input.notifyByEmail === 'boolean' ? { notifyByEmail: input.notifyByEmail } : {}),
    ...(typeof input.whatsappOptIn === 'boolean' ? { whatsappOptIn: input.whatsappOptIn } : {}),
  };
  if (next.altPhone && next.phone && next.altPhone.replace(/\D/g, '') === next.phone.replace(/\D/g, '')) throw new CrmError('The second phone number is the same as the primary one.');
  if (next.email && next.email !== before.email) {
    const taken = await prisma.customer.findUnique({ where: { email: next.email }, select: { id: true, organisationId: true } });
    if (taken && taken.id !== before.id) {
      throw new CrmError(taken.organisationId === before.organisationId ? 'Another customer already uses that email address — open their page instead.' : 'That email address is already registered on the platform — use a different email for this customer.');
    }
  }
  const companyName = customerType === 'ORGANIZATION' ? cleanOptional(input.companyName, 160, 'Company name') : null;
  const taxId = customerType === 'ORGANIZATION' ? cleanOptional(input.taxId, 40, 'Tax ID') : null;
  const company = await prisma.customerCompany.findUnique({ where: { customerId: before.id }, select: { companyName: true, taxId: true } });

  const changes = {
    ...diffChanges(before as unknown as Record<string, unknown>, next as Record<string, unknown>),
    ...diffChanges({ companyName: company?.companyName ?? null, taxId: company?.taxId ?? null }, { companyName, taxId }),
  };
  if (Object.keys(changes).length === 0) return { changed: 0 };

  let leftoverTerms: { fromDays: number | null; fromLimit: number | null } | null = null;
  await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    // Credit terms go only through the MD's setCustomerCreditTerms (so every removal is in the history): while the
    // company has any, no edit removes its company record or makes it an individual. Checked on the row, locked
    // (setCustomerCreditTerms takes the same lock), so this edit and the MD's save never cross.
    // Terms that give no credit (a limit with no days, 0 days, days with no limit, or never approved by the MD) do not
    // hold the company back: they leave with it, and the removal is kept in the credit terms history under this person.
    if (!companyName && company) {
      const [held] = await tx.$queryRaw<{ paymentTermsDays: number | null; creditLimit: unknown; creditApprovedAt: Date | null }[]>`SELECT "paymentTermsDays", "creditLimit", "creditApprovedAt" FROM "customer_companies" WHERE "customerId" = ${before.id} FOR UPDATE`;
      if (held && isOnCredit('ORGANIZATION', held)) throw new CrmError(KEEPS_CREDIT_TERMS);
      if (held && keepsCreditTerms(held)) {
        const by = (await tx.user.findUnique({ where: { id: me.id }, select: { fullName: true } }))?.fullName ?? 'Staff member';
        await tx.creditTermsChange.create({ data: { customerId: before.id, changedById: me.id, changedByName: by, changedAt: new Date(), kind: 'REMOVED', fromDays: held.paymentTermsDays, toDays: null, fromLimit: held.creditLimit === null ? null : Number(held.creditLimit), toLimit: null } });
        leftoverTerms = { fromDays: held.paymentTermsDays, fromLimit: held.creditLimit === null ? null : Number(held.creditLimit) };
      }
    }
    // A change to the WhatsApp agreement is stamped with who recorded it and when (the change itself is audited below).
    await tx.customer.update({ where: { id: before.id }, data: { ...next, ...('whatsappOptIn' in changes ? { whatsappOptInAt: new Date(), whatsappOptInById: me.id } : {}) } });
    if (companyName) await tx.customerCompany.upsert({ where: { customerId: before.id }, create: { customerId: before.id, companyName, taxId }, update: { companyName, taxId } });
    else if (company) await tx.customerCompany.delete({ where: { customerId: before.id } });
  });
  await audit(me.id, before, 'updated', { changes });
  const left = leftoverTerms as { fromDays: number | null; fromLimit: number | null } | null;
  if (left) await audit(me.id, before, 'credit_terms_removed', { changes: { paymentTermsDays: { from: left.fromDays, to: null }, creditLimit: { from: left.fromLimit, to: null } }, unusable: true });
  return { changed: Object.keys(changes).length };
}

/**
 * Make a customer private (VIP) or ordinary again. Only people who may see private customers can
 * (the MD and the Administrator). A customer becoming private is numbered per organisation (P-0007,
 * kept if they are unticked and ticked again), and their vehicles are marked private with them.
 * Their Client Portal access is not changed. The history says so by number, never by name.
 */
export async function setCustomerPrivate(customerId: string, isPrivate: boolean): Promise<void> {
  await authorize('customer.private.view', undefined, 'setCustomerPrivate', 'Only the MD and the Administrator can mark a customer as private.');
  await refuseDuringAssist('setCustomerPrivate');
  const me = await requireUser();
  const c = await fencedCustomer(customerId);
  if (c.isPrivate === isPrivate) throw new CrmError(isPrivate ? 'This customer is already private.' : 'This customer is not private.');
  const number = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const n = isPrivate ? c.privateNumber ?? (await nextPrivateNumber(tx, c.organisationId)) : c.privateNumber;
    await tx.customer.update({
      where: { id: c.id },
      data: {
        isPrivate, privateNumber: n, privateSetAt: new Date(), privateSetById: me.id,
        // Private changes who on the staff side sees the customer; their Client Portal access is not touched.
        privateReminders: false,
      },
    });
    // Extra A: a car bought from a private customer stays private (that seller's old records stay hidden), whatever
    // its owner today chooses for themselves.
    const keep = isPrivate ? [] : await carsOfAPrivateSeller(tx, c.id);
    await tx.customerVehicle.updateMany({ where: { customerId: c.id, ...(keep.length ? { id: { notIn: keep } } : {}) }, data: { isPrivate } });
    // And a customer who turns private takes the cars they sold with them: their old records on those cars stay hidden.
    if (isPrivate) {
      const sold = await tx.vehicleOwnerChange.findMany({ where: { fromCustomerId: c.id }, select: { vehicleId: true } });
      if (sold.length) await tx.customerVehicle.updateMany({ where: { id: { in: [...new Set(sold.map((x) => x.vehicleId))] } }, data: { isPrivate: true } });
    }
    return n;
  });
  // The history names the customer by number only.
  await audit(me.id, c, isPrivate ? 'marked_private' : 'marked_not_private', { reference: number ? `P-${String(number).padStart(4, '0')}` : null });
}

/** The MD switches service reminders on (or off) for one private customer: they get none unless he does. */
export async function setPrivateReminders(customerId: string, on: boolean): Promise<void> {
  await authorize('customer.private.find', undefined, 'setPrivateReminders', 'Only the MD can switch service reminders on for a private customer.');
  const me = await requireUser();
  const c = await fencedCustomer(customerId);
  if (!c.isPrivate) throw new CrmError('Service reminders for private customers are a setting of private customers only.');
  if (c.privateReminders === on) return;
  await prisma.customer.update({ where: { id: c.id }, data: { privateReminders: on } });
  await audit(me.id, c, on ? 'private_reminders_on' : 'private_reminders_off', { reference: c.privateNumber ? `P-${String(c.privateNumber).padStart(4, '0')}` : null });
}

/** Switch a customer's portal access off (signed out at once, unused links
 * withdrawn) or back on. */
export async function setCustomerPortalAccess(customerId: string, active: boolean, reason?: string): Promise<void> {
  await authorize('crm.manage', undefined, 'setCustomerPortalAccess', 'Only front desk, managers and administrators can change portal access.');
  const me = await requireUser();
  const c = await fencedCustomer(customerId);
  const why = cleanOptional(reason, 200, 'Reason');
  if (!active && (!why || why.length < 3)) throw new CrmError('Give a short reason for switching their access off.');
  if (c.isActive === active) throw new CrmError(active ? 'Their portal access is already on.' : 'Their portal access is already off.');
  await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.customer.update({ where: { id: c.id }, data: { isActive: active } });
    // Signed out everywhere, at once.
    if (!active) await tx.customerSession.deleteMany({ where: { customerId: c.id } });
  });
  if (!active) await withdrawCustomerSetPasswordLinks(c.id);
  await audit(me.id, c, active ? 'switched_on' : 'switched_off', { changes: { isActive: { from: !active, to: active } }, ...(why ? { reason: why } : {}) });
}

/** Email a new set-password link (72 hours; earlier links stop working). */
export async function sendCustomerSetPasswordLink(customerId: string): Promise<{ sent: boolean; reason?: string } | ContactRefused> {
  await authorize('crm.manage', undefined, 'sendCustomerSetPasswordLink', 'Only front desk, managers and administrators can send portal links.');
  const me = await requireUser();
  // Called directly (not only through its button), a record the person may not see is a plain refusal, never an error page.
  const c = await fencedCustomer(customerId).catch((err) => { if (err instanceof CrmError) return null; throw err; });
  if (!c) return { ok: false, message: NOT_AVAILABLE };
  const refused = await privateContactRefusal(c);
  if (refused) return refused;
  if (!c.isActive) return { ok: false, message: 'Their portal access is switched off — switch it on first.' };
  return sendCustomerAccessEmail(c.id, 'access', me.id);
}

/**
 * "Send on WhatsApp" beside the welcome and the set-password link: a fresh
 * set-password link (the same mechanism as the email; earlier links stop
 * working) in a message the colleague sends from their own phone. The
 * welcome, just after registering, is for whoever may register customers
 * (the front desk, as findOrCreateCustomer); the link sent again needs
 * crm.manage, as the email does.
 */
export async function sendCustomerAccessOnWhatsApp(customerId: string, kind: 'welcome' | 'access'): Promise<CustomerWhatsAppResult | ContactRefused> {
  await refuseDuringAssist('sendCustomerAccessOnWhatsApp');
  if (kind === 'welcome') {
    if (!(await allows('workshop.customer.manage'))) await authorize('crm.manage', undefined, 'sendCustomerAccessOnWhatsApp', 'Only front desk, managers and administrators can send portal links.');
  } else {
    await authorize('crm.manage', undefined, 'sendCustomerAccessOnWhatsApp', 'Only front desk, managers and administrators can send portal links.');
  }
  const me = await requireUser();
  const c = await fencedCustomer(customerId).catch((err) => { if (err instanceof CrmError) return null; throw err; });
  if (!c) return { ok: false, message: NOT_AVAILABLE };
  const refused = await privateContactRefusal(c);
  if (refused) return refused;
  if (!c.isActive) return { ok: false, message: 'Their portal access is switched off — switch it on first.' };
  return prepareCustomerAccessWhatsApp(c.id, kind, me.id);
}

// Addresses (extra — the primary one is on the customer itself).
export type AddressInput = { label?: string; line1: string; line2?: string; city?: string; state?: string; country?: string };

function cleanAddress(a: AddressInput) {
  const line1 = cleanOptional(a.line1, 160, 'Address');
  if (!line1) throw new CrmError('Enter the address.');
  return {
    label: cleanOptional(a.label, 40, 'Label'), line1, line2: cleanOptional(a.line2, 160, 'Address line 2'),
    city: cleanOptional(a.city, 80, 'City'), state: cleanOptional(a.state, 80, 'State'), country: cleanOptional(a.country, 80, 'Country'),
  };
}

export async function addCustomerAddress(customerId: string, input: AddressInput): Promise<void> {
  await authorize('crm.manage', undefined, 'addCustomerAddress');
  const me = await requireUser();
  const c = await fencedCustomer(customerId);
  if ((await prisma.customerAddress.count({ where: { customerId: c.id } })) >= 20) throw new CrmError('A customer can have at most 20 extra addresses.');
  const data = cleanAddress(input);
  const a = await prisma.customerAddress.create({ data: { customerId: c.id, ...data } });
  await audit(me.id, c, 'address_added', { addressId: a.id, changes: diffChanges({}, data as Record<string, unknown>) });
}

async function fencedCustomerAddress(addressId: string) {
  const a = addressId ? await prisma.customerAddress.findFirst({ where: { id: addressId, customer: await orgWhere() }, include: { customer: { select: { id: true, organisationId: true } } } }) : null;
  if (!a) throw new CrmError(NOT_AVAILABLE);
  return a;
}

export async function updateCustomerAddress(addressId: string, input: AddressInput): Promise<void> {
  await authorize('crm.manage', undefined, 'updateCustomerAddress');
  const me = await requireUser();
  const before = await fencedCustomerAddress(addressId);
  const data = cleanAddress(input);
  const changes = diffChanges(before as unknown as Record<string, unknown>, data as Record<string, unknown>);
  if (!Object.keys(changes).length) return;
  await prisma.customerAddress.update({ where: { id: before.id }, data });
  await audit(me.id, before.customer, 'address_updated', { addressId: before.id, changes });
}

export async function removeCustomerAddress(addressId: string): Promise<void> {
  await authorize('crm.manage', undefined, 'removeCustomerAddress');
  const me = await requireUser();
  const a = await fencedCustomerAddress(addressId);
  await prisma.customerAddress.delete({ where: { id: a.id } });
  await audit(me.id, a.customer, 'address_removed', { addressId: a.id, removed: [a.label, a.line1, a.city].filter(Boolean).join(', ') });
}

// Contact people (mainly for organisations — e.g. the fleet manager).
export type ContactInput = { title?: string; name: string; role?: string; phone?: string; email?: string };

function cleanContact(c: ContactInput) {
  const email = c.email?.trim() ? cleanEmail(c.email) : null;
  const phone = cleanPhone(c.phone, { required: false, label: 'Contact phone' });
  // Only the contact's name is needed; a phone or email can be added later.
  return { title: cleanTitle(c.title), name: cleanName(c.name, 'Contact name'), role: cleanOptional(c.role, 60, 'Role'), phone, email };
}

export async function addCustomerContact(customerId: string, input: ContactInput): Promise<void> {
  await authorize('crm.manage', undefined, 'addCustomerContact');
  const me = await requireUser();
  const c = await fencedCustomer(customerId);
  if ((await prisma.customerContact.count({ where: { customerId: c.id } })) >= 30) throw new CrmError('A customer can have at most 30 contact people.');
  const data = cleanContact(input);
  const row = await prisma.customerContact.create({ data: { customerId: c.id, ...data } });
  await audit(me.id, c, 'contact_added', { contactId: row.id, changes: diffChanges({}, data as Record<string, unknown>) });
}

async function fencedCustomerContact(contactId: string) {
  const row = contactId ? await prisma.customerContact.findFirst({ where: { id: contactId, customer: await orgWhere() }, include: { customer: { select: { id: true, organisationId: true } } } }) : null;
  if (!row) throw new CrmError(NOT_AVAILABLE);
  return row;
}

export async function updateCustomerContact(contactId: string, input: ContactInput): Promise<void> {
  await authorize('crm.manage', undefined, 'updateCustomerContact');
  const me = await requireUser();
  const before = await fencedCustomerContact(contactId);
  const data = cleanContact(input);
  const changes = diffChanges(before as unknown as Record<string, unknown>, data as Record<string, unknown>);
  if (!Object.keys(changes).length) return;
  await prisma.customerContact.update({ where: { id: before.id }, data });
  await audit(me.id, before.customer, 'contact_updated', { contactId: before.id, changes });
}

export async function removeCustomerContact(contactId: string): Promise<void> {
  await authorize('crm.manage', undefined, 'removeCustomerContact');
  const me = await requireUser();
  const row = await fencedCustomerContact(contactId);
  await prisma.customerContact.delete({ where: { id: row.id } });
  await audit(me.id, row.customer, 'contact_removed', { contactId: row.id, removed: row.name });
}

// Notes — internal, never shown to the customer.
export async function addCustomerNote(customerId: string, body: string, pinned = false): Promise<void> {
  await authorize('crm.manage', undefined, 'addCustomerNote');
  const me = await requireUser();
  const c = await fencedCustomer(customerId);
  const text = String(body ?? '').trim();
  if (text.length < 2) throw new CrmError('Write the note first.');
  if (text.length > 2000) throw new CrmError('A note can be at most 2,000 characters.');
  const n = await prisma.customerNote.create({ data: { customerId: c.id, authorId: me.id, body: text, pinned } });
  await audit(me.id, c, 'note_added', { noteId: n.id, pinned, preview: text.slice(0, 120) });
}

async function fencedCustomerNote(noteId: string) {
  const n = noteId ? await prisma.customerNote.findFirst({ where: { id: noteId, customer: await orgWhere() }, include: { customer: { select: { id: true, organisationId: true } } } }) : null;
  if (!n) throw new CrmError(NOT_AVAILABLE);
  return n;
}

export async function setCustomerNotePinned(noteId: string, pinned: boolean): Promise<void> {
  await authorize('crm.manage', undefined, 'setCustomerNotePinned');
  const me = await requireUser();
  const n = await fencedCustomerNote(noteId);
  if (n.pinned === pinned) return;
  await prisma.customerNote.update({ where: { id: n.id }, data: { pinned } });
  await audit(me.id, n.customer, pinned ? 'note_pinned' : 'note_unpinned', { noteId: n.id, preview: n.body.slice(0, 120) });
}

/** Only the person who wrote a note can delete it. */
export async function deleteCustomerNote(noteId: string): Promise<void> {
  await authorize('crm.manage', undefined, 'deleteCustomerNote');
  const me = await requireUser();
  const n = await fencedCustomerNote(noteId);
  if (n.authorId !== me.id) throw new CrmError('You can only delete notes you wrote yourself.');
  await prisma.customerNote.delete({ where: { id: n.id } });
  await audit(me.id, n.customer, 'note_deleted', { noteId: n.id, preview: n.body.slice(0, 120) });
}
