'use server';

import { randomBytes } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { prisma } from '@ejo/database';
import { photoStorage, putPhoto } from '@ejo/utils/photo-storage';
import { allows, authorize, authorizeOnJobCard, jobReach, refuse, refuseDuringAssist, seeJobCard, NOT_AVAILABLE } from '@/lib/authz/server';
import { PURCHASE_REQUEST_KEYS as PURCHASE_KEYS, type PermissionKey } from '@/lib/authz/catalogue';
import { writeAuditLog } from '@/lib/workshop-core';
import { syncJobPartsStatus } from '@/lib/job-parts-status';
import { logError } from '@/lib/errors';
import { canFindPrivate } from '@/lib/private-customers';
import { searchRowMatches } from '@/lib/private-mask';
import { pageOf, type Paging } from '@/lib/list-paging';
import { emailColleaguesLater } from '@/lib/workflow-notify';
import { assertJobStillOpen } from '@/lib/sourcing-lifecycle';
import { DIRECT_LABEL, jobLabel, jobRef } from '@/lib/direct-invoice-core';

/**
 * Phase 5: a direct invoice is CLOSED from the start (no workshop steps), yet cash for a part sold on it (bought
 * outside) is raised, approved and given as on any job. Every other finished job takes nothing more.
 */
async function purchasesStillTaken(job: { id: string; directInvoice: boolean }): Promise<void> {
  if (!job.directInvoice) await assertJobStillOpen(prisma, { jobCardId: job.id });
}
import { lockExisting } from '@/lib/integrity';
import { retryOnNumberClash } from '@/lib/integrity-core';
import { lagosYear } from '@/lib/utils/format-date';
import { nairaText } from '@/lib/whatsapp-messages';
import { MAX_PHOTO_BYTES, photoObjectPath, sniffImage } from '@/lib/workshop/photo-rules';
import {
  approveRefusal, changeTopUpRefusal, cleanAmount, cleanMoney, defaultPurchaseType, excessPaymentMethod, excessRefusal, expectedProfit, givenMethodOf, firstStatus, isPurchaseType,
  lineSellingPrice, outstandingOf, purchaseCost, purchaseTypeLabel, raiseCheck, requestProfit, retireCheck, type RequestProfit,
} from '@/lib/purchase-requests/rules';
import { goneAhead, jobLines, lockedLineIds, purchaseById, purchasesAll, purchasesWhere, reconciliationOf, type JobLine, type PurchaseView, type Reconciliation } from '@/lib/purchase-requests/server';
import { requireUser } from './workshop';
import { listJobStaffFor } from './examination';
import { recordSkip } from '@/lib/skips';

/**
 * Stage 6: Purchase Requests: cash for a part bought outside or an outside
 * job, raised from one estimate line the customer has approved.
 *
 *  - Raising one, giving the cash (with who collected it) and retiring it
 *    (what was spent, the change, the receipt): Front Desk or the MD.
 *  - Approving it, raising one before the customer's approval (with a
 *    reason), a cost above the cash given, and the reconciliation: the MD
 *    alone (MD_ONLY_KEYS), checked here on the server.
 *  - Cost prices: staff who may see them (workshop.cost.view), never a
 *    customer and never a technician.
 */

class PurchaseError extends Error {}

async function jobOf(jobCardId: string) {
  return prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      id: true, jobNumber: true, status: true, branchId: true, supervisorId: true, assignedTechnicianId: true, createdById: true, directInvoice: true, invoice: { select: { invoiceNumber: true } },
      branch: { select: { businessUnit: { select: { organisationId: true, organisation: { select: { purchaseFinanceReview: true } } } } } },
    },
  });
}
type Job = NonNullable<Awaited<ReturnType<typeof jobOf>>>;
const rec = (j: Pick<Job, 'branchId' | 'supervisorId' | 'assignedTechnicianId' | 'createdById'>) => ({ branchId: j.branchId, assigneeIds: [j.supervisorId, j.assignedTechnicianId], ownerIds: [j.createdById] });

async function anyAllowed(keys: PermissionKey[], record: ReturnType<typeof rec>): Promise<boolean> {
  for (const k of keys) if (await allows(k, record)) return true;
  return false;
}

/** The request and its job, after checking the person may see the job. */
async function requestWithJob(requestId: string, where: string): Promise<{ r: PurchaseView; job: Job }> {
  const r = await purchaseById(String(requestId ?? ''));
  if (!r) throw new PurchaseError(NOT_AVAILABLE);
  await seeJobCard(r.jobCardId, where);
  const job = await jobOf(r.jobCardId);
  if (!job) throw new PurchaseError(NOT_AVAILABLE);
  return { r, job };
}

async function mdPeople(organisationId: string): Promise<string[]> {
  const rows = await prisma.user.findMany({ where: { organisationId, isActive: true, accountType: 'EMPLOYEE', roles: { some: { role: { slug: 'owner' } } } }, select: { id: true }, take: 25 });
  return rows.map((r) => r.id);
}

/** EJO 100's rule: the job reads "Awaiting parts" while a request on it is open (raised, not yet retired). The request is already saved, so a failure here is only logged. */
async function partsStatus(jobCardId: string): Promise<void> {
  await syncJobPartsStatus(jobCardId).catch((err) => { logError('purchase_request.job_status', err); });
}

