'use server';

import { organisationOfBranchId } from '@/lib/branch-org';
import { revalidatePath } from 'next/cache';
import { prisma } from '@ejo/database';
import { allows, authorizeOnJobCard, seeJobCard } from '@/lib/authz/server';
import { requireUser } from './workshop';
import { writeAuditLog } from '@/lib/workshop-core';
import { checkInventory, cleanWarningLights, isFuelLevel, type InventoryAnswer, type InventoryState } from '@/lib/check-in/job-order';
import { cleanColour } from '@/lib/vehicle-colours';
import { canRevealPrivate, presentPrivate } from '@/lib/private-customers';
import { hasEmail } from '@/lib/customer-email';
import { currentTermsVersion, organisationOfJobCard } from '@/lib/document-terms';
import { planTicks, tickBoxesFor, tickedPositions, writeTicks, type TickBox } from '@/lib/check-in/ticks';

/**
 * The check-in Job Order (their paper form, page 1) on a Job Card: the
 * customer's and vehicle's details, the warning lights, the fuel level, the
 * service requested, the inventory (A to D, plus E observations) and the two
 * signatures. Front Desk (or the MD) fills it in at the counter; anyone who
 * may open the Job Card reads it.
 */

class CheckInError extends Error {}

const clean = (v: unknown, max: number): string | null => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '') || null;
const cleanBlock = (v: unknown, max: number): string | null => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim().slice(0, max) : '') || null;

const pngUrl = (b: Uint8Array | null | undefined): string | null => (b && b.length ? `data:image/png;base64,${Buffer.from(b).toString('base64')}` : null);

export type CheckInView = {
  jobCardId: string;
  jobNumber: string;
  status: string;
  customer: { id: string; fullName: string; title: string | null; isPrivate: boolean; privateNumber: number | null; customerType: string; address: string | null; email: string | null; phone: string | null; altPhone: string | null };
  vehicle: { id: string; workshopNumber: string | null; isPrivate: boolean; plateNumber: string | null; make: string | null; model: string | null; year: number | null; chassisNumber: string | null; colour: string | null; engineCapacity: string | null };
  mileageAtCheckIn: number | null;
  complaints: string[];
  fuelLevel: string | null;
  warningLights: string[];
  warningOther: string | null;
  serviceRequested: string | null;
  observations: string | null;
  inventory: Record<string, { state: InventoryState; note: string | null }>;
  customerSignedName: string | null;
  customerSignedAt: Date | null;
  hasCustomerSignature: boolean;
  /** The drawn signatures as images (data URLs), for the screen and the printed sheet. */
  customerSignature: string | null;
  consultantSignature: string | null;
  consultant: { id: string; fullName: string } | null;
  consultantSignedAt: Date | null;
  hasConsultantSignature: boolean;
  completedAt: Date | null;
  summarySentAt: Date | null;
  /** Phase 3: the tick boxes (the Job Card's own once checked in, else the organisation's current list, none ticked). */
  ticks: TickBox[];
  /** Phase 3: the Terms of the version the Job Order was issued with (none for one saved before the Terms). */
  termsVersion: number | null;
  organisationId: string | null;
};

