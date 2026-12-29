/**
 * Private (VIP) customers: what a viewer who may not see them is shown instead
 * (Phase 2). Pure: no database, no framework, so the tests read it directly.
 *
 * A record is hidden by what it says about itself: a customer or a vehicle that
 * carries `isPrivate: true` is masked unless the viewer may reveal. A record
 * read WITHOUT its `isPrivate` flag cannot be masked, so every select that
 * brings a customer's name, phone, email or address, or a vehicle's plate or
 * VIN, brings `isPrivate` with it (tests/private-customers-source.test.ts reads
 * the source and fails a select that does not).
 *
 *   maskPrivate(value, reveal)  walks any result (objects, arrays, nested
 *                               customers and vehicles) and masks every flagged
 *                               record. Fails closed: with reveal false, nothing
 *                               flagged is left readable.
 */
import { privateLabel } from '@ejo/utils/customer-name';

/** Customer fields cleared for a viewer who may not see the customer. */
const CUSTOMER_HIDDEN = ['phone', 'altPhone', 'email', 'address', 'whatsappOptIn', 'image', 'externalId', 'tags'] as const;
/** Vehicle fields cleared (the plate and the VIN: the workshop number stands in for the plate). */
const VEHICLE_HIDDEN = ['plateNumber', 'chassisNumber', 'engineNumber', 'externalId', 'vin'] as const;

type Rec = Record<string, unknown>;

const isPlain = (v: unknown): v is Rec => typeof v === 'object' && v !== null && Object.getPrototypeOf(v) === Object.prototype;

/** A customer record (has a name) or a vehicle record (has a plate, a VIN or a workshop number). */
function kindOf(r: Rec): 'customer' | 'vehicle' | null {
  if ('fullName' in r || 'companyName' in r) return 'customer';
  if ('plateNumber' in r || 'chassisNumber' in r || 'workshopNumber' in r) return 'vehicle';
  return null;
}

/** One flagged record, masked. */
function maskOne(r: Rec): Rec {
  const kind = kindOf(r);
  const out: Rec = { ...r };
  if (kind === 'customer') {
    const label = privateLabel(typeof r.privateNumber === 'number' ? r.privateNumber : null);
    if ('fullName' in out) out.fullName = label;
    if ('title' in out) out.title = null;
    if ('companyName' in out) out.companyName = label;
    for (const k of CUSTOMER_HIDDEN) if (k in out) out[k] = Array.isArray(out[k]) ? [] : k === 'whatsappOptIn' ? false : null;
    // Contacts, addresses and notes of a hidden customer are not carried.
    for (const k of ['contacts', 'addresses', 'notes']) if (k in out) out[k] = [];
    // A company customer's own company name is the customer's name too.
    if ('customerCompany' in out) out.customerCompany = null;
  } else if (kind === 'vehicle') {
    for (const k of VEHICLE_HIDDEN) if (k in out) out[k] = null;
  }
  return out;
}

/** Walks a result and masks every flagged customer or vehicle in it. */
export function maskPrivate<T>(value: T, reveal: boolean): T {
  if (reveal) return value;
  return walk(value) as T;
}

function walk(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(walk);
  if (!isPlain(v)) return v;
  const base = v.isPrivate === true ? maskOne(v) : v;
  // A private customer's vehicle is private with them, whether or not its own flag was read.
  const owner = base.customer;
  const vehicle = base.vehicle;
  const withVehicle: Rec = isPlain(owner) && owner.isPrivate === true && isPlain(vehicle) && vehicle.isPrivate !== true ? { ...base, vehicle: { ...vehicle, isPrivate: true } } : base;
  const out: Rec = {};
  for (const [k, x] of Object.entries(withVehicle)) out[k] = Array.isArray(x) || isPlain(x) ? walk(x) : x;
  return out;
}