function done(jobCardId: string, requestId?: string) {
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  revalidatePath(`/workshop/job-cards/${jobCardId}/purchases`);
  revalidatePath('/workshop/purchase-requests');
  if (requestId) revalidatePath(`/workshop/purchase-requests/${requestId}`);
}

/** EPR-2026-000001: the Purchase Request's number (the same series as before). */
async function nextNumber(db: Pick<typeof prisma, 'externalProcurementRequest'>): Promise<string> {
  const prefix = `EPR-${lagosYear()}-`;
  const latest = await db.externalProcurementRequest.findFirst({ where: { referenceNumber: { startsWith: prefix } }, orderBy: { referenceNumber: 'desc' }, select: { referenceNumber: true } });
  const next = latest ? parseInt(latest.referenceNumber.slice(prefix.length), 10) + 1 : 1;
  return `${prefix}${String(next).padStart(6, '0')}`;
}

/** The line's cost price, from its purchase (what the business stood). */
async function fillLineCost(db: Pick<typeof prisma, 'estimateLineCost'>, lineId: string | null, cost: number, userId: string): Promise<void> {
  if (!lineId) return;
  await db.estimateLineCost.upsert({
    where: { lineItemId: lineId },
    update: { costAmount: cost, source: 'PURCHASE', setById: userId, setAt: new Date() },
    create: { lineItemId: lineId, costAmount: cost, source: 'PURCHASE', setById: userId },
  });
}

// ── Reading ───────────────────────────────────────────────────────────

export type JobPurchases = {
  job: { id: string; jobNumber: string; label: string; status: string; open: boolean };
  /** The job went ahead on its estimate (the customer's approval or a recorded go-ahead): its lines can be bought for. */
  goneAhead: boolean;
  financeReview: boolean;
  lines: (Omit<JobLine, 'cost' | 'costSource'> & { cost: number | null; costSource: string | null; locked: boolean; activeRequestId: string | null })[];
  /** Each request with its profit, which is the MD's alone (finance.profit.view): null for everyone else. */
  requests: (PurchaseView & { profit: RequestProfit | null })[];
  staff: { id: string; fullName: string }[];
  /** reconcile: the MD's profit view (the reconciliation, and profit and margin anywhere on these pages). */
  may: { raise: boolean; override: boolean; approve: boolean; give: boolean; seeCost: boolean; excess: boolean; reconcile: boolean };
};

/** The job's estimate lines and their Purchase Requests (cost prices only for those who may see them). */
export async function getJobPurchases(jobCardId: string): Promise<JobPurchases> {
  await requireUser();
  await seeJobCard(jobCardId, 'getJobPurchases');
  const job = await jobOf(jobCardId);
  if (!job) throw new PurchaseError(NOT_AVAILABLE);
  const r = rec(job);
  const [raise, override, approve, give, seeCost, excess, reconcile] = await Promise.all([
    allows('procurement.epr.request', r), allows('procurement.epr.override', r), allows('procurement.epr.approve', r), allows('procurement.epr.disburse', r),
    allows('workshop.cost.view', r), allows('procurement.epr.excess_approve', r), allows('finance.profit.view', r),
  ]);
  if (!raise && !approve && !give && !seeCost) throw new PurchaseError(NOT_AVAILABLE);
  const [{ lines, estimate }, requests, staff] = await Promise.all([
    jobLines(jobCardId),
    purchasesWhere({ jobCardId }),
    give ? listJobStaffFor(jobCardId) : Promise.resolve([]),
  ]);
  const active = new Map<string, string>();
  for (const q of requests) if (q.lineId && q.status !== 'REJECTED' && !active.has(q.lineId)) active.set(q.lineId, q.id);
  return {
    job: { id: job.id, jobNumber: job.jobNumber, label: jobLabel(job), status: job.status, open: job.directInvoice || !['CANCELLED', 'CLOSED', 'CHECKED_OUT'].includes(job.status) },
    goneAhead: job.directInvoice || goneAhead(estimate),
    financeReview: job.branch.businessUnit.organisation.purchaseFinanceReview,
    lines: lines.map((l) => ({ ...l, cost: seeCost ? l.cost : null, costSource: seeCost ? l.costSource : null, locked: active.has(l.id), activeRequestId: active.get(l.id) ?? null })),
    requests: requests.map((q) => ({ ...q, sellingPrice: seeCost ? q.sellingPrice : null, profit: reconcile ? requestProfit(q) : null })),
    staff: staff.map((s) => ({ id: s.id, fullName: s.fullName })),
    may: { raise, override, approve, give, seeCost, excess, reconcile },
  };
}

