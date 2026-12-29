'use server';

import { DIRECT_NO_STEPS } from '@/lib/direct-invoice-core';
import { canRevealPrivate } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { revalidatePath } from 'next/cache';
import { prisma, JobCardStatus, Prisma } from '@ejo/database';
import { allows, getPrincipal, refuse, refuseDuringAssist, seeJobCard, NOT_AVAILABLE } from '@/lib/authz/server';
import { writeAuditLog } from '@/lib/workshop-core';
import { emailColleaguesLater } from '@/lib/workflow-notify';
import { requireUser, updateJobCardStatus } from './workshop';
import {
  ROAD_TEST_REASON_MIN, isQcAnswer, mergeQcAnswers, notOkWithoutNote, qcResult, readQcAnswers, readQcFinal,
  type QcItemAnswer, type StoredQcAnswers,
} from '@/lib/workshop/qc-checklist';
import { inventoryDifferences } from '@/lib/workshop/examination';
import { inventoryItem, isInventoryState } from '@/lib/check-in/job-order';

/**
 * The quality check (Stage 3): the Vehicle Quality Control Checklist, exactly
 * as the paper form, by the person the organisation's setting names (the MD,
 * or Front Desk and the MD). Every job ready for QC is in their queue and
 * they are told (email and WhatsApp, Verified staff only). Any Not OK must be
 * fixed and rechecked OK before the vehicle can be released.
 */

class QcError extends Error {}

export type QcBy = 'MD' | 'FRONT_DESK';

const QC_OPEN = ['QUALITY_CHECK', 'COMPLETED', 'READY_FOR_COLLECTION', 'CLOSED'];

async function qcByFor(branchId: string): Promise<QcBy> {
  const b = await prisma.branch.findUnique({ where: { id: branchId }, select: { businessUnit: { select: { organisation: { select: { qcBy: true } } } } } });
  return b?.businessUnit.organisation.qcBy === 'FRONT_DESK' ? 'FRONT_DESK' : 'MD';
}

/**
 * May this person do the QC on this job? The MD always, and a role whose own
 * work is QC (the Workshop Manager where it is used); Front Desk only when
 * the "Who does QC" setting says so. Releasing is not part of this: QC and
 * release are separate permissions.
 */
async function mayDoQc(rec: { branchId: string; assigneeIds?: (string | null)[]; ownerIds?: (string | null)[] }, qcBy: QcBy): Promise<boolean> {
  if (!(await allows('workshop.qc.perform', rec))) return false;
  if (await allows('workshop.vehicle.release', rec)) return true;
  const p = await getPrincipal();
  const frontDeskOnly = p.roleSlugs.length > 0 && p.roleSlugs.every((r) => r === 'front-desk-admin' || r === 'receptionist');
  if (!frontDeskOnly) return true;
  return qcBy === 'FRONT_DESK' && (await allows('workshop.job.run_alone', rec));
}

/** The job, for the person who does its QC. */
async function qcOn(jobCardId: string, where: string) {
  await refuseDuringAssist(where);
  const user = await requireUser();
  const j = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: { id: true, jobNumber: true, status: true, directInvoice: true, branchId: true, supervisorId: true, assignedTechnicianId: true, createdById: true, mileageAtCheckIn: true, branch: { select: { businessUnit: { select: { organisationId: true } } } } },
  });
  if (!j) throw new QcError(NOT_AVAILABLE);
  // Phase 5: a direct invoice has no work to check.
  if (j.directInvoice) throw new QcError(DIRECT_NO_STEPS);
  const rec = { branchId: j.branchId, assigneeIds: [j.supervisorId, j.assignedTechnicianId], ownerIds: [j.createdById] };
  const qcBy = await qcByFor(j.branchId);
  if (!(await mayDoQc(rec, qcBy))) await refuse('workshop.qc.perform', where, qcBy === 'MD' ? 'The quality check is done by the MD.' : 'The quality check is done by Front Desk or the MD.');
  return { job: j, user, rec, qcBy };
}

