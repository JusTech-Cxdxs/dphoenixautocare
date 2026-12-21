/**
 * How a vehicle is named on a screen, a document or an export (Phase 2).
 *
 * A vehicle with a plate is shown by its plate. A vehicle without one carries
 * the workshop's own number ("DPX-V-0012"), given when it was registered and
 * kept for good, even after a plate is added. A private customer's vehicle is
 * shown by its workshop number to everyone who may not see private customers.
 * Every place that writes "the plate" goes through vehicleRef.
 */

/**
 * What a screen needs to write a vehicle's reference: the plate, the workshop number and the privacy
 * flag, all of them (a query that leaves one out does not compile). The VIN is optional here.
 */
export type VehicleRefParts = {
  plateNumber: string | null;
  workshopNumber: string | null;
  isPrivate: boolean;
  chassisNumber?: string | null;
};

/** "DPX-V-0012": prefix, "V" for vehicle, and the running number (four digits at least). */
export function formatWorkshopNumber(prefix: string, seq: number): string {
  return `${prefix}-V-${String(seq).padStart(4, '0')}`;
}

/** The workshop's vehicle-number prefix as an MD may set it: 2 to 6 letters or digits, upper case; null when blank or not valid. */
export function cleanVehiclePrefix(raw: string | null | undefined): string | null {
  const t = (raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return t.length >= 2 && t.length <= 6 ? t : null;
}

/** What shows where the plate would: the plate, else the workshop number. `reveal`: the viewer may see private customers. */
export function vehicleRef(v: VehicleRefParts, reveal: boolean): string {
  const hidden = v.isPrivate && !reveal;
  const plate = (v.plateNumber ?? '').trim();
  if (!hidden && plate) return plate;
  const num = (v.workshopNumber ?? '').trim();
  if (num) return num;
  if (hidden) return 'Private vehicle';
  const vin = (v.chassisNumber ?? '').trim();
  return vin || 'No plate';
}

/** The plate itself, or null: for the "Plate" column of an export, which stays beside "Workshop number". */
export function plateOf(v: VehicleRefParts, reveal: boolean): string | null {
  if (v.isPrivate && !reveal) return null;
  return (v.plateNumber ?? '').trim() || null;
}

/** The chassis number (VIN) for a viewer: hidden from anyone who may not see the private customer's vehicle. */
export function vinOf(v: VehicleRefParts, reveal: boolean): string | null {
  if (v.isPrivate && !reveal) return null;
  return (v.chassisNumber ?? '').trim() || null;
}

/**
 * The same as vehicleRef, but null when there is nothing to show (no plate and no number), so a screen can
 * keep its own wording for "none" ("—") and its own "— PLATE" joins. A hidden private plate shows the workshop number.
 */
export function vehicleTag(v: VehicleRefParts | null | undefined, reveal: boolean): string | null {
  if (!v) return null;
  const hidden = v.isPrivate && !reveal;
  const plate = (v.plateNumber ?? '').trim();
  if (!hidden && plate) return plate;
  const num = (v.workshopNumber ?? '').trim();
  if (num) return num;
  return hidden ? 'Private vehicle' : null;
}

/** A vehicle as staff-facing text (notifications, history): the plate becomes the workshop number for a private customer's vehicle, always. */
export function staffVehicle<T extends VehicleRefParts>(v: T): T & { plateNumber: string | null } {
  return { ...v, plateNumber: vehicleTag(v, false) };
}
