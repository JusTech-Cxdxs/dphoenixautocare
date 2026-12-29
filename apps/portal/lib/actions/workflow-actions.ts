'use server';

import { allows, jobReach, reachWhere } from '@/lib/authz/server';
import { INVOICE_ISSUE } from '@/lib/authz/catalogue';
import { MD_INSTRUCTION } from '@ejo/utils/document-terms';
import { INVOICE_WAITING, invoiceIssuesItself, isFreeRework } from '@/lib/invoice-gate-core';
import { prisma } from '@ejo/database';
import { requireUser, currentUserIsMasterAdmin, listEligibleManagersForBranch, listEligibleFinanceOfficersForBranch } from './workshop';
import { listEligibleStoreManagersForBranch, listEligibleStoreOfficersForBranch } from './store';
import { featureOn, moduleIsOn } from '@/lib/modules';

export type WorkflowAction = { id: string; title: string; detail: string; url: string; createdAt: Date };

/**
 * Every workflow step that is waiting on THIS person, across Job Cards,
 * Vehicle Services, estimates, store matching, PRS and EPR. Each item is
 * derived from the record's live state, so it stays on the dashboard (and
 * marquee) until the step is done — and disappears the moment it is.
 * Who may act follows the same rule the action itself enforces (supervisor,
 * branch manager, store staff, finance, creator). One parallel round.
 */
