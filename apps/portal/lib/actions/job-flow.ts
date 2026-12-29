'use server';

import type { SkipKind } from '@/lib/skips-core';
import { organisationOfBranchId } from '@/lib/branch-org';
import { revalidatePath } from 'next/cache';
import { prisma, JobCardStatus } from '@ejo/database';
import { authorize, refuseDuringAssist } from '@/lib/authz/server';
import { writeAuditLog } from '@/lib/workshop-core';
import { requireUser, updateJobCardStatus } from './workshop';
import { releaseVehicle } from './release';
import { syncJobPartsStatusQuietly } from '@/lib/job-parts-status';
import { flowReason } from '@/lib/job-flow';

/**
 * The short job flow, one tap per step, for the person who runs the job
 * (the Administrator or the MD: 'workshop.job.run_alone'). Nobody else needs
 * to sign in: what a supervisor or technician would do is recorded on their
 * behalf, with a short reason kept in the job's history.
 */

class JobFlowError extends Error {}
const NO_REASON_GIVEN = 'No reason given';

async function runningThe(jobCardId: string, where: string) {
  await refuseDuringAssist(where);
  const job = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { id: true, branchId: true, status: true, jobNumber: true } });
  if (!job) throw new JobFlowError('Job Card not found.');
  await authorize('workshop.job.run_alone', { branchId: job.branchId }, where, 'Only the person running the job (the Administrator or the MD) can do this.');
  const user = await requireUser();
  return { job, user };
}

function done(jobCardId: string) {
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  revalidatePath('/workshop/job-cards');
}

/** The organisation's staff record by id (any staff record: a login is not needed), or an error. */
async function staffOf(branchId: string, id: string | null | undefined): Promise<{ id: string; fullName: string } | null> {
  if (!id) return null;
  const org = await organisationOfBranchId(branchId);
  const s = await prisma.user.findFirst({ where: { id, organisationId: org ?? '__none__', accountType: 'EMPLOYEE', isActive: true, erasedAt: null, binnedAt: null }, select: { id: true, fullName: true } });
  if (!s) throw new JobFlowError('Choose someone from the staff list.');
  return s;
}

/** Examination: recorded (who examined it, from the staff records; what they found). */
export async function recordInspection(jobCardId: string, input: { byStaffId?: string; notes?: string }): Promise<void> {
  const { job, user } = await runningThe(jobCardId, 'jobFlow.recordInspection');
  if (['CHECKED_OUT', 'CANCELLED'].includes(job.status)) throw new JobFlowError('This job is finished.');
  // Who examined it: the one chosen, or else the person signed in.
  const by = await staffOf(job.branchId, input.byStaffId || user.id);
  if (!by) throw new JobFlowError('Choose who examined the vehicle from the staff list.');
  const notes = (input.notes ?? '').trim().slice(0, 2000) || null;
  await prisma.jobCard.update({ where: { id: job.id }, data: { inspectedAt: new Date(), inspectedById: by.id, inspectedByName: by.fullName, inspectionNotes: notes, inspectionSkippedReason: null } });
  await writeAuditLog({ userId: user.id, action: 'job_card.inspection_recorded', entityType: 'JobCard', entityId: job.id, metadata: { by: by.fullName, byId: by.id, notes } });
  done(job.id);
}

/** Inspection: skipped, with a reason. */
export async function skipInspection(jobCardId: string, reasonRaw: string): Promise<void> {
  const { job, user } = await runningThe(jobCardId, 'jobFlow.skipInspection');
  // The reason is optional (who and when are always kept); a fixed text marks it as given without one.
  const reason = flowReason(reasonRaw) || NO_REASON_GIVEN;
  const r = await prisma.jobCard.updateMany({ where: { id: job.id, inspectedAt: null }, data: { inspectionSkippedReason: reason } });
  if (!r.count) throw new JobFlowError('The inspection is already recorded.');
  await writeAuditLog({ userId: user.id, action: 'job_card.inspection_skipped', entityType: 'JobCard', entityId: job.id, metadata: { reason } });
  done(job.id);
}

/**
 * The supervisor on this job (picked from the staff records, no login
 * needed) and whether the job needs the sign-off steps. The technician is
 * the one assigned on the job (assigned once, in the Technician box).
 */
export async function setJobPeople(jobCardId: string, input: { needsSignOff: boolean; supervisorStaffId?: string | null }): Promise<void> {
  const { job, user } = await runningThe(jobCardId, 'jobFlow.setJobPeople');
  if (['CHECKED_OUT', 'CANCELLED'].includes(job.status)) throw new JobFlowError('This job is finished.');
  const sup = await staffOf(job.branchId, input.supervisorStaffId);
  const j = await prisma.jobCard.findUniqueOrThrow({ where: { id: job.id }, select: { assignedTechnicianId: true } });
  if (input.needsSignOff && !sup) throw new JobFlowError('Choose the supervisor for the sign-off steps.');
  if (input.needsSignOff && !j.assignedTechnicianId) throw new JobFlowError('Assign the technician first (the Technician box), then switch on the sign-off steps.');
  await prisma.jobCard.update({
    where: { id: job.id },
    data: { needsSignOff: input.needsSignOff, supervisorStaffId: sup?.id ?? null, supervisorName: sup?.fullName ?? null },
  });
  await writeAuditLog({ userId: user.id, action: 'job_card.people_set', entityType: 'JobCard', entityId: job.id, metadata: { supervisor: sup?.fullName ?? null, needsSignOff: input.needsSignOff } });
  done(job.id);
}