function done(jobCardId: string) {
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  revalidatePath(`/workshop/job-cards/${jobCardId}/qc`);
  revalidatePath('/workshop/qc');
}

/** The people who do QC for an organisation (to tell them a job is waiting). */
async function qcPeople(organisationId: string, qcBy: QcBy): Promise<string[]> {
  const slugs = qcBy === 'FRONT_DESK' ? ['owner', 'front-desk-admin'] : ['owner'];
  const rows = await prisma.user.findMany({ where: { organisationId, isActive: true, accountType: 'EMPLOYEE', roles: { some: { role: { slug: { in: slugs } } } } }, select: { id: true }, take: 25 });
  return rows.map((r) => r.id);
}

/**
 * Work done: the job goes to QC (status Quality check), into the QC queue,
 * and the people who do QC are told. Front Desk, the MD or the technician on
 * the job sends it.
 */
export async function sendToQc(jobCardId: string): Promise<void> {
  await refuseDuringAssist('qc.sendToQc');
  const user = await requireUser();
  const j = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: { id: true, jobNumber: true, status: true, branchId: true, supervisorId: true, assignedTechnicianId: true, createdById: true, vehicle: { select: { workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true } }, branch: { select: { businessUnit: { select: { organisationId: true } } } } },
  });
  if (!j) throw new QcError(NOT_AVAILABLE);
  const rec = { branchId: j.branchId, assigneeIds: [j.supervisorId, j.assignedTechnicianId], ownerIds: [j.createdById] };
  const ok = (await allows('workshop.job.run_alone', rec)) || (await allows('workshop.job.work', rec));
  if (!ok) await refuse('workshop.job.work', 'qc.sendToQc', 'Only Front Desk, the MD or the technician on this job can send it to QC.');
  if (j.status === 'QUALITY_CHECK') return;
  if (!['IN_PROGRESS', 'AWAITING_PARTS'].includes(j.status)) throw new QcError('Only a job with the work in progress can go to QC.');
  if (j.status === 'AWAITING_PARTS') await updateJobCardStatus(j.id, JobCardStatus.IN_PROGRESS);
  await updateJobCardStatus(j.id, JobCardStatus.QUALITY_CHECK);
  // A fresh check: an earlier pass (before rework) no longer counts.
  await prisma.jobCardQualityCheck.updateMany({ where: { jobCardId: j.id }, data: { passedAt: null } });
  await writeAuditLog({ userId: user.id, action: 'job_card.sent_to_qc', entityType: 'JobCard', entityId: j.id, metadata: { jobNumber: j.jobNumber } });
  const qcBy = await qcByFor(j.branchId);
  const car = [j.vehicle.make, j.vehicle.model].filter(Boolean).join(' ') || 'Vehicle';
  emailColleaguesLater({
    branchId: j.branchId,
    userIds: await qcPeople(j.branch.businessUnit.organisationId, qcBy),
    exceptUserId: user.id,
    path: `/workshop/job-cards/${j.id}/qc`,
    where: 'job_card.sent_to_qc',
    notice: {
      subject: `Ready for QC: Job Card ${j.jobNumber}`,
      heading: 'A vehicle is ready for its quality check',
      intro: `The work on Job Card ${j.jobNumber} is done and waiting for QC.`,
      facts: [['Job Card', j.jobNumber], ['Vehicle', `${car}${j.vehicle.plateNumber ?? j.vehicle.workshopNumber ? `, ${j.vehicle.plateNumber ?? j.vehicle.workshopNumber}` : ''}`]],
      next: 'Open the QC checklist, check each item and road-test the vehicle.',
      status: { label: 'QC', tone: 'info' },
      ctaLabel: 'Open the QC checklist',
    },
  });
  done(j.id);
}

