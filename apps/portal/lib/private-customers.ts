import 'server-only';
import { cache } from 'react';
import { prisma, type Prisma } from '@ejo/database';
import { allows } from '@/lib/authz/server';
import { maskPrivate, searchFenceFor, type PrivateSearchFence } from '@/lib/private-mask';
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

/** What a colleague is told when they try to contact or share with a private client. */
export const PRIVATE_CONTACT_MESSAGE = 'This is a private client. Their documents and messages are sent by the MD or the Administrator.';

/**
 * The one guard for anything that SENDS to a customer or RETURNS something built from their contact
 * details (a phone or email, a wa.me link, message text that names them, a /d/<token> share link, an
 * attachment). A private customer is contacted only by someone who may see private customers (the MD and
 * the Administrator); for anyone else the action stops here, before it reads or makes anything.
 *
 * Pass the customer's id, the customer row, or (assertMayContactJobCard) the Job Card. Every server action
 * under lib/actions that sends or shares for a customer calls this; tests/contact-guard.test.ts fails for one that does not.
 */
export async function assertMayContactCustomer(customer: string | { id?: string | null; isPrivate?: boolean | null } | null | undefined): Promise<void> {
  if (!customer) return;
  let isPrivate: boolean | null | undefined = typeof customer === 'string' ? undefined : customer.isPrivate;
  if (isPrivate === undefined) {
    const id = typeof customer === 'string' ? customer : customer.id;
    if (!id) return;
    isPrivate = (await prisma.customer.findUnique({ where: { id }, select: { isPrivate: true } }))?.isPrivate ?? false;
  }
  if (isPrivate && !(await canRevealPrivate())) throw new Error(PRIVATE_CONTACT_MESSAGE);
}

/**
 * Mail compose: the same guard for typed addresses. An address that belongs to a private customer is not written to
 * by someone who may not see private customers (the MD and the Administrator send those).
 */
export async function assertMayEmailAddresses(addresses: string[]): Promise<void> {
  const list = [...new Set(addresses.map((a) => a.trim().toLowerCase()).filter(Boolean))].slice(0, 50);
  if (!list.length || (await canRevealPrivate())) return;
  const hit = await prisma.customer.findFirst({ where: { isPrivate: true, OR: list.map((email) => ({ email: { equals: email, mode: 'insensitive' as const } })) }, select: { id: true } });
  if (hit) throw new Error(PRIVATE_CONTACT_MESSAGE);
}

/** assertMayContactCustomer for the customer of a Job Card. */
export async function assertMayContactJobCard(jobCardId: string): Promise<void> {
  const j = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { customer: { select: { id: true, isPrivate: true } } } });
  await assertMayContactCustomer(j?.customer);
}

/** assertMayContactCustomer for the owner of a vehicle. */
export async function assertMayContactVehicleOwner(vehicleId: string): Promise<void> {
  const v = await prisma.customerVehicle.findUnique({ where: { id: vehicleId }, select: { customer: { select: { id: true, isPrivate: true } } } });
  await assertMayContactCustomer(v?.customer);
}

/** assertMayContactCustomer for the customer of a Vehicle Service. */
export async function assertMayContactVehicleService(serviceId: string): Promise<void> {
  const v = await prisma.vehicleService.findUnique({ where: { id: serviceId }, select: { customer: { select: { id: true, isPrivate: true } } } });
  await assertMayContactCustomer(v?.customer);
}

/**
 * The same guard for an action called directly (not only through its button): instead of throwing, which reaches
 * a direct caller as a bare error code, it hands back the refusal with the private-client message, as
 * `{ ok: false, message }`, for the action to return. null when the person may contact the customer.
 */
export type ContactRefused = { ok: false; message: string };
async function refusalOf(check: () => Promise<void>): Promise<ContactRefused | null> {
  try {
    await check();
    return null;
  } catch (err) {
    if (err instanceof Error && err.message === PRIVATE_CONTACT_MESSAGE) return { ok: false, message: PRIVATE_CONTACT_MESSAGE };
    throw err;
  }
}
export const privateContactRefusal = (customer: Parameters<typeof assertMayContactCustomer>[0]) => refusalOf(() => assertMayContactCustomer(customer));
export const privateContactRefusalJobCard = (jobCardId: string) => refusalOf(() => assertMayContactJobCard(jobCardId));
export const privateContactRefusalVehicleService = (serviceId: string) => refusalOf(() => assertMayContactVehicleService(serviceId));
export const privateContactRefusalVehicleOwner = (vehicleId: string) => refusalOf(() => assertMayContactVehicleOwner(vehicleId));
export const privateEmailRefusal = (addresses: string[]) => refusalOf(() => assertMayEmailAddresses(addresses));

/** Whether an action's answer is a private-client refusal (see privateContactRefusal). */
export function isContactRefused(r: unknown): r is ContactRefused {
  return Boolean(r) && typeof r === 'object' && (r as { ok?: unknown }).ok === false && (r as { message?: unknown }).message === PRIVATE_CONTACT_MESSAGE;
}

/** For a form handler that reports through its own error path: the refusal becomes the plain message it shows. */
export function throwIfRefused<T>(r: T | ContactRefused): T {
  if (isContactRefused(r) || (Boolean(r) && typeof r === 'object' && (r as { ok?: unknown }).ok === false && typeof (r as { message?: unknown }).message === 'string')) throw new Error((r as ContactRefused).message);
  return r as T;
}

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

/**
 * Search and filters (Phase 4, round 2). For someone who may not find private customers, a private
 * customer's own details (name, phone, email, address) and their vehicle's plate and VIN are never
 * matched by any search or filter, so a search can never confirm that someone is a customer. The
 * record can still be found by its own numbers: the job card, service, invoice or warranty number,
 * the private-client number ("P-0001") or the vehicle's workshop number.
 *
 * Spread `customer` into a customer condition that matches the customer's details, and `vehicle`
 * into a vehicle condition that matches its plate or VIN:
 *   { customer: { fullName: { contains: q }, ...f.customer } }
 *   { vehicle: { plateNumber: { contains: q }, ...f.vehicle } }
 * Both are empty for someone who may find private customers (the MD).
 */
export type { PrivateSearchFence } from '@/lib/private-mask';
export async function privateSearchFence(): Promise<PrivateSearchFence> {
  return searchFenceFor(await canFindPrivate());
}

export { typedPrivateNumber, privateNumberMatch } from '@/lib/private-mask';