/** The supervisor's approval or the technician's "work done", recorded on their behalf with a reason. */
export async function signOffOnBehalf(jobCardId: string, who: 'supervisor' | 'technician', reasonRaw: string): Promise<void> {
  const { job, user } = await runningThe(jobCardId, 'jobFlow.signOffOnBehalf');
  // The reason is optional (who and when are always kept); a fixed text marks it as given without one.
  const reason = flowReason(reasonRaw) || NO_REASON_GIVEN;
  const j = await prisma.jobCard.findUniqueOrThrow({ where: { id: job.id }, select: { needsSignOff: true, supervisorName: true, technicianName: true, supervisorSignedAt: true, technicianSignedAt: true } });
  if (!j.needsSignOff) throw new JobFlowError('This job has no approval steps.');
  const name = who === 'supervisor' ? j.supervisorName : j.technicianName;
  if (!name) throw new JobFlowError(`Choose the ${who} first.`);
  if ((who === 'supervisor' ? j.supervisorSignedAt : j.technicianSignedAt)) throw new JobFlowError('Already recorded.');
  await prisma.jobCard.update({ where: { id: job.id }, data: who === 'supervisor' ? { supervisorSignedAt: new Date() } : { technicianSignedAt: new Date() } });
  await writeAuditLog({ userId: user.id, action: who === 'supervisor' ? 'job_card.supervisor_signed_on_behalf' : 'job_card.technician_signed_on_behalf', entityType: 'JobCard', entityId: job.id, metadata: { for: name, reason } });
  done(job.id);
}

/**
 * Work in progress. From the customer's answer this is the usual step; from
 * earlier (no answer recorded yet) it skips a step and needs a reason.
 */
export async function startWork(jobCardId: string, reasonRaw?: string): Promise<void> {
  const { job } = await runningThe(jobCardId, 'jobFlow.startWork');
  if (job.status === 'IN_PROGRESS') return;
  await updateJobCardStatus(job.id, JobCardStatus.IN_PROGRESS, undefined, undefined, reasonRaw?.trim() || undefined);
  // A request still open on the job (a part being bought): it waits for that part.
  await syncJobPartsStatusQuietly(job.id, 'jobFlow.startWork.parts_status');
  done(job.id);
}

/**
 * Ready for collection, once QC has passed: the work is finished (the invoice
 * is issued, as at "completed") and the customer is told the vehicle is ready.
 */
export async function markReady(jobCardId: string, reasonRaw?: string, confirmed: readonly SkipKind[] = []): Promise<void> {
  const { job } = await runningThe(jobCardId, 'jobFlow.markReady');
  const status = job.status;
  if (status === 'READY_FOR_COLLECTION') return;
  if (status === 'IN_PROGRESS' || status === 'AWAITING_PARTS') throw new JobFlowError('Send the job to QC first: it is ready once QC has passed.');
  const reason = reasonRaw?.trim() || undefined;
  // Row 16: with QC not passed, the MD or the Front Desk is warned once ("Continue"), and the release is then the MD's.
  if (status !== 'COMPLETED') await updateJobCardStatus(job.id, JobCardStatus.COMPLETED, undefined, undefined, reason, false, confirmed);
  await updateJobCardStatus(job.id, JobCardStatus.READY_FOR_COLLECTION, undefined, undefined, reason, false, confirmed);
  done(job.id);
}

/**
 * Collected: the MD's release (lib/actions/release.ts), which checks QC and
 * payment, closes the job and checks the vehicle out to the person
 * collecting it.
 */
export async function collectAndClose(jobCardId: string, collectedByName: string, overCreditLimit = false): Promise<void> {
  await releaseVehicle(jobCardId, { collectedByName, overCreditLimit });
  done(jobCardId);
}

/** The staff records to pick a supervisor or technician from (no login needed), for the person running the job. */
export async function listJobStaff(jobCardId: string): Promise<{ id: string; fullName: string; department: string | null; jobTitle: string | null; hasLogin: boolean }[]> {
  const job = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { branchId: true } });
  if (!job) return [];
  await authorize('workshop.job.run_alone', { branchId: job.branchId }, 'jobFlow.listJobStaff', 'Only the person running the job can see the staff list here.');
  const organisationId = await organisationOfBranchId(job.branchId);
  if (!organisationId) return [];
  const rows = await prisma.user.findMany({
    // The platform team is invisible to organisations.
    where: { organisationId, accountType: 'EMPLOYEE', isActive: true, erasedAt: null, binnedAt: null, NOT: { roles: { some: { role: { isSuperAdmin: true } } } } },
    orderBy: { fullName: 'asc' },
    select: { id: true, fullName: true, employeeId: true, hasLogin: true, department: { select: { name: true } }, employeeProfile: { select: { jobTitle: true } } },
  });
  return rows.map((r) => ({ id: r.id, fullName: r.fullName, employeeId: r.employeeId, hasLogin: r.hasLogin, department: r.department?.name ?? null, jobTitle: r.employeeProfile?.jobTitle ?? null }));
}
