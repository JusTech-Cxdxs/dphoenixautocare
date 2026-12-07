import { prisma } from '@ejo/database';
import { fuelLabel, inventoryExceptions, photoSlotLabel, inventoryItem, warningLightLabel, type InventoryState } from '@ejo/utils/job-order';

/** The photo stages a customer sees on their Job Card: the check-in now (the work and release photos come with the later stages). */
export const CUSTOMER_PHOTO_STAGES = ['CHECK_IN'] as const;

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
      checkIn: { select: { completedAt: true, customerSignedName: true, fuelLevel: true, warningLights: true, warningOther: true, serviceRequested: true, observations: true } },
      inventoryItems: { where: { phase: 'CHECK_IN' }, select: { code: true, state: true, note: true } },
      photos: { where: { removedAt: null, stage: { in: [...CUSTOMER_PHOTO_STAGES] } }, orderBy: { takenAt: 'asc' }, select: { id: true, slot: true, takenAt: true } },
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
  };
}
