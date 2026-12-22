import { prisma } from '@ejo/database';
import { termsForVersion } from '@/lib/document-terms';
import type { DocumentTerms } from '@ejo/utils/document-terms';
import { fuelLabel, inventoryExceptions, photoSlotLabel, inventoryItem, warningLightLabel, type InventoryState } from '@ejo/utils/job-order';

/**
 * The photo stages a customer sees on their job card: the check-in photos
 * once signed, and the repair (before, after, old and new part) and release
 * photos once the work is finished. Examination and quality-check photos
 * stay with the workshop.
 */
export const CUSTOMER_PHOTO_STAGES = ['CHECK_IN', 'WORK', 'COLLECTION'] as const;
/** The work and release photos show only from here on (no half-done work). */
export const WORK_PHOTOS_FROM = ['COMPLETED', 'READY_FOR_COLLECTION', 'CHECKED_OUT', 'CLOSED'] as const;

/** True when a photo of this stage may be shown on a job card in this status. */
export function customerMaySeePhoto(stage: string, status: string): boolean {
  if (stage === 'CHECK_IN') return true;
  return (stage === 'WORK' || stage === 'COLLECTION') && (WORK_PHOTOS_FROM as readonly string[]).includes(status);
}

/** What a repair photo shows, from its slot ("repair-<id>-before" …). */
export function repairPhotoLabel(slot: string | null): string {
  const end = slot?.split('-').pop();
  return end === 'before' ? 'Before' : end === 'after' ? 'After' : end === 'old' ? 'Old part removed' : end === 'new' ? 'New part fitted' : 'Photo';
}

const OLD_PART: Record<string, string> = { RETURNED: 'Returned to you', KEPT: 'Kept by the workshop', DISPOSED: 'Disposed of' };

export type CustomerWorkPhotos = {
  repairs: { id: string; description: string; oldPart: string | null; oldPartWhere: string | null; photos: { id: string; label: string; takenAt: Date }[] }[];
  release: { id: string; label: string; takenAt: Date }[];
};

/**
 * The repairs on the customer's own job card with their photos, and the
 * photos taken at release. Nothing until the work is finished.
 */
export async function customerWorkPhotos(jobCardId: string, customerId: string): Promise<CustomerWorkPhotos | null> {
  const j = await prisma.jobCard.findFirst({
    where: { id: jobCardId, customerId },
    select: {
      status: true,
      repairs: { orderBy: { createdAt: 'asc' }, select: { id: true, description: true, oldPart: true, oldPartDisposition: true } },
      photos: { where: { removedAt: null, stage: { in: ['WORK', 'COLLECTION'] } }, orderBy: { takenAt: 'asc' }, select: { id: true, stage: true, slot: true, takenAt: true } },
    },
  });
  if (!j || !(WORK_PHOTOS_FROM as readonly string[]).includes(String(j.status))) return null;
  const repairs = j.repairs.map((r) => ({
    id: r.id, description: r.description, oldPart: r.oldPart, oldPartWhere: r.oldPartDisposition ? OLD_PART[r.oldPartDisposition] ?? null : null,
    photos: j.photos.filter((p) => p.stage === 'WORK' && p.slot?.startsWith(`repair-${r.id}-`)).map((p) => ({ id: p.id, label: repairPhotoLabel(p.slot), takenAt: p.takenAt })),
  })).filter((r) => r.photos.length > 0 || r.oldPart);
  const release = j.photos.filter((p) => p.stage === 'COLLECTION').map((p) => ({ id: p.id, label: 'At release', takenAt: p.takenAt }));
  return repairs.length || release.length ? { repairs, release } : null;
}

export type CustomerCheckIn = {
  signedAt: Date;
  signedBy: string | null;
  odometer: number | null;
  fuel: string;
  warningLights: string[];
  serviceRequested: string | null;
  notPresent: string[];
  observations: string | null;
  photos: { id: string; label: string; takenAt: Date }[];
  /** Phase 3: the Terms of the version the Job Order was issued with (none before the Terms existed). */
  terms: DocumentTerms | null;
};

/**
 * The signed check-in of the customer's own Job Card, in plain words, with
 * its photos. Nothing until the customer has signed it. No staff names
 * beyond the service consultant the customer met; no internal notes.
 */
export async function customerCheckIn(jobCardId: string, customerId: string): Promise<CustomerCheckIn | null> {
  const j = await prisma.jobCard.findFirst({
    where: { id: jobCardId, customerId },
    select: {
      mileageAtCheckIn: true,
      branch: { select: { businessUnit: { select: { organisationId: true } } } },
      checkIn: { select: { completedAt: true, customerSignedName: true, fuelLevel: true, warningLights: true, warningOther: true, serviceRequested: true, observations: true, termsVersion: true } },
      inventoryItems: { where: { phase: 'CHECK_IN' }, select: { code: true, state: true, note: true } },
      photos: { where: { removedAt: null, stage: 'CHECK_IN' }, orderBy: { takenAt: 'asc' }, select: { id: true, slot: true, takenAt: true } },
    },
  });
  const c = j?.checkIn;
  if (!j || !c?.completedAt) return null;
  return {
    signedAt: c.completedAt,
    signedBy: c.customerSignedName,
    odometer: j.mileageAtCheckIn,
    fuel: fuelLabel(c.fuelLevel),
    warningLights: [...c.warningLights.map(warningLightLabel), ...(c.warningOther ? [c.warningOther] : [])],
    serviceRequested: c.serviceRequested,
    notPresent: inventoryExceptions(j.inventoryItems.map((i) => ({ code: i.code, state: i.state as InventoryState, note: i.note }))),
    observations: c.observations,
    photos: j.photos.map((p) => ({ id: p.id, label: (p.slot ? photoSlotLabel(p.slot) || inventoryItem(p.slot)?.label : '') || 'Photo', takenAt: p.takenAt })),
    terms: await termsForVersion(j.branch.businessUnit.organisationId, c.termsVersion),
  };
}
