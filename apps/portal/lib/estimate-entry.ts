/**
 * The rules of the estimate entry screen (components/estimate/EstimateEditor):
 * what a line is, how pasted text becomes lines, what is checked before
 * saving and how the figures are worked out. Pure, with no server or browser
 * imports, so the screen, the save action and the tests all use the same
 * code. The totals come from the one billing calculation in @ejo/utils.
 */
import { billingTotals, isLineQuantity, type BillingTotals } from '@ejo/utils/billing';
import { cleanSection } from '@ejo/utils/estimate-sections';

/** The kinds a line can be here. Store Part lines belong to the Store's own matching step. */
export const ENTRY_TYPES = ['EXTERNAL_PART', 'LABOUR', 'EXTERNAL_JOB', 'INTERNAL_JOB', 'SUNDRY'] as const;
export type EntryType = (typeof ENTRY_TYPES)[number];

/** In words. The three everyday choices first; the rest sit under "More". */
export const ENTRY_TYPE_LABEL: Record<EntryType, string> = {
  EXTERNAL_PART: 'Part',
  LABOUR: 'Labour',
  EXTERNAL_JOB: 'External',
  INTERNAL_JOB: 'Workshop job',
  SUNDRY: 'Sundry',
};
export const EVERYDAY_TYPES: readonly EntryType[] = ['EXTERNAL_PART', 'LABOUR', 'EXTERNAL_JOB'];
export const DEFAULT_TYPE: EntryType = 'EXTERNAL_PART';

export const MAX_LINES = 60;
export const MAX_DESCRIPTION = 300;
export const MAX_UNIT = 30;
const MAX_PRICE = 9_999_999_999.99;

export type EntryLine = {
  /** The saved line's id; absent on a line not saved yet. */
  id?: string;
  type: EntryType;
  description: string;
  /** 0.01 or more, to two decimal places (4.5 litres, 1.5 hours). */
  quantity: number;
  /** null = not priced yet. */
  unitPrice: number | null;
  unitOfMeasure?: string | null;
  /** The heading the line sits under (Engine, Brakes…); null or absent = none. */
  section?: string | null;
};

export type EstimateEntry = {
  lines: EntryLine[];
  discountAmount: number;
  discountReason: string;
  /** Charge VAT on this estimate (only matters where the organisation charges VAT). */
  vatOn: boolean;
  /** The vehicle's mileage at check-in, in kilometres; null leaves it as it is. */
  mileage: number | null;
};

export class EstimateEntryError extends Error {}

export function isEntryType(v: unknown): v is EntryType {
  return typeof v === 'string' && (ENTRY_TYPES as readonly string[]).includes(v);
}

