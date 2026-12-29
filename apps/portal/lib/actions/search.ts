'use server';

import { looksLikePhone, plateKey } from '@ejo/utils/match-keys';
import { customerIdsByPhone, vehicleIdsByPlate } from '@/lib/match-keys-server';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { canFindPrivate, canRevealPrivate } from '@/lib/private-customers';
import { customerName, titledName } from '@ejo/utils/customer-name';
import { AREA_BRANCH_TYPES } from '@/lib/branch-types';
import { branchDetailsPath } from '@/lib/branch-links';
import { prisma, type Prisma } from '@ejo/database';
import { requireUser } from './workshop';
import { navigationFor } from '@/lib/authz/navigation';
import { firstReach, getBranchView, getPrincipal, jobOrServiceReach, jobReach as assignedJobReach, myOrganisationId, onMyJobsOnly, vehicleAccess, orgOwned, orgWhere, partsOfMyOrganisation, reachWhere, typedReach } from '@/lib/authz/server';
import { ticketReachWhere } from '@/lib/support-rules';
import { decide, PURCHASE_REQUEST_KEYS, STORE_COST_PERMISSIONS, type PermissionKey } from '@/lib/authz/catalogue';
import { getSchedulingAccess } from './scheduling';
import { EDITION_PREFIXES, groupRank, numberFilters, planSearch, referenceUrl, sapNumberQuery, withoutPrefixes, type RefPrefix, type SearchPlan } from '@/lib/search-plan';
import { isChassisLike, normaliseVin, vehiclePagePath } from '@/lib/vin';
import { pageOpens } from '@/lib/authz/page-areas';
import { vehicleHrefFor, VEHICLE_RECORD_KEYS } from '@/lib/authz/vehicle-link';
import { fenceStaffHelp } from '@/lib/support/reach';
import { featureOn, moduleIsOn, type EditionFeature } from '@/lib/modules';

export type SearchHit = { label: string; sub?: string; href: string };
/** prefix: the reference prefix of this kind of record (shown next to the group name). */
export type SearchGroup = { group: string; prefix?: string; hits: SearchHit[] };

/** List pages, found by name. The reference prefix is part of the name, so "VX" also finds the Vehicle exits page.
 * `module` / `feature`: a page of a module or feature an edition can switch off, offered only where it is on (lib/modules.ts). */
const MORE_PAGES: (SearchHit & { needs?: PermissionKey[]; module?: string; feature?: EditionFeature })[] = [
  { label: 'Job Cards (JC)', href: '/workshop/job-cards', needs: ['workshop.view'] },
  { label: 'Vehicle Services (SV)', href: '/workshop/vehicle-service', needs: ['workshop.view'] },
  { label: 'Vehicles', href: '/workshop/vehicles', needs: ['workshop.view'] },
  { label: 'Customers', href: '/workshop/customers', needs: ['workshop.view'] },
  { label: 'Import from Zoho or Excel', href: '/data-exchange', needs: ['dataexchange.import.run'] },
  { label: 'In custody', href: '/workshop/custody', needs: ['workshop.view'] },
  { label: 'QC queue', href: '/workshop/qc', needs: ['workshop.qc.perform'] },
  { label: 'Staff records', href: '/workshop/staff', needs: ['staff.records.manage'] },
  { label: 'Parts', href: '/inventory/parts', needs: ['store.view'], module: 'inventory' },
  { label: 'Goods receipts (GRN)', href: '/inventory/goods-receipts', needs: STORE_COST_PERMISSIONS, module: 'inventory' },
  { label: 'Inventory analytics', href: '/inventory/analytics', needs: ['analytics.inventory.view'], module: 'inventory' },
  { label: 'Parts requests (PRS)', href: '/workshop/parts-requests', needs: ['workshop.view'], module: 'inventory' },
  { label: 'Purchase Requests (EPR)', href: '/workshop/purchase-requests', needs: PURCHASE_REQUEST_KEYS, feature: 'externalProcurement' },
  { label: 'Profit and cash reports', href: '/workshop/profit', needs: ['finance.profit.view'] },
  { label: 'Warranties (WR)', href: '/warranty', needs: ['warranty.view'], module: 'warranty' },
  { label: 'Warranty claims (WC)', href: '/warranty/claims', needs: ['warranty.view'], module: 'warranty' },
  { label: 'Visitors (VIS)', href: '/security/visitors', needs: ['security.view'], module: 'security' },
  { label: 'Exit passes (EP)', href: '/security/exit-passes', module: 'security' },
  { label: 'Vehicle exits (VX)', href: '/security/vehicles', needs: ['security.view'], module: 'security' },
  { label: 'Road tests (RT)', href: '/security/road-tests', needs: ['security.view', 'workshop.job_card.view'], module: 'security' },
  { label: 'Incidents (INC)', href: '/security/incidents', needs: ['security.view'], module: 'security' },
  { label: 'Deliveries (DLV)', href: '/security/deliveries', needs: ['security.view', 'store.grn.record'], module: 'security' },
  { label: 'Contractors (CTR)', href: '/security/contractors', needs: ['security.view', 'security.pass.approve'], module: 'security' },
  { label: 'Calendar', href: '/schedule/calendar', needs: ['schedule.view'] },
  { label: 'Appointments (APT)', href: '/schedule/appointments', needs: ['schedule.view'] },
  { label: 'Notification Center', href: '/notifications' },
  { label: 'Data Exchange — imports (IMP)', href: '/data-exchange', needs: ['dataexchange.import.run', 'dataexchange.import.approve'] },
  { label: 'Broadcasts (BC)', href: '/notifications/broadcasts', needs: ['notifications.broadcast.send'] },
  { label: 'Support centre (SUP)', href: '/crm/support', needs: ['support.tickets.manage'] },
];

type Text = { startsWith?: string; contains?: string; mode?: 'insensitive' };
type Where = Record<string, unknown>;
/** "customer.fullName" + filter → { customer: { fullName: filter } }; "people.some.name" works the same way. */
const at = (path: string, f: Text): Where => path.split('.').reduceRight<unknown>((inner, key) => ({ [key]: inner }), f) as Where;

/** What one table can be searched by. */
type Fields = {
  /** Reference-number columns, by prefix. */
  numbers?: [RefPrefix, string][];
  /** Names and descriptions. */
  text?: string[];
  /** Plates, part numbers, chassis, staff numbers: also matched without dashes or spaces. */
  codes?: string[];
  /** Phone numbers: matched only when a number is typed. */
  phones?: string[];
  /** Matches found by what a phone or plate says rather than how it was typed (lib/match-keys-server): ready-made conditions. */
  extra?: Where[];
};

/** The OR list for one table under this plan; empty = the table cannot match, so it is not asked. */
function conditions(plan: SearchPlan, f: Fields, hidePrivate: boolean): Where[] {
  const out: Where[] = [];
  // A private customer (and their vehicle) is found only by someone who may find them: a name, a phone, a plate or a VIN never matches them for anyone else.
  const guard = (field: string, w: Where): Where => {
    if (!hidePrivate) return w;
    if (field.startsWith('customer.')) return { AND: [w, { customer: { isPrivate: false } }] };
    if (field.startsWith('vehicle.')) return { AND: [w, { vehicle: { isPrivate: false } }] };
    return w;
  };
  for (const [prefix, column] of f.numbers ?? []) for (const nf of numberFilters(plan, prefix)) out.push({ [column]: nf });
  const m = (field: string, value = plan.q) => at(field, plan.short ? { startsWith: value, mode: 'insensitive' } : { contains: value, mode: 'insensitive' });
  if (plan.textScope === 'all') for (const field of f.text ?? []) out.push(guard(field, m(field)));
  if (plan.textScope !== 'none') {
    for (const field of f.codes ?? []) for (const form of plan.codeForms) out.push(guard(field, m(field, form)));
    for (const field of f.phones ?? []) for (const p of plan.phones) out.push(guard(field, at(field, { contains: p })));
    out.push(...(f.extra ?? []));
  }
  return out;
}