/** The Job Order as it stands (empty fields where nothing is recorded yet). */
export async function getCheckIn(jobCardId: string): Promise<CheckInView | null> {
  await requireUser();
  await seeJobCard(jobCardId, 'getCheckIn');
  const j = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      id: true, jobNumber: true, status: true, mileageAtCheckIn: true,
      branch: { select: { businessUnit: { select: { organisationId: true } } } },
      customer: { select: { title: true, isPrivate: true, privateNumber: true, customerType: true, id: true, fullName: true, address: true, email: true, phone: true, altPhone: true } },
      vehicle: { select: { workshopNumber: true, isPrivate: true, id: true, plateNumber: true, make: true, model: true, year: true, chassisNumber: true, colour: true, engineCapacity: true } },
      complaints: { orderBy: { sequenceNumber: 'asc' }, select: { description: true } },
      checkIn: { select: { fuelLevel: true, warningLights: true, warningOther: true, serviceRequested: true, observations: true, customerSignedName: true, customerSignedAt: true, consultantSignedAt: true, completedAt: true, summarySentAt: true, termsVersion: true, consultant: { select: { id: true, fullName: true } } } },
      inventoryItems: { where: { phase: 'CHECK_IN' }, select: { code: true, state: true, note: true } },
    },
  });
  if (!j) return null;
  const signed = await prisma.jobCardCheckIn.findUnique({
    where: { jobCardId },
    select: { customerSignature: true, consultantSignature: true },
  });
  const c = j.checkIn;
  // A private customer's phone, email, address and the vehicle's VIN are blank for a person who may not see them.
  const { customer, vehicle } = await presentPrivate({ customer: j.customer, vehicle: j.vehicle });
  return {
    jobCardId: j.id, jobNumber: j.jobNumber, status: j.status,
    customer, vehicle, mileageAtCheckIn: j.mileageAtCheckIn,
    complaints: j.complaints.map((x) => x.description).filter((d) => !d.startsWith('[Inspection:')),
    fuelLevel: c?.fuelLevel ?? null, warningLights: c?.warningLights ?? [], warningOther: c?.warningOther ?? null,
    serviceRequested: c?.serviceRequested ?? null, observations: c?.observations ?? null,
    inventory: Object.fromEntries(j.inventoryItems.map((i) => [i.code, { state: i.state as InventoryState, note: i.note }])),
    customerSignedName: c?.customerSignedName ?? null, customerSignedAt: c?.customerSignedAt ?? null, hasCustomerSignature: Boolean(signed?.customerSignature),
    consultant: c?.consultant ?? null, consultantSignedAt: c?.consultantSignedAt ?? null, hasConsultantSignature: Boolean(signed?.consultantSignature),
    customerSignature: pngUrl(signed?.customerSignature), consultantSignature: pngUrl(signed?.consultantSignature),
    completedAt: c?.completedAt ?? null, summarySentAt: c?.summarySentAt ?? null,
    ticks: (await tickBoxesFor(j.id, j.branch.businessUnit.organisationId)).boxes,
    termsVersion: c?.termsVersion ?? null,
    organisationId: j.branch.businessUnit.organisationId,
  };
}

export type CheckInInput = {
  customer: { address?: string; email?: string; phone?: string; altPhone?: string };
  vehicle: { year?: string; chassisNumber?: string; colour?: string; engineCapacity?: string; odometer?: string };
  fuelLevel?: string;
  warningLights: string[];
  warningOther?: string;
  serviceRequested?: string;
  observations?: string;
  inventory: InventoryAnswer[];
  /** Phase 3: the check-in tick boxes ticked with the customer present (their positions). */
  ticks?: number[];
  /** The boxes the form showed as ticked when it was opened: only those can be unticked by this save. */
  ticksShown?: number[];
};

/** Who fills in the Job Order: Front Desk (who opens Job Cards) or the MD, on this job's branch. */
async function checkInJob(jobCardId: string) {
  const user = await requireUser();
  const job = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { id: true, status: true, customerId: true, vehicleId: true, jobNumber: true } });
  if (!job) throw new CheckInError('This Job Card no longer exists.');
  if (['CHECKED_OUT', 'CANCELLED'].includes(job.status)) throw new CheckInError('This Job Card is finished: its check-in can no longer change.');
  return { user, job };
}