export type QcInventoryRow = { code: string; label: string; section: string; atCheckIn: string; atCheckInNote: string | null; returned: string | null; returnedNote: string | null };

export type QcView = {
  jobCardId: string; jobNumber: string; status: string;
  qcBy: QcBy; mayDo: boolean;
  answers: StoredQcAnswers; final: Record<string, string>;
  roadTestKm: number | null; roadTestPerformed: boolean | null; roadTestNotPerformedReason: string | null; mileageOut: number | null; mileageAtCheckIn: number | null;
  newDamage: boolean | null; newDamageNote: string | null;
  checkedById: string | null; checkedByName: string | null; submittedAt: Date | null; passedAt: Date | null; rechecks: number;
  inventory: QcInventoryRow[];
  inventoryDifferences: string[];
  result: ReturnType<typeof qcResult>;
  /** QC can be filled in now (the job is at QC or later, not released). */
  open: boolean;
};

export async function getQualityCheck(jobCardId: string): Promise<QcView | null> {
  await requireUser();
  await seeJobCard(jobCardId, 'getQualityCheck');
  const j = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      id: true, jobNumber: true, status: true, branchId: true, supervisorId: true, assignedTechnicianId: true, createdById: true, mileageAtCheckIn: true,
      qualityCheck: true,
      inventoryItems: { select: { phase: true, code: true, state: true, note: true } },
    },
  });
  if (!j) return null;
  const rec = { branchId: j.branchId, assigneeIds: [j.supervisorId, j.assignedTechnicianId], ownerIds: [j.createdById] };
  const qcBy = await qcByFor(j.branchId);
  const q = j.qualityCheck;
  const answers = readQcAnswers(q?.answers);
  const final = readQcFinal(q?.finalAnswers);
  const checkIn = j.inventoryItems.filter((i) => i.phase === 'CHECK_IN');
  const back = new Map(j.inventoryItems.filter((i) => i.phase === 'RETURN').map((i) => [i.code, i]));
  const inventory: QcInventoryRow[] = checkIn.map((i) => ({
    code: i.code, label: inventoryItem(i.code)?.label ?? i.code, section: inventoryItem(i.code)?.section ?? '',
    atCheckIn: i.state, atCheckInNote: i.note, returned: back.get(i.code)?.state ?? null, returnedNote: back.get(i.code)?.note ?? null,
  }));
  const asItems: QcItemAnswer[] = Object.entries(answers).map(([code, a]) => ({ code, answer: a.answer, note: a.note }));
  return {
    jobCardId: j.id, jobNumber: j.jobNumber, status: j.status, qcBy, mayDo: QC_OPEN.includes(j.status) && (await mayDoQc(rec, qcBy)),
    answers, final, roadTestKm: q?.roadTestKm ?? null, mileageOut: q?.mileageOut ?? null, mileageAtCheckIn: j.mileageAtCheckIn,
    newDamage: q?.newDamage ?? null, newDamageNote: q?.newDamageNote ?? null,
    checkedById: q?.checkedById ?? null, checkedByName: q?.checkedByName ?? null, submittedAt: q?.submittedAt ?? null, passedAt: q?.passedAt ?? null, rechecks: q?.rechecks ?? 0,
    inventory,
    inventoryDifferences: inventoryDifferences(Object.fromEntries(checkIn.map((i) => [i.code, i.state])), Object.fromEntries([...back.values()].map((i) => [i.code, i.state]))).map((c) => inventoryItem(c)?.label ?? c),
    roadTestPerformed: typeof (q?.finalAnswers as Record<string, unknown> | null)?.roadTestPerformed === 'boolean' ? Boolean((q?.finalAnswers as Record<string, unknown>).roadTestPerformed) : q?.roadTestKm != null ? true : null,
    roadTestNotPerformedReason: typeof (q?.finalAnswers as Record<string, unknown> | null)?.roadTestNotPerformedReason === 'string' ? String((q?.finalAnswers as Record<string, unknown>).roadTestNotPerformedReason) : null,
    result: qcResult(asItems, final, q?.mileageOut ?? null, q?.roadTestKm ?? null,
      typeof (q?.finalAnswers as Record<string, unknown> | null)?.roadTestPerformed === 'boolean' ? Boolean((q?.finalAnswers as Record<string, unknown>).roadTestPerformed) : q?.roadTestKm != null ? true : null,
      typeof (q?.finalAnswers as Record<string, unknown> | null)?.roadTestNotPerformedReason === 'string' ? String((q?.finalAnswers as Record<string, unknown>).roadTestNotPerformedReason) : null),
    open: QC_OPEN.includes(j.status),
  };
}

