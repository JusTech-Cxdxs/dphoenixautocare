'use server';

import { organisationOfBranchId } from '@/lib/branch-org';
import { randomBytes } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { prisma } from '@ejo/database';
import { deletePhoto, photoStorage, putPhoto } from '@ejo/utils/photo-storage';
import { allows, seeJobCard, NOT_AVAILABLE } from '@/lib/authz/server';
import { requireUser } from './workshop';
import { writeAuditLog } from '@/lib/workshop-core';
import { isPhotoStage, MAX_PHOTO_BYTES, MAX_PHOTOS_PER_JOB, photoObjectPath, sniffImage } from '@/lib/workshop/photo-rules';
import { CHECK_IN_PHOTO_SLOTS, inventoryItem } from '@/lib/check-in/job-order';
import { isStage3Slot } from '@/lib/workshop/examination';

/**
 * Photos on a Job Card (taken from Rock Foundation's job-card-photos.ts):
 * Front Desk at check-in and release, the people working on the job during
 * the examination, the work and the quality check. Anyone who may open the
 * Job Card sees them. Each photo is shrunk in the browser, checked here to
 * be a real image, and stored in the private Supabase Storage bucket; the
 * database keeps who took it, when, and the stage it belongs to.
 */

class PhotoError extends Error {}

/** Who may add photos: Front Desk, or whoever examines or works on the Job Card. */
const ADD_PHOTOS = ['workshop.job_card.create', 'workshop.inspection.perform', 'workshop.job.work'] as const;

const PHOTOS_OFF = 'Photo storage is not set up yet. Photos can be added once it is.';

/** The Job Card as a record for the permission check (branch, assignees, creator), with its organisation. */
async function photoRecord(jobCardId: string) {
  const j = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: { branchId: true, supervisorId: true, assignedTechnicianId: true, createdById: true },
  });
  const organisationId = j ? await organisationOfBranchId(j.branchId) : null;
  return j && organisationId ? { rec: { branchId: j.branchId, assigneeIds: [j.supervisorId, j.assignedTechnicianId], ownerIds: [j.createdById] }, organisationId } : null;
}

async function mayAdd(jobCardId: string): Promise<boolean> {
  const r = await photoRecord(jobCardId);
  return Boolean(r) && (await Promise.all(ADD_PHOTOS.map((k) => allows(k, r!.rec)))).some(Boolean);
}

export type JobCardPhotoRow = { id: string; stage: string; slot: string | null; caption: string | null; takenAt: Date; takenBy: string | null; takenById: string | null; width: number | null; height: number | null };

export async function listJobCardPhotos(jobCardId: string): Promise<{ photos: JobCardPhotoRow[]; canAdd: boolean; storageReady: boolean }> {
  await requireUser();
  await seeJobCard(jobCardId, 'listJobCardPhotos');
  const [rows, canAdd] = await Promise.all([
    prisma.jobCardPhoto.findMany({
      // Purchase receipts (Stage 6) are kept on their Purchase Request, not with the job's photos.
      where: { jobCardId, removedAt: null, stage: { not: 'PURCHASE' } },
      orderBy: { takenAt: 'asc' },
      select: { id: true, stage: true, slot: true, caption: true, takenAt: true, takenById: true, width: true, height: true, takenBy: { select: { fullName: true } } },
    }),
    mayAdd(jobCardId),
  ]);
  return {
    canAdd,
    storageReady: photoStorage() !== null,
    photos: rows.map((r) => ({ id: r.id, stage: r.stage, slot: r.slot, caption: r.caption, takenAt: r.takenAt, takenBy: r.takenBy?.fullName ?? null, takenById: r.takenById, width: r.width, height: r.height })),
  };
}

/** A slot is a guided check-in photo, an inventory item, or Stage 3's (a finding, a repair, the QC photos), or nothing. */
function cleanSlot(raw: unknown): string | null {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return null;
  if (CHECK_IN_PHOTO_SLOTS.some((x) => x.slot === s) || inventoryItem(s) || isStage3Slot(s)) return s;
  return null;
}