/** One Purchase Request, for those who work them. */
export async function getPurchaseRequest(requestId: string): Promise<{ r: PurchaseView; staff: { id: string; fullName: string }[]; may: JobPurchases['may'] & { review: boolean }; financeReview: boolean; expected: { profit: number; margin: number | null } | null; profit: RequestProfit | null }> {
  await requireUser();
  const { r, job } = await requestWithJob(requestId, 'getPurchaseRequest');
  const record = rec(job);
  if (!(await anyAllowed(PURCHASE_KEYS, record))) throw new PurchaseError(NOT_AVAILABLE);
  const [raise, override, approve, give, seeCost, excess, reconcile, review] = await Promise.all([
    allows('procurement.epr.request', record), allows('procurement.epr.override', record), allows('procurement.epr.approve', record), allows('procurement.epr.disburse', record),
    allows('workshop.cost.view', record), allows('procurement.epr.excess_approve', record), allows('finance.profit.view', record), allows('procurement.epr.review', record),
  ]);
  const staff = give && r.status === 'APPROVED' ? (await listJobStaffFor(job.id)).map((s) => ({ id: s.id, fullName: s.fullName })) : [];
  return {
    r: seeCost ? r : { ...r, sellingPrice: null },
    staff,
    may: { raise, override, approve, give, seeCost, excess, reconcile, review },
    financeReview: job.branch.businessUnit.organisation.purchaseFinanceReview,
    // Profit and margin are the MD's alone: never computed for anyone else, so never sent to their browser.
    expected: reconcile && r.sellingPrice !== null ? expectedProfit({ sellingPrice: r.sellingPrice, amount: r.cashGiven ?? r.amount }) : null,
    profit: reconcile ? requestProfit(r) : null,
  };
}

export type PurchaseListShow = 'waiting' | 'cash' | 'out' | 'all';

/** Purchase Requests on the jobs this person may open. */
type ListedPurchase = PurchaseView & { profit: RequestProfit | null };
/** Phase 4: one page at a time (25 or 50), with a search by reference, job card, plate, customer or what was bought. */
export async function listPurchaseRequests(show: PurchaseListShow = 'waiting', q = '', paging: Paging = { page: 1, size: 25, skip: 0, take: 25 }): Promise<{ rows: { items: ListedPurchase[]; paging: Paging; total: number }; counts: Record<PurchaseListShow, number> }> {
  await requireUser();
  const principalMay = (await Promise.all(PURCHASE_KEYS.map((k) => allows(k)))).some(Boolean);
  if (!principalMay) throw new PurchaseError(NOT_AVAILABLE);
  const [reach, find] = await Promise.all([jobReach(), canFindPrivate()]);
  const all = await purchasesAll({ jobCard: reach });
  const is: Record<PurchaseListShow, (q: PurchaseView) => boolean> = {
    waiting: (q) => q.status === 'PENDING_FINANCE_REVIEW' || q.status === 'PENDING_MANAGER_APPROVAL' || q.excessStatus === 'PENDING',
    cash: (q) => q.status === 'APPROVED',
    out: (q) => q.status === 'DISBURSED' && (!q.retiredAt || q.outstanding > 0),
    all: () => true,
  };
  const [seeCost, seeProfit] = await Promise.all([allows('workshop.cost.view'), allows('finance.profit.view')]);
  // The locked selling price for those who see cost prices; profit only for the MD (finance.profit.view).
  // The search reads what this person is shown: a private client's name only matches for someone who may find them.
  // Each word must match (lib/private-mask searchRowMatches): a private client's request by its own numbers
  // (reference, Job Card, workshop number) or P-number only, for anyone who may not find private clients.
  const words = q.trim().split(/\s+/).filter(Boolean);
  const matches = (r: PurchaseView) => {
    if (!words.length) return true;
    const row = { isPrivate: r.job.private, privateNumber: r.job.privateNumber, own: [r.referenceNumber, r.description, r.job.jobNumber, r.job.ref, r.job.workshopNumber, r.collectedByName], open: [r.job.plate, r.job.vehicle, r.job.customer] };
    return searchRowMatches(q, row, find) || words.every((w) => searchRowMatches(w, row, find));
  };
  const rows = all.filter(is[show]).filter(matches).map((r) => ({ ...r, sellingPrice: seeCost ? r.sellingPrice : null, profit: seeProfit ? requestProfit(r) : null }));
  return { rows: pageOf(rows, paging), counts: { waiting: all.filter(is.waiting).length, cash: all.filter(is.cash).length, out: all.filter(is.out).length, all: all.length } };
}

/** The reconciliation on a job: per line, customer price, cash given, actual cost, change, profit. The MD alone. */
export async function getJobReconciliation(jobCardId: string): Promise<Reconciliation & { jobNumber: string; label: string }> {
  await requireUser();
  await seeJobCard(jobCardId, 'getJobReconciliation');
  await authorizeOnJobCard('finance.profit.view', jobCardId, 'getJobReconciliation');
  const job = await jobOf(jobCardId);
  if (!job) throw new PurchaseError(NOT_AVAILABLE);
  return { ...(await reconciliationOf(jobCardId)), jobNumber: job.jobNumber, label: jobLabel(job) };
}

// ── Raising ───────────────────────────────────────────────────────────

/**
 * Raises a Purchase Request on one estimate line: a part bought outside or
 * an outside job, for the cash asked for. The line's selling price is
 * locked from now on. Before the customer's go-ahead (row 19), the MD or the
 * Front Desk: a warning, recorded with the reason if given. The MD's own
 * request is approved at once; anyone else's waits for the MD.
 */