export type QcPayload = {
  checkedById: string;
  answers: QcItemAnswer[];
  final: Record<string, string>;
  roadTestKm: number | null;
  roadTestPerformed: boolean | null;
  roadTestNotPerformedReason: string | null;
  mileageOut: number | null;
  newDamage: boolean | null;
  newDamageNote?: string | null;
  inventory: Record<string, { state: string; note?: string | null }>;
};

/** Is this payload's shape right? (A form sends it as JSON.) */
function readPayload(raw: unknown): QcPayload {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Math.round(Number(v)) : NaN);
  const answers = Array.isArray(p.answers) ? (p.answers as unknown[]).flatMap((a) => {
    const r = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
    return typeof r.code === 'string' && isQcAnswer(r.answer) ? [{ code: r.code, answer: r.answer, note: typeof r.note === 'string' ? r.note : null }] : [];
  }) : [];
  const inventory: QcPayload['inventory'] = {};
  if (p.inventory && typeof p.inventory === 'object') {
    for (const [code, v] of Object.entries(p.inventory as Record<string, unknown>)) {
      const r = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
      if (inventoryItem(code) && isInventoryState(r.state)) inventory[code] = { state: r.state, note: typeof r.note === 'string' ? r.note.trim().slice(0, 300) || null : null };
    }
  }
  return {
    checkedById: typeof p.checkedById === 'string' ? p.checkedById : '',
    answers,
    final: readQcFinal(p.final),
    roadTestKm: num(p.roadTestKm) as number | null,
    roadTestPerformed: p.roadTestPerformed === true ? true : p.roadTestPerformed === false ? false : null,
    roadTestNotPerformedReason: typeof p.roadTestNotPerformedReason === 'string' ? p.roadTestNotPerformedReason.trim().slice(0, 500) || null : null,
    mileageOut: num(p.mileageOut) as number | null,
    newDamage: p.newDamage === true ? true : p.newDamage === false ? false : null,
    newDamageNote: typeof p.newDamageNote === 'string' ? p.newDamageNote.trim().slice(0, 500) || null : null,
    inventory,
  };
}

/**
 * Save the QC checklist (it can be saved part-way). It passes when every item
 * is answered, nothing is Not OK, both final questions are Yes, the mileage
 * out and road-test distance are in, the inventory is checked against
 * check-in and the new-damage question is answered. A Not OK changed to OK
 * later is a recheck, kept in the history.
 */