/** Saves the Job Order (everything but the signatures). Only what was answered is kept; the rest is "not checked". */
export async function saveCheckIn(jobCardId: string, input: CheckInInput): Promise<void> {
  await authorizeOnJobCard('workshop.job_card.create', jobCardId, 'checkIn.save');
  const { user, job } = await checkInJob(jobCardId);
  const inv = checkInventory(input.inventory);
  if (!inv.ok) throw new CheckInError(inv.message);
  if (input.fuelLevel && !isFuelLevel(input.fuelLevel)) throw new CheckInError('Choose the fuel level: Full, ¾, ½, ¼ or Empty.');
  // Phase 3: every required tick box is ticked before anything is saved (the server's own check).
  const organisationId = await organisationOfJobCard(jobCardId);
  const ticks = await planTicks(jobCardId, organisationId, tickedPositions(input.ticks), tickedPositions(input.ticksShown));
  if (!ticks.ok) throw new CheckInError(ticks.message);
  const [termsVersion, me] = await Promise.all([currentTermsVersion(organisationId), prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true } })]);

  // The vehicle's details as on the Job Order.
  const yearRaw = clean(input.vehicle.year, 4);
  const year = yearRaw ? Number(yearRaw) : null;
  if (yearRaw && (!Number.isInteger(year) || year! < 1950 || year! > new Date().getFullYear() + 1)) throw new CheckInError('Enter the year of manufacture as four digits, e.g. 2018.');
  // What a person may not see they cannot change from this form either: a private customer's contact details and the VIN come
  // back blank, so they are left as they are (not blanked) when saved.
  const [mayReveal, owner] = await Promise.all([canRevealPrivate(), prisma.customerVehicle.findUnique({ where: { id: job.vehicleId }, select: { isPrivate: true, customer: { select: { isPrivate: true } } } })]);
  const hidden = !mayReveal && Boolean(owner?.isPrivate || owner?.customer.isPrivate);
  const vin = hidden ? null : clean(input.vehicle.chassisNumber, 40)?.toUpperCase().replace(/\s+/g, '') ?? null;
  if (vin) {
    const clash = await prisma.customerVehicle.findFirst({ where: { chassisNumber: vin, NOT: { id: job.vehicleId } }, select: { id: true } });
    if (clash) throw new CheckInError('Another vehicle already has that VIN. Check the number on the plate.');
  }
  // The odometer as read on the dashboard (km): kept on the Job Card, and on the vehicle as its latest reading.
  const odoRaw = clean(input.vehicle.odometer, 9)?.replace(/[,\s]/g, '') ?? null;
  const odometer = odoRaw ? Number(odoRaw) : null;
  if (odoRaw && (!Number.isInteger(odometer) || odometer! < 0 || odometer! > 2_000_000)) throw new CheckInError('Enter the odometer reading in kilometres, digits only.');
  // The customer's details: a missing email can be added here; an existing one is changed on the customer's page.
  const email = hidden ? null : clean(input.customer.email, 200)?.toLowerCase() ?? null;
  const current = await prisma.customer.findUniqueOrThrow({ where: { id: job.customerId }, select: { email: true } });
  let setEmail: string | undefined;
  if (email && !hasEmail(current.email)) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new CheckInError('That email address does not look right.');
    const taken = await prisma.customer.findFirst({ where: { email, NOT: { id: job.customerId } }, select: { id: true } });
    if (taken) throw new CheckInError('Another customer already has that email address.');
    setEmail = email;
  }

  await prisma.$transaction(async (tx) => {
    if (!hidden) await tx.customer.update({
      where: { id: job.customerId },
      data: {
        address: clean(input.customer.address, 80),
        phone: clean(input.customer.phone, 40),
        altPhone: clean(input.customer.altPhone, 40),
        ...(setEmail ? { email: setEmail } : {}),
      },
    });
    await tx.customerVehicle.update({
      where: { id: job.vehicleId },
      data: {
        year,
        ...(hidden ? {} : { chassisNumber: vin }),
        colour: input.vehicle.colour ? cleanColour(input.vehicle.colour) : null,
        engineCapacity: clean(input.vehicle.engineCapacity, 20),
        ...(odometer !== null ? { mileage: odometer } : {}),
      },
    });
    if (odometer !== null) await tx.jobCard.update({ where: { id: jobCardId }, data: { mileageAtCheckIn: odometer } });
    const data = {
      fuelLevel: input.fuelLevel || null,
      warningLights: cleanWarningLights(input.warningLights),
      warningOther: clean(input.warningOther, 200),
      serviceRequested: cleanBlock(input.serviceRequested, 1000),
      observations: cleanBlock(input.observations, 2000),
    };
    // Phase 3: the Job Order is issued with the Terms in force when it is first saved (a reprint shows that version).
    await tx.jobCardCheckIn.upsert({ where: { jobCardId }, create: { jobCardId, ...data, termsVersion }, update: data });
    await writeTicks(tx, { jobCardId, ...ticks.plan }, { id: user.id, name: me?.fullName ?? 'Staff' });
    // The inventory: one row per item answered (replacing the earlier answers at check-in).
    await tx.jobCardInventoryItem.deleteMany({ where: { jobCardId, phase: 'CHECK_IN' } });
    await tx.jobCardInventoryItem.createMany({ data: inv.answers.map((a) => ({ jobCardId, phase: 'CHECK_IN', code: a.code, state: a.state, note: a.note ?? null, checkedById: user.id })) });
  });
  const notPresent = inv.answers.filter((a) => a.state !== 'PRESENT').map((a) => `${a.code}: ${a.state}`);
  await writeAuditLog({ userId: user.id, action: 'job_card.check_in_saved', entityType: 'JobCard', entityId: jobCardId, metadata: { jobNumber: job.jobNumber, fuelLevel: input.fuelLevel || null, warningLights: cleanWarningLights(input.warningLights), notPresent, ticked: ticks.plan.boxes.filter((b) => ticks.plan.tick.includes(b.position)).map((b) => b.text), unticked: ticks.plan.boxes.filter((b) => ticks.plan.untick.includes(b.position)).map((b) => b.text) } });
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  revalidatePath(`/workshop/job-cards/${jobCardId}/check-in`);
}

/** A drawn signature (data:image/png;base64,…), checked to be a small real PNG. */
async function signatureBytes(dataUrl: string | null | undefined): Promise<Uint8Array | null> {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec((dataUrl ?? '').trim());
  if (!m) return null;
  const bytes = new Uint8Array(Buffer.from(m[1]!, 'base64'));
  if (bytes.length < 100 || bytes.length > 300_000) return null;
  if (!(bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)) return null;
  return bytes;
}

