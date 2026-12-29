'use server';

import { goAheadHow, wentAhead, type GoAheadHow } from '@ejo/utils/go-ahead';
import { privateContactRefusal, type ContactRefused } from '@/lib/private-customers';
import { addressee } from '@/lib/addressee';
import { customerNameForStaffText, typedText } from '@ejo/utils/customer-name';
import { revalidatePath } from 'next/cache';
import { prisma, answerEstimateRevision, revisionPrices, RevisionAnswerRefused, type Prisma } from '@ejo/database';
import { estimatePrice, shownMatches } from '@ejo/utils/billing';
import { ESTIMATE_CHANGED_STAFF } from '@/lib/approved-price-core';
import { isCustomerLine } from '@/lib/estimate-billing';
import { APPROVAL_LINK_MS, approvalLinkUrl, newApprovalToken } from '@ejo/utils/approval-link';
import { allows, authorize, authorizeOnJobCard, refuse, refuseDuringAssist, seeJobCard, NOT_AVAILABLE } from '@/lib/authz/server';
import { writeAuditLog, workshopContactFor } from '@/lib/workshop-core';
import { emailColleaguesLater } from '@/lib/workflow-notify';
import { sendEmail } from '@/lib/email';
import { logFailure } from '@/lib/log';
import { websiteBaseUrl } from '@/lib/portal-url';
import { customerLinks } from '@/lib/customer-links-core';
import { customerWhatsAppUrl, revisionMessage, nairaText } from '@/lib/whatsapp-messages';
import { renderCustomerEstimateRevisionEmail } from '@/lib/email-templates/customer-estimate-revision';
import { whatsAppToCustomer } from '@/lib/whatsapp/send';
import { jobRecord, vehicleText } from '@/lib/whatsapp/words';
import { isOpenRevision, revisionChange, revisionName, revisionRefusal, revisionRemovals, revisionStatusLabel, type RevisionRemoval } from '@/lib/workshop/revisions';
import { customerGroupLabel } from '@/lib/estimate-line-types';
import { requireUser, actsForAnyRole } from './workshop';

/**
 * Estimate revisions (Stage 4): extra work found after the customer approved
 * the estimate. A revision only adds lines, or asks to remove approved ones;
 * the lines the customer approved are never changed. The MD approves it,
 * then the customer approves only what it changes (by the link, in their
 * portal, or by phone or WhatsApp taken down by staff). On their yes the new
 * lines join the estimate; every version is kept for the staff to see.
 *
 *  - Writing it: whoever may work on this job's estimate.
 *  - Approving it: the MD alone (workshop.estimate.revision_approve).
 *  - Sending it and taking the customer's answer: Front Desk or the MD.
 */

class RevisionError extends Error {}

const LINE_TYPES = ['EXTERNAL_PART', 'EXTERNAL_JOB', 'INTERNAL_JOB', 'LABOUR', 'SUNDRY'] as const;
type RevisionLineType = (typeof LINE_TYPES)[number];

// A reason of invisible or filler characters is empty (@ejo/utils visibleText); what is saved is as typed (typedText).
const clean = (s: unknown, max: number) => typedText(s, max);

async function jobFor(jobCardId: string) {
  return prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      id: true, jobNumber: true, status: true, branchId: true, createdById: true, supervisorId: true, assignedTechnicianId: true, customerId: true, reworkOfId: true, reworkCharge: true,
      invoice: { select: { id: true } },
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, fullName: true, email: true, phone: true, altPhone: true, customerType: true } },
      vehicle: { select: { workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true } },
      branch: { select: { name: true, businessUnit: { select: { organisationId: true } } } },
      estimate: { select: { id: true, status: true, customerApprovedAt: true, customerApprovedVia: true, version: true, revisions: { select: { id: true, status: true, number: true } } } },
    },
  });
}
type Job = NonNullable<Awaited<ReturnType<typeof jobFor>>>;

async function revisionWithJob(revisionId: string) {
  const r = await prisma.estimateRevision.findUnique({ where: { id: String(revisionId ?? '') }, select: { id: true, number: true, status: true, reason: true, removals: true, estimate: { select: { jobCardId: true } }, lines: { select: { amount: true, type: true, unitPrice: true, description: true }, orderBy: { createdAt: 'asc' } } } });
  if (!r) throw new RevisionError(NOT_AVAILABLE);
  const job = await jobFor(r.estimate.jobCardId);
  if (!job) throw new RevisionError(NOT_AVAILABLE);
  return { rev: r, job };
}