export async function saveQualityCheck(jobCardId: string, raw: unknown): Promise<{ passed: boolean; notOk: string[]; missing: string[] }> {
  const { job, user } = await qcOn(jobCardId, 'qc.saveQualityCheck');
  if (!QC_OPEN.includes(job.status)) throw new QcError(job.status === 'CHECKED_OUT' ? 'This vehicle has been released.' : 'Send the job to QC first (the work must be done).');
  const p = readPayload(raw);
  const by = p.checkedById ? await prisma.user.findFirst({ where: { id: p.checkedById, organisationId: job.branch.businessUnit.organisationId, accountType: 'EMPLOYEE', isActive: true, erasedAt: null, binnedAt: null }, select: { id: true, fullName: true } }) : null;
  if (!by) throw new QcError('Choose who did the QC from the staff list.');
  if (Number.isNaN(p.roadTestKm) || (p.roadTestKm != null && (p.roadTestKm < 0 || p.roadTestKm > 500))) throw new QcError('Road-test distance: a number of km between 0 and 500.');
  // A check can be saved part-way: the road test not yet answered, or its distance not yet entered, is listed as missing and blocks a pass.
  // Saying "Not performed" is a statement about the vehicle, so it needs a real reason.
  if (p.roadTestPerformed === false && (p.roadTestNotPerformedReason ?? '').trim().length < ROAD_TEST_REASON_MIN) throw new QcError(`Give a real reason why the road test was not performed (at least ${ROAD_TEST_REASON_MIN} characters).`);
  if (p.roadTestPerformed === false && p.roadTestKm != null) throw new QcError('Do not enter a road-test distance when no road test was performed.');
  if (Number.isNaN(p.mileageOut) || (p.mileageOut != null && (p.mileageOut < 0 || p.mileageOut > 3_000_000))) throw new QcError('Mileage out: the odometer reading in km.');
  if (p.mileageOut != null && job.mileageAtCheckIn != null && p.mileageOut < job.mileageAtCheckIn) throw new QcError(`Mileage out cannot be less than the mileage at check-in (${job.mileageAtCheckIn.toLocaleString('en-NG')} km).`);
  const noNote = notOkWithoutNote(p.answers);
  if (noNote.length) throw new QcError(`Say what is wrong for each Not OK: ${noNote.join(', ')}.`);
  if (p.newDamage === true && !p.newDamageNote) throw new QcError('Describe the new damage (and add a photo).');
  for (const [code, v] of Object.entries(p.inventory)) if (v.state !== 'PRESENT' && !v.note) throw new QcError(`Add a note for ${inventoryItem(code)?.label ?? code}.`);

  const [existing, checkInItems] = await Promise.all([
    prisma.jobCardQualityCheck.findUnique({ where: { jobCardId: job.id }, select: { answers: true, rechecks: true, passedAt: true } }),
    prisma.jobCardInventoryItem.findMany({ where: { jobCardId: job.id, phase: 'CHECK_IN' }, select: { code: true } }),
  ]);
  const now = new Date();
  const { answers, rechecked } = mergeQcAnswers(readQcAnswers(existing?.answers), p.answers, user.id, now);
  const asItems: QcItemAnswer[] = Object.entries(answers).map(([code, a]) => ({ code, answer: a.answer, note: a.note }));
  const finalAnswers = { ...p.final, roadTestPerformed: p.roadTestPerformed, roadTestNotPerformedReason: p.roadTestPerformed ? null : p.roadTestNotPerformedReason };
  const r = qcResult(asItems, p.final, p.mileageOut, p.roadTestKm, p.roadTestPerformed, p.roadTestNotPerformedReason);
  const inventoryMissing = checkInItems.filter((i) => !p.inventory[i.code]).map((i) => inventoryItem(i.code)?.label ?? i.code);
  const missing = [...r.missing, ...(inventoryMissing.length ? [`Inventory returned (${inventoryMissing.length} item${inventoryMissing.length === 1 ? '' : 's'})`] : []), ...(p.newDamage === null ? ['New damage (Yes or No)'] : [])];
  const passed = r.passed && missing.length === 0;

  await prisma.$transaction(async (tx) => {
    await tx.jobCardQualityCheck.upsert({
      where: { jobCardId: job.id },
      update: {
        answers: answers as unknown as Prisma.InputJsonValue, finalAnswers: finalAnswers as unknown as Prisma.InputJsonValue, roadTestKm: p.roadTestKm, mileageOut: p.mileageOut,
        newDamage: p.newDamage, newDamageNote: p.newDamage ? p.newDamageNote : null, checkedById: by.id, checkedByName: by.fullName,
        submittedAt: now, passedAt: passed ? existing?.passedAt ?? now : null, rechecks: (existing?.rechecks ?? 0) + rechecked,
      },
      create: {
        jobCardId: job.id, answers: answers as unknown as Prisma.InputJsonValue, finalAnswers: finalAnswers as unknown as Prisma.InputJsonValue, roadTestKm: p.roadTestKm, mileageOut: p.mileageOut,
        newDamage: p.newDamage, newDamageNote: p.newDamage ? p.newDamageNote : null, checkedById: by.id, checkedByName: by.fullName,
        submittedAt: now, passedAt: passed ? now : null, rechecks: rechecked,
      },
    });
    for (const [code, v] of Object.entries(p.inventory)) {
      await tx.jobCardInventoryItem.upsert({
        where: { jobCardId_phase_code: { jobCardId: job.id, phase: 'RETURN', code } },
        update: { state: v.state, note: v.note ?? null, checkedById: user.id, checkedAt: now },
        create: { jobCardId: job.id, phase: 'RETURN', code, state: v.state, note: v.note ?? null, checkedById: user.id },
      });
    }
  });
  await writeAuditLog({
    userId: user.id, action: passed ? 'job_card.qc_passed' : 'job_card.qc_saved', entityType: 'JobCard', entityId: job.id,
    metadata: { by: by.fullName, notOk: r.notOk, rechecked, missing: missing.length, newDamage: p.newDamage, roadTestKm: p.roadTestKm, roadTestPerformed: p.roadTestPerformed, roadTestNotPerformedReason: p.roadTestNotPerformedReason, mileageOut: p.mileageOut },
  });
  // Not OK: the technician fixes it; the QC person rechecks it here.
  if (r.notOk.length) {
    emailColleaguesLater({
      branchId: job.branchId, userIds: [job.assignedTechnicianId], exceptUserId: user.id, path: `/workshop/job-cards/${job.id}`, where: 'job_card.qc_not_ok',
      notice: {
        subject: `QC: fix needed on Job Card ${job.jobNumber}`, heading: 'QC found something to fix',
        intro: `QC on Job Card ${job.jobNumber} found ${r.notOk.length} item${r.notOk.length === 1 ? '' : 's'} Not OK.`,
        facts: r.notOk.slice(0, 8).map((l) => ['Not OK', l] as [string, string]),
        next: 'Fix it, then tell QC so it can be rechecked.', status: { label: 'Fix needed', tone: 'warning' }, ctaLabel: 'Open the Job Card',
      },
    });
  }
  done(job.id);
  return { passed, notOk: r.notOk, missing };
}