export async function raisePurchaseRequest(input: { lineItemId: string; purchaseType?: string; amount: unknown; note?: string; overrideReason?: string }): Promise<{ id: string; referenceNumber: string; status: string }> {
  const user = await requireUser();
  const line = await prisma.estimateLineItem.findUnique({
    where: { id: String(input.lineItemId ?? '') },
    select: { id: true, type: true, description: true, quantity: true, exactQuantity: true, unitOfMeasure: true, amount: true, discountAmount: true, billTo: true, estimate: { select: { jobCardId: true, status: true, customerApprovedAt: true, customerApprovedVia: true } } },
  });
  if (!line) throw new PurchaseError(NOT_AVAILABLE);
  const jobCardId = line.estimate.jobCardId;
  await authorizeOnJobCard('procurement.epr.request', jobCardId, 'raisePurchaseRequest');
  const job = await jobOf(jobCardId);
  if (!job) throw new PurchaseError(NOT_AVAILABLE);
  await purchasesStillTaken(job);
  const record = rec(job);
  // A direct invoice is issued at its price (the customer is billed): its lines count as agreed.
  // Row 19: a job continued without the customer (by phone, the MD's instruction, a payment) went ahead too; nothing
  // here stores or words it as the customer's approval.
  const approved = job.directInvoice || goneAhead(line.estimate);
  const mayOverride = await allows('procurement.epr.override', record);
  // Before the go-ahead: a warning gone past (pressing Raise is the one tap), with the reason if one is given.
  const overrideReason = String(input.overrideReason ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const check = raiseCheck({ wentAhead: approved, mayOverride, priced: line.amount !== null });
  if (!check.ok) {
    if (!approved && !mayOverride && line.amount !== null) return refuse('procurement.epr.override', 'raisePurchaseRequest', check.reason);
    throw new PurchaseError(check.reason);
  }
  if (check.override) await refuseDuringAssist('raisePurchaseRequest');
  const amount = cleanAmount(input.amount);
  if (amount === null) throw new PurchaseError('Enter the cash needed, more than ₦0.');
  const type = isPurchaseType(input.purchaseType) ? input.purchaseType : defaultPurchaseType(line.type);
  const note = String(input.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const sellingPrice = lineSellingPrice(line);
  const isMd = await allows('procurement.epr.approve', record);
  const financeReview = job.branch.businessUnit.organisation.purchaseFinanceReview;
  const status = firstStatus({ financeReview, raisedByApprover: isMd });
  const now = new Date();

  const created = await retryOnNumberClash('referenceNumber', () => prisma.$transaction(async (tx) => {
    // With the Job Card locked: a double tap never raises two requests on one line.
    await lockExisting(tx, 'jobCard', [jobCardId]);
    if ((await lockedLineIds([line.id], tx)).size) throw new PurchaseError('This line already has a Purchase Request. Open it from the list below.');
    const referenceNumber = await nextNumber(tx);
    return tx.externalProcurementRequest.create({
      data: {
        referenceNumber, jobCardId, branchId: job.branchId, requestedById: user.id, estimateLineItemId: line.id,
        description: note ? `${line.description}: ${note}` : line.description,
        estimatedAmount: amount, status, purchaseType: type, sellingPrice,
        ...(check.override ? { overrideReason: overrideReason || null, overrideById: user.id, overrideAt: now } : {}),
        ...(status === 'APPROVED' ? { approvedTotal: amount, managerApprovedById: user.id, managerApprovedAt: now, managerNotes: 'Raised by the MD' } : {}),
        lines: { create: [{ estimateLineItemId: line.id, description: line.description, quantity: line.exactQuantity ?? line.quantity, unitOfMeasure: line.unitOfMeasure, amount }] },
      },
      select: { id: true, referenceNumber: true, status: true },
    }).then(async (made) => {
      // Row 19: on the MD's page of skipped steps, in the same transaction.
      if (check.override) await recordSkip(tx, { kind: 'purchase-before-go-ahead', userId: user.id, organisationId: job.branch.businessUnit.organisationId, jobCardId, reason: overrideReason || null, detail: { referenceNumber: made.referenceNumber, line: line.description, amount } });
      return made;
    });
  }));
  const profit = expectedProfit({ sellingPrice, amount });
  await writeAuditLog({
    userId: user.id, action: 'purchase_request.raised', entityType: 'JobCard', entityId: jobCardId,
    metadata: { referenceNumber: created.referenceNumber, type, amount, sellingPrice, expectedProfit: profit.profit, ...(check.override ? { beforeCustomerApproval: true, ...(overrideReason ? { reason: overrideReason } : {}) } : {}) },
  });
  if (status === 'PENDING_MANAGER_APPROVAL') {
    emailColleaguesLater({
      branchId: job.branchId, userIds: await mdPeople(job.branch.businessUnit.organisationId), exceptUserId: user.id,
      path: `/workshop/purchase-requests/${created.id}`, where: 'purchase_request.raised',
      notice: {
        subject: `Purchase Request to approve: ${created.referenceNumber} (${jobLabel(job)})`,
        heading: 'A Purchase Request is waiting for your approval',
        intro: `${purchaseTypeLabel(type)} for ${jobLabel(job)}: ${line.description}.`,
        facts: [['Request', created.referenceNumber], [job.directInvoice ? DIRECT_LABEL : 'Job Card', jobRef(job)], ['Cash asked for', nairaText(amount)], ['Selling price', nairaText(sellingPrice)], ['Expected profit', nairaText(profit.profit)]],
        next: 'Approve it, then Front Desk gives the cash.',
        status: { label: 'Waiting for the MD', tone: 'warning' },
        ctaLabel: 'Open the request',
      },
    });
  }
  await partsStatus(jobCardId);
  done(jobCardId, created.id);
  return created;
}

// ── Deciding (the MD) ─────────────────────────────────────────────────

/** Finance's review, only when "Finance reviews Purchase Requests" is switched on. Then it waits for the MD. */
export async function reviewPurchaseRequest(requestId: string): Promise<void> {
  await refuseDuringAssist('reviewPurchaseRequest');
  const user = await requireUser();
  const { r, job } = await requestWithJob(requestId, 'reviewPurchaseRequest');
  await authorize('procurement.epr.review', rec(job), 'reviewPurchaseRequest', 'Only Finance reviews a Purchase Request.');
  if (!job.branch.businessUnit.organisation.purchaseFinanceReview) throw new PurchaseError('Purchase Requests go straight to the MD here.');
  const moved = await prisma.externalProcurementRequest.updateMany({ where: { id: r.id, status: 'PENDING_FINANCE_REVIEW' }, data: { status: 'PENDING_MANAGER_APPROVAL', financeReviewedById: user.id, financeReviewedAt: new Date() } });
  if (moved.count !== 1) throw new PurchaseError('This request is not waiting for Finance any more. Refresh the page.');
  await writeAuditLog({ userId: user.id, action: 'purchase_request.reviewed', entityType: 'JobCard', entityId: job.id, metadata: { referenceNumber: r.referenceNumber } });
  done(job.id, r.id);
}

/** The MD approves: the cash can then be given. The amount approved is the amount asked for. */
export async function approvePurchaseRequest(requestId: string, note?: string): Promise<void> {
  await refuseDuringAssist('approvePurchaseRequest');
  const user = await requireUser();
  const { r, job } = await requestWithJob(requestId, 'approvePurchaseRequest');
  await authorize('procurement.epr.approve', rec(job), 'approvePurchaseRequest', 'Only the MD approves a Purchase Request.');
  const why = approveRefusal({ mayApprove: true, status: r.status });
  if (why) throw new PurchaseError(why);
  await purchasesStillTaken(job);
  const moved = await prisma.externalProcurementRequest.updateMany({
    where: { id: r.id, status: 'PENDING_MANAGER_APPROVAL' },
    data: { status: 'APPROVED', approvedTotal: r.amount, managerApprovedById: user.id, managerApprovedAt: new Date(), managerNotes: String(note ?? '').trim().slice(0, 300) || null },
  });
  if (moved.count !== 1) throw new PurchaseError('This request was changed by someone else just now. Refresh the page.');
  await writeAuditLog({ userId: user.id, action: 'purchase_request.approved', entityType: 'JobCard', entityId: job.id, metadata: { referenceNumber: r.referenceNumber, amount: r.amount } });
  await partsStatus(job.id);
  emailColleaguesLater({
    branchId: job.branchId, userIds: [r.requestedById], exceptUserId: user.id,
    path: `/workshop/purchase-requests/${r.id}`, where: 'purchase_request.approved',
    notice: {
      subject: `Purchase Request approved: ${r.referenceNumber}`,
      heading: 'The MD approved the Purchase Request',
      intro: `${r.description} for ${jobLabel(job)}.`,
      facts: [['Request', r.referenceNumber], ['Cash to give', nairaText(r.amount)]],
      next: 'Give the cash, choose who collects it and print the Purchase Slip.',
      status: { label: 'Approved', tone: 'success' },
      ctaLabel: 'Open the request',
    },
  });
  done(job.id, r.id);
}

/** The MD turns the request down (before any cash is given), with the reason. The line's price is free again. */
export async function rejectPurchaseRequest(requestId: string, reason: string): Promise<void> {
  await refuseDuringAssist('rejectPurchaseRequest');
  const user = await requireUser();
  const { r, job } = await requestWithJob(requestId, 'rejectPurchaseRequest');
  await authorize('procurement.epr.approve', rec(job), 'rejectPurchaseRequest', 'Only the MD turns down a Purchase Request.');
  const why = String(reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (why.length < 3) throw new PurchaseError('Give the reason for turning it down.');
  const moved = await prisma.externalProcurementRequest.updateMany({
    where: { id: r.id, status: { in: ['PENDING_FINANCE_REVIEW', 'PENDING_MANAGER_APPROVAL', 'APPROVED'] } },
    data: { status: 'REJECTED', rejectedById: user.id, rejectedAt: new Date(), rejectionReason: why, rejectionStage: r.status === 'PENDING_FINANCE_REVIEW' ? 'FINANCE_REVIEW' : 'MANAGER_APPROVAL' },
  });
  if (moved.count !== 1) throw new PurchaseError('The cash has already been given, so this request can no longer be turned down.');
  await writeAuditLog({ userId: user.id, action: 'purchase_request.rejected', entityType: 'JobCard', entityId: job.id, metadata: { referenceNumber: r.referenceNumber, reason: why } });
  emailColleaguesLater({
    branchId: job.branchId, userIds: [r.requestedById], exceptUserId: user.id,
    path: `/workshop/purchase-requests/${r.id}`, where: 'purchase_request.rejected',
    notice: { subject: `Purchase Request turned down: ${r.referenceNumber}`, heading: 'The MD turned down the Purchase Request', intro: `${r.description} for ${jobLabel(job)}. Reason: ${why}`, facts: [['Request', r.referenceNumber]], status: { label: 'Rejected', tone: 'danger' }, ctaLabel: 'Open the request' },
  });
  await partsStatus(job.id);
  done(job.id, r.id);
}

// ── The cash ──────────────────────────────────────────────────────────

const METHODS: Record<string, string> = { CASH: 'Cash', TRANSFER: 'Transfer' };

/**
 * Gives the approved cash: how (cash or transfer) and which member of staff
 * collected it (they hold it until the purchase is retired). The amount is
 * the amount approved, never typed. The Purchase Slip can then be printed.
 */
export async function givePurchaseCash(input: { requestId: string; method: string; collectorId: string; reference?: string }): Promise<void> {
  const user = await requireUser();
  const { r, job } = await requestWithJob(input.requestId, 'givePurchaseCash');
  await authorize('procurement.epr.disburse', rec(job), 'givePurchaseCash', 'Only Front Desk or the MD gives the cash for a Purchase Request.');
  if (r.status !== 'APPROVED') throw new PurchaseError(r.status === 'DISBURSED' ? 'The cash has already been given.' : 'The MD has not approved this request yet.');
  await purchasesStillTaken(job);
  const method = METHODS[String(input.method ?? '').toUpperCase()] ? String(input.method).toUpperCase() : null;
  if (!method) throw new PurchaseError('Choose how the cash was given.');
  const collector = await prisma.user.findFirst({ where: { id: String(input.collectorId ?? ''), organisationId: job.branch.businessUnit.organisationId, accountType: 'EMPLOYEE', isActive: true }, select: { id: true, fullName: true } });
  if (!collector) throw new PurchaseError('Choose who collected the cash.');
  const reference = String(input.reference ?? '').trim().slice(0, 80) || null;
  const amount = r.amount;
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    const moved = await tx.externalProcurementRequest.updateMany({
      where: { id: r.id, status: 'APPROVED' },
      data: { status: 'DISBURSED', disbursedById: user.id, disbursedAt: now, disbursedAmount: amount, paymentMethod: METHODS[method], paymentReference: reference, collectedById: collector.id, collectedByName: collector.fullName },
    });
    if (moved.count !== 1) throw new PurchaseError('The cash was just given by someone else. Refresh the page.');
    await tx.purchaseCashMovement.create({ data: { requestId: r.id, branchId: job.branchId, jobCardId: job.id, kind: 'CASH_GIVEN', amount, personId: collector.id, personName: collector.fullName, method, recordedById: user.id, at: now } });
  });
  await writeAuditLog({ userId: user.id, action: 'purchase_request.cash_given', entityType: 'JobCard', entityId: job.id, metadata: { referenceNumber: r.referenceNumber, amount, method, collectedBy: collector.fullName } });
  await partsStatus(job.id);
  done(job.id, r.id);
}

export type RetireResult = { ok: true; needsMd: boolean } | { ok: false; error: string };

/**
 * Retires the purchase: what was actually spent, the change brought back
 * and, if there is one, a photo of the receipt. The line's cost price is
 * filled from it. A cost above the cash given waits for the MD.
 * FormData: requestId, actualCost, changeReturned, note, photo, width, height.
 */
export async function retirePurchase(f: FormData): Promise<RetireResult> {
  try {
    const user = await requireUser();
    const { r, job } = await requestWithJob(String(f.get('requestId') ?? ''), 'retirePurchase');
    await authorize('procurement.epr.disburse', rec(job), 'retirePurchase', 'Only Front Desk or the MD records what was spent.');
    if (r.status !== 'DISBURSED' || r.cashGiven === null) throw new PurchaseError('The cash has not been given yet.');
    if (r.retiredAt) throw new PurchaseError('This purchase is already retired. Record any further change below.');
    const actualCost = cleanMoney(f.get('actualCost'));
    const changeReturned = cleanMoney(f.get('changeReturned')) ?? 0;
    const check = retireCheck({ cashGiven: r.cashGiven, actualCost, changeReturned });
    if (!check.ok) throw new PurchaseError(check.reason);
    const note = String(f.get('note') ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || null;

    // The receipt photo, if one was taken: stored like the job's other photos, but kept off every photo list (stage PURCHASE).
    let receiptPhotoId: string | null = null;
    const file = f.get('photo');
    if (file instanceof Blob && file.size > 0) {
      const storage = photoStorage();
      if (!storage) throw new PurchaseError('Photo storage is not set up yet. Retire it without the photo.');
      if (file.size > MAX_PHOTO_BYTES) throw new PurchaseError('That photo is too large. Take it again, or choose a smaller one.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const type = sniffImage(bytes);
      if (!type) throw new PurchaseError('That file is not a photo (JPEG, PNG or WebP).');
      const dim = (k: string) => { const n = Number(f.get(k)); return Number.isInteger(n) && n > 0 && n < 20_000 ? n : null; };
      const objectPath = photoObjectPath(job.branch.businessUnit.organisationId, job.id, `${Date.now().toString(36)}-${randomBytes(12).toString('hex')}`, type);
      await putPhoto(storage, objectPath, bytes, type);
      const photo = await prisma.jobCardPhoto.create({ data: { jobCardId: job.id, stage: 'PURCHASE', slot: `purchase-${r.id}`, objectPath, contentType: type, sizeBytes: bytes.length, width: dim('width'), height: dim('height'), caption: `Receipt for ${r.referenceNumber}`, takenById: user.id }, select: { id: true } });
      receiptPhotoId = photo.id;
    }
    const now = new Date();
    await prisma.$transaction(async (tx) => {
      const moved = await tx.externalProcurementRequest.updateMany({
        where: { id: r.id, status: 'DISBURSED', retiredAt: null },
        data: { actualCost, changeReturned, retiredAt: now, retiredById: user.id, receiptPhotoId, retirementNote: note, excessStatus: check.needsMd ? 'PENDING' : null },
      });
      if (moved.count !== 1) throw new PurchaseError('This purchase was just retired by someone else. Refresh the page.');
      if (changeReturned > 0) await tx.purchaseCashMovement.create({ data: { requestId: r.id, branchId: job.branchId, jobCardId: job.id, kind: 'CHANGE_RETURNED', amount: changeReturned, personId: r.collectedById, personName: r.collectedByName, method: 'CASH', recordedById: user.id, at: now } });
      await fillLineCost(tx, r.lineId, purchaseCost({ cashGiven: r.cashGiven!, actualCost: actualCost! }), user.id);
    });
    await writeAuditLog({ userId: user.id, action: 'purchase_request.retired', entityType: 'JobCard', entityId: job.id, metadata: { referenceNumber: r.referenceNumber, cashGiven: r.cashGiven, actualCost, changeReturned, receipt: Boolean(receiptPhotoId), costAboveCash: check.needsMd ? check.excess : 0 } });
    if (check.needsMd) {
      emailColleaguesLater({
        branchId: job.branchId, userIds: await mdPeople(job.branch.businessUnit.organisationId), exceptUserId: user.id,
        path: `/workshop/purchase-requests/${r.id}`, where: 'purchase_request.excess',
        notice: {
          subject: `Cost above the cash given: ${r.referenceNumber} (${jobLabel(job)})`,
          heading: 'A purchase cost more than the cash given',
          intro: `${r.description} for ${jobLabel(job)} cost ${nairaText(actualCost!)}; the cash given was ${nairaText(r.cashGiven)}.`,
          facts: [['Request', r.referenceNumber], ['Above the cash', nairaText(check.excess)], ['Collected by', r.collectedByName ?? 'Not recorded']],
          next: 'Approve the extra (it is paid to the collector) or decline it.',
          status: { label: 'Waiting for the MD', tone: 'warning' },
          ctaLabel: 'Open the request',
        },
      });
    }
    await partsStatus(job.id);
    done(job.id, r.id);
    return { ok: true, needsMd: check.needsMd };
  } catch (err) {
    if (err instanceof PurchaseError) return { ok: false, error: err.message };
    if (err instanceof Error && (err.message === NOT_AVAILABLE || /permission|Only /.test(err.message))) return { ok: false, error: err.message };
    return { ok: false, error: 'This could not be saved. Try again.' };
  }
}

/** More change brought back after the purchase was retired. */
export async function recordPurchaseChange(requestId: string, amount: unknown): Promise<void> {
  const user = await requireUser();
  const { r, job } = await requestWithJob(requestId, 'recordPurchaseChange');
  await authorize('procurement.epr.disburse', rec(job), 'recordPurchaseChange', 'Only Front Desk or the MD records change brought back.');
  if (r.status !== 'DISBURSED' || !r.retiredAt) throw new PurchaseError('Retire the purchase first: what was spent and the change.');
  const value = cleanMoney(amount);
  const why = changeTopUpRefusal({ amount: value, outstanding: r.outstanding });
  if (why) throw new PurchaseError(why);
  const total = Math.round(((r.changeReturned ?? 0) + value!) * 100) / 100;
  await prisma.$transaction(async (tx) => {
    const moved = await tx.externalProcurementRequest.updateMany({ where: { id: r.id, changeReturned: r.changeReturned ?? null }, data: { changeReturned: total } });
    if (moved.count !== 1) throw new PurchaseError('This was just changed by someone else. Refresh the page.');
    await tx.purchaseCashMovement.create({ data: { requestId: r.id, branchId: job.branchId, jobCardId: job.id, kind: 'CHANGE_RETURNED', amount: value!, personId: r.collectedById, personName: r.collectedByName, method: 'CASH', recordedById: user.id } });
  });
  await writeAuditLog({ userId: user.id, action: 'purchase_request.change_returned', entityType: 'JobCard', entityId: job.id, metadata: { referenceNumber: r.referenceNumber, amount: value, stillOut: outstandingOf({ cashGiven: r.cashGiven, retired: true, actualCost: r.actualCost, changeReturned: total }) } });
  done(job.id, r.id);
}

/**
 * The MD decides on a cost above the cash given: approved, the extra is paid
 * to the collector and the line costs what was spent; declined, the line
 * costs only the cash given.
 */
export async function decidePurchaseExcess(requestId: string, decision: 'APPROVE' | 'DECLINE', note?: string, methodRaw?: string): Promise<void> {
  await refuseDuringAssist('decidePurchaseExcess');
  const user = await requireUser();
  const { r, job } = await requestWithJob(requestId, 'decidePurchaseExcess');
  await authorize('procurement.epr.excess_approve', rec(job), 'decidePurchaseExcess', 'Only the MD approves a purchase that cost more than the cash given.');
  const why = excessRefusal({ mayDecide: true, excessStatus: r.excessStatus });
  if (why) throw new PurchaseError(why);
  if (decision !== 'APPROVE' && decision !== 'DECLINE') throw new PurchaseError('Choose approve or decline.');
  const words = String(note ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || null;
  // How the extra was (or will be) paid: chosen by the MD, the way the cash was given unless they say otherwise.
  const method = excessPaymentMethod(methodRaw, givenMethodOf(r));
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    const moved = await tx.externalProcurementRequest.updateMany({ where: { id: r.id, excessStatus: 'PENDING' }, data: { excessStatus: decision === 'APPROVE' ? 'APPROVED' : 'DECLINED', excessDecidedById: user.id, excessDecidedAt: now, excessNote: words } });
    if (moved.count !== 1) throw new PurchaseError('This was just decided by someone else. Refresh the page.');
    if (decision === 'APPROVE') await tx.purchaseCashMovement.create({ data: { requestId: r.id, branchId: job.branchId, jobCardId: job.id, kind: 'EXTRA_PAID', amount: r.excess, personId: r.collectedById, personName: r.collectedByName, method, recordedById: user.id, at: now, note: words } });
    await fillLineCost(tx, r.lineId, purchaseCost({ cashGiven: r.cashGiven ?? 0, actualCost: r.actualCost ?? 0, excessStatus: decision === 'APPROVE' ? 'APPROVED' : 'DECLINED' }), user.id);
  });
  await writeAuditLog({ userId: user.id, action: decision === 'APPROVE' ? 'purchase_request.excess_approved' : 'purchase_request.excess_declined', entityType: 'JobCard', entityId: job.id, metadata: { referenceNumber: r.referenceNumber, excess: r.excess, note: words, ...(decision === 'APPROVE' ? { method } : {}) } });
  await partsStatus(job.id);
  done(job.id, r.id);
}

// ── Cost prices ───────────────────────────────────────────────────────

/**
 * The cost price of one estimate line (the whole line), typed by staff who
 * may see cost prices. Empty clears it. A line bought through a Purchase
 * Request takes its cost from the purchase instead. Never shown to a customer.
 */
export async function setLineCost(lineItemId: string, amount: unknown): Promise<void> {
  const user = await requireUser();
  const line = await prisma.estimateLineItem.findUnique({ where: { id: String(lineItemId ?? '') }, select: { id: true, description: true, estimate: { select: { jobCardId: true } }, cost: { select: { source: true, costAmount: true } } } });
  if (!line) throw new PurchaseError(NOT_AVAILABLE);
  await authorizeOnJobCard('workshop.cost.view', line.estimate.jobCardId, 'setLineCost');
  if (line.cost?.source === 'PURCHASE') throw new PurchaseError('This line’s cost comes from its Purchase Request.');
  if ((await lockedLineIds([line.id])).size) throw new PurchaseError('This line has a Purchase Request: its cost is filled when the purchase is retired.');
  const raw = typeof amount === 'string' ? amount.trim() : amount;
  if (raw === '' || raw === null || raw === undefined) {
    await prisma.estimateLineCost.deleteMany({ where: { lineItemId: line.id, source: 'ENTERED' } });
  } else {
    const value = cleanMoney(raw);
    if (value === null) throw new PurchaseError('Enter a cost of ₦0 or more, or leave it empty.');
    await prisma.estimateLineCost.upsert({ where: { lineItemId: line.id }, update: { costAmount: value, source: 'ENTERED', setById: user.id, setAt: new Date() }, create: { lineItemId: line.id, costAmount: value, source: 'ENTERED', setById: user.id } });
  }
  await writeAuditLog({ userId: user.id, action: 'estimate.line_cost_set', entityType: 'JobCard', entityId: line.estimate.jobCardId, metadata: { line: line.description } });
  done(line.estimate.jobCardId);
}

/** Saves several lines' cost prices at once (the job's Purchases page). Pairs of line id and amount. */
export async function setLineCosts(jobCardId: string, pairs: { lineItemId: string; amount: string }[]): Promise<number> {
  await requireUser();
  await authorizeOnJobCard('workshop.cost.view', jobCardId, 'setLineCosts');
  const lines = await prisma.estimateLineItem.findMany({ where: { id: { in: pairs.map((p) => String(p.lineItemId)) }, estimate: { jobCardId } }, select: { id: true, cost: { select: { costAmount: true, source: true } } } });
  const known = new Map(lines.map((l) => [l.id, l.cost]));
  const locked = await lockedLineIds(lines.map((l) => l.id));
  let changed = 0;
  for (const p of pairs) {
    if (!known.has(p.lineItemId) || locked.has(p.lineItemId)) continue;
    const cur = known.get(p.lineItemId);
    if (cur?.source === 'PURCHASE') continue;
    const raw = String(p.amount ?? '').trim();
    const before = cur ? Number(cur.costAmount) : null;
    const after = raw === '' ? null : cleanMoney(raw);
    if (raw !== '' && after === null) throw new PurchaseError('Enter costs of ₦0 or more, or leave them empty.');
    if (before === after) continue;
    await setLineCost(p.lineItemId, raw);
    changed += 1;
  }
  return changed;
}