const rec = (j: Job) => ({ branchId: j.branchId, assigneeIds: [j.supervisorId, j.assignedTechnicianId], ownerIds: [j.createdById] });

/** Writes on a revision's lines: whoever may work on this job's estimate. */
async function revisionWriter(j: Job, where: string): Promise<{ id: string }> {
  await authorizeOnJobCard('workshop.estimate.edit', j.id, where);
  return requireUser();
}

/** Sends it and takes the customer's answer: Front Desk (customer.notify) or the MD. */
async function revisionDesk(j: Job, where: string): Promise<{ id: string }> {
  await seeJobCard(j.id, where);
  const user = await requireUser();
  if (await allows('workshop.customer.notify', { branchId: j.branchId })) return user;
  if (await allows('workshop.estimate.revision_approve', { branchId: j.branchId })) return user;
  return refuse('workshop.customer.notify', where, 'Only Front Desk or the MD can send extra work to the customer or take their answer.');
}

/**
 * Who approves a revision, to tell them one waits: the MD, and a role the
 * organisation switched it on for (Roles). Never a role that cannot approve it.
 */
async function mdPeople(organisationId: string): Promise<string[]> {
  const rows = await prisma.user.findMany({ where: { organisationId, isActive: true, accountType: 'EMPLOYEE', roles: { some: { role: { OR: [{ slug: 'owner' }, { permissions: { some: { permission: { key: 'workshop.estimate.revision_approve' } } } }] } } } }, select: { id: true }, take: 25 });
  return rows.map((r) => r.id);
}

function done(jobCardId: string) {
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  revalidatePath(`/workshop/job-cards/${jobCardId}/revisions`);
}

export type RevisionView = {
  id: string; number: number; name: string; status: string; statusLabel: string; reason: string; mdReturnReason: string | null; open: boolean;
  createdAt: Date; createdByName: string | null;
  submittedAt: Date | null; mdApprovedAt: Date | null; mdApprovedByName: string | null;
  customerNotifiedAt: Date | null; customerApprovedAt: Date | null; customerApprovedVia: string | null; customerApprovalNote: string | null; customerAnsweredByName: string | null;
  customerDeclinedAt: Date | null; customerDeclineNote: string | null; withdrawnAt: Date | null;
  lines: { id: string; type: string; group: string; description: string; quantity: number; unitOfMeasure: string | null; unitPrice: number; amount: number; section: string | null }[];
  removals: RevisionRemoval[];
  added: number; removed: number; net: number;
  /** Stage 5: open and waiting for the customer: what it does to their total now (discount and VAT included), and the new total. */
  prices: { change: number; newTotal: number } | null;
  before: { description: string; amount: number | null; revisionNumber: number }[] | null;
};

export type RevisionsPage = {
  jobCardId: string; jobNumber: string; jobStatus: string;
  version: number;
  approvedLines: { id: string; description: string; amount: number; revisionNumber: number; removable: boolean }[];
  revisions: RevisionView[];
  /** Null when a revision may be started; otherwise why not. */
  startRefusal: string | null;
  mayWrite: boolean; mayApprove: boolean; mayDesk: boolean;
  customerCanWhatsApp: boolean;
  /** How the work went ahead on the estimate (@ejo/utils/go-ahead): only the customer's own approval says "approved". */
  goAhead: GoAheadHow;
};