/** QC passed (and nothing is Not OK now)? Used by the ready and release steps. */
export async function qcPassedFor(jobCardId: string): Promise<{ passed: boolean; notOk: number }> {
  await seeJobCard(jobCardId, 'qcPassedFor');
  const q = await prisma.jobCardQualityCheck.findUnique({ where: { jobCardId }, select: { passedAt: true, answers: true } });
  const answers = readQcAnswers(q?.answers);
  const notOk = Object.values(answers).filter((a) => a.answer === 'NOT_OK').length;
  return { passed: Boolean(q?.passedAt) && notOk === 0, notOk };
}

export type QcQueueRow = { id: string; jobNumber: string; status: string; vehicle: string; plate: string | null; customer: string; since: Date; notOk: number; passed: boolean };

/** The QC queue: jobs waiting for QC (or with a Not OK to recheck), for the person who does QC. */
export async function listQcQueue(): Promise<{ rows: QcQueueRow[]; qcBy: QcBy; mayDo: boolean }> {
  const reveal = await canRevealPrivate();
  await requireUser();
  const p = await getPrincipal();
  const orgBranchIds = p.orgBranchIds ?? [];
  const firstBranch = orgBranchIds[0] ?? p.branchId ?? null;
  const qcBy = firstBranch ? await qcByFor(firstBranch) : 'MD';
  const branchIds: string[] = [];
  for (const b of orgBranchIds) if (await mayDoQc({ branchId: b }, qcBy)) branchIds.push(b);
  if (!branchIds.length) return { rows: [], qcBy, mayDo: false };
  const jobs = await prisma.jobCard.findMany({
    where: { branchId: { in: branchIds }, status: 'QUALITY_CHECK' },
    orderBy: { updatedAt: 'asc' },
    take: 100,
    select: { id: true, jobNumber: true, status: true, updatedAt: true, vehicle: { select: { workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true } }, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } }, qualityCheck: { select: { answers: true, passedAt: true } } },
  });
  return {
    qcBy, mayDo: true,
    rows: jobs.map((j) => {
      const notOk = Object.values(readQcAnswers(j.qualityCheck?.answers)).filter((a) => a.answer === 'NOT_OK').length;
      return { id: j.id, jobNumber: j.jobNumber, status: j.status, vehicle: [j.vehicle.make, j.vehicle.model].filter(Boolean).join(' ') || 'Vehicle', plate: j.vehicle.plateNumber, customer: customerName(j.customer, reveal), since: j.updatedAt, notOk, passed: Boolean(j.qualityCheck?.passedAt) && notOk === 0 };
    }),
  };
}


