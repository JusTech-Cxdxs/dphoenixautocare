import 'server-only';
import { cache } from 'react';
import { prisma, type Prisma } from '@ejo/database';
import { allows } from '@/lib/authz/server';
import { maskPrivate } from '@/lib/private-mask';
import { formatWorkshopNumber, cleanVehiclePrefix } from '@ejo/utils/vehicle-ref';
import { organisationCode } from '@/lib/employee-id';

/**
 * Private (VIP) customers and workshop numbers: the server side (Phase 2).
 * Not a 'use server' file: these are internal helpers, never endpoints.
 *
 *   customer.private.view   sees a private customer's name, phone, address, plate and VIN
 *                           (the MD and the Administrator).
 *   customer.private.find   also finds them in search, exports, analytics lists, bulk
 *                           documents and the mail record picker (the MD only).
 */

type Tx = Prisma.TransactionClient;

/** Whether the person may see private customers (false when nobody is signed in). */
export const canRevealPrivate = cache(async (): Promise<boolean> => {
  try {
    return await allows('customer.private.view');
  } catch {
    return false;
  }
});

/** Whether the person may find private customers in search, exports and lists. */
export const canFindPrivate = cache(async (): Promise<boolean> => {
  try {
    return await allows('customer.private.find');
  } catch {
    return false;
  }
});

/** Masks a result for the person asking (see maskPrivate). The display getters call it on what they return. */
export async function presentPrivate<T>(value: T): Promise<T> {
  return maskPrivate(value, await canRevealPrivate());
}

/** A where-clause part that leaves private customers out unless the person may find them. */
export async function withoutPrivateCustomers(): Promise<{ isPrivate?: false }> {
  return (await canFindPrivate()) ? {} : { isPrivate: false };
}

/** The ids of the organisation's private customers for someone who may not find them (none for someone who may): for records that carry only a customer id. */
export async function hiddenCustomerIds(organisationId: string | null): Promise<string[]> {
  if (await canFindPrivate()) return [];
  const rows = await prisma.customer.findMany({ where: { isPrivate: true, ...(organisationId ? { organisationId } : {}) }, select: { id: true } });
  return rows.map((r) => r.id);
}

/**
 * The audit trail, scrubbed: for anyone who may not see private customers, the entries about a private customer
 * or their vehicle (and what was recorded under their other names) are left out.
 */
export async function privateAuditFence(organisationId: string | null): Promise<Record<string, unknown>> {
  if (await canRevealPrivate()) return {};
  const orgFilter = organisationId ? { organisationId } : {};
  const [customers, vehicles] = await Promise.all([
    prisma.customer.findMany({ where: { isPrivate: true, ...orgFilter }, select: { id: true } }),
    prisma.customerVehicle.findMany({ where: { isPrivate: true, ...(organisationId ? { customer: { organisationId } } : {}) }, select: { id: true } }),
  ]);
  const clauses: Record<string, unknown>[] = [];
  if (customers.length) clauses.push({ entityType: { in: ['Customer', 'db:Customer', 'CustomerCompany', 'db:CustomerCompany', 'CustomerContact', 'db:CustomerContact'] }, entityId: { in: customers.map((c) => c.id) } });
  if (vehicles.length) clauses.push({ entityType: { in: ['CustomerVehicle', 'db:CustomerVehicle'] }, entityId: { in: vehicles.map((v) => v.id) } });
  return clauses.length ? { NOT: { OR: clauses } } : {};
}

/** The same, for a vehicle's own flag. */
export async function withoutPrivateVehicles(): Promise<{ isPrivate?: false }> {
  return (await canFindPrivate()) ? {} : { isPrivate: false };
}

/**
 * The next private-client number of an organisation: 1, 2, 3 ... with no gap, because the
 * increment is one UPDATE inside the caller's transaction (a rolled-back registration gives
 * its number back, and two registrations at once take turns on the row).
 */
export async function nextPrivateNumber(tx: Tx, organisationId: string): Promise<number> {
  const rows = await tx.$queryRaw<{ seq: number }[]>`UPDATE "organisations" SET "privateClientSeq" = "privateClientSeq" + 1 WHERE "id" = ${organisationId} RETURNING "privateClientSeq" AS seq`;
  const seq = rows[0]?.seq;
  if (!seq) throw new Error('Could not number the private customer.');
  return Number(seq);
}

/** The prefix of workshop numbers: the MD's own (Organisation page), else the organisation's initials. */
export async function vehicleNumberPrefix(db: Tx | typeof prisma, organisationId: string): Promise<string> {
  const org = await db.organisation.findUnique({ where: { id: organisationId }, select: { name: true, vehicleNumberPrefix: true } });
  return cleanVehiclePrefix(org?.vehicleNumberPrefix) ?? organisationCode(org?.name ?? '');
}

/**
 * The next workshop number of an organisation ("DPX-V-0012"), from 1, gapless, the same way
 * (one UPDATE inside the caller's transaction). The prefix is read after the increment, in the same transaction.
 */
export async function nextWorkshopNumber(tx: Tx, organisationId: string): Promise<{ workshopNumber: string; workshopSeq: number; workshopOrganisationId: string }> {
  const rows = await tx.$queryRaw<{ seq: number }[]>`UPDATE "organisations" SET "vehicleNumberSeq" = "vehicleNumberSeq" + 1 WHERE "id" = ${organisationId} RETURNING "vehicleNumberSeq" AS seq`;
  const seq = Number(rows[0]?.seq ?? 0);
  if (!seq) throw new Error('Could not number the vehicle.');
  return { workshopNumber: formatWorkshopNumber(await vehicleNumberPrefix(tx, organisationId), seq), workshopSeq: seq, workshopOrganisationId: organisationId };
}