/**
 * The customer's acknowledgement and the service consultant's signature:
 * both signed on the screen (or later on the printed sheet). Finishes the
 * check-in. The consultant is picked from the staff records.
 */
export async function signCheckIn(jobCardId: string, input: { customerName: string; customerSignature: string; consultantId: string; consultantSignature?: string }): Promise<{ completed: boolean }> {
  await authorizeOnJobCard('workshop.job_card.create', jobCardId, 'checkIn.sign');
  const { user, job } = await checkInJob(jobCardId);
  const existing = await prisma.jobCardCheckIn.findUnique({ where: { jobCardId }, select: { id: true, completedAt: true } });
  // The Job Order is saved first (what was answered of the inventory; nothing has to be).
  if (!existing) throw new CheckInError('Save the Job Order first.');
  const customerName = clean(input.customerName, 120);
  if (!customerName || customerName.length < 2) throw new CheckInError('Write the name of the person signing for the vehicle.');
  const customerSig = await signatureBytes(input.customerSignature);
  if (!customerSig) throw new CheckInError('The customer signs in the box first.');
  const org = await organisationOfBranchId((await prisma.jobCard.findUniqueOrThrow({ where: { id: jobCardId }, select: { branchId: true } })).branchId);
  // The service consultant: the one chosen, or else the person signed in (a staff member of the same organisation).
  const consultantId = input.consultantId || user.id;
  const consultant = org
    ? await prisma.user.findFirst({ where: { id: consultantId, organisationId: org, accountType: 'EMPLOYEE', isActive: true }, select: { id: true, fullName: true } })
    : null;
  if (!consultant) throw new CheckInError(input.consultantId ? 'Choose the service consultant from the staff list.' : 'Choose the service consultant from the staff list: your own account is not a staff member of this workshop.');
  const consultantSig = await signatureBytes(input.consultantSignature);
  const now = new Date();
  await prisma.jobCardCheckIn.update({
    where: { jobCardId },
    data: {
      customerSignature: Buffer.from(customerSig), customerSignedName: customerName, customerSignedAt: now,
      consultantId: consultant.id, ...(consultantSig ? { consultantSignature: Buffer.from(consultantSig), consultantSignedAt: now } : {}),
      completedAt: existing.completedAt ?? now, completedById: user.id,
    },
  });
  await writeAuditLog({ userId: user.id, action: 'job_card.check_in_signed', entityType: 'JobCard', entityId: jobCardId, metadata: { jobNumber: job.jobNumber, customer: customerName, consultant: consultant.fullName, consultantSigned: Boolean(consultantSig) } });
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  revalidatePath(`/workshop/job-cards/${jobCardId}/check-in`);
  return { completed: !existing.completedAt };
}

/** The staff who can be named as the service consultant (anyone on the staff list), the person signing in first. */
export async function listCheckInConsultants(jobCardId: string): Promise<{ id: string; fullName: string }[]> {
  const user = await requireUser();
  await seeJobCard(jobCardId, 'listCheckInConsultants');
  const org = await organisationOfBranchId((await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { branchId: true } }))?.branchId);
  if (!org) return [];
  const rows = await prisma.user.findMany({
    where: { organisationId: org, accountType: 'EMPLOYEE', isActive: true, erasedAt: null, binnedAt: null },
    orderBy: { fullName: 'asc' },
    select: { id: true, fullName: true },
    take: 500,
  });
  return [...rows.filter((r) => r.id === user.id), ...rows.filter((r) => r.id !== user.id)];
}

/** Where the check-in stands, for the Job Card page: not started, saved, or signed. */
export async function checkInStatus(jobCardId: string): Promise<{ saved: boolean; completedAt: Date | null; mayFill: boolean }> {
  await requireUser();
  await seeJobCard(jobCardId, 'checkInStatus');
  const [c, answered, job] = await Promise.all([
    prisma.jobCardCheckIn.findUnique({ where: { jobCardId }, select: { completedAt: true } }),
    prisma.jobCardInventoryItem.count({ where: { jobCardId, phase: 'CHECK_IN' } }),
    prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { status: true, branchId: true, supervisorId: true, assignedTechnicianId: true, createdById: true } }),
  ]);
  const mayFill = Boolean(job) && !['CHECKED_OUT', 'CANCELLED'].includes(job!.status)
    && (await allows('workshop.job_card.create', { branchId: job!.branchId, assigneeIds: [job!.supervisorId, job!.assignedTechnicianId], ownerIds: [job!.createdById] }));
  return { saved: Boolean(c) && answered > 0, completedAt: c?.completedAt ?? null, mayFill };
}
