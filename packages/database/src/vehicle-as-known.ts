/**
 * Extra A (flexible steps): a sold car as each customer knew it. A customer who sold the car sees it, on their own
 * old jobs, invoices, prints and messages, as it was when they sold it (VehicleOwnerChange keeps that), never with
 * a plate or details its new owner gave it later. The current owner sees the car as it is.
 */
import type { PrismaClient } from '@prisma/client';

export type KnownVehicleFields = {
  plateNumber?: string | null;
  workshopNumber?: string | null;
  chassisNumber?: string | null;
  make?: string | null;
  model?: string | null;
  year?: number | null;
  colour?: string | null;
};

type Db = Pick<PrismaClient, 'vehicleOwnerChange'>;

/** The fields of `v` as `customerId` knew them (the same object when they are its owner or never owned it before). */
export async function vehiclesAsKnownBy<T extends { id: string } & KnownVehicleFields>(db: Db, customerId: string | null | undefined, vehicles: T[]): Promise<T[]> {
  const ids = [...new Set(vehicles.map((v) => v.id))];
  if (!customerId || !ids.length) return vehicles;
  const changes = await db.vehicleOwnerChange.findMany({ where: { vehicleId: { in: ids } }, orderBy: { changedAt: 'desc' } });
  if (!changes.length) return vehicles;
  const as = new Map<string, KnownVehicleFields>();
  for (const id of ids) {
    const mine = changes.filter((c) => c.vehicleId === id);
    // The latest change made them the owner: the car is theirs now, as it is.
    if (!mine.length || mine[0]!.toCustomerId === customerId) continue;
    const sold = mine.find((c) => c.fromCustomerId === customerId);
    if (sold) as.set(id, { plateNumber: sold.plateNumber, workshopNumber: sold.workshopNumber, chassisNumber: sold.chassisNumber, make: sold.make, model: sold.model, year: sold.year, colour: sold.colour });
  }
  if (!as.size) return vehicles;
  return vehicles.map((v) => {
    const k = as.get(v.id);
    if (!k) return v;
    const out = { ...v } as T & Record<string, unknown>;
    for (const key of Object.keys(k) as (keyof KnownVehicleFields)[]) if (key in v) (out as Record<string, unknown>)[key] = k[key];
    return out as T;
  });
}

export async function vehicleAsKnownBy<T extends { id: string } & KnownVehicleFields>(db: Db, customerId: string | null | undefined, vehicle: T): Promise<T>;
export async function vehicleAsKnownBy<T extends { id: string } & KnownVehicleFields>(db: Db, customerId: string | null | undefined, vehicle: T | null): Promise<T | null>;
export async function vehicleAsKnownBy<T extends { id: string } & KnownVehicleFields>(db: Db, customerId: string | null | undefined, vehicle: T | null): Promise<T | null> {
  if (!vehicle) return vehicle;
  return (await vehiclesAsKnownBy(db, customerId, [vehicle]))[0]!;
}