/**
 * The header's master search: every module at once, grouped, each hit a
 * direct link to the record. The query is planned first (lib/search-plan.ts)
 * so only the tables that could hold an answer are asked: "VX" asks the
 * vehicle exits (and names), "000012" asks every reference number, "Ada"
 * asks names. Each is a small query of at most 5 rows, all in parallel.
 *
 * A record type is searched only for people who may open its page, with the
 * same branch and organisation reach as that page; each page still checks
 * again when opened. Search never shows more than the pages would.
 */
export async function globalSearch(raw: string): Promise<SearchGroup[]> {
  const reveal = await canRevealPrivate();
  const hidePrivate = !(await canFindPrivate());
  const user = await requireUser();
  // The records and pages of modules and features this edition switches off are not searched (lib/modules.ts).
  const storeOn = moduleIsOn('inventory');
  const warrantyOn = moduleIsOn('warranty');
  const plantOn = moduleIsOn('plant');
  const eprOn = featureOn('externalProcurement');
  const off = EDITION_PREFIXES.filter((e) => (e.module ? !moduleIsOn(e.module) : e.feature ? !featureOn(e.feature) : false)).flatMap((e) => e.prefixes);
  const plan = withoutPrefixes(planSearch(typeof raw === 'string' ? raw : ''), off);
  if (plan.kind === 'empty') return [];
  const { take } = plan;
  const principal = await getPrincipal();
  const allowed = (key: PermissionKey) => decide(principal, key).allowed;
  const any = (keys: PermissionKey[]) => keys.some(allowed);
  const lower = plan.q.toLowerCase();
  const pages: SearchHit[] = [
    ...navigationFor(principal, await getBranchView().catch(() => ({}))).filter((x) => x.status === 'LIVE' && x.name.toLowerCase().includes(lower)).map((x) => ({ label: x.name, sub: 'Module', href: x.href })),
    // Someone who can open Customers (CRM) goes straight there, not through the old workshop address.
    ...MORE_PAGES.filter((x) => (!x.module || moduleIsOn(x.module)) && (!x.feature || featureOn(x.feature)) && x.label.toLowerCase().includes(lower) && (!x.needs || any(x.needs)) && pageOpens(x.href, allowed, principal)).map(({ label, href }) => ({ label, sub: 'Page', href: href === '/workshop/customers' && allowed('crm.view') ? '/crm' : href })),
  ].filter((x, i, all) => all.findIndex((y) => y.href === x.href) === i).slice(0, 6);

  // Reach, per module: the same filters the lists and record pages use. null = may not open this type.
  const reachAny = async (keys: PermissionKey[]): Promise<Where | null> => {
    const open = keys.filter(allowed);
    if (!open.length) return null;
    const reaches = await Promise.all(open.map((k) => reachWhere(k, { lens: false })));
    return reaches.some((r) => r.branchId === undefined) ? {} : { OR: reaches };
  };
  const canWorkshop = allowed('workshop.view');
  // What the search may show follows what the pages open: vehicles and customers only to those who hold their lists,
  // money only with the money permission, phone numbers only with the contact permission.
  const access = await vehicleAccess();
  const mayMoney = allowed('workshop.job_card.money');
  const mayContact = allowed('workshop.customer.contact');
  const [jobReach, storeReach, securityReach, roadTestReach, deliveryReach, contractorReach, prsReach, eprReach, grnReach, refundReach] = await Promise.all([
    // Job Cards and Vehicle Services: a technician finds only the jobs assigned to them.
    canWorkshop && allowed('workshop.job_card.view') ? assignedJobReach({ lens: false }) : null,
    storeOn ? reachAny(['store.view']) : null,
    reachAny(['security.view']),
    reachAny(['security.view', 'workshop.job_card.view']),
    // Deliveries: the security desk, and the Store's receivers where this edition has a store.
    reachAny(storeOn ? ['security.view', 'store.grn.record'] : ['security.view']),
    reachAny(['security.view', 'security.pass.approve']),
    canWorkshop && storeOn ? reachAny(['workshop.job_card.view', 'store.view']) : null,
    // Purchase Requests: those who work them, on the jobs they can open (jobReach).
    canWorkshop && eprOn && any(PURCHASE_REQUEST_KEYS) ? assignedJobReach({ lens: false }).then((r) => ({ jobCard: r })) : null,
    storeOn && any(STORE_COST_PERMISSIONS) ? firstReach(STORE_COST_PERMISSIONS) : null,
    canWorkshop && mayMoney && allowed('workshop.job_card.view') ? jobOrServiceReach() : null,
  ]);
  // The people a security record is about (requester, host, people on a pass) see it, inside their organisation.
  const ownOrg: Where = principal.orgBranchIds ? { branchId: { in: principal.orgBranchIds } } : {};
  const mine = (...people: Where[]): Where => ({ AND: [ownOrg, { OR: people }] });
  const either = (reach: Where | null, own: Where): Where => (reach ? { OR: [reach, own] } : own);
  const passReach = either(securityReach, mine({ requestedById: user.id }, { people: { some: { userId: user.id } } }));
  const visitReach = either(securityReach, mine({ hostUserId: user.id }));
  const ctrReach = either(contractorReach, mine({ hostUserId: user.id }, { requestedById: user.id }));
  // Appointments: this organisation's, on calendars this person may use or meetings they are in.
  const sched = await getSchedulingAccess().catch(() => null);
  const apptReach: Where | null = sched
    ? { AND: [await partsOfMyOrganisation(), sched.isAdmin ? {} : { OR: [{ ownerId: { in: sched.owners.map((o) => o.id) } }, { createdById: user.id }, { participants: { some: { userId: user.id } } }] }] }
    : null;
  const [mineOrg, owned] = await Promise.all([orgWhere(), orgOwned()]);
  // A technician finds only the vehicles and customers on the jobs assigned to them.
  // The same fence for the lookups by VIN and by another system's number: a private customer's records are not found by them either.
  const mineOrgFindable: Where = hidePrivate ? { ...mineOrg, isPrivate: false } : mineOrg;
  const onMine = await onMyJobsOnly();
  const me = await prisma.user.findUnique({ where: { id: user.id }, select: { organisationId: true } });
  // Staff: same organisation; the platform team is never listed to organisations.
  const staffReach = { ...(me?.organisationId ? { organisationId: me.organisationId } : {}), ...(principal.isSuperAdmin ? {} : { roles: { none: { role: { isSuperAdmin: true } } } }) };
  const sameOrg = { organisationId: me?.organisationId ?? '__none__' };
  const canCustomers = VEHICLE_RECORD_KEYS.some(allowed);
  const canWarranty = warrantyOn && allowed('warranty.view');
  const canStructure = allowed('admin.structure.manage');
  // Support tickets: the inbox's own fence (organisation + branch reach; website enquiries are the organisation's).
  const supportReach: Where | null = allowed('support.tickets.manage') ? (await fenceStaffHelp(ticketReachWhere(await reachWhere('support.tickets.manage', { lens: false }), await myOrganisationId()))) : null;

  // A phone or a plate typed in another spacing ("08037911001" for "0803 791 1001", "LAG456KJ" for "LAG 456 KJ") still finds its record.
  const keyOrg = await myOrganisationId();
  const [phoneIds, plateIds] = plan.textScope === 'none' ? [[], []] : await Promise.all([
    looksLikePhone(plan.q) ? customerIdsByPhone(plan.q, keyOrg, !hidePrivate).catch(() => [] as string[]) : [],
    /^[A-Za-z0-9 -]+$/.test(plan.q) && plateKey(plan.q).length >= 3 ? vehicleIdsByPlate(plan.q, keyOrg, !hidePrivate).catch(() => [] as string[]) : [],
  ]);
  // The MD finds a private customer by their number: "P-0001".
  const privateNo = !hidePrivate ? /^p-?(\d{1,6})$/i.exec(plan.q.trim()) : null;
  const byPrivateNumber: Where[] = privateNo ? [{ isPrivate: true, privateNumber: Number(privateNo[1]) }] : [];
  const byPhone = (field: 'customerId' | 'id'): Where[] => (phoneIds.length ? [{ [field]: { in: phoneIds } }] : []);
  const byPlate = (field: 'vehicleId' | 'id'): Where[] => (plateIds.length ? [{ [field]: { in: plateIds } }] : []);

  // At most 4 lookups at once: one search never takes every database connection from the pages around it.
  let running = 0;
  const waiting: (() => void)[] = [];
  const slot = async <T,>(fn: () => Promise<T>): Promise<T> => {
    if (running >= 4) await new Promise<void>((r) => waiting.push(r));
    running += 1;
    try { return await fn(); } finally { running -= 1; waiting.shift()?.(); }
  };

  /** Runs one table's search when the person may open it and the query can match it. */
  function find<T>(reach: Where | null | false, fields: Fields, run: (where: Where) => Promise<T[]>): Promise<T[]> {
    if (!reach) return Promise.resolve([]);
    const or = conditions(plan, fields, hidePrivate);
    if (!or.length) return Promise.resolve([]);
    return slot(() => run({ AND: [reach, { OR: or }] })).catch(() => [] as T[]);
  }
  const W = <T,>(w: Where) => w as T;
  const newest = { createdAt: 'desc' } as const;

  const [jcs, svs, prs, eprs, grns, refunds, invoices, receipts, creditNotes, warranties, claims, visits, passes, exits, tests, incidents, deliveries, contractors, appts, broadcasts, tickets, imports, exportJobs, dataRequests, pdis, kits, shipments, defects, audits, vehicles, customers, parts, policies, providers, rooms, branches, departments, staff] = await Promise.all([
    find(jobReach, { numbers: [['JC', 'jobNumber']], text: ['customer.fullName', 'customer.customerCompany.companyName'], codes: ['vehicle.plateNumber', 'vehicle.workshopNumber'], phones: mayContact ? ['customer.phone'] : [], extra: [...(mayContact ? byPhone('customerId') : []), ...byPlate('vehicleId')] },
      (w) => prisma.jobCard.findMany({ where: W<Prisma.JobCardWhereInput>(w), take, orderBy: newest, select: { id: true, branchId: true, jobNumber: true, status: true, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } }, vehicle: { select: { workshopNumber: true, isPrivate: true, plateNumber: true } } } })),
    find(jobReach, { numbers: [['SV', 'serviceNumber']], text: ['customer.fullName'], codes: ['vehicle.plateNumber', 'vehicle.workshopNumber'], phones: mayContact ? ['customer.phone'] : [], extra: [...(mayContact ? byPhone('customerId') : []), ...byPlate('vehicleId')] },
      (w) => prisma.vehicleService.findMany({ where: W<Prisma.VehicleServiceWhereInput>(w), take, orderBy: newest, select: { id: true, branchId: true, serviceNumber: true, status: true, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } }, vehicle: { select: { workshopNumber: true, isPrivate: true, plateNumber: true } } } })),
    find(prsReach, { numbers: [['PRS', 'referenceNumber']] },
      (w) => prisma.partRequestSlip.findMany({ where: W<Prisma.PartRequestSlipWhereInput>(w), take, orderBy: newest, select: { id: true, branchId: true, referenceNumber: true, status: true, jobCard: { select: { jobNumber: true } }, vehicleService: { select: { serviceNumber: true } } } })),
    find(eprReach, { numbers: [['EPR', 'referenceNumber']], text: ['description'] },
      (w) => prisma.externalProcurementRequest.findMany({ where: W<Prisma.ExternalProcurementRequestWhereInput>(w), take, orderBy: newest, select: { id: true, branchId: true, referenceNumber: true, status: true, description: true } })),
    find(grnReach, { numbers: [['GRN', 'referenceNumber']], text: ['supplierName'] },
      (w) => prisma.goodsReceipt.findMany({ where: W<Prisma.GoodsReceiptWhereInput>(w), take, orderBy: { receivedAt: 'desc' }, select: { id: true, referenceNumber: true, supplierName: true } })),
    find(refundReach, { numbers: [['RF', 'referenceNumber']], text: ['paidToName'] },
      (w) => prisma.refund.findMany({ where: W<Prisma.RefundWhereInput>(w), take, orderBy: { recordedAt: 'desc' }, select: { referenceNumber: true, paidToName: true, jobCard: { select: { id: true, jobNumber: true, branchId: true } }, vehicleService: { select: { id: true, serviceNumber: true, branchId: true } } } })),
    // Invoices and receipts: within reach of their Job Card's branch, like the Job Card itself.
    find(mayMoney && jobReach && { jobCard: jobReach }, { numbers: [['INV', 'invoiceNumber']] },
      (w) => prisma.invoice.findMany({ where: W<Prisma.InvoiceWhereInput>(w), take, orderBy: { issuedAt: 'desc' }, select: { invoiceNumber: true, branchId: true, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } }, jobCard: { select: { id: true, jobNumber: true } } } })),
    find(mayMoney && jobReach && { jobCard: jobReach }, { numbers: [['RCT', 'receiptNumber']] },
      (w) => prisma.payment.findMany({ where: W<Prisma.PaymentWhereInput>(w), take, orderBy: { recordedAt: 'desc' }, select: { receiptNumber: true, amount: true, jobCard: { select: { id: true, jobNumber: true, branchId: true } } } })),
    // Stage 4: credit notes, within reach of their invoice's Job Card.
    find(mayMoney && jobReach && { invoice: { jobCard: jobReach } }, { numbers: [['CN', 'creditNoteNumber']] },
      (w) => prisma.creditNote.findMany({ where: W<Prisma.CreditNoteWhereInput>(w), take, orderBy: { requestedAt: 'desc' }, select: { creditNoteNumber: true, amount: true, invoice: { select: { invoiceNumber: true, branchId: true, jobCard: { select: { id: true, jobNumber: true } } } } } })),
    find(canWarranty && { customer: mineOrg }, { numbers: [['WR', 'warrantyNumber']], text: ['subjectDescription', 'customer.fullName'], codes: ['vehicle.plateNumber', 'vehicle.workshopNumber'] },
      (w) => prisma.warranty.findMany({ where: W<Prisma.WarrantyWhereInput>(w), take, orderBy: newest, select: { id: true, warrantyNumber: true, subjectDescription: true } })),
    find(canWarranty && { customer: mineOrg }, { numbers: [['WC', 'claimNumber']], text: ['customer.fullName', 'causalPart'], codes: ['causalPartNumber', 'providerReference'] },
      (w) => prisma.warrantyClaim.findMany({ where: W<Prisma.WarrantyClaimWhereInput>(w), take, orderBy: newest, select: { id: true, claimNumber: true, status: true, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } } } })),
    find(visitReach, { numbers: [['VIS', 'visitNumber'], ['VP', 'passNumber']], text: ['visitorName', 'company'], codes: ['vehiclePlate'], phones: ['phone'] },
      (w) => prisma.visit.findMany({ where: W<Prisma.VisitWhereInput>(w), take, orderBy: newest, select: { id: true, branchId: true, hostUserId: true, visitNumber: true, passNumber: true, visitorName: true, company: true } })),
    find(passReach, { numbers: [['EP', 'passNumber']], text: ['reason', 'people.some.name'] },
      (w) => prisma.exitPass.findMany({ where: W<Prisma.ExitPassWhereInput>(w), take, orderBy: newest, select: { id: true, branchId: true, requestedById: true, people: { select: { userId: true } }, passNumber: true, status: true, requestedBy: { select: { fullName: true } } } })),
    find(securityReach, { numbers: [['VX', 'exitNumber']], text: ['driverName'], codes: ['vehicle.plateNumber', 'vehicle.workshopNumber'] },
      (w) => prisma.vehicleGateExit.findMany({ where: W<Prisma.VehicleGateExitWhereInput>(w), take, orderBy: newest, select: { id: true, branchId: true, exitNumber: true, vehicle: { select: { workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true } } } })),
    find(roadTestReach, { numbers: [['RT', 'permitNumber']], text: ['purpose'], codes: ['vehicle.plateNumber', 'vehicle.workshopNumber'] },
      (w) => prisma.roadTestPermit.findMany({ where: W<Prisma.RoadTestPermitWhereInput>(w), take, orderBy: newest, select: { id: true, branchId: true, permitNumber: true, status: true, vehicle: { select: { workshopNumber: true, isPrivate: true, plateNumber: true } } } })),
    find(securityReach, { numbers: [['INC', 'incidentNumber']], text: ['type', 'location'], codes: ['vehiclePlate'] },
      (w) => prisma.securityIncident.findMany({ where: W<Prisma.SecurityIncidentWhereInput>(w), take, orderBy: newest, select: { id: true, branchId: true, incidentNumber: true, type: true } })),
    find(deliveryReach, { numbers: [['DLV', 'deliveryNumber']], text: ['supplierName', 'driverName'], codes: ['reference', 'vehiclePlate'], phones: ['driverPhone'] },
      (w) => prisma.gateDelivery.findMany({ where: W<Prisma.GateDeliveryWhereInput>(w), take, orderBy: newest, select: { id: true, branchId: true, deliveryNumber: true, supplierName: true } })),
    find(ctrReach, { numbers: [['CTR', 'passNumber']], text: ['company', 'leadName'], phones: ['phone'] },
      (w) => prisma.contractorPass.findMany({ where: W<Prisma.ContractorPassWhereInput>(w), take, orderBy: newest, select: { id: true, branchId: true, hostUserId: true, requestedById: true, passNumber: true, company: true } })),
    find(apptReach, { numbers: [['APT', 'appointmentNumber']], text: ['title'] },
      (w) => prisma.appointment.findMany({ where: W<Prisma.AppointmentWhereInput>(w), take, orderBy: { startsAt: 'desc' }, select: { id: true, appointmentNumber: true, title: true } })),
    find(allowed('notifications.broadcast.send') && sameOrg, { numbers: [['BC', 'broadcastNumber']], text: ['title'] },
      (w) => prisma.broadcast.findMany({ where: W<Prisma.BroadcastWhereInput>(w), take, orderBy: newest, select: { id: true, broadcastNumber: true, title: true } })),
    find(supportReach, { numbers: [['SUP', 'number']], text: ['contactName', 'subject'], phones: ['contactPhone'] },
      (w) => prisma.supportTicket.findMany({ where: W<Prisma.SupportTicketWhereInput>(w), take, orderBy: newest, select: { id: true, number: true, contactName: true, status: true } })),
    // Imports (Data Exchange): the people who prepare or approve them, in their own organisation.
    find((allowed('dataexchange.import.run') || allowed('dataexchange.import.approve')) && sameOrg, { numbers: [['IMP', 'number']], text: ['fileName'] },
      (w) => prisma.importJob.findMany({ where: W<Prisma.ImportJobWhereInput>(w), take, orderBy: newest, select: { id: true, number: true, fileName: true, status: true } })),
    // Exports (Data Exchange): those who export lists, in their own organisation — their own, or everyone's for those who read the audit trail.
    find(allowed('dataexchange.export.run') && { ...sameOrg, ...(allowed('audit.view') ? {} : { createdById: user.id }) }, { numbers: [['EXP', 'number']], text: ['summary'] },
      (w) => prisma.exportJob.findMany({ where: W<Prisma.ExportJobWhereInput>(w), take, orderBy: newest, select: { id: true, number: true, kind: true, format: true } })),
    // Customers' data requests (NDPA 2023): the people who handle them, in their own organisation.
    find(featureOn('dataRequests') && allowed('privacy.requests.manage') && sameOrg, { numbers: [['DR', 'number']] },
      (w) => prisma.dataRequest.findMany({ where: W<Prisma.DataRequestWhereInput>(w), take, orderBy: newest, select: { id: true, number: true, kind: true, status: true } })),
    // Pre-delivery inspections: the plant team, in their own organisation and plant.
    find(plantOn && allowed('plant.view') && { AND: [sameOrg, await plantReach()] }, { numbers: [['PDI', 'number']] },
      (w) => prisma.pdiInspection.findMany({ where: W<Prisma.PdiInspectionWhereInput>(w), take, orderBy: newest, select: { id: true, number: true, status: true, vehicle: { select: { vin: true, modelCode: true } } } })),
    // Kits and shipments arriving at the plant (D2): the plant team, in their own organisation and plant.
    find(plantOn && allowed('plant.view') && { AND: [sameOrg, await plantReach()] }, { numbers: [['KIT', 'number']], codes: ['lotNumber', 'engineNumber'] },
      (w) => prisma.plantKit.findMany({ where: W<Prisma.PlantKitWhereInput>(w), take, orderBy: newest, select: { id: true, number: true, status: true, vin: true, modelCode: true } })),
    find(plantOn && allowed('plant.view') && { AND: [sameOrg, await plantReach()] }, { numbers: [['SHP', 'number']], text: ['supplier'], codes: ['billOfLading', 'sapPurchaseOrder', 'sapInboundDelivery'] },
      (w) => prisma.plantShipment.findMany({ where: W<Prisma.PlantShipmentWhereInput>(w), take, orderBy: newest, select: { id: true, number: true, supplier: true, billOfLading: true } })),
    find(plantOn && allowed('plant.view') && { AND: [sameOrg, await plantReach()] }, { numbers: [['DEF', 'number']], text: ['description'] },
      (w) => prisma.plantDefect.findMany({ where: W<Prisma.PlantDefectWhereInput>(w), take, orderBy: newest, select: { id: true, number: true, plantVehicleId: true, severity: true, status: true, description: true, vehicle: { select: { vin: true } } } })),
    find(plantOn && allowed('plant.view') && { AND: [sameOrg, await plantReach()] }, { numbers: [['QAA', 'number']] },
      (w) => prisma.plantQaAudit.findMany({ where: W<Prisma.PlantQaAuditWhereInput>(w), take, orderBy: newest, select: { id: true, number: true, result: true, demerits: true, vehicle: { select: { vin: true } } } })),
    find(access !== 'none' && { customer: mineOrg, ...(hidePrivate ? { isPrivate: false } : {}), ...(access === 'own-jobs' ? (onMine ?? {}) : {}) }, { text: ['make', 'model'], extra: byPlate('id'), codes: ['plateNumber', 'workshopNumber', 'chassisNumber', 'engineNumber'] },
      (w) => prisma.customerVehicle.findMany({ where: W<Prisma.CustomerVehicleWhereInput>(w), take, select: { id: true, make: true, model: true, plateNumber: true, workshopNumber: true, chassisNumber: true, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } } } })),
    find(canCustomers && mineOrg && { ...mineOrg, ...(hidePrivate ? { isPrivate: false } : {}), ...(onMine && !allowed('crm.view') ? onMine : {}) }, { text: ['fullName', 'email', 'customerCompany.companyName'], phones: ['phone', 'altPhone'], extra: [...byPhone('id'), ...byPrivateNumber] },
      (w) => prisma.customer.findMany({ where: W<Prisma.CustomerWhereInput>(w), take, select: { id: true, fullName: true, title: true, phone: true } })),
    find(storeReach, { text: ['name'], codes: ['partNumber', 'barcode'] },
      (w) => prisma.part.findMany({ where: W<Prisma.PartWhereInput>(w), take, select: { id: true, branchId: true, partNumber: true, name: true } })),
    find(canWarranty && owned, { text: ['name'], codes: ['code'] },
      (w) => prisma.warrantyPolicy.findMany({ where: W<Prisma.WarrantyPolicyWhereInput>(w), take, select: { id: true, name: true, code: true } })),
    find(canWarranty && owned, { text: ['name'] },
      (w) => prisma.warrantyProvider.findMany({ where: W<Prisma.WarrantyProviderWhereInput>(w), take, select: { id: true, name: true } })),
    find(any(['schedule.view', 'schedule.manage']) && ownOrg, { text: ['name'] },
      (w) => prisma.meetingRoom.findMany({ where: W<Prisma.MeetingRoomWhereInput>(w), take, select: { id: true, name: true } })),
    find(canStructure && (mineOrg.organisationId ? { businessUnit: mineOrg } : {}), { text: ['name'] },
      (w) => prisma.branch.findMany({ where: W<Prisma.BranchWhereInput>(w), take, select: { id: true, name: true } })),
    find(canStructure && (mineOrg.organisationId ? { branch: { businessUnit: mineOrg } } : {}), { text: ['name'] },
      (w) => prisma.department.findMany({ where: W<Prisma.DepartmentWhereInput>(w), take, select: { id: true, name: true, branchId: true, branch: { select: { name: true } } } })),
    find(allowed('admin.users.manage') && staffReach, { text: ['fullName', 'email'], codes: ['employeeId'], phones: ['phone'] },
      (w) => prisma.user.findMany({ where: W<Prisma.UserWhereInput>(w), take, select: { id: true, fullName: true, email: true } })),
  ]);

  // A second check per record, with its branch: the same decision its page makes (a
  // department-scoped approver reaches their own branch only, though the query fence is wider).
  const opens = (keys: PermissionKey[], branchId: string | null | undefined) => keys.some((k) => decide(principal, k, { branchId: branchId ?? null }).allowed);
  const JOB: PermissionKey[] = ['workshop.job_card.view'];
  // The rows above were already limited to this person's jobs (a technician: the jobs assigned to them).
  const onlyMine = decide(principal, 'workshop.job_card.view').scope === 'ASSIGNED';
  const opensJob = (branchId: string | null | undefined) => onlyMine || opens(JOB, branchId);
  const SEC: PermissionKey[] = ['security.view'];
  const words = (s: string) => s.toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  const dot = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(' · ') || undefined;
  const canCrm = allowed('crm.view');
  const ref = (prefix: RefPrefix, group: string, hits: SearchHit[]): SearchGroup => ({ group, prefix, hits });
  const groups: SearchGroup[] = [
    { group: 'Pages', hits: pages },
    ref('JC', 'Job Cards', jcs.filter((r) => opensJob(r.branchId)).map((r) => ({ label: r.jobNumber, sub: dot(customerName(r.customer, reveal), vehicleTag(r.vehicle, reveal), words(r.status)), href: referenceUrl('JC', r.id) }))),
    ref('SV', 'Vehicle Services', svs.filter((r) => opensJob(r.branchId)).map((r) => ({ label: r.serviceNumber, sub: dot(customerName(r.customer, reveal), vehicleTag(r.vehicle, reveal), words(r.status)), href: referenceUrl('SV', r.id) }))),
    ref('PRS', 'Parts requests', prs.filter((r) => opens(['workshop.job_card.view', 'store.view'], r.branchId)).map((r) => ({ label: r.referenceNumber, sub: dot(r.jobCard?.jobNumber ?? r.vehicleService?.serviceNumber, words(r.status)), href: referenceUrl('PRS', r.id) }))),
    ref('EPR', 'Purchase Requests', eprs.filter((r) => opens(PURCHASE_REQUEST_KEYS, r.branchId)).map((r) => ({ label: r.referenceNumber, sub: dot(r.description, words(r.status)), href: referenceUrl('EPR', r.id) }))),
    ref('GRN', 'Goods receipts', grns.map((r) => ({ label: r.referenceNumber, sub: r.supplierName, href: referenceUrl('GRN', r.id) }))),
    // A refund opens on its Job Card or Vehicle Service.
    ref('RF', 'Refunds', refunds.flatMap((r) => {
      if (!opensJob(r.jobCard?.branchId ?? r.vehicleService?.branchId)) return [];
      const parent = r.jobCard ? { n: r.jobCard.jobNumber, url: referenceUrl('JC', r.jobCard.id) } : r.vehicleService ? { n: r.vehicleService.serviceNumber, url: referenceUrl('SV', r.vehicleService.id) } : null;
      return parent ? [{ label: r.referenceNumber, sub: dot(`On ${parent.n}`, r.paidToName), href: parent.url }] : [];
    })),
    ref('INV', 'Invoices', invoices.filter((r) => opensJob(r.branchId)).map((r) => ({ label: r.invoiceNumber, sub: dot(`On ${r.jobCard.jobNumber}`, customerName(r.customer, reveal)), href: referenceUrl('JC', r.jobCard.id) }))),
    ref('RCT', 'Receipts', receipts.flatMap((r) => (r.receiptNumber && r.jobCard && opensJob(r.jobCard.branchId) ? [{ label: r.receiptNumber, sub: dot(`On ${r.jobCard.jobNumber}`, `₦${Number(r.amount).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`), href: referenceUrl('JC', r.jobCard.id) }] : []))),
    ref('CN', 'Credit notes', creditNotes.flatMap((r) => (r.creditNoteNumber && opensJob(r.invoice.branchId) ? [{ label: r.creditNoteNumber, sub: dot(`On ${r.invoice.invoiceNumber}`, r.invoice.jobCard.jobNumber), href: `${referenceUrl('JC', r.invoice.jobCard.id)}#invoice` }] : []))),
    ref('WR', 'Warranties', warranties.map((r) => ({ label: r.warrantyNumber, sub: r.subjectDescription, href: referenceUrl('WR', r.id) }))),
    ref('WC', 'Warranty claims', claims.map((r) => ({ label: r.claimNumber, sub: dot(customerName(r.customer, reveal), words(r.status)), href: referenceUrl('WC', r.id) }))),
    ref('VIS', 'Visitors', visits.filter((r) => opens(SEC, r.branchId) || r.hostUserId === user.id).map((r) => ({ label: r.visitNumber, sub: dot(r.visitorName, r.company, r.passNumber ? `Pass ${r.passNumber}` : null), href: referenceUrl('VIS', r.id) }))),
    ref('EP', 'Exit passes', passes.filter((r) => opens(SEC, r.branchId) || r.requestedById === user.id || r.people.some((x) => x.userId === user.id)).map((r) => ({ label: r.passNumber, sub: dot(r.requestedBy?.fullName, words(r.status)), href: referenceUrl('EP', r.id) }))),
    ref('VX', 'Vehicle exits', exits.filter((r) => opens(SEC, r.branchId)).map((r) => ({ label: r.exitNumber, sub: dot([r.vehicle?.make, r.vehicle?.model].filter(Boolean).join(' '), vehicleTag(r.vehicle, reveal)), href: referenceUrl('VX', r.id) }))),
    ref('RT', 'Road tests', tests.filter((r) => opens(['security.view', 'workshop.job_card.view'], r.branchId)).map((r) => ({ label: r.permitNumber, sub: dot(vehicleTag(r.vehicle, reveal), words(r.status)), href: referenceUrl('RT', r.id) }))),
    ref('INC', 'Incidents', incidents.filter((r) => opens(SEC, r.branchId)).map((r) => ({ label: r.incidentNumber, sub: r.type, href: referenceUrl('INC', r.id) }))),
    ref('DLV', 'Deliveries', deliveries.filter((r) => opens(['security.view', 'store.grn.record'], r.branchId)).map((r) => ({ label: r.deliveryNumber, sub: r.supplierName, href: referenceUrl('DLV', r.id) }))),
    ref('CTR', 'Contractors', contractors.filter((r) => opens(['security.view', 'security.pass.approve'], r.branchId) || r.hostUserId === user.id || r.requestedById === user.id).map((r) => ({ label: r.passNumber, sub: r.company, href: referenceUrl('CTR', r.id) }))),
    ref('APT', 'Appointments', appts.map((r) => ({ label: r.appointmentNumber, sub: r.title, href: referenceUrl('APT', r.id) }))),
    ref('BC', 'Broadcasts', broadcasts.map((r) => ({ label: r.broadcastNumber, sub: r.title, href: referenceUrl('BC', r.id) }))),
    ref('SUP', 'Support tickets', tickets.map((r) => ({ label: r.number, sub: dot(r.contactName, words(r.status)), href: referenceUrl('SUP', r.id) }))),
    ref('IMP', 'Imports', imports.map((r) => ({ label: r.number, sub: dot(r.fileName, words(r.status)), href: referenceUrl('IMP', r.id) }))),
    ref('KIT', 'Kits', kits.map((r) => ({ label: r.number, sub: dot(r.vin, r.modelCode, words(r.status)), href: referenceUrl('KIT', r.id) }))),
    ref('DEF', 'Line defects', defects.map((r) => ({ label: r.number, sub: dot(r.vehicle.vin, `${r.severity} · ${r.description}`, words(r.status)), href: referenceUrl('DEF', r.plantVehicleId) }))),
    ref('QAA', 'QA audits', audits.map((r) => ({ label: r.number, sub: dot(r.vehicle.vin, r.result ? `${words(r.result)} · ${r.demerits} demerits` : 'in progress'), href: referenceUrl('QAA', r.id) }))),
    ref('SHP', 'Shipments', shipments.map((r) => ({ label: r.number, sub: dot(r.supplier, r.billOfLading), href: referenceUrl('SHP', r.id) }))),
    ref('PDI', 'Pre-delivery inspections', pdis.map((r) => ({ label: r.number, sub: dot(r.vehicle.vin, r.vehicle.modelCode, words(r.status)), href: referenceUrl('PDI', r.id) }))),
    ref('DR', 'Data requests', dataRequests.map((r) => ({ label: r.number, sub: dot(words(r.kind), words(r.status)), href: referenceUrl('DR', r.id) }))),
    ref('EXP', 'Exports', exportJobs.map((r) => ({ label: r.number, sub: dot(words(r.kind.replace(/-/g, ' ')), r.format.toUpperCase()), href: referenceUrl('EXP', r.id) }))),
    // A vehicle with a VIN opens its one page (kit to latest visit); one without opens its workshop record.
    // Only a vehicle the person can open: a person who works their own jobs finds the vehicles on them, by VIN; nobody is given a link that is refused.
    { group: 'Vehicles', hits: vehicles.flatMap((r) => {
      const href = r.chassisNumber && isChassisLike(r.chassisNumber) ? vehiclePagePath(r.chassisNumber) : vehicleHrefFor(access, r);
      return href ? [{ label: [r.make, r.model].filter(Boolean).join(' ') || 'Vehicle', sub: dot(r.plateNumber ?? r.workshopNumber, r.chassisNumber, mayContact || access === 'record' ? (r.customer ? titledName(r.customer) : null) : null), href }] : [];
    }) },
    // The customer's 360° page (CRM), or the Workshop customer list for people without the CRM.
    { group: 'Customers', hits: customers.map((r) => ({ label: titledName(r), sub: mayContact ? r.phone ?? undefined : undefined, href: canCrm ? `/crm/customers/${r.id}` : `/workshop/customers?q=${encodeURIComponent(r.fullName)}` })) },
    { group: 'Parts', hits: parts.filter((r) => opens(['store.view'], r.branchId)).map((r) => ({ label: r.partNumber ?? r.name, sub: r.partNumber ? r.name : undefined, href: `/inventory/parts/${r.id}` })) },
    { group: 'Warranty policies', hits: policies.map((r) => ({ label: r.name, sub: r.code, href: `/warranty/policies/${r.id}` })) },
    { group: 'Warranty providers', hits: providers.map((r) => ({ label: r.name, href: `/warranty/providers/${r.id}` })) },
    { group: 'Meeting rooms', hits: rooms.map((r) => ({ label: r.name, href: '/schedule/rooms' })) },
    { group: 'Branches', hits: branches.map((r) => ({ label: r.name, href: branchDetailsPath(r.id) })) },
    // Departments are edited on their branch's page (one workshop: on Structure).
    { group: 'Departments', hits: departments.map((r) => ({ label: r.name, sub: r.branch?.name, href: featureOn('multiBranch') ? `/branches/${r.branchId}` : '/structure' })) },
    { group: 'Staff', hits: staff.map((r) => ({ label: r.fullName, sub: r.email, href: `/users?q=${encodeURIComponent(r.email)}` })) },
  ];
  // Numbers SAP (or the old system) gave records: every match, labelled with its kind and year.
  // Old-system numbers can look like the start of an EJO reference ("W-2024-0412" after WR-, "C-2026-0184" after CTR-): only a
  // bare prefix ("WR") or a complete EJO reference (WR-2026-000031) skips them.
  const sapFits = plan.kind !== 'prefix' && !(plan.kind === 'reference' && plan.textScope === 'none');
  const sap = !sapFits ? [] : await sapNumberHits(plan.q, { mineOrg: mineOrgFindable, sameOrg, canWorkshop: access === 'record', canJobs: Boolean(jobReach) && !onlyMine, mayMoney, canCrm, canCustomers, storeReach, canSuppliers: storeOn && allowed('store.view'), canWarranty, canUsers: allowed('admin.users.manage'), opens });
  if (sap.length) groups.splice(1, 0, { group: SAP_GROUP, hits: sap });
  // A VIN typed or scanned (a handheld scanner types it): that vehicle first — also before it is sold (plant registers only).
  const vin = plan.kind === 'reference' || plan.kind === 'prefix' ? [] : await vinHits(plan.q, mineOrg, mineOrgFindable, access !== 'none' || canWarranty || (plantOn && allowed('plant.view')), plantOn, access === 'own-jobs' ? onMine : null);
  if (vin.length) groups.splice(1, 0, { group: 'Vehicle (VIN)', hits: vin });
  return groups
    .map((g, i) => ({ g, i, rank: g.group === 'Vehicle (VIN)' ? -60 : g.group === SAP_GROUP ? -50 : groupRank(plan, g.group) }))
    .filter(({ g }) => g.hits.length > 0)
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map(({ g }) => g);
}