export type QcDashboardItem = { id: string; title: string; detail: string; url: string; createdAt: Date };

/**
 * The dashboard's notifications for Stage 3: a job waiting for QC (to the
 * person who does QC) and a job ready to release (to the MD alone).
 */
export async function getQcReleaseDashboardItems(): Promise<QcDashboardItem[]> {
  await requireUser();
  const p = await getPrincipal();
  const orgBranchIds = p.orgBranchIds ?? [];
  if (!orgBranchIds.length) return [];
  const qcBy = await qcByFor(orgBranchIds[0]!);
  const qcBranches: string[] = [];
  const releaseBranches: string[] = [];
  for (const b of orgBranchIds) {
    if (await mayDoQc({ branchId: b }, qcBy)) qcBranches.push(b);
    if (await allows('workshop.vehicle.release', { branchId: b })) releaseBranches.push(b);
  }
  const [waiting, ready] = await Promise.all([
    qcBranches.length ? prisma.jobCard.findMany({
      where: { branchId: { in: qcBranches }, status: 'QUALITY_CHECK' },
      orderBy: { updatedAt: 'desc' }, take: 10,
      select: { id: true, jobNumber: true, updatedAt: true, qualityCheck: { select: { answers: true, passedAt: true } } },
    }) : [],
    releaseBranches.length ? prisma.jobCard.findMany({
      where: { branchId: { in: releaseBranches }, status: { in: ['READY_FOR_COLLECTION', 'CLOSED'] }, release: null, qualityCheck: { passedAt: { not: null } } },
      orderBy: { updatedAt: 'desc' }, take: 10,
      select: { id: true, jobNumber: true, updatedAt: true },
    }) : [],
  ]);
  const items: QcDashboardItem[] = [];
  for (const j of waiting) {
    const notOk = Object.values(readQcAnswers(j.qualityCheck?.answers)).filter((a) => a.answer === 'NOT_OK').length;
    if (j.qualityCheck?.passedAt && !notOk) continue;
    items.push({
      id: `qc-${j.id}`,
      title: notOk ? `Recheck QC: ${j.jobNumber}` : `QC waiting: ${j.jobNumber}`,
      detail: notOk ? `${notOk} Not OK to recheck once fixed.` : 'The work is done. Do the quality check.',
      url: `/workshop/job-cards/${j.id}/qc`,
      createdAt: j.updatedAt,
    });
  }
  for (const j of ready) {
    items.push({ id: `release-${j.id}`, title: `Ready to release: ${j.jobNumber}`, detail: 'QC passed. Release the vehicle when the customer collects.', url: `/workshop/job-cards/${j.id}/release`, createdAt: j.updatedAt });
  }
  return items;
}