/** Every version of the estimate on a job, for the staff (the customer sees only what they are asked to approve). */
export async function getEstimateRevisions(jobCardId: string): Promise<RevisionsPage | null> {
  await requireUser();
  await seeJobCard(jobCardId, 'getEstimateRevisions');
  const j = await jobFor(jobCardId);
  if (!j?.estimate) return null;
  const [revs, lineItems] = await Promise.all([
    prisma.estimateRevision.findMany({ where: { estimateId: j.estimate.id }, orderBy: { number: 'desc' }, include: { lines: { orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] } } }),
    prisma.estimateLineItem.findMany({
      where: { estimateId: j.estimate.id }, orderBy: [{ position: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
      select: { id: true, description: true, amount: true, revisionNumber: true, _count: { select: { requestSlipLines: true, externalProcurementRequests: true, externalProcurementRequestLines: true } } },
    }),
  ]);
  const ids = new Set<string>();
  for (const r of revs) for (const id of [r.createdById, r.mdApprovedById, r.customerApprovedByStaffId]) if (id) ids.add(id);
  const people = new Map((await prisma.user.findMany({ where: { id: { in: [...ids] } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
  const openRevision = revs.some((r) => isOpenRevision(r.status));
  const mayWrite = await allows('workshop.estimate.edit', rec(j));
  const mayApprove = await allows('workshop.estimate.revision_approve', { branchId: j.branchId });
  const mayDesk = mayApprove || (await allows('workshop.customer.notify', { branchId: j.branchId }));
  return {
    jobCardId: j.id, jobNumber: j.jobNumber, jobStatus: String(j.status), version: j.estimate.version,
    approvedLines: lineItems.map((l) => ({ id: l.id, description: l.description, amount: Number(l.amount ?? 0), revisionNumber: l.revisionNumber, removable: l._count.requestSlipLines + l._count.externalProcurementRequests + l._count.externalProcurementRequestLines === 0 })),
    revisions: await Promise.all(revs.map(async (r) => {
      const change = revisionChange(r.lines, r.removals);
      const before = Array.isArray(r.before) ? (r.before as { description?: unknown; amount?: unknown; revisionNumber?: unknown }[]).map((b) => ({ description: String(b.description ?? ''), amount: b.amount == null ? null : Number(b.amount), revisionNumber: Number(b.revisionNumber ?? 1) })) : null;
      return {
        id: r.id, number: r.number, name: revisionName(r.number), status: r.status, statusLabel: revisionStatusLabel(r.status), reason: r.reason, mdReturnReason: r.mdReturnReason, open: isOpenRevision(r.status),
        createdAt: r.createdAt, createdByName: people.get(r.createdById) ?? null,
        submittedAt: r.submittedAt, mdApprovedAt: r.mdApprovedAt, mdApprovedByName: r.mdApprovedById ? people.get(r.mdApprovedById) ?? null : null,
        customerNotifiedAt: r.customerNotifiedAt, customerApprovedAt: r.customerApprovedAt, customerApprovedVia: r.customerApprovedVia, customerApprovalNote: r.customerApprovalNote,
        customerAnsweredByName: r.customerApprovedByStaffId ? people.get(r.customerApprovedByStaffId) ?? null : null,
        customerDeclinedAt: r.customerDeclinedAt, customerDeclineNote: r.customerDeclineNote, withdrawnAt: r.withdrawnAt,
        lines: r.lines.map((l) => ({ id: l.id, type: l.type, group: customerGroupLabel(l.type), description: l.description, quantity: Number(l.exactQuantity), unitOfMeasure: l.unitOfMeasure, unitPrice: Number(l.unitPrice), amount: Number(l.amount), section: l.section })),
        removals: change.removals, added: change.added, removed: change.removed, net: change.net, before,
        prices: r.status === 'MD_APPROVED' ? await revisionPrices(prisma, r.id, estimatePrice).then((p) => (p ? { change: p.change, newTotal: p.after } : null)) : null,
      };
    })),
    startRefusal: revisionRefusal({ estimateStatus: j.estimate.status, customerApproved: wentAhead(j.estimate), jobStatus: String(j.status), invoiced: Boolean(j.invoice), openRevision }),
    mayWrite, mayApprove, mayDesk,
    customerCanWhatsApp: Boolean(customerWhatsAppUrl(j.customer, 'x')),
    goAhead: goAheadHow(j.estimate),
  };
}

/** "Extra work found": opens a new revision of the approved estimate, with the reason. */
export async function startEstimateRevision(jobCardId: string, reasonRaw: string): Promise<{ id: string; number: number }> {
  await refuseDuringAssist('startEstimateRevision');
  const j = await jobFor(jobCardId);
  if (!j?.estimate) throw new RevisionError('This job has no estimate yet.');
  const user = await revisionWriter(j, 'startEstimateRevision');
  const reason = clean(reasonRaw, 300);
  if (reason.length < 3) throw new RevisionError('Say what was found (for example: "Front brake discs worn out").');
  // A free rework charges nothing, so extra work the customer should pay for goes on a new job card. (On any other job the
  // revision's own approval makes the new total the customer was shown the price they agreed to: lib/approved-price-core.)
  if (j.reworkOfId && j.reworkCharge === 'FREE') throw new RevisionError('This rework is free, so no extra work is added to it. Open a new job card for work the customer should pay for.');
  const refusal = revisionRefusal({ estimateStatus: j.estimate.status, customerApproved: wentAhead(j.estimate), jobStatus: String(j.status), invoiced: Boolean(j.invoice), openRevision: j.estimate.revisions.some((r) => isOpenRevision(r.status)) });
  if (refusal) throw new RevisionError(refusal);
  // The first revision is number 2: the estimate the customer approved is version 1.
  const number = Math.max(j.estimate.version, ...j.estimate.revisions.map((r) => r.number)) + 1;
  let created;
  try {
    created = await prisma.estimateRevision.create({ data: { estimateId: j.estimate.id, number, reason, createdById: user.id }, select: { id: true, number: true } });
  } catch (err) {
    // Two people pressed it at once: the unique number keeps one.
    if ((err as { code?: string }).code === 'P2002') throw new RevisionError('Someone has just opened a revision on this job. Refresh the page.');
    throw err;
  }
  await writeAuditLog({ userId: user.id, action: 'estimate.revision_started', entityType: 'JobCard', entityId: j.id, metadata: { revision: number, reason } });
  done(j.id);
  return created;
}

async function revisionDraft(revisionId: string, where: string) {
  const { rev, job } = await revisionWithJob(revisionId);
  const user = await revisionWriter(job, where);
  if (rev.status !== 'DRAFT') throw new RevisionError('This revision has been sent for approval and can no longer be changed. The MD can send it back.');
  if (job.invoice) throw new RevisionError('The invoice has been issued, so the estimate can no longer change.');
  return { rev, job, user };
}

export type RevisionLineInput = { type: string; description: string; quantity: number; unitPrice: number; unitOfMeasure?: string | null; section?: string | null };

/** Adds a new line to a revision being written. Lines carry their price: the MD approves the revision as a whole. */
export async function addEstimateRevisionLine(revisionId: string, input: RevisionLineInput): Promise<void> {
  const { rev, job, user } = await revisionDraft(revisionId, 'addEstimateRevisionLine');
  const type = (LINE_TYPES as readonly string[]).includes(input.type) ? (input.type as RevisionLineType) : null;
  if (!type) throw new RevisionError('Choose what kind of line this is.');
  const description = clean(input.description, 200);
  if (description.length < 2) throw new RevisionError('Describe the extra work or part.');
  const qty = Math.round(Number(input.quantity) * 100) / 100;
  if (!Number.isFinite(qty) || qty <= 0 || qty > 100000) throw new RevisionError('Quantity must be more than 0.');
  const price = Math.round(Number(input.unitPrice) * 100) / 100;
  if (!Number.isFinite(price) || price < 0 || price > 1e10) throw new RevisionError('Enter the price for one (0 or more).');
  // The technician prices only what they bought or had done outside, as on the estimate itself.
  if (job.assignedTechnicianId === user.id && job.supervisorId !== user.id && type !== 'EXTERNAL_PART' && type !== 'EXTERNAL_JOB' && !(await actsForAnyRole(job.branchId))) {
    await refuse('workshop.estimate.edit', 'addEstimateRevisionLine', 'A technician prices only parts bought outside and outside jobs. Ask Front Desk or the MD to add this line.');
  }
  const count = await prisma.estimateRevisionLine.count({ where: { revisionId: rev.id } });
  if (count >= 60) throw new RevisionError('A revision can have up to 60 lines.');
  await prisma.estimateRevisionLine.create({
    data: {
      revisionId: rev.id, type, description, exactQuantity: qty, unitPrice: price, amount: Math.round(qty * price * 100) / 100,
      unitOfMeasure: clean(input.unitOfMeasure, 30) || null, section: clean(input.section, 60) || null, position: count, enteredById: user.id,
    },
  });
  await writeAuditLog({ userId: user.id, action: 'estimate.revision_line_added', entityType: 'JobCard', entityId: job.id, metadata: { revision: rev.number, description, amount: Math.round(qty * price * 100) / 100 } });
  done(job.id);
}

export async function removeEstimateRevisionLine(revisionId: string, lineId: string): Promise<void> {
  const { rev, job, user } = await revisionDraft(revisionId, 'removeEstimateRevisionLine');
  const gone = await prisma.estimateRevisionLine.deleteMany({ where: { id: String(lineId ?? ''), revisionId: rev.id } });
  if (gone.count) await writeAuditLog({ userId: user.id, action: 'estimate.revision_line_removed', entityType: 'JobCard', entityId: job.id, metadata: { revision: rev.number } });
  done(job.id);
}

/**
 * Asks, in this revision, to take an approved line off the estimate. It
 * comes off only if the MD and then the customer approve the revision.
 */
export async function askToRemoveApprovedLine(revisionId: string, lineItemId: string, reasonRaw: string): Promise<void> {
  const { rev, job, user } = await revisionDraft(revisionId, 'askToRemoveApprovedLine');
  const reason = clean(reasonRaw, 200);
  if (reason.length < 3) throw new RevisionError('Say why this line should come off.');
  const line = await prisma.estimateLineItem.findFirst({
    where: { id: String(lineItemId ?? ''), estimate: { jobCardId: job.id } },
    select: { id: true, description: true, amount: true, discountAmount: true, billTo: true, _count: { select: { requestSlipLines: true, externalProcurementRequests: true, externalProcurementRequestLines: true } } },
  });
  if (!line) throw new RevisionError(NOT_AVAILABLE);
  if (line._count.requestSlipLines + line._count.externalProcurementRequests + line._count.externalProcurementRequestLines > 0) {
    throw new RevisionError('A purchase has been raised for this line, so it cannot be removed here. Sort out the purchase first.');
  }
  const removals = revisionRemovals(rev.removals).filter((r) => r.id !== line.id);
  // What the customer stops paying for it: a line covered by us, goodwill or a warranty was never on their bill (₦0), so
  // replacing it with a charged line shows the customer the whole new price ("Extra work found" moving a cost to them).
  const customerPays = isCustomerLine(line) ? Math.max(0, Math.round((Number(line.amount ?? 0) - Number(line.discountAmount ?? 0)) * 100) / 100) : 0;
  removals.push({ id: line.id, description: line.description, amount: customerPays, reason });
  await prisma.estimateRevision.update({ where: { id: rev.id }, data: { removals: removals as unknown as Prisma.InputJsonValue } });
  await writeAuditLog({ userId: user.id, action: 'estimate.revision_removal_asked', entityType: 'JobCard', entityId: job.id, metadata: { revision: rev.number, line: line.description, reason } });
  done(job.id);
}

export async function keepApprovedLine(revisionId: string, lineItemId: string): Promise<void> {
  const { rev, job } = await revisionDraft(revisionId, 'keepApprovedLine');
  const removals = revisionRemovals(rev.removals).filter((r) => r.id !== lineItemId);
  await prisma.estimateRevision.update({ where: { id: rev.id }, data: { removals: removals as unknown as Prisma.InputJsonValue } });
  done(job.id);
}

/**
 * Sends the revision to the MD. When the MD writes it themselves, it is
 * approved in the same step (nobody else approves the MD's work). Sending it
 * again clears the MD's send-back reason from the revision; the reason stays in
 * the Job Card's history (the "sent back" entry).
 */
export async function submitEstimateRevision(revisionId: string): Promise<{ mdApproved: boolean }> {
  await refuseDuringAssist('submitEstimateRevision');
  const { rev, job, user } = await revisionDraft(revisionId, 'submitEstimateRevision');
  if (!rev.lines.length && !revisionRemovals(rev.removals).length) throw new RevisionError('Add the extra work (or a line to remove) before sending it for approval.');
  const isMd = await allows('workshop.estimate.revision_approve', { branchId: job.branchId });
  const now = new Date();
  const moved = await prisma.estimateRevision.updateMany({
    where: { id: rev.id, status: 'DRAFT' },
    data: isMd
      ? { status: 'MD_APPROVED', submittedAt: now, submittedById: user.id, mdApprovedAt: now, mdApprovedById: user.id, mdReturnReason: null }
      : { status: 'SUBMITTED', submittedAt: now, submittedById: user.id, mdReturnReason: null },
  });
  if (moved.count !== 1) throw new RevisionError('This revision was changed by someone else just now. Refresh the page.');
  await writeAuditLog({ userId: user.id, action: isMd ? 'estimate.revision_md_approved' : 'estimate.revision_submitted', entityType: 'JobCard', entityId: job.id, metadata: { revision: rev.number } });
  if (!isMd) {
    const change = revisionChange(rev.lines, rev.removals);
    emailColleaguesLater({
      branchId: job.branchId, userIds: await mdPeople(job.branch.businessUnit.organisationId), exceptUserId: user.id,
      path: `/workshop/job-cards/${job.id}/revisions`, where: 'estimate.revision_submitted',
      notice: {
        subject: `Extra work to approve: Job Card ${job.jobNumber}`,
        heading: 'Extra work is waiting for your approval',
        intro: `${revisionName(rev.number)} on Job Card ${job.jobNumber}: ${rev.reason}`,
        facts: [['Job Card', job.jobNumber], ['Adds', nairaText(change.added)], ...(change.removed ? [['Takes off', nairaText(change.removed)] as [string, string]] : [])],
        next: 'Approve it, then Front Desk sends it to the customer, who approves only the new lines.',
        status: { label: 'Waiting for the MD', tone: 'warning' },
        ctaLabel: 'Open the revision',
      },
    });
  }
  done(job.id);
  return { mdApproved: isMd };
}

/** The MD approves the revision; it can then go to the customer. */
export async function approveEstimateRevision(revisionId: string): Promise<void> {
  await refuseDuringAssist('approveEstimateRevision');
  const { rev, job } = await revisionWithJob(revisionId);
  await authorize('workshop.estimate.revision_approve', { branchId: job.branchId }, 'approveEstimateRevision', 'Only the MD approves extra work.');
  const user = await requireUser();
  if (rev.status !== 'SUBMITTED') throw new RevisionError(rev.status === 'MD_APPROVED' ? 'This revision is already approved.' : 'Only a revision sent for approval can be approved.');
  if (job.invoice) throw new RevisionError('The invoice has been issued, so the estimate can no longer change.');
  const moved = await prisma.estimateRevision.updateMany({ where: { id: rev.id, status: 'SUBMITTED' }, data: { status: 'MD_APPROVED', mdApprovedAt: new Date(), mdApprovedById: user.id } });
  if (moved.count !== 1) throw new RevisionError('This revision was changed by someone else just now. Refresh the page.');
  await writeAuditLog({ userId: user.id, action: 'estimate.revision_md_approved', entityType: 'JobCard', entityId: job.id, metadata: { revision: rev.number } });
  emailColleaguesLater({
    branchId: job.branchId, userIds: [job.createdById, job.supervisorId], exceptUserId: user.id,
    path: `/workshop/job-cards/${job.id}/revisions`, where: 'estimate.revision_md_approved',
    notice: {
      subject: `Extra work approved by the MD: Job Card ${job.jobNumber}`,
      heading: 'The MD approved the extra work',
      intro: `${revisionName(rev.number)} on Job Card ${job.jobNumber} is approved. Send it to the customer for their approval.`,
      facts: [['Job Card', job.jobNumber]],
      next: 'Open the revision and send it to the customer (email and WhatsApp).',
      status: { label: 'Approved', tone: 'success' },
      ctaLabel: 'Open the revision',
    },
  });
  done(job.id);
}

/** The MD sends it back to be changed (before the customer sees it). */
export async function sendEstimateRevisionBack(revisionId: string, reasonRaw: string): Promise<void> {
  await refuseDuringAssist('sendEstimateRevisionBack');
  const { rev, job } = await revisionWithJob(revisionId);
  await authorize('workshop.estimate.revision_approve', { branchId: job.branchId }, 'sendEstimateRevisionBack', 'Only the MD sends extra work back.');
  const user = await requireUser();
  const reason = clean(reasonRaw, 300);
  if (reason.length < 3) throw new RevisionError('Say what needs to change.');
  if (rev.status !== 'SUBMITTED' && rev.status !== 'MD_APPROVED') throw new RevisionError('Only a revision waiting for approval can be sent back.');
  const moved = await prisma.estimateRevision.updateMany({ where: { id: rev.id, status: rev.status, customerApprovedAt: null, customerDeclinedAt: null }, data: { status: 'DRAFT', submittedAt: null, mdApprovedAt: null, mdApprovedById: null, customerNotifiedAt: null, mdReturnReason: reason } });
  if (moved.count !== 1) throw new RevisionError('This revision was changed by someone else just now. Refresh the page.');
  await prisma.estimateApprovalLink.updateMany({ where: { revisionId: rev.id, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
  await writeAuditLog({ userId: user.id, action: 'estimate.revision_sent_back', entityType: 'JobCard', entityId: job.id, metadata: { revision: rev.number, reason } });
  emailColleaguesLater({
    branchId: job.branchId, userIds: [job.createdById, job.supervisorId, job.assignedTechnicianId], exceptUserId: user.id,
    path: `/workshop/job-cards/${job.id}/revisions`, where: 'estimate.revision_sent_back',
    notice: {
      subject: `Extra work sent back: Job Card ${job.jobNumber}`, heading: 'The MD sent the extra work back',
      intro: `${revisionName(rev.number)} on Job Card ${job.jobNumber} needs changes.`, facts: [['Job Card', job.jobNumber], ['What to change', reason]],
      next: 'Change the revision and send it for approval again.', status: { label: 'Sent back', tone: 'warning' }, ctaLabel: 'Open the revision',
    },
  });
  done(job.id);
}

/** Drops a revision the customer has not answered (nothing on the estimate changes). */
export async function withdrawEstimateRevision(revisionId: string): Promise<void> {
  await refuseDuringAssist('withdrawEstimateRevision');
  const { rev, job } = await revisionWithJob(revisionId);
  const user = await revisionWriter(job, 'withdrawEstimateRevision');
  if (!isOpenRevision(rev.status)) throw new RevisionError('This revision is already closed.');
  const moved = await prisma.estimateRevision.updateMany({ where: { id: rev.id, status: { in: ['DRAFT', 'SUBMITTED', 'MD_APPROVED'] }, customerApprovedAt: null, customerDeclinedAt: null }, data: { status: 'WITHDRAWN', withdrawnAt: new Date(), withdrawnById: user.id } });
  if (moved.count !== 1) throw new RevisionError('The customer has just answered this revision. Refresh the page.');
  await prisma.estimateApprovalLink.updateMany({ where: { revisionId: rev.id, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
  await writeAuditLog({ userId: user.id, action: 'estimate.revision_withdrawn', entityType: 'JobCard', entityId: job.id, metadata: { revision: rev.number } });
  done(job.id);
}

export type RevisionSent = { emailed: boolean; whatsAppUrl: string | null; expiresAt: Date };

/**
 * Sends the MD-approved revision to the customer: a fresh secure link (7
 * days, one answer) by email when they have an address, and the WhatsApp
 * message for Front Desk to send from their own phone. The link is never
 * stored or written to the history.
 */
export async function sendEstimateRevisionToCustomer(revisionId: string): Promise<RevisionSent | ContactRefused> {
  await refuseDuringAssist('sendEstimateRevisionToCustomer');
  const { rev, job } = await revisionWithJob(revisionId);
  const user = await revisionDesk(job, 'sendEstimateRevisionToCustomer');
  const refused = await privateContactRefusal(job.customerId);
  if (refused) return refused;
  if (rev.status !== 'MD_APPROVED') throw new RevisionError(rev.status === 'SUBMITTED' ? 'The MD approves the extra work before the customer sees it.' : 'This revision is not waiting for the customer.');
  const { token, tokenHash } = newApprovalToken();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + APPROVAL_LINK_MS);
  await prisma.$transaction([
    prisma.estimateApprovalLink.updateMany({ where: { revisionId: rev.id, usedAt: null, revokedAt: null }, data: { revokedAt: now } }),
    prisma.estimateApprovalLink.create({ data: { estimateId: job.estimate!.id, revisionId: rev.id, tokenHash, expiresAt, createdById: user.id } }),
    prisma.estimateRevision.update({ where: { id: rev.id }, data: { customerNotifiedAt: now, customerNotifiedById: user.id } }),
  ]);
  const website = websiteBaseUrl();
  const url = approvalLinkUrl(website, token);
  const change = revisionChange(rev.lines, rev.removals);
  const workshop = await workshopContactFor(job.branchId);
  const expiresOn = expiresAt.toLocaleDateString('en-NG', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Lagos' });
  const organisation = String(job.customer.customerType) === 'ORGANIZATION';
  // The paid WhatsApp template too, when it is set up and the customer agreed (the free one-tap message is below).
  await whatsAppToCustomer({
    customerId: job.customerId, key: 'estimate_revision', related: { type: 'JobCard', id: job.id },
    values: { vehicle: vehicleText(job.vehicle), record: jobRecord(job.jobNumber), reason: `${rev.reason.trim().replace(/[.!\s]+$/, '')}.`, added: nairaText(change.added), link: url, expiresOn },
  }).catch((err) => logFailure('Failed to send the revised estimate on WhatsApp', job.id, err));
  let emailed = false;
  if (job.customer.email) {
    try {
      const m = renderCustomerEstimateRevisionEmail({
        ...(await addressee(job.customer)), organisation, companyName: workshop.name, jobNumber: job.jobNumber,
        vehicleDescription: [job.vehicle.make, job.vehicle.model].filter(Boolean).join(' ') || 'your vehicle', plateNumber: job.vehicle.plateNumber ?? job.vehicle.workshopNumber,
        reason: rev.reason, added: nairaText(change.added), removed: change.removed ? nairaText(change.removed) : null,
        removals: change.removals.map((r) => ({ description: r.description, amount: nairaText(r.amount) })),
        branchName: job.branch.name,
        items: rev.lines.map((l) => ({ description: l.description, group: customerGroupLabel(l.type), amount: nairaText(Number(l.amount)) })),
        approvalUrl: url, expiresOn, portalUrl: customerLinks(website).jobCard(job.id), logoUrl: `${website}/images/logo/email-logo.png`,
      });
      await sendEmail(job.customer.email, m.subject, m.html);
      emailed = true;
    } catch (err) {
      logFailure('Failed to email the revised estimate', job.id, err);
    }
  }
  const whatsAppUrl = customerWhatsAppUrl(job.customer, revisionMessage({
    ...(await addressee(job.customer)), organisation, vehicle: job.vehicle, jobNumber: job.jobNumber,
    reason: rev.reason, added: change.added, removed: change.removed, removals: change.removals, approvalUrl: url, workshop: { name: workshop.name, phone: workshop.phone },
  }));
  await writeAuditLog({ userId: user.id, action: 'estimate.revision_sent', entityType: 'JobCard', entityId: job.id, metadata: { revision: rev.number, emailed, whatsApp: Boolean(whatsAppUrl), expiresAt: expiresAt.toISOString() } });
  done(job.id);
  return { emailed, whatsAppUrl, expiresAt };
}

/**
 * The customer answered by phone or WhatsApp: Front Desk or the MD writes
 * it down, with who they spoke with. Yes adds the new lines to the estimate.
 */
export async function recordEstimateRevisionAnswer(
  revisionId: string, answer: 'approve' | 'decline', viaRaw: string, spokeWithRaw: string, noteRaw?: string,
  /** Stage 5: the change and the new total the page showed (whole kobo); Yes counts only for them. */
  shown?: { changeKobo: unknown; newTotalKobo: unknown } | null,
): Promise<void> {
  await refuseDuringAssist('recordEstimateRevisionAnswer');
  const { rev, job } = await revisionWithJob(revisionId);
  const user = await revisionDesk(job, 'recordEstimateRevisionAnswer');
  const via = viaRaw === 'WHATSAPP' ? 'WHATSAPP' : 'PHONE';
  const who = clean(spokeWithRaw, 120);
  // Who you spoke with is optional: who recorded it and when are always kept; a name not given is never printed.
  const extra = clean(noteRaw, 400);
  const note = [who ? `${via === 'WHATSAPP' ? 'On WhatsApp' : 'By phone'} with ${who}.` : `${via === 'WHATSAPP' ? 'On WhatsApp' : 'By phone'}; name not written.`, extra].filter(Boolean).join(' ');
  if (rev.status !== 'MD_APPROVED') throw new RevisionError('This revision is not waiting for the customer.');
  let out;
  try {
    out = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "job_cards" WHERE "id" = ${job.id} FOR UPDATE`;
      const inv = await tx.invoice.findUnique({ where: { jobCardId: job.id }, select: { id: true } });
      if (inv) throw new RevisionError('The invoice has been issued, so the estimate can no longer change.');
      return answerEstimateRevision(tx, { revisionId: rev.id, answer, via, byStaffId: user.id, note, priceOf: estimatePrice, shown, matches: shownMatches });
    });
  } catch (err) {
    if (err instanceof RevisionAnswerRefused) {
      if (err.reason === 'changed') throw new RevisionError(ESTIMATE_CHANGED_STAFF);
      throw new RevisionError(err.reason === 'line-in-use' ? 'A purchase has been raised for a line this revision removes. Sort out the purchase first.' : 'This revision has already been answered or changed. Refresh the page.');
    }
    throw err;
  }
  await writeAuditLog({ userId: user.id, action: answer === 'approve' ? 'estimate.revision_customer_approved' : 'estimate.revision_customer_declined', entityType: 'JobCard', entityId: job.id, metadata: { revision: rev.number, via, spokeWith: who, added: out.added, removed: out.removed } });
  emailColleaguesLater({
    branchId: job.branchId, userIds: [job.createdById, job.supervisorId, job.assignedTechnicianId], exceptUserId: user.id,
    path: `/workshop/job-cards/${job.id}`, where: 'estimate.revision_answered',
    notice: {
      subject: `Customer ${answer === 'approve' ? 'approved' : 'declined'} the extra work: Job Card ${job.jobNumber}`,
      heading: answer === 'approve' ? 'The customer approved the extra work' : 'The customer declined the extra work',
      intro: `${customerNameForStaffText(job.customer)} ${answer === 'approve' ? 'approved' : 'declined'} ${revisionName(rev.number)} on Job Card ${job.jobNumber} (${via === 'WHATSAPP' ? 'on WhatsApp' : 'by phone'}).`,
      facts: [['Job Card', job.jobNumber], ['Spoke with', who]],
      next: answer === 'approve' ? 'The new lines are on the estimate: the work can go ahead.' : 'Do only the work on the estimate, without the extra work.',
      status: answer === 'approve' ? { label: 'Approved', tone: 'success' } : { label: 'Declined', tone: 'warning' },
      ctaLabel: 'Open the Job Card',
    },
  });
  done(job.id);
}
