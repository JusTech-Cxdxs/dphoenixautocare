/**
 * Stage 5, "Prepare the invoice": the version of the invoice a colleague opened (pure, no database).
 *
 * The page carries the lines as they were when it was opened (who pays for each, the discount and VAT too). A save
 * or an issue from that page is refused if the invoice has changed since: nothing is saved, what the colleague typed
 * stays on the screen, and they are told what changed. The version is only a check on what they saw; the server
 * works out every figure itself.
 */

export type PreparedLine = { id: string; type: string; description: string; quantity: number; unitPrice: number | null; billTo: string; discountAmount: number | null };
export type PreparedState = { lines: PreparedLine[]; discountAmount: number; discountReason: string; vatExempt: boolean };

type RawLine = { id: string; type: unknown; description: string; quantity: unknown; exactQuantity?: unknown; unitPrice: unknown; billTo?: unknown; discountAmount?: unknown };
type RawEstimate = { discountAmount?: unknown; discountReason?: string | null; vatExempt?: boolean | null; lineItems: readonly RawLine[] } | null | undefined;

const money = (v: unknown): number | null => (v === null || v === undefined ? null : Math.round(Number(v) * 100) / 100);
const qty = (l: RawLine): number => Math.round(Number(l.exactQuantity ?? l.quantity ?? 0) * 100) / 100;

/** The invoice as it stands, in one order (by line id), so the same invoice is always the same version. */
export function preparedStateOf(e: RawEstimate): PreparedState {
  const lines = (e?.lineItems ?? [])
    .map((l) => ({ id: l.id, type: String(l.type), description: l.description, quantity: qty(l), unitPrice: money(l.unitPrice), billTo: String(l.billTo ?? 'CUSTOMER'), discountAmount: money(l.discountAmount) }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { lines, discountAmount: money(e?.discountAmount) ?? 0, discountReason: (e?.discountReason ?? '').trim(), vatExempt: Boolean(e?.vatExempt) };
}

/** The version a page carries (and sends back with a save or an issue). */
export function preparedVersion(s: PreparedState): string {
  return Buffer.from(JSON.stringify(s), 'utf8').toString('base64url');
}

/** The version a page sent back; null when it is missing or not one of ours. */
export function readPreparedVersion(v: unknown): PreparedState | null {
  if (typeof v !== 'string' || v.length === 0 || v.length > 200_000 || !/^[A-Za-z0-9_-]+$/.test(v)) return null;
  try {
    const s = JSON.parse(Buffer.from(v, 'base64url').toString('utf8')) as PreparedState;
    if (!s || !Array.isArray(s.lines) || typeof s.discountAmount !== 'number' || typeof s.vatExempt !== 'boolean') return null;
    return preparedStateOf({ discountAmount: s.discountAmount, discountReason: String(s.discountReason ?? ''), vatExempt: s.vatExempt, lineItems: s.lines.map((l) => ({ ...l, exactQuantity: l.quantity })) });
  } catch {
    return null;
  }
}

export function samePrepared(a: PreparedState, b: PreparedState): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

const naira = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const WHO: Record<string, string> = { CUSTOMER: 'the customer', WARRANTY: 'a warranty', GOODWILL: 'goodwill', INTERNAL: 'us (internal)' };
const amountOf = (l: PreparedLine): string => (l.unitPrice === null ? 'no price' : naira(Math.round(l.quantity * l.unitPrice * 100) / 100));
const priced = (l: PreparedLine): string => (l.quantity === 1 ? amountOf(l) : `${l.quantity} × ${l.unitPrice === null ? 'no price' : naira(l.unitPrice)} = ${amountOf(l)}`);

/** What changed between the version a colleague opened and the invoice now, in plain words, one item each. */
export function preparedChanges(opened: PreparedState, now: PreparedState): string[] {
  const out: string[] = [];
  const was = new Map(opened.lines.map((l) => [l.id, l]));
  const is = new Map(now.lines.map((l) => [l.id, l]));
  for (const l of now.lines) {
    const b = was.get(l.id);
    if (!b) { out.push(`added “${l.description}”, ${priced(l)}`); continue; }
    if (b.description !== l.description) out.push(`“${b.description}” is now “${l.description}”`);
    if (b.quantity !== l.quantity || b.unitPrice !== l.unitPrice) out.push(`“${l.description}”: ${priced(b)} → ${priced(l)}`);
    if (b.billTo !== l.billTo) out.push(`“${l.description}”: paid by ${WHO[b.billTo] ?? b.billTo} → ${WHO[l.billTo] ?? l.billTo}`);
    if (b.type !== l.type) out.push(`“${l.description}”: kind of line changed`);
    if ((b.discountAmount ?? 0) !== (l.discountAmount ?? 0)) out.push(`“${l.description}”: line discount ${naira(b.discountAmount ?? 0)} → ${naira(l.discountAmount ?? 0)}`);
  }
  for (const b of opened.lines) if (!is.has(b.id)) out.push(`removed “${b.description}”, ${amountOf(b)}`);
  if (opened.discountAmount !== now.discountAmount || (now.discountAmount > 0 && opened.discountReason !== now.discountReason)) out.push(`discount ${naira(opened.discountAmount)} → ${naira(now.discountAmount)}`);
  if (opened.vatExempt !== now.vatExempt) out.push(now.vatExempt ? 'VAT taken off' : 'VAT now charged');
  return out.length ? out : ['the lines were saved again'];
}

/** Said when a save or an issue comes from an older version of the invoice (nothing was saved or issued). */
export const PREPARED_STALE = 'Someone else changed this invoice after you opened it, so nothing was saved or issued.';
export const PREPARED_STALE_NEXT = 'Your lines are still on the screen: check them against these changes, then save (or issue) again to keep yours, or refresh the page to start from theirs.';
/** A save or an issue from an older version of the invoice: nothing saved; what changed, and the version now. */
export class PreparedStaleError extends Error {
  constructor(readonly changes: string[], readonly version: string) { super(PREPARED_STALE); }
}

/** Said when a page sends no version (opened before this check existed): refresh it. */
export const PREPARED_RELOAD = 'This page is out of date: refresh it, check the lines, then save or issue again.';

/** One line for a form that can only show a short message (the job page's one-tap issue). */
export function staleShort(changes: readonly string[]): string {
  const first = changes.slice(0, 2).join('; ');
  const more = changes.length > 2 ? `; and ${changes.length - 2} more` : '';
  const msg = `${PREPARED_STALE} What changed: ${first}${more}. Check the invoice again, then issue it.`;
  return msg.length <= 300 ? msg : `${PREPARED_STALE} Open “Prepare the invoice” to see what changed, then issue it.`;
}
