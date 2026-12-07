'use server';

import { revalidatePath } from 'next/cache';
import { prisma } from '@ejo/database';
import { allows, refuse, refuseDuringAssist, seeJobCard, NOT_AVAILABLE } from '@/lib/authz/server';
import { writeAuditLog } from '@/lib/workshop-core';
import { requireUser } from './workshop';
import { isDisposition } from '@/lib/workshop/examination';

/**
 * The repairs on a job (Stage 3): each with its photos (before, after, the
 * old part removed, the new part fitted) and what happened to the old part:
 * returned to the customer, kept, or disposed of. Front Desk, the MD or the
 * technician on the job record them.
 */

class RepairError extends Error {}

/** The job, for the people working on it: Front Desk or the MD (running the job), or its technician. */
async function workingOnThe(jobCardId: string, where: string) {
  await refuseDuringAssist(where);
  const user = await requireUser();
  const j = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { id: true, status: true, branchId: true, supervisorId: true, assignedTechnicianId: true, createdById: true } });
  if (!j) throw new RepairError(NOT_AVAILABLE);
  const rec = { branchId: j.branchId, assigneeIds: [j.supervisorId, j.assignedTechnicianId], ownerIds: [j.createdById] };
  const ok = (await allows('workshop.job.run_alone', rec)) || (await allows('workshop.job.work', rec));
  if (!ok) await refuse('workshop.job.work', where, 'Only Front Desk, the MD or the technician on this job can record the repairs.');
  if (['CHECKED_OUT', 'CANCELLED'].includes(j.status)) throw new RepairError('This job is finished.');
  return { job: j, user };
}

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');

function done(jobCardId: string) {
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
}

export type RepairRow = { id: string; description: string; oldPart: string | null; oldPartDisposition: string | null; dispositionAt: Date | null; createdAt: Date };

export async function listRepairs(jobCardId: string): Promise<{ repairs: RepairRow[]; mayRecord: boolean }> {
  await requireUser();
  await seeJobCard(jobCardId, 'listRepairs');
  const j = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { status: true, branchId: true, supervisorId: true, assignedTechnicianId: true, createdById: true } });
  if (!j) return { repairs: [], mayRecord: false };
  const rec = { branchId: j.branchId, assigneeIds: [j.supervisorId, j.assignedTechnicianId], ownerIds: [j.createdById] };
  const [rows, runs, works] = await Promise.all([
    prisma.jobCardRepair.findMany({ where: { jobCardId }, orderBy: { createdAt: 'asc' }, select: { id: true, description: true, oldPart: true, oldPartDisposition: true, dispositionAt: true, createdAt: true } }),
    allows('workshop.job.run_alone', rec),
    allows('workshop.job.work', rec),
  ]);
  return { repairs: rows, mayRecord: !['CHECKED_OUT', 'CANCELLED'].includes(j.status) && (runs || works) };
}

/** A repair: what was done, and the old part removed (if any). */
export async function addRepair(jobCardId: string, input: { description: string; oldPart?: string }): Promise<{ id: string }> {
  const { job, user } = await workingOnThe(jobCardId, 'repairs.addRepair');
  const description = clean(input.description, 160);
  if (description.length < 2) throw new RepairError('Say what was repaired, e.g. "Replaced front brake pads".');
  if ((await prisma.jobCardRepair.count({ where: { jobCardId: job.id } })) >= 40) throw new RepairError('This job already has 40 repairs.');
  const r = await prisma.jobCardRepair.create({ data: { jobCardId: job.id, description, oldPart: clean(input.oldPart, 120) || null, createdById: user.id }, select: { id: true } });
  await writeAuditLog({ userId: user.id, action: 'job_card.repair_added', entityType: 'JobCard', entityId: job.id, metadata: { repairId: r.id, description } });
  done(job.id);
  return r;
}

/** What happened to the old part: returned to the customer, kept, or disposed of. */
export async function setOldPartDisposition(repairId: string, disposition: string, oldPart?: string): Promise<void> {
  const r = await prisma.jobCardRepair.findUnique({ where: { id: repairId }, select: { id: true, jobCardId: true, description: true, oldPart: true } });
  if (!r) throw new RepairError(NOT_AVAILABLE);
  const { job, user } = await workingOnThe(r.jobCardId, 'repairs.setOldPartDisposition');
  if (!isDisposition(disposition)) throw new RepairError('Tap Returned, Kept or Disposed.');
  const part = clean(oldPart, 120) || r.oldPart;
  if (!part) throw new RepairError('Say which old part it is, e.g. "Old brake pads".');
  await prisma.jobCardRepair.update({ where: { id: r.id }, data: { oldPart: part, oldPartDisposition: disposition, dispositionAt: new Date(), dispositionById: user.id } });
  await writeAuditLog({ userId: user.id, action: 'job_card.old_part_disposition', entityType: 'JobCard', entityId: job.id, metadata: { repairId: r.id, oldPart: part, disposition } });
  done(job.id);
}

/** Remove a repair written by mistake (its photos stay on the job's record). */
export async function removeRepair(repairId: string): Promise<void> {
  const r = await prisma.jobCardRepair.findUnique({ where: { id: repairId }, select: { id: true, jobCardId: true, description: true } });
  if (!r) throw new RepairError(NOT_AVAILABLE);
  const { job, user } = await workingOnThe(r.jobCardId, 'repairs.removeRepair');
  await prisma.jobCardRepair.delete({ where: { id: r.id } });
  await writeAuditLog({ userId: user.id, action: 'job_card.repair_removed', entityType: 'JobCard', entityId: job.id, metadata: { repairId: r.id, description: r.description } });
  done(job.id);
}