/** The group of numbers other systems gave records (an edition without the SAP link: the old system's). */
const SAP_GROUP = featureOn('sap') ? 'SAP numbers' : 'Old-system numbers';

/** The vehicle with exactly this VIN (or chassis number, 11 characters or more), inside the person's organisation. */
/** Plant records: the assembly-plant branches in reach (a record opened from a link is never hidden by the lens). */
const plantReach = async () => (await typedReach('plant.view', AREA_BRANCH_TYPES.plant, { lens: false })).where;

/** `plantOn`: whether this edition has the assembly plant (its registers are asked only then). */
async function vinHits(q: string, mineOrg: Where, findable: Where, mayOpen: boolean, plantOn: boolean, onlyMine: Where | null): Promise<SearchHit[]> {
  const v = normaliseVin(q);
  if (!mayOpen || v.length < 11 || !isChassisLike(v)) return [];
  const [vehicle, record, plant, kit] = await Promise.all([
    prisma.customerVehicle.findFirst({ where: { chassisNumber: { equals: v, mode: 'insensitive' }, customer: findable as Prisma.CustomerWhereInput, ...((onlyMine ?? {}) as Prisma.CustomerVehicleWhereInput) }, select: { make: true, model: true, plateNumber: true } }),
    onlyMine ? null : prisma.vehicleHistoryRecord.findFirst({ where: { ...(mineOrg as { organisationId?: string }), vinKey: v, voidedAt: null }, orderBy: { eventDate: 'desc' }, select: { model: true, kind: true } }),
    !plantOn || onlyMine ? null : prisma.plantVehicle.findFirst({ where: { ...(mineOrg as { organisationId?: string }), vinKey: v }, select: { make: true, modelCode: true, modelName: true } }),
    // A kit not yet released to the line (its vehicle is created on release).
    !plantOn || onlyMine ? null : prisma.plantKit.findFirst({ where: { ...(mineOrg as { organisationId?: string }), vinKey: v, status: { not: 'CANCELLED' } }, orderBy: { createdAt: 'desc' }, select: { modelCode: true } }),
  ]).catch(() => [null, null, null, null] as const);
  if (!vehicle && !record && !plant && !kit) return [];
  const what = vehicle ? [vehicle.make, vehicle.model].filter(Boolean).join(' ') : plant ? `${plant.make} ${plant.modelName ?? plant.modelCode}` : kit ? `${kit.modelCode} kit` : record?.model;
  return [{ label: `VIN ${v}`, sub: [what, vehicle?.plateNumber, vehicle ? null : 'not sold yet'].filter(Boolean).join(' · ') || undefined, href: vehiclePagePath(v) }];
}