/** A number as people type it: "12,500", "₦12 500.50", "12500". null when it is not a number. */
export function parseMoney(text: string): number | null {
  const cleaned = text.replace(/[₦#,\s]|NGN/gi, '');
  if (!/^\d+(\.\d{1,})?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

/** quantity × unit price, to the kobo; null while the line has no price. Worked in hundredths, so 4.5 × 3,500 is exactly 15,750. */
export function lineTotal(line: Pick<EntryLine, 'quantity' | 'unitPrice'>): number | null {
  if (line.unitPrice === null || !Number.isFinite(line.unitPrice) || !Number.isFinite(line.quantity)) return null;
  const kobo = Math.round((Math.round(line.quantity * 100) * Math.round(line.unitPrice * 100)) / 100);
  return kobo / 100;
}

/** A line with nothing typed in it (the spare row at the bottom is never saved). */
export function isBlank(line: Pick<EntryLine, 'description' | 'unitPrice'>): boolean {
  return !line.description.trim() && line.unitPrice === null;
}

/**
 * The figures under the lines, as the customer will see them: subtotal, the
 * discount, VAT when the organisation charges it and this estimate has it
 * on, and the total. Unpriced lines count as nothing until they are priced.
 */
export function entryTotals(entry: Pick<EstimateEntry, 'lines' | 'discountAmount' | 'vatOn'>, vat: { vatEnabled: boolean; vatRate: unknown } | null | undefined): BillingTotals {
  return billingTotals({
    lines: entry.lines.filter((l) => !isBlank(l)).map((l) => ({ amount: lineTotal(l) ?? 0 })),
    discountAmount: entry.discountAmount,
    vat: vat?.vatEnabled && entry.vatOn ? vat : { vatEnabled: false, vatRate: 0 },
  });
}

/** "labour" at the start or end of a pasted description marks a Labour line. */
function typeFromWords(text: string): { type: EntryType; description: string } {
  const m = /^\s*(labour|labor|part|parts|external)\s*[:\-–]\s*(.+)$/i.exec(text);
  if (m) return { type: /^lab/i.test(m[1]!) ? 'LABOUR' : /^ext/i.test(m[1]!) ? 'EXTERNAL_JOB' : 'EXTERNAL_PART', description: m[2]!.trim() };
  return { type: /\b(labour|labor|workmanship)\b/i.test(text) ? 'LABOUR' : DEFAULT_TYPE, description: text.trim() };
}

/**
 * Several lines pasted at once (from Excel, Zoho, WhatsApp or a note): one
 * line of text per estimate line. Columns may be separated by tabs (a
 * spreadsheet) or sit at the end of the text: "Brake pads 2 45,000" is
 * 2 × ₦45,000, "Oil filter 9500" is 1 × ₦9,500, "Wheel alignment" has no
 * price yet. A line total pasted after the unit price is ignored (it is
 * worked out here). Header rows and blank lines are skipped.
 */
export function parsePastedLines(text: string): EntryLine[] {
  const out: EntryLine[] = [];
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const row = raw.trim();
    if (!row) continue;
    let description = row;
    let quantity = 1;
    let unitPrice: number | null = null;
    const cells = row.split('\t').map((c) => c.trim()).filter((c) => c !== '');
    if (cells.length > 1) {
      // A spreadsheet row: the first cell that is not a number is the description, then quantity, then price.
      const numbers = cells.slice(1).map(parseMoney);
      description = cells[0]!;
      const nums = numbers.filter((n): n is number => n !== null);
      if (nums.length >= 2) { quantity = nums[0]!; unitPrice = nums[1]!; }
      else if (nums.length === 1) unitPrice = nums[0]!;
    } else {
      // Free text: numbers at the end are quantity and price (or just the price).
      const m = /^(.*?\S)[\s,;x×@-]+(\d[\d,]*(?:\.\d+)?)\s*(?:x|×|@|,|;|\s)\s*[₦#]?\s*(\d[\d,]*(?:\.\d+)?)$/i.exec(row);
      const one = /^(.*?\S)[\s,;:@-]+[₦#]?\s*(\d[\d,]*(?:\.\d+)?)$/.exec(row);
      if (m && parseMoney(m[2]!) !== null && parseMoney(m[3]!) !== null) { description = m[1]!; quantity = parseMoney(m[2]!)!; unitPrice = parseMoney(m[3]!); }
      else if (one && parseMoney(one[2]!) !== null) { description = one[1]!; unitPrice = parseMoney(one[2]!); }
    }
    // A bullet or a list number in front ("- ", "• ", "1. ", "2) ") is not part of the description.
    description = description.replace(/^(?:[•*\-–]\s*|\d+[.)]\s+)/, '').trim();
    // A header row from a spreadsheet says what the columns are, not a line.
    if (/^(description|item|items|particulars|s\/?n|no\.?)$/i.test(description)) continue;
    if (!description) continue;
    if (!isLineQuantity(quantity)) quantity = 1;
    const t = typeFromWords(description);
    out.push({ type: t.type, description: t.description.slice(0, MAX_DESCRIPTION), quantity, unitPrice });
    if (out.length >= MAX_LINES) break;
  }
  return out;
}

/**
 * What the save action accepts, checked the same way the screen checks it:
 * blank rows dropped, every line with a description, a quantity (0.01 or
 * more, at most two decimal places) and a
 * price of zero or more (or none yet). Throws EstimateEntryError in plain
 * words, naming the line.
 */
export function cleanEntry(raw: unknown): EstimateEntry {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rows = Array.isArray(r.lines) ? r.lines : [];
  const lines: EntryLine[] = [];
  for (const [i, v] of rows.entries()) {
    const l = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
    const description = typeof l.description === 'string' ? l.description.replace(/\s+/g, ' ').trim() : '';
    const price = l.unitPrice === null || l.unitPrice === undefined || l.unitPrice === '' ? null : Number(l.unitPrice);
    if (!description && price === null) continue;
    const n = lines.length + 1;
    if (!description) throw new EstimateEntryError(`Line ${n} has a price but no description. Say what it is, or clear the line.`);
    if (description.length > MAX_DESCRIPTION) throw new EstimateEntryError(`Line ${n}: keep the description under ${MAX_DESCRIPTION} characters.`);
    if (!isEntryType(l.type)) throw new EstimateEntryError(`Line ${n}: choose Part, Labour or External.`);
    const quantity = typeof l.quantity === 'string' ? Number(l.quantity.trim()) : Number(l.quantity);
    if (!isLineQuantity(quantity)) throw new EstimateEntryError(`Line ${n} (${description}): enter a quantity of 0.01 or more, with up to 2 decimal places (for example 4.5).`);
    if (price !== null && (!Number.isFinite(price) || price < 0 || price > MAX_PRICE)) throw new EstimateEntryError(`Line ${n} (${description}): the unit price must be zero or more.`);
    const unit = typeof l.unitOfMeasure === 'string' ? l.unitOfMeasure.trim().slice(0, MAX_UNIT) : '';
    lines.push({
      ...(typeof l.id === 'string' && l.id ? { id: l.id } : {}),
      type: l.type,
      description,
      quantity,
      unitPrice: price === null ? null : Math.round(price * 100) / 100,
      unitOfMeasure: unit || null,
      section: cleanSection(l.section),
    });
    if (i >= MAX_LINES * 2) break;
  }
  if (lines.length > MAX_LINES) throw new EstimateEntryError(`An estimate holds up to ${MAX_LINES} lines. Join some lines together.`);
  if (lines.filter((l) => l.type === 'SUNDRY').length > 1) throw new EstimateEntryError('An estimate has one Sundry line. Put the sundries together on one line.');
  const discount = Number(r.discountAmount ?? 0);
  if (!Number.isFinite(discount) || discount < 0) throw new EstimateEntryError('Enter a discount of zero or more.');
  const discountAmount = Math.round(discount * 100) / 100;
  const discountReason = typeof r.discountReason === 'string' ? r.discountReason.trim().slice(0, 300) : '';
  if (discountAmount > 0 && !discountReason) throw new EstimateEntryError('Give the reason for the discount.');
  // "Never more than the subtotal" is checked by both savers (saveEstimate, prepare-invoice), who know every line the
  // customer pays: the Store's lines are not on this form, so checking here refused a discount the screen allowed.
  let mileage: number | null = null;
  if (r.mileage !== null && r.mileage !== undefined && r.mileage !== '') {
    mileage = Number(r.mileage);
    if (!Number.isInteger(mileage) || mileage < 0 || mileage > 9_999_999) throw new EstimateEntryError('Enter the mileage as a whole number of kilometres.');
  }
  return { lines, discountAmount, discountReason: discountAmount > 0 ? discountReason : '', vatOn: r.vatOn !== false, mileage };
}

export type SavedLine = { id: string; type: string; description: string; quantity: number; unitPrice: number | null; unitOfMeasure: string | null };

/** What a save changes, line by line, so the action writes (and checks, and records) only that. */
export function diffLines(saved: readonly SavedLine[], next: readonly EntryLine[]): { added: EntryLine[]; changed: { before: SavedLine; after: EntryLine; priceChanged: boolean }[]; removed: SavedLine[]; unknownIds: string[] } {
  const byId = new Map(saved.map((l) => [l.id, l]));
  const kept = new Set<string>();
  const added: EntryLine[] = [];
  const changed: { before: SavedLine; after: EntryLine; priceChanged: boolean }[] = [];
  const unknownIds: string[] = [];
  for (const l of next) {
    if (!l.id) { added.push(l); continue; }
    const before = byId.get(l.id);
    if (!before || kept.has(l.id)) { unknownIds.push(l.id); continue; }
    kept.add(l.id);
    const priceChanged = (before.unitPrice ?? null) !== (l.unitPrice ?? null);
    if (priceChanged || before.type !== l.type || before.description !== l.description || before.quantity !== l.quantity || (before.unitOfMeasure ?? null) !== (l.unitOfMeasure ?? null)) {
      changed.push({ before, after: l, priceChanged });
    }
  }
  return { added, changed, removed: saved.filter((l) => !kept.has(l.id)), unknownIds };
}

export type SavedPlacement = { id: string; section: string | null; position: number | null };

/**
 * The saved lines whose heading or place on the estimate changed: each
 * line's place is where it is in the list sent (0, 1, 2…). Lines saved
 * before places existed have none, so the first save gives them theirs.
 * Kept apart from diffLines: moving a line or renaming its heading changes
 * nothing about what is charged.
 */
export function placementChanges(saved: readonly SavedPlacement[], next: readonly EntryLine[]): { id: string; section: string | null; position: number }[] {
  const byId = new Map(saved.map((l) => [l.id, l]));
  const out: { id: string; section: string | null; position: number }[] = [];
  for (const [position, l] of next.entries()) {
    const before = l.id ? byId.get(l.id) : undefined;
    if (!before) continue;
    const section = l.section ?? null;
    if (before.position !== position || (before.section ?? null) !== section) out.push({ id: before.id, section, position });
  }
  return out;
}