/** One photo, already shrunk in the browser. FormData: jobCardId, stage, slot, photo (a file), width, height, caption. */
export async function uploadJobCardPhoto(f: FormData): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const user = await requireUser();
    const jobCardId = String(f.get('jobCardId') ?? '');
    await seeJobCard(jobCardId, 'uploadJobCardPhoto');
    const storage = photoStorage();
    if (!storage) throw new PhotoError(PHOTOS_OFF);
    const r = await photoRecord(jobCardId);
    if (!r || !(await Promise.all(ADD_PHOTOS.map((k) => allows(k, r.rec)))).some(Boolean)) throw new PhotoError('You can look at these photos, but adding them is for Front Desk and the people working on this job.');
    const stage = String(f.get('stage') ?? 'CHECK_IN');
    if (!isPhotoStage(stage)) throw new PhotoError('Choose when the photo was taken.');
    if (stage === 'CHECK_IN') {
      // Check-in photos belong to the check-in: taken by whoever fills it in, and fixed once the customer has signed.
      if (!(await allows('workshop.job_card.create', r.rec))) throw new PhotoError('Check-in photos are taken by Front Desk at check-in. Add yours at the step you are working on.');
      const signed = await prisma.jobCardCheckIn.findUnique({ where: { jobCardId }, select: { completedAt: true } });
      if (signed?.completedAt) throw new PhotoError('The check-in is signed, so its photos are fixed. Add new photos at the step you are working on.');
    }
    const file = f.get('photo');
    if (!(file instanceof Blob) || file.size === 0) throw new PhotoError('Choose a photo.');
    if (file.size > MAX_PHOTO_BYTES) throw new PhotoError('That photo is too large. Take it again, or choose a smaller one.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const type = sniffImage(bytes);
    if (!type) throw new PhotoError('That file is not a photo (JPEG, PNG or WebP).');
    const count = await prisma.jobCardPhoto.count({ where: { jobCardId, removedAt: null } });
    if (count >= MAX_PHOTOS_PER_JOB) throw new PhotoError(`A Job Card holds up to ${MAX_PHOTOS_PER_JOB} photos.`);
    const dim = (k: string) => { const n = Number(f.get(k)); return Number.isInteger(n) && n > 0 && n < 20_000 ? n : null; };
    const caption = String(f.get('caption') ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || null;
    const slot = cleanSlot(f.get('slot'));
    // The object first, then the row: a row never points at nothing.
    const objectPath = photoObjectPath(r.organisationId, jobCardId, `${Date.now().toString(36)}-${randomBytes(12).toString('hex')}`, type);
    await putPhoto(storage, objectPath, bytes, type);
    const row = await prisma.jobCardPhoto.create({
      data: { jobCardId, stage, slot, objectPath, contentType: type, sizeBytes: bytes.length, width: dim('width'), height: dim('height'), caption, takenById: user.id },
      select: { id: true },
    });
    await writeAuditLog({ userId: user.id, action: 'job_card.photo_added', entityType: 'JobCard', entityId: jobCardId, metadata: { photoId: row.id, stage, slot, sizeBytes: bytes.length } });
    revalidatePath(`/workshop/job-cards/${jobCardId}`);
    return { ok: true, id: row.id };
  } catch (err) {
    return { ok: false, error: err instanceof PhotoError ? err.message : err instanceof Error && err.message === NOT_AVAILABLE ? NOT_AVAILABLE : 'The photo could not be saved. Try again.' };
  }
}

/** Removes a photo taken by mistake: the person who took it, or the MD. The record keeps that it was removed. */
export async function removeJobCardPhoto(photoId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const user = await requireUser();
    const photo = typeof photoId === 'string' && /^[a-z0-9]{20,40}$/.test(photoId)
      ? await prisma.jobCardPhoto.findFirst({ where: { id: photoId, removedAt: null }, select: { id: true, jobCardId: true, takenById: true, stage: true, objectPath: true } })
      : null;
    if (!photo) throw new PhotoError(NOT_AVAILABLE);
    await seeJobCard(photo.jobCardId, 'removeJobCardPhoto');
    if (photo.takenById !== user.id && !(await allows('workshop.close.approve'))) throw new PhotoError('Only the person who took the photo, or the MD, can remove it.');
    const done = await prisma.jobCardPhoto.updateMany({ where: { id: photo.id, removedAt: null }, data: { removedAt: new Date(), removedById: user.id } });
    if (done.count === 0) return { ok: true };
    const storage = photoStorage();
    if (storage) await deletePhoto(storage, photo.objectPath).catch(() => undefined);
    await writeAuditLog({ userId: user.id, action: 'job_card.photo_removed', entityType: 'JobCard', entityId: photo.jobCardId, metadata: { photoId: photo.id, stage: photo.stage } });
    revalidatePath(`/workshop/job-cards/${photo.jobCardId}`);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof PhotoError ? err.message : 'The photo could not be removed.' };
  }
}