/**
 * Records found by a number another system gave them (SAP customer, vehicle
 * (equipment), supplier, material and invoice numbers), each labelled
 * "SAP customer 1000123", "SAP invoice 125262 · 2026"…, within the same
 * reach as the other results. SAP reuses document numbers across company
 * codes and fiscal years: every match is listed; "125262 2026" narrows to one year.
 */
async function sapNumberHits(q: string, ctx: { mineOrg: Where; sameOrg: Where; canWorkshop: boolean; canJobs: boolean; mayMoney: boolean; canCrm: boolean; canCustomers: boolean; storeReach: Where | null; canSuppliers: boolean; canWarranty: boolean; canUsers: boolean; opens: (keys: PermissionKey[], branchId: string | null | undefined) => boolean }): Promise<SearchHit[]> {
  const reveal = await canRevealPrivate();
  const n = sapNumberQuery(q);
  if (!n) return [];
  const ext = { in: n.forms };
  // An edition without the SAP link calls every such number the old system's.
  const label = (src: string | null) => (!featureOn('sap') || (src && src.startsWith('LEGACY')) ? 'Old system' : 'SAP');
  const take = 6;
  const [customers, vehicles, suppliers, parts, invoices, pastJobs, openJobs, warranties, claims, openServices, people] = await Promise.all([
    ctx.canCustomers ? prisma.customer.findMany({ where: { AND: [ctx.mineOrg as Prisma.CustomerWhereInput, { externalId: ext }] }, take, select: { id: true, fullName: true, externalId: true, externalSource: true } }).catch(() => []) : [],
    ctx.canWorkshop ? prisma.customerVehicle.findMany({ where: { customer: ctx.mineOrg as Prisma.CustomerWhereInput, externalId: ext }, take, select: { id: true, make: true, model: true, plateNumber: true, externalId: true, externalSource: true } }).catch(() => []) : [],
    ctx.canSuppliers ? prisma.supplier.findMany({ where: { ...(ctx.sameOrg as Prisma.SupplierWhereInput), externalId: ext }, take, select: { id: true, name: true, externalId: true, externalSource: true } }).catch(() => []) : [],
    ctx.storeReach ? prisma.part.findMany({ where: { AND: [ctx.storeReach as Prisma.PartWhereInput, { externalId: ext }] }, take, select: { id: true, branchId: true, name: true, partNumber: true, externalId: true, externalSource: true, branch: { select: { name: true } } } }).catch(() => []) : [],
    ctx.canCrm && ctx.mayMoney ? prisma.historicalInvoice.findMany({
      where: { ...(ctx.sameOrg as Prisma.HistoricalInvoiceWhereInput), voidedAt: null, invoiceNumber: ext, ...(n.year ? { fiscalYear: n.year } : {}) },
      orderBy: [{ fiscalYear: 'desc' }, { invoiceDate: 'desc' }], take: 10,
      select: { id: true, invoiceNumber: true, fiscalYear: true, companyCode: true, documentType: true, invoiceDate: true, amount: true, externalSource: true, customerId: true },
    }).catch(() => []) : [],
    // Job cards from SAP before EJO (P4), by their 6-digit order number.
    ctx.canWorkshop || ctx.canCrm ? prisma.historicalJob.findMany({
      where: { ...(ctx.sameOrg as Prisma.HistoricalJobWhereInput), voidedAt: null, jobNumber: ext },
      orderBy: [{ openedAt: 'desc' }], take: 10,
      select: { id: true, jobNumber: true, kind: true, openedAt: true, completedAt: true, mileage: true, description: true, totalAmount: true, externalSource: true, customerId: true, vehicleId: true },
    }).catch(() => []) : [],
    // Open job cards brought in at the cut-over (P5): found by the number they had in SAP; they open as EJO job cards.
    ctx.canJobs ? prisma.jobCard.findMany({
      where: { customer: ctx.mineOrg as Prisma.CustomerWhereInput, externalId: ext },
      orderBy: { createdAt: 'desc' }, take: 10,
      select: { id: true, jobNumber: true, externalId: true, externalSource: true, status: true, branchId: true, vehicle: { select: { workshopNumber: true, isPrivate: true, plateNumber: true, make: true, model: true } } },
    }).catch(() => []) : [],
    // Warranties and open claims brought in at the cut-over (P6), by the number they had before EJO.
    ctx.canWarranty ? prisma.warranty.findMany({
      where: { customer: ctx.mineOrg as Prisma.CustomerWhereInput, externalId: ext }, orderBy: { startsAt: 'desc' }, take,
      select: { id: true, warrantyNumber: true, externalId: true, externalSource: true, subjectDescription: true, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } } },
    }).catch(() => []) : [],
    ctx.canWarranty ? prisma.warrantyClaim.findMany({
      where: { customer: ctx.mineOrg as Prisma.CustomerWhereInput, externalId: ext }, orderBy: { failureDate: 'desc' }, take,
      select: { id: true, claimNumber: true, externalId: true, externalSource: true, status: true, causalPart: true, warranty: { select: { warrantyNumber: true } } },
    }).catch(() => []) : [],
    // Services and bookings brought in at the cut-over (P6b), by their old number.
    ctx.canJobs ? prisma.vehicleService.findMany({
      where: { customer: ctx.mineOrg as Prisma.CustomerWhereInput, externalId: ext }, orderBy: { createdAt: 'desc' }, take,
      select: { id: true, serviceNumber: true, externalId: true, externalSource: true, status: true, branchId: true, bookedFor: true, vehicle: { select: { workshopNumber: true, isPrivate: true, plateNumber: true, make: true, model: true } } },
    }).catch(() => []) : [],
    // Colleagues brought in from SAP HR (P7), by their personnel number — for those who manage people.
    ctx.canUsers ? prisma.user.findMany({ where: { ...(ctx.sameOrg as Prisma.UserWhereInput), externalId: ext }, take, select: { id: true, fullName: true, email: true, employeeId: true, externalId: true, externalSource: true } }).catch(() => []) : [],
  ]);
  const names = invoices.length || pastJobs.length ? new Map((await prisma.customer.findMany({ where: { id: { in: [...new Set([...invoices.map((i) => i.customerId), ...pastJobs.map((j) => j.customerId)])] } }, select: { id: true, fullName: true } })).map((c) => [c.id, c.fullName])) : new Map<string, string>();
  const naira = (v: unknown) => `₦${Number(v ?? 0).toLocaleString('en-NG', { maximumFractionDigits: 2 })}`;
  const day = (d: Date) => d.toISOString().slice(0, 10).split('-').reverse().join('/');
  const dot = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(' · ') || undefined;
  return [
    ...customers.map((c) => ({ label: `${label(c.externalSource)} customer ${c.externalId}`, sub: c.fullName, href: ctx.canCrm ? `/crm/customers/${c.id}` : `/workshop/customers?q=${encodeURIComponent(c.fullName)}` })),
    ...vehicles.map((v) => ({ label: `${label(v.externalSource)} vehicle ${v.externalId}`, sub: dot([v.make, v.model].filter(Boolean).join(' '), v.plateNumber), href: `/workshop/vehicles/${v.id}/edit` })),
    ...suppliers.map((x) => ({ label: `${label(x.externalSource)} supplier ${x.externalId}`, sub: x.name, href: `/inventory/suppliers?q=${encodeURIComponent(x.externalId ?? x.name)}` })),
    ...parts.filter((p) => ctx.opens(['store.view'], p.branchId)).map((p) => ({ label: `${label(p.externalSource)} material ${p.externalId}`, sub: dot(p.partNumber, p.name, p.branch?.name), href: `/inventory/parts/${p.id}` })),
    ...invoices.map((i) => ({
      label: `${label(i.externalSource)} invoice ${i.invoiceNumber} · ${i.fiscalYear ?? i.invoiceDate.getUTCFullYear()}`,
      sub: dot(names.get(i.customerId), day(i.invoiceDate), naira(i.amount), i.companyCode ? `company ${i.companyCode}` : null, i.documentType),
      href: `/crm/customers/${i.customerId}?tab=jobs`,
    })),
    ...openJobs.filter((j) => ctx.opens(['workshop.job_card.view'], j.branchId)).map((j) => ({
      label: `${label(j.externalSource)} job card ${j.externalId} → ${j.jobNumber}`,
      sub: dot(j.status.toLowerCase().replace(/_/g, ' '), [j.vehicle.make, j.vehicle.model].filter(Boolean).join(' '), vehicleTag(j.vehicle, reveal)),
      href: `/workshop/job-cards/${j.id}`,
    })),
    ...openServices.filter((x) => ctx.opens(['workshop.job_card.view'], x.branchId)).map((x) => ({
      label: `${label(x.externalSource)} ${x.status === 'SCHEDULED' ? 'booking' : 'service'} ${x.externalId} → ${x.serviceNumber}`,
      sub: dot(x.status === 'SCHEDULED' && x.bookedFor ? `booked ${day(x.bookedFor)}` : x.status.toLowerCase().replace(/_/g, ' '), [x.vehicle.make, x.vehicle.model].filter(Boolean).join(' '), vehicleTag(x.vehicle, reveal)),
      href: `/workshop/vehicle-service/${x.id}`,
    })),
    ...people.map((u) => ({ label: `${label(u.externalSource)} personnel number ${u.externalId}`, sub: dot(u.fullName, u.employeeId), href: `/users?q=${encodeURIComponent(u.email)}` })),
    ...warranties.map((w) => ({ label: `${label(w.externalSource)} warranty ${w.externalId} → ${w.warrantyNumber}`, sub: dot(w.subjectDescription, customerName(w.customer, reveal)), href: `/warranty/${w.id}` })),
    ...claims.map((c) => ({ label: `${label(c.externalSource)} claim ${c.externalId} → ${c.claimNumber}`, sub: dot(c.status.toLowerCase().replace(/_/g, ' '), c.causalPart, c.warranty.warrantyNumber), href: `/warranty/claims/${c.id}` })),
    ...pastJobs.map((j) => ({
      label: `${label(j.externalSource)} job card ${j.jobNumber}${j.kind === 'SERVICE' ? ' · service' : ''}`,
      sub: dot(names.get(j.customerId), day(j.completedAt ?? j.openedAt), j.mileage !== null ? `${j.mileage.toLocaleString('en-NG')} km` : null, ctx.mayMoney && j.totalAmount !== null ? naira(j.totalAmount) : null, j.description),
      href: j.vehicleId && ctx.canWorkshop ? `/workshop/vehicles/${j.vehicleId}/edit#before-ejo` : `/crm/customers/${j.customerId}?tab=jobs`,
    })),
  ];
}