/**
 * Extra A: on a customer's own record (their job card, invoice, receipt, estimate and its papers), the car is
 * private exactly when that customer is. A car keeps its privacy flag when it is sold (so a private seller's old
 * records stay hidden everywhere), but a buyer who is not private gets their real plate on their own papers.
 * Use it ONLY where the car was read as that customer knew it (vehicleAsKnownBy): never on a live car row shown
 * beside a different customer's record. Pure; before maskPrivate.
 */
export function ownCustomerDecides<T>(value: T): T {
  return decide(value, undefined) as T;
}

function decide(v: unknown, owner: boolean | undefined): unknown {
  if (Array.isArray(v)) return v.map((x) => decide(x, owner));
  if (!isPlain(v)) return v;
  const c = v.customer;
  const own = isPlain(c) && typeof c.isPrivate === 'boolean' ? c.isPrivate : owner;
  const out: Rec = {};
  for (const [k, x] of Object.entries(v)) {
    if (k === 'vehicle' && isPlain(x) && own !== undefined && 'isPrivate' in x) out[k] = { ...(decide(x, own) as Rec), isPrivate: own };
    else out[k] = Array.isArray(x) || isPlain(x) ? decide(x, own) : x;
  }
  return out;
}

/** Whether anything flagged private is still readable in a result (the test and the dev guard use it). */
export function leaksPrivate(value: unknown, needles: string[]): boolean {
  const text = JSON.stringify(value) ?? '';
  return needles.some((n) => n && text.includes(n));
}

/**
 * Search and filters (Phase 4, round 2): what a search may match for someone who may (find = true) or may
 * not find private customers. See privateSearchFence in lib/private-customers.ts.
 */
export type PrivateSearchFence = {
  customer: { isPrivate?: false };
  vehicle: { isPrivate?: false; NOT?: { customer: { isPrivate: true } } };
};
export function searchFenceFor(find: boolean): PrivateSearchFence {
  return find ? { customer: {}, vehicle: {} } : { customer: { isPrivate: false }, vehicle: { isPrivate: false, NOT: { customer: { isPrivate: true } } } };
}

/** The private-client number typed into a search ("P-0001", "p12", "P 7"), or null. */
export function typedPrivateNumber(q: string | null | undefined): number | null {
  const m = /^p[-\s]?0*(\d{1,6})$/i.exec(String(q ?? '').trim());
  return m && Number(m[1]) > 0 ? Number(m[1]) : null;
}

/** A customer condition for the P-number typed into a search: none when nothing like one was typed. */
export function privateNumberMatch(q: string | null | undefined): { isPrivate: true; privateNumber: number }[] {
  const n = typedPrivateNumber(q);
  return n ? [{ isPrivate: true, privateNumber: n }] : [];
}

/**
 * The same rule for a search done in code, over rows already loaded (round 3): the Service Tracker, Fleet, the
 * gate lists. `open` holds what anyone may search by (name, phone, email, plate, VIN, fleet name); `own` holds the
 * record's own numbers (Job Card or service number, workshop number). For someone who may not find private
 * customers, a private row matches by its own numbers or its P-number only, never by `open`, whatever the page
 * shows them. Every in-memory search over customer or vehicle fields goes through this (tests/private-search.test.ts).
 */
export type SearchRow = {
  isPrivate: boolean;
  privateNumber?: number | null;
  open: readonly (string | null | undefined)[];
  own?: readonly (string | null | undefined)[];
};
export function searchRowMatches(query: string | null | undefined, row: SearchRow, find: boolean): boolean {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return true;
  const has = (xs: readonly (string | null | undefined)[] | undefined) => (xs ?? []).some((x) => (x ?? '').toLowerCase().includes(q));
  if (has(row.own)) return true;
  if (row.isPrivate && !find) {
    const n = typedPrivateNumber(q);
    return n !== null && row.privateNumber === n;
  }
  if (row.isPrivate) {
    const n = typedPrivateNumber(q);
    if (n !== null && row.privateNumber === n) return true;
  }
  return has(row.open);
}
