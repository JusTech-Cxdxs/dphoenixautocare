'use server';

import { revalidatePath } from 'next/cache';
import { prisma } from '@ejo/database';
import { allows, refuse, refuseDuringAssist, seeJobCard, NOT_AVAILABLE } from '@/lib/authz/server';
import { ROLE_GRANTS, type PermissionKey } from '@/lib/authz/catalogue';
import { writeAuditLog } from '@/lib/workshop-core';
import { addEstimateLineItem, deleteEstimateLineItem, requireUser } from './workshop';
import { findingLineText, GRADE_ORDER, isFindingGrade, mayGoToEstimate, type FindingGrade } from '@/lib/workshop/examination';

/**
 * The vehicle examination (Stage 3): who examined it (picked from the staff
 * records) and what they found, each finding graded Green (OK), Amber
 * (attention soon) or Red (urgent) with a remark and an optional photo.
 * A finding goes to the estimate in one tap; one the customer declines is
 * kept, and shown again at the vehicle's next visit.
 *
 * Front Desk and the MD (who run the job) or the technician on the job
 * record it; everyone who may open the Job Card reads it.
 */

class ExaminationError extends Error {}

const FINISHED = ['CHECKED_OUT', 'CANCELLED'];

/** The job, for the people who may record its examination: Front Desk or the MD (running the job), or its technician. */
async function examiningThe(jobCardId: string, where: string) {
  await refuseDuringAssist(where);
  const user = await requireUser();
  const j = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: { id: true, jobNumber: true, status: true, branchId: true, vehicleId: true, supervisorId: true, assignedTechnicianId: true, createdById: true, createdAt: true, branch: { select: { businessUnit: { select: { organisationId: true } } } } },
  });
  if (!j) throw new ExaminationError(NOT_AVAILABLE);
  const rec = { branchId: j.branchId, assigneeIds: [j.supervisorId, j.assignedTechnicianId], ownerIds: [j.createdById] };
  const ok = (await allows('workshop.job.run_alone', rec)) || (await allows('workshop.inspection.perform', rec));
  if (!ok) await refuse('workshop.inspection.perform', where, 'Only Front Desk, the MD or the technician on this job can record the examination.');
  if (FINISHED.includes(j.status)) throw new ExaminationError('This job is finished.');
  return { job: j, user, rec };
}

/** Only Front Desk or the MD record the customer's answer (declined) and bring an old finding forward. */
async function deskOn(rec: { branchId: string }, where: string) {
  if (!(await allows('workshop.job.run_alone', rec))) await refuse('workshop.job.run_alone', where, 'Only Front Desk or the MD can record what the customer decided.');
}

function done(jobCardId: string) {
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  revalidatePath(`/workshop/job-cards/${jobCardId}/examination`);
}

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');

export type FindingRow = {
  id: string; grade: FindingGrade; title: string; remark: string | null;
  sentToEstimateAt: Date | null; estimateLineId: string | null; decision: string | null; decidedAt: Date | null;
  fromFindingId: string | null; createdAt: Date; createdBy: string | null;
};
export type DeclinedEarlier = { id: string; grade: FindingGrade; title: string; remark: string | null; declinedAt: Date | null; jobNumber: string; jobCardId: string };

export type ExaminationView = {
  jobCardId: string; jobNumber: string; status: string;
  inspectedAt: Date | null; inspectedById: string | null; inspectedByName: string | null; inspectionNotes: string | null; inspectionSkippedReason: string | null;
  findings: FindingRow[];
  /** Findings the customer declined at an earlier visit of this vehicle, not yet brought onto this job. */
  declinedEarlier: DeclinedEarlier[];
  mayRecord: boolean;
  mayDecide: boolean;
  estimateOpen: boolean;
};

const byGrade = <T extends { grade: string; createdAt: Date }>(a: T, b: T) => (GRADE_ORDER[a.grade as FindingGrade] ?? 9) - (GRADE_ORDER[b.grade as FindingGrade] ?? 9) || a.createdAt.getTime() - b.createdAt.getTime();