export async function getWorkflowActionItems(): Promise<WorkflowAction[]> {
  const user = await requireUser();
  const isMaster = await currentUserIsMasterAdmin();
  // Queried for this person (their jobs, their organisation's branches), not
  // "the newest N platform-wide, then filtered", which drops items on a busy day.
  const T = 300;
  const reach = await reachWhere('workshop.job_card.view', { lens: false });
  // Job Cards and Vehicle Services: only the ones a technician is on (lib/authz/server.ts jobReach).
  const reachJobs = await jobReach({ lens: false });
  const me = (field: 'supervisorId' | 'createdById') => (isMaster ? {} : { [field]: user.id });
  const jc = { select: { id: true, jobNumber: true, branchId: true, supervisorId: true, createdById: true } } as const;
  const sv = { select: { id: true, serviceNumber: true, branchId: true, supervisorId: true, createdById: true } } as const;
  // Store matching and parts requests (the Store) and outside purchases (EPR) only where this edition has them (lib/modules.ts).
  const storeOn = moduleIsOn('inventory'), eprOn = featureOn('externalProcurement');
  const [estSubmitted, estApproved, estToNotify, estMatching, sEstSubmitted, sEstApproved, sEstToNotify, sEstMatching, prs, epr, jcClosed, jcCompleted, svCompleted, svClosed] = await Promise.all([
    prisma.estimate.findMany({ where: { status: 'SUBMITTED', jobCard: { ...reachJobs, ...me('supervisorId') } }, take: T, select: { updatedAt: true, jobCard: jc } }),
    prisma.estimate.findMany({ where: { status: 'APPROVED', jobCard: reachJobs }, take: T, select: { updatedAt: true, jobCard: jc } }),
    prisma.estimate.findMany({ where: { status: 'MANAGER_APPROVED', customerNotifiedAt: null, jobCard: { status: { notIn: ['CHECKED_OUT', 'CANCELLED'] }, directInvoice: false, ...reachJobs, ...me('createdById') } }, take: T, select: { managerApprovedAt: true, jobCard: jc } }),
    storeOn ? prisma.estimate.findMany({ where: { matchingRequestedAt: { not: null }, lineItems: { some: { type: 'STORE_PART', matchedPartId: null } }, jobCard: { status: { notIn: ['CHECKED_OUT', 'CANCELLED'] }, ...reachJobs } }, take: T, select: { matchingRequestedAt: true, jobCard: jc } }) : [],
    prisma.serviceEstimate.findMany({ where: { status: 'SUBMITTED', vehicleService: { ...reachJobs, ...me('supervisorId') } }, take: T, select: { updatedAt: true, vehicleService: sv } }),
    prisma.serviceEstimate.findMany({ where: { status: 'APPROVED', vehicleService: reachJobs }, take: T, select: { updatedAt: true, vehicleService: sv } }),
    prisma.serviceEstimate.findMany({ where: { status: 'MANAGER_APPROVED', customerNotifiedAt: null, vehicleService: { status: { notIn: ['COLLECTED', 'CANCELLED', 'ESCALATED'] }, ...reachJobs, ...me('createdById') } }, take: T, select: { managerApprovedAt: true, vehicleService: sv } }),
    storeOn ? prisma.serviceEstimate.findMany({ where: { matchingRequestedAt: { not: null }, lineItems: { some: { type: 'STORE_PART', matchedPartId: null } }, vehicleService: { status: { notIn: ['COLLECTED', 'CANCELLED', 'ESCALATED'] }, ...reachJobs } }, take: T, select: { matchingRequestedAt: true, vehicleService: sv } }) : [],
    storeOn ? prisma.partRequestSlip.findMany({ where: { status: { in: ['PENDING_HOD_APPROVAL', 'PENDING_STORE_APPROVAL', 'APPROVED'] }, ...reach }, take: T, select: { id: true, referenceNumber: true, status: true, branchId: true, updatedAt: true } }) : [],
    // Purchase Requests (Stage 6): on the jobs this person can open (jobReach).
    eprOn ? prisma.externalProcurementRequest.findMany({ where: { OR: [{ status: { in: ['PENDING_FINANCE_REVIEW', 'PENDING_MANAGER_APPROVAL', 'APPROVED'] } }, { status: 'DISBURSED', actualCost: null }, { excessStatus: 'PENDING' }], jobCard: reachJobs }, take: T, select: { id: true, referenceNumber: true, status: true, branchId: true, updatedAt: true, actualCost: true, excessStatus: true, purchaseType: true } }) : [],
    prisma.jobCard.findMany({ where: { status: 'CLOSED', directInvoice: false, ...reachJobs, ...me('createdById') }, take: T, select: { id: true, jobNumber: true, createdById: true, updatedAt: true } }),
    prisma.jobCard.findMany({ where: { status: 'COMPLETED', ...reachJobs, ...me('supervisorId') }, take: T, select: { id: true, jobNumber: true, supervisorId: true, updatedAt: true } }),
    prisma.vehicleService.findMany({ where: { status: 'COMPLETED', escalatedToJobCardId: null, ...reachJobs, ...me('supervisorId') }, take: T, select: { id: true, serviceNumber: true, supervisorId: true, completedAt: true } }),
    prisma.vehicleService.findMany({ where: { status: 'CLOSED', escalatedToJobCardId: null, ...reachJobs, ...me('createdById') }, take: T, select: { id: true, serviceNumber: true, createdById: true, closedAt: true } }),
  ]);

  // Who counts as manager / finance / store for each branch involved.
  const branches = [...new Set([...estApproved.map((e) => e.jobCard.branchId), ...sEstApproved.map((e) => e.vehicleService.branchId), ...estMatching.map((e) => e.jobCard.branchId), ...sEstMatching.map((e) => e.vehicleService.branchId), ...prs.map((p) => p.branchId)])];
  const roleOf = new Map<string, { manager: boolean; finance: boolean; store: boolean }>();
  await Promise.all(branches.map(async (b) => {
    const [m, f, sm, so] = await Promise.all([
      listEligibleManagersForBranch(b).catch(() => ({ supervisors: [] as { id: string }[] })),
      listEligibleFinanceOfficersForBranch(b).catch(() => ({ supervisors: [] as { id: string }[] })),
      // Who is store staff is asked only where the Store is on.
      storeOn ? listEligibleStoreManagersForBranch(b).catch(() => ({ staff: [] as { id: string }[] })) : { staff: [] as { id: string }[] },
      storeOn ? listEligibleStoreOfficersForBranch(b).catch(() => ({ staff: [] as { id: string }[] })) : { staff: [] as { id: string }[] },
    ]);
    const has = (xs: { id: string }[]) => xs.some((x) => x.id === user.id);
    roleOf.set(b, { manager: isMaster || has(m.supervisors), finance: isMaster || has(f.supervisors), store: isMaster || has([...(sm.staff ?? []), ...(so.staff ?? [])]) });
  }));
  const can = (b: string, r: 'manager' | 'finance' | 'store') => roleOf.get(b)?.[r] ?? isMaster;
  const mine = (id: string | null) => id === user.id || (isMaster && !id);
  const out: WorkflowAction[] = [];
  const jcUrl = (id: string, a: string) => `/workshop/job-cards/${id}#${a}`;
  const svUrl = (id: string, a: string) => `/workshop/vehicle-service/${id}#${a}`;
  const at = (d: Date | null | undefined) => (d ? new Date(d) : new Date());

  for (const e of estSubmitted) if (e.jobCard.supervisorId === user.id || isMaster) out.push({ id: `est-sub-${e.jobCard.id}`, title: `Approve the estimate — ${e.jobCard.jobNumber}`, detail: 'Submitted for your validation as Supervisor.', url: jcUrl(e.jobCard.id, 'estimate'), createdAt: at(e.updatedAt) });
  for (const e of sEstSubmitted) if (e.vehicleService.supervisorId === user.id || isMaster) out.push({ id: `sest-sub-${e.vehicleService.id}`, title: `Approve the estimate — ${e.vehicleService.serviceNumber}`, detail: 'Submitted for your validation as Supervisor.', url: svUrl(e.vehicleService.id, 'estimate'), createdAt: at(e.updatedAt) });
  for (const e of estApproved) if (can(e.jobCard.branchId, 'manager')) out.push({ id: `est-mgr-${e.jobCard.id}`, title: `Final approval of the estimate — ${e.jobCard.jobNumber}`, detail: 'Validated by the Supervisor — needs a Manager.', url: jcUrl(e.jobCard.id, 'estimate'), createdAt: at(e.updatedAt) });
  for (const e of sEstApproved) if (can(e.vehicleService.branchId, 'manager')) out.push({ id: `sest-mgr-${e.vehicleService.id}`, title: `Final approval of the estimate — ${e.vehicleService.serviceNumber}`, detail: 'Validated by the Supervisor — needs a Manager.', url: svUrl(e.vehicleService.id, 'estimate'), createdAt: at(e.updatedAt) });
  for (const e of estToNotify) if (mine(e.jobCard.createdById)) out.push({ id: `est-ntf-${e.jobCard.id}`, title: `Notify the customer — ${e.jobCard.jobNumber}`, detail: 'The estimate is fully approved — send it to the customer.', url: jcUrl(e.jobCard.id, 'estimate'), createdAt: at(e.managerApprovedAt) });
  for (const e of sEstToNotify) if (mine(e.vehicleService.createdById)) out.push({ id: `sest-ntf-${e.vehicleService.id}`, title: `Notify the customer — ${e.vehicleService.serviceNumber}`, detail: 'The estimate is fully approved — send it to the customer.', url: svUrl(e.vehicleService.id, 'estimate'), createdAt: at(e.managerApprovedAt) });
  for (const e of estMatching) if (can(e.jobCard.branchId, 'store')) out.push({ id: `est-match-${e.jobCard.id}`, title: `Match the store parts — ${e.jobCard.jobNumber}`, detail: 'Store matching was requested and some parts are not matched yet.', url: `/inventory/estimate-matching/${e.jobCard.id}`, createdAt: at(e.matchingRequestedAt) });
  for (const e of sEstMatching) if (can(e.vehicleService.branchId, 'store')) out.push({ id: `sest-match-${e.vehicleService.id}`, title: `Match the store parts — ${e.vehicleService.serviceNumber}`, detail: 'Store matching was requested and some parts are not matched yet.', url: `/inventory/service-estimate-matching/${e.vehicleService.id}`, createdAt: at(e.matchingRequestedAt) });
  for (const p of prs) {
    const url = `/workshop/parts-requests/${p.id}`;
    if (p.status === 'PENDING_HOD_APPROVAL' && can(p.branchId, 'manager')) out.push({ id: `prs-hod-${p.id}`, title: `Approve the parts request — ${p.referenceNumber}`, detail: 'Waiting on HOD approval.', url, createdAt: at(p.updatedAt) });
    if (p.status === 'PENDING_STORE_APPROVAL' && can(p.branchId, 'store')) out.push({ id: `prs-store-${p.id}`, title: `Approve and reserve — ${p.referenceNumber}`, detail: 'HOD approved — the Store can approve and reserve the parts.', url, createdAt: at(p.updatedAt) });
    if (p.status === 'APPROVED' && can(p.branchId, 'store')) out.push({ id: `prs-rel-${p.id}`, title: `Release the parts — ${p.referenceNumber}`, detail: 'Approved and reserved — hand the parts over.', url, createdAt: at(p.updatedAt) });
  }
  // Purchase Requests: the same rights the actions check (lib/actions/purchase-requests.ts).
  const eprMay = new Map<string, { review: boolean; approve: boolean; give: boolean; excess: boolean }>();
  await Promise.all([...new Set(epr.map((p) => p.branchId))].map(async (b) => {
    const [review, approve, give, excess] = await Promise.all((['procurement.epr.review', 'procurement.epr.approve', 'procurement.epr.disburse', 'procurement.epr.excess_approve'] as const).map((k) => allows(k, { branchId: b })));
    eprMay.set(b, { review: review!, approve: approve!, give: give!, excess: excess! });
  }));
  for (const p of epr) {
    const url = `/workshop/purchase-requests/${p.id}`;
    const may = eprMay.get(p.branchId);
    if (!may) continue;
    if (p.status === 'PENDING_FINANCE_REVIEW' && may.review) out.push({ id: `epr-fin-${p.id}`, title: `Check the Purchase Request — ${p.referenceNumber}`, detail: 'Finance check, then it goes to the MD.', url, createdAt: at(p.updatedAt) });
    if (p.status === 'PENDING_MANAGER_APPROVAL' && may.approve) out.push({ id: `epr-mgr-${p.id}`, title: `Approve the Purchase Request — ${p.referenceNumber}`, detail: 'Waiting for the MD to approve.', url, createdAt: at(p.updatedAt) });
    if (p.status === 'APPROVED' && may.give) out.push({ id: `epr-pay-${p.id}`, title: `Give the cash — ${p.referenceNumber}`, detail: 'Approved: give the cash and print the Purchase Slip.', url, createdAt: at(p.updatedAt) });
    if (p.status === 'DISBURSED' && p.actualCost === null && may.give) out.push({ id: `epr-ret-${p.id}`, title: `Retire the purchase — ${p.referenceNumber}`, detail: 'Record what was spent, the change and the receipt.', url, createdAt: at(p.updatedAt) });
    if (p.excessStatus === 'PENDING' && may.excess) out.push({ id: `epr-exc-${p.id}`, title: `Spent more than given — ${p.referenceNumber}`, detail: 'The cost is above the cash given: the MD approves or declines.', url, createdAt: at(p.updatedAt) });
  }
  for (const j of jcCompleted) if (j.supervisorId === user.id || isMaster) out.push({ id: `jc-ready-${j.id}`, title: `Mark ready for collection — ${j.jobNumber}`, detail: 'The work is completed.', url: jcUrl(j.id, 'status'), createdAt: at(j.updatedAt) });
  for (const v of svCompleted) if (v.supervisorId === user.id || isMaster) out.push({ id: `sv-ready-${v.id}`, title: `Mark ready for collection — ${v.serviceNumber}`, detail: 'The service is completed.', url: svUrl(v.id, 'status'), createdAt: at(v.completedAt) });
  for (const j of jcClosed) if (mine(j.createdById)) out.push({ id: `jc-out-${j.id}`, title: `Check the vehicle out — ${j.jobNumber}`, detail: 'Closed by the Manager — release the vehicle to the customer.', url: jcUrl(j.id, 'status'), createdAt: at(j.updatedAt) });
  // Stage 5 (N3): a finished job whose invoice issues itself but was not issued (its step was taken by someone with
  // invoices switched off): on the list of the MD and of those who issue invoices, until it is issued.
  if (await allows(INVOICE_ISSUE)) {
    const waiting = await prisma.jobCard.findMany({
      // Still in the workshop (a vehicle never leaves without its invoice; older jobs from before invoices are not listed).
      where: { status: { in: ['COMPLETED', 'READY_FOR_COLLECTION'] }, invoice: null, estimate: { status: 'MANAGER_APPROVED' }, AND: [{ OR: [{ estimate: { customerApprovedAt: { not: null } } }, { continuedWithoutCustomerHow: MD_INSTRUCTION }] }, reachJobs] },
      orderBy: { updatedAt: 'desc' }, take: T,
      select: { id: true, jobNumber: true, status: true, reworkOfId: true, reworkCharge: true, updatedAt: true, continuedWithoutCustomerHow: true, estimate: { select: { customerApprovedAt: true, customerApprovedVia: true } } },
    });
    for (const j of waiting) {
      // Done on the MD's instruction: no price was agreed, so its invoice is prepared by a person, never by itself.
      const toPrepare = j.continuedWithoutCustomerHow === MD_INSTRUCTION && !j.estimate?.customerApprovedAt && !isFreeRework({ reworkOfId: j.reworkOfId, reworkCharge: j.reworkCharge ? String(j.reworkCharge) : null });
      if (!toPrepare && !invoiceIssuesItself({ status: String(j.status), reworkOfId: j.reworkOfId, reworkCharge: j.reworkCharge ? String(j.reworkCharge) : null, invoiced: false, estimate: j.estimate })) continue;
      out.push({ id: `jc-inv-${j.id}`, title: `${INVOICE_WAITING} — ${j.jobNumber}`, detail: toPrepare ? 'The work is finished: prepare its invoice from the work done.' : 'The work is finished: issue its invoice.', url: jcUrl(j.id, 'invoice'), createdAt: at(j.updatedAt) });
    }
  }
  for (const v of svClosed) if (mine(v.createdById)) out.push({ id: `sv-out-${v.id}`, title: `Check the vehicle out — ${v.serviceNumber}`, detail: 'Closed by the Manager — release the vehicle to the customer.', url: svUrl(v.id, 'status'), createdAt: at(v.closedAt) });
  return out;
}
