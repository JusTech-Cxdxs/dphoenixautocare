import 'server-only';
import { prisma } from '@ejo/database';
import { phoneKey, plateKey } from '@ejo/utils/match-keys';

/**
 * Customers and vehicles found by what a phone or plate SAYS, not how it was typed: the stored value is read with its
 * spaces, dashes, leading 0 and +234 taken away, in the database, so nothing is stored twice and no schema changes.
 * `allowPrivate`: the person may find private customers (otherwise they are never returned). `organisationId` null: every organisation (the platform team).
 */

const PHONE_SQL = (col: string) => `regexp_replace(regexp_replace(COALESCE(${col}, ''), '[^0-9]', '', 'g'), '^(234|0+)', '')`;

export async function customerIdsByPhone(raw: string, organisationId: string | null, allowPrivate: boolean, limit = 50): Promise<string[]> {
  const key = phoneKey(raw);
  if (key.length < 4) return [];
  const like = `%${key.replace(/[\\%_]/g, '')}%`;
  const rows = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT "id" FROM "customers" WHERE ($1::text IS NULL OR "organisationId" = $1) AND ("isPrivate" = false OR $2::boolean) AND (${PHONE_SQL('"phone"')} LIKE $3 OR ${PHONE_SQL('"altPhone"')} LIKE $3) LIMIT ${Math.max(1, Math.min(200, limit))}`,
    organisationId, allowPrivate, like,
  );
  return rows.map((r) => r.id);
}

export async function vehicleIdsByPlate(raw: string, organisationId: string | null, allowPrivate: boolean, limit = 50): Promise<string[]> {
  const key = plateKey(raw);
  if (key.length < 3) return [];
  const like = `%${key}%`;
  const rows = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT v."id" FROM "customer_vehicles" v JOIN "customers" c ON c."id" = v."customerId" WHERE ($1::text IS NULL OR c."organisationId" = $1) AND (v."isPrivate" = false OR $2::boolean) AND (upper(regexp_replace(COALESCE(v."plateNumber", ''), '[^A-Za-z0-9]', '', 'g')) LIKE $3 OR upper(regexp_replace(COALESCE(v."workshopNumber", ''), '[^A-Za-z0-9]', '', 'g')) LIKE $3) LIMIT ${Math.max(1, Math.min(200, limit))}`,
    organisationId, allowPrivate, like,
  );
  return rows.map((r) => r.id);
}

/** (A vehicle with no plate is found the same way by its workshop number: "dpxv0006" for "DPX-V-0006".) */
/** The vehicle that already has this plate (by what it says), for the duplicate check on save. */
export async function vehicleWithPlate(plate: string, exceptVehicleId?: string): Promise<{ id: string; customerId: string; make: string | null; model: string | null } | null> {
  const key = plateKey(plate);
  if (key.length < 2) return null;
  const rows = await prisma.$queryRawUnsafe<{ id: string; customerId: string; make: string | null; model: string | null }[]>(
    `SELECT "id", "customerId", "make", "model" FROM "customer_vehicles" WHERE upper(regexp_replace(COALESCE("plateNumber", ''), '[^A-Za-z0-9]', '', 'g')) = $1 AND ($2::text IS NULL OR "id" <> $2) LIMIT 1`,
    key, exceptVehicleId ?? null,
  );
  return rows[0] ?? null;
}