/** Declined findings of earlier visits of this vehicle that are still open (not brought onto a later job). */
async function declinedFor(vehicleId: string, jobCardId: string): Promise<DeclinedEarlier[]> {
  const declined = await prisma.jobCardFinding.findMany({
    where: { vehicleId, decision: 'DECLINED', NOT: { jobCardId } },
    orderBy: { decidedAt: 'desc' },
    take: 50,
    select: { id: true, grade: true, title: true, remark: true, decidedAt: true, jobCard: { select: { id: true, jobNumber: true } } },
  });
  if (!declined.length) return [];
  const followed = new Set((await prisma.jobCardFinding.findMany({ where: { fromFindingId: { in: declined.map((d) => d.id) } }, select: { fromFindingId: true } })).map((f) => f.fromFindingId));
  return declined.filter((d) => !followed.has(d.id) && isFindingGrade(d.grade)).map((d) => ({
    id: d.id, grade: d.grade as FindingGrade, title: d.title, remark: d.remark, declinedAt: d.decidedAt, jobNumber: d.jobCard.jobNumber, jobCardId: d.jobCard.id,
  }));
}

export async function getExamination(jobCardId: string): Promise<ExaminationView | null> {
  await requireUser();
  await seeJobCard(jobCardId, 'getExamination');
  const j = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      id: true, jobNumber: true, status: true, branchId: true, vehicleId: true, supervisorId: true, assignedTechnicianId: true, createdById: true,
      inspectedAt: true, inspectedById: true, inspectedByName: true, inspectionNotes: true, inspectionSkippedReason: true,
      estimate: { select: { status: true } },
      findings: { select: { id: true, grade: true, title: true, remark: true, sentToEstimateAt: true, estimateLineId: true, decision: true, decidedAt: true, fromFindingId: true, createdAt: true, createdById: true } },
    },
  });
  if (!j) return null;
  const rec = { branchId: j.branchId, assigneeIds: [j.supervisorId, j.assignedTechnicianId], ownerIds: [j.createdById] };
  const [runs, inspects, declinedEarlier] = await Promise.all([allows('workshop.job.run_alone', rec), allows('workshop.inspection.perform', rec), declinedFor(j.vehicleId, j.id)]);
  const names = new Map((await prisma.user.findMany({ where: { id: { in: [...new Set(j.findings.map((f) => f.createdById))] } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
  const finished = FINISHED.includes(j.status);
  return {
    jobCardId: j.id, jobNumber: j.jobNumber, status: j.status,
    inspectedAt: j.inspectedAt, inspectedById: j.inspectedById, inspectedByName: j.inspectedByName, inspectionNotes: j.inspectionNotes, inspectionSkippedReason: j.inspectionSkippedReason,
    findings: j.findings.filter((f) => isFindingGrade(f.grade)).sort(byGrade).map((f) => ({
      id: f.id, grade: f.grade as FindingGrade, title: f.title, remark: f.remark, sentToEstimateAt: f.sentToEstimateAt, estimateLineId: f.estimateLineId,
      decision: f.decision, decidedAt: f.decidedAt, fromFindingId: f.fromFindingId, createdAt: f.createdAt, createdBy: names.get(f.createdById) ?? null,
    })),
    declinedEarlier,
    mayRecord: !finished && (runs || inspects),
    mayDecide: !finished && runs,
    estimateOpen: !j.estimate || j.estimate.status === 'DRAFT',
  };
}

/** "Examined by" (a staff record of this organisation, login or not) and the general notes. Marks the examination done. */
export async function saveExaminedBy(jobCardId: string, input: { byStaffId?: string; notes?: string }): Promise<void> {
  const { job, user } = await examiningThe(jobCardId, 'examination.saveExaminedBy');
  // Who examined it: the one chosen, or else the person signed in.
  const byId = input.byStaffId || user.id;
  const by = byId ? await prisma.user.findFirst({
    where: { id: byId, organisationId: job.branch.businessUnit.organisationId, accountType: 'EMPLOYEE', isActive: true, erasedAt: null, binnedAt: null },
    select: { id: true, fullName: true },
  }) : null;
  if (!by) throw new ExaminationError('Choose who examined the vehicle from the staff list.');
  const notes = clean(input.notes, 2000) || null;
  await prisma.jobCard.update({ where: { id: job.id }, data: { inspectedAt: new Date(), inspectedById: by.id, inspectedByName: by.fullName, inspectionNotes: notes, inspectionSkippedReason: null } });
  await writeAuditLog({ userId: user.id, action: 'job_card.inspection_recorded', entityType: 'JobCard', entityId: job.id, metadata: { by: by.fullName, byId: by.id, notes } });
  done(job.id);
}

/** A new finding: grade, what it is, and a remark. Returns its id (its photo is added next). */
export async function addFinding(jobCardId: string, input: { grade: string; title: string; remark?: string }): Promise<{ id: string }> {
  const { job, user } = await examiningThe(jobCardId, 'examination.addFinding');
  if (!isFindingGrade(input.grade)) throw new ExaminationError('Tap Green, Amber or Red.');
  const title = clean(input.title, 160);
  if (title.length < 2) throw new ExaminationError('Say what was found, e.g. "Front brake pads worn".');
  const remark = clean(input.remark, 500) || null;
  if ((await prisma.jobCardFinding.count({ where: { jobCardId: job.id } })) >= 60) throw new ExaminationError('This job already has 60 findings.');
  const f = await prisma.jobCardFinding.create({ data: { jobCardId: job.id, vehicleId: job.vehicleId, grade: input.grade, title, remark, createdById: user.id }, select: { id: true } });
  await writeAuditLog({ userId: user.id, action: 'job_card.finding_added', entityType: 'JobCard', entityId: job.id, metadata: { findingId: f.id, grade: input.grade, title } });
  done(job.id);
  return f;
}

/** Change a finding's grade, wording or remark (not once it is on the estimate). */
export async function updateFinding(findingId: string, input: { grade: string; title: string; remark?: string }): Promise<void> {
  const f = await prisma.jobCardFinding.findUnique({ where: { id: findingId }, select: { id: true, jobCardId: true, sentToEstimateAt: true } });
  if (!f) throw new ExaminationError(NOT_AVAILABLE);
  const { job, user } = await examiningThe(f.jobCardId, 'examination.updateFinding');
  if (f.sentToEstimateAt) throw new ExaminationError('This finding is on the estimate already: change the estimate line instead.');
  if (!isFindingGrade(input.grade)) throw new ExaminationError('Tap Green, Amber or Red.');
  const title = clean(input.title, 160);
  if (title.length < 2) throw new ExaminationError('Say what was found.');
  await prisma.jobCardFinding.update({ where: { id: f.id }, data: { grade: input.grade, title, remark: clean(input.remark, 500) || null } });
  await writeAuditLog({ userId: user.id, action: 'job_card.finding_changed', entityType: 'JobCard', entityId: job.id, metadata: { findingId: f.id, grade: input.grade, title } });
  done(job.id);
}

/** Remove a finding written by mistake (not once it is on the estimate or decided). */
export async function removeFinding(findingId: string): Promise<void> {
  const f = await prisma.jobCardFinding.findUnique({ where: { id: findingId }, select: { id: true, jobCardId: true, title: true, sentToEstimateAt: true, decision: true } });
  if (!f) throw new ExaminationError(NOT_AVAILABLE);
  const { job, user } = await examiningThe(f.jobCardId, 'examination.removeFinding');
  if (f.sentToEstimateAt || f.decision) throw new ExaminationError('This finding is on the estimate or the customer has answered: it stays on the record.');
  await prisma.jobCardFinding.delete({ where: { id: f.id } });
  await writeAuditLog({ userId: user.id, action: 'job_card.finding_removed', entityType: 'JobCard', entityId: job.id, metadata: { findingId: f.id, title: f.title } });
  done(job.id);
}

/**
 * One tap: the finding becomes an estimate line (a part or labour), without
 * a price yet. Every line is added the usual way, so the estimate rules
 * apply (an open estimate only).
 */
export async function sendFindingToEstimate(findingId: string, as: 'PART' | 'LABOUR' = 'LABOUR'): Promise<void> {
  const f = await prisma.jobCardFinding.findUnique({ where: { id: findingId }, select: { id: true, jobCardId: true, grade: true, title: true, remark: true, sentToEstimateAt: true, decision: true } });
  if (!f) throw new ExaminationError(NOT_AVAILABLE);
  const { job, user } = await examiningThe(f.jobCardId, 'examination.sendFindingToEstimate');
  if (!mayGoToEstimate(f)) throw new ExaminationError(f.grade === 'GREEN' ? 'A Green finding is OK: there is nothing to add to the estimate.' : f.decision === 'DECLINED' ? 'The customer declined this one.' : 'This finding is on the estimate already.');
  const claimed = await prisma.jobCardFinding.updateMany({ where: { id: f.id, sentToEstimateAt: null }, data: { sentToEstimateAt: new Date() } });
  if (!claimed.count) throw new ExaminationError('This finding is on the estimate already.');
  const description = findingLineText(f);
  try {
    await addEstimateLineItem(job.id, { type: as === 'PART' ? 'EXTERNAL_PART' : 'LABOUR', description, quantity: 1 });
  } catch (err) {
    await prisma.jobCardFinding.update({ where: { id: f.id }, data: { sentToEstimateAt: null } });
    throw err;
  }
  const line = await prisma.estimateLineItem.findFirst({ where: { estimate: { jobCardId: job.id }, description, enteredById: user.id }, orderBy: { createdAt: 'desc' }, select: { id: true } });
  await prisma.jobCardFinding.update({ where: { id: f.id }, data: { estimateLineId: line?.id ?? null } });
  await writeAuditLog({ userId: user.id, action: 'job_card.finding_to_estimate', entityType: 'JobCard', entityId: job.id, metadata: { findingId: f.id, title: f.title, as } });
  done(job.id);
  revalidatePath(`/workshop/job-cards/${job.id}`);
}

/** Every Red and Amber finding not yet on the estimate, in one tap (as labour lines; change the type on the estimate). */
export async function sendAllFindingsToEstimate(jobCardId: string): Promise<{ added: number }> {
  const { job } = await examiningThe(jobCardId, 'examination.sendAllFindingsToEstimate');
  const open = await prisma.jobCardFinding.findMany({ where: { jobCardId: job.id, sentToEstimateAt: null, decision: null, grade: { in: ['RED', 'AMBER'] } }, orderBy: { createdAt: 'asc' }, select: { id: true, grade: true, createdAt: true } });
  let added = 0;
  for (const f of open.sort(byGrade)) {
    await sendFindingToEstimate(f.id, 'LABOUR');
    added += 1;
  }
  return { added };
}

/**
 * The customer declined this finding: it is kept and shown again at the
 * vehicle's next visit. Its estimate line, if the estimate is still being
 * written, is taken off.
 */
/** `lineLeft`: the declined item's line is still on the estimate; `lineLeftWhy` says why ("approved": the estimate is already approved; "failed": it is still a draft but the line could not be taken off). */
export async function declineFinding(findingId: string): Promise<{ lineLeft: boolean; lineLeftWhy?: 'approved' | 'failed' }> {
  await refuseDuringAssist('examination.declineFinding');
  const f = await prisma.jobCardFinding.findUnique({ where: { id: findingId }, select: { id: true, jobCardId: true, title: true, decision: true, estimateLineId: true } });
  if (!f) throw new ExaminationError(NOT_AVAILABLE);
  const { job, user, rec } = await examiningThe(f.jobCardId, 'examination.declineFinding');
  await deskOn(rec, 'examination.declineFinding');
  if (f.decision === 'DECLINED') return { lineLeft: false };
  // Claim the decision with compare-and-set before removing an estimate line.
  // A second tap (or two requests arriving together) must not try to delete
  // the same line or write a second audit entry.
  const decidedAt = new Date();
  const claimed = await prisma.jobCardFinding.updateMany({
    where: { id: f.id, decision: f.decision },
    data: { decision: 'DECLINED', decidedAt, decidedById: user.id },
  });
  if (claimed.count !== 1) return { lineLeft: false };
  let lineLeft = false;
  let lineLeftWhy: 'approved' | 'failed' | undefined;
  if (f.estimateLineId) {
    const line = await prisma.estimateLineItem.findUnique({ where: { id: f.estimateLineId }, select: { id: true, estimate: { select: { status: true } } } });
    if (line && line.estimate.status === 'DRAFT') {
      try {
        await deleteEstimateLineItem(line.id);
        await prisma.jobCardFinding.updateMany({ where: { id: f.id, decision: 'DECLINED', estimateLineId: f.estimateLineId }, data: { estimateLineId: null } });
      } catch {
        lineLeft = true;
        lineLeftWhy = 'failed';
      }
    } else if (line) { lineLeft = true; lineLeftWhy = 'approved'; }
  }
  await writeAuditLog({ userId: user.id, action: 'job_card.finding_declined', entityType: 'JobCard', entityId: job.id, metadata: { findingId: f.id, title: f.title } });
  done(job.id);
  return { lineLeft, lineLeftWhy };
}

/** Undo "declined" (the customer changed their mind). */
export async function undeclineFinding(findingId: string): Promise<void> {
  const f = await prisma.jobCardFinding.findUnique({ where: { id: findingId }, select: { id: true, jobCardId: true, title: true, decision: true } });
  if (!f) throw new ExaminationError(NOT_AVAILABLE);
  const { job, user, rec } = await examiningThe(f.jobCardId, 'examination.undeclineFinding');
  await deskOn(rec, 'examination.undeclineFinding');
  if (f.decision !== 'DECLINED') return;
  await prisma.jobCardFinding.update({ where: { id: f.id }, data: { decision: null, decidedAt: null, decidedById: null, sentToEstimateAt: null, estimateLineId: null } });
  await writeAuditLog({ userId: user.id, action: 'job_card.finding_undeclined', entityType: 'JobCard', entityId: job.id, metadata: { findingId: f.id, title: f.title } });
  done(job.id);
}

/** A finding declined at an earlier visit, brought onto this job (the earlier one stays as it was). */
export async function bringFindingForward(jobCardId: string, earlierFindingId: string): Promise<{ id: string }> {
  const { job, user, rec } = await examiningThe(jobCardId, 'examination.bringFindingForward');
  await deskOn(rec, 'examination.bringFindingForward');
  const earlier = (await declinedFor(job.vehicleId, job.id)).find((d) => d.id === earlierFindingId);
  if (!earlier) throw new ExaminationError('That finding is not open on this vehicle.');
  const f = await prisma.jobCardFinding.create({
    data: { jobCardId: job.id, vehicleId: job.vehicleId, grade: earlier.grade, title: earlier.title, remark: earlier.remark, fromFindingId: earlier.id, createdById: user.id },
    select: { id: true },
  });
  await writeAuditLog({ userId: user.id, action: 'job_card.finding_brought_forward', entityType: 'JobCard', entityId: job.id, metadata: { findingId: f.id, from: earlier.jobNumber, title: earlier.title } });
  done(job.id);
  return f;
}

/**
 * The staff records to pick "Examined by" (`examine`) or "QC by" (`qc`) from: the signed-in person, the people whose
 * role lets them do that step, and staff records without a login (who work the bay without signing in). Never the
 * whole staff list: a technician is not given every colleague's name to choose from.
 */
export async function listJobStaffFor(jobCardId: string, step: 'examine' | 'qc' = 'examine'): Promise<{ id: string; fullName: string; department: string | null; jobTitle: string | null }[]> {
  const me = await requireUser();
  await seeJobCard(jobCardId, 'listJobStaffFor');
  const j = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { branch: { select: { businessUnit: { select: { organisationId: true } } } } } });
  if (!j) return [];
  const keys: PermissionKey[] = step === 'qc' ? ['workshop.qc.perform', 'workshop.job.run_alone'] : ['workshop.inspection.perform', 'workshop.job.run_alone'];
  const rows = await prisma.user.findMany({
    // The platform team is invisible to organisations.
    where: {
      organisationId: j.branch.businessUnit.organisationId, accountType: 'EMPLOYEE', isActive: true, erasedAt: null, binnedAt: null, NOT: { roles: { some: { role: { isSuperAdmin: true } } } },
      OR: [{ id: me.id }, { hasLogin: false }, { roles: { some: { role: { slug: { in: rolesThatHold(keys) } } } } }],
    },
    orderBy: { fullName: 'asc' },
    take: 300,
    select: { id: true, fullName: true, employeeId: true, department: { select: { name: true } }, employeeProfile: { select: { jobTitle: true } } },
  });
  return rows.map((r) => ({ id: r.id, fullName: r.fullName, employeeId: r.employeeId, department: r.department?.name ?? null, jobTitle: r.employeeProfile?.jobTitle ?? null }));
}

/** The roles of the catalogue that hold any of these permissions. */
function rolesThatHold(keys: PermissionKey[]): string[] {
  return Object.entries(ROLE_GRANTS).filter(([, grants]) => keys.some((k) => grants[k])).map(([slug]) => slug);
}
