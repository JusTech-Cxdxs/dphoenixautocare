/**
 * Phase 3: the organisation's document settings (Organisation → Documents):
 * the Terms and Conditions, notes, tagline and closing message printed on Job
 * Orders, estimates, invoices and receipts, and the check-in tick boxes. Pure
 * (no database), shared by the staff portal and the client portal, so both
 * clean, read and print them the same way.
 *
 * Every save is a numbered version. An issued document keeps the version it
 * was issued with and always prints that one; a document issued before the
 * Terms existed has no version and prints none.
 */

/** One check-in tick box, as the MD wrote it. */
export type ChecklistItem = { text: string; required: boolean };

/** What prints at the foot of a document: one saved version. */
export type DocumentTerms = {
  version: number;
  terms: string[];
  notes: string[];
  tagline: string | null;
  closing: string | null;
};

/** The line on estimates, invoices, their emails and the approval screen. */
export const TERMS_AGREE_LINE = 'By approving you agree to our Terms and Conditions.';

/**
 * Stage 5: a job that went ahead on the MD's instruction, with no approval from the customer. Its documents never
 * ask the customer to approve, never say they did, and never say "By approving you agree" (the Terms still print).
 */
export const MD_INSTRUCTION = 'MD_INSTRUCTION';
export function asksToAgree(continuedHow: string | null | undefined): boolean {
  return continuedHow !== MD_INSTRUCTION;
}
/** The estimate's box (and status) on such a job, in place of "Work begins once you approve this estimate". */
export const WENT_AHEAD = { status: 'Work gone ahead', eyebrow: 'WORK UNDER WAY', note: 'The work on your vehicle has gone ahead. The final price is on your invoice.' } as const;
/** Stage 5: the work went ahead on the customer's payment (never "you approved"). */
export const WENT_AHEAD_ON_PAYMENT = { status: 'Work gone ahead on your payment', eyebrow: 'WORK UNDER WAY', note: 'The work on your vehicle went ahead on your payment. The price on this estimate is the most you pay without a new approval.' } as const;

/** The estimate's heading: "Approved" only when the customer approved it (themselves, or recorded by the workshop). */
export function estimateStatusWords(how: 'own' | 'recorded' | 'imported' | 'payment' | 'free' | 'none' | undefined, started = false): string {
  switch (how) {
    case 'own': case 'recorded': case 'imported': return 'Approved';
    case 'payment': return WENT_AHEAD_ON_PAYMENT.status;
    case 'free': return started ? WENT_AHEAD.status : 'Free rework: no approval needed';
    case 'none': return 'Waiting for the customer’s approval';
    // A Vehicle Service: the workshop's own approval of the estimate, before the customer hears.
    default: return 'Approved by the workshop';
  }
}

export const LIMITS = { points: 40, pointLength: 600, notes: 10, noteLength: 400, line: 200, checklist: 20, checklistLength: 300 } as const;

const oneLine = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** A list of points as typed: each trimmed and cut to length, blanks dropped, at most `max` kept, in order. */
export function cleanPoints(list: readonly unknown[] | null | undefined, max: number = LIMITS.points, length: number = LIMITS.pointLength): string[] {
  return (list ?? []).map((v) => oneLine(v, length)).filter(Boolean).slice(0, max);
}

/** One line (tagline, closing message): trimmed, or null when empty. */
export function cleanLine(v: unknown, max: number = LIMITS.line): string | null {
  return oneLine(v, max) || null;
}

/** The check-in tick boxes as typed: wording trimmed, blanks dropped, at most 20, "required" a plain yes or no. */
export function cleanChecklist(list: readonly { text?: unknown; required?: unknown }[] | null | undefined): ChecklistItem[] {
  return (list ?? [])
    .map((i) => ({ text: oneLine(i?.text, LIMITS.checklistLength), required: i?.required === true || i?.required === 'yes' || i?.required === 'on' }))
    .filter((i) => i.text)
    .slice(0, LIMITS.checklist);
}

/** The tick boxes stored on the organisation or a version (JSON): read defensively, never throws. */
export function checklistOf(json: unknown): ChecklistItem[] {
  return Array.isArray(json) ? cleanChecklist(json as { text?: unknown; required?: unknown }[]) : [];
}

/** Whether two lists of tick boxes say the same thing. */
export function sameChecklist(a: readonly ChecklistItem[], b: readonly ChecklistItem[]): boolean {
  return a.length === b.length && a.every((x, i) => x.text === b[i]!.text && x.required === b[i]!.required);
}

/** Whether two lists of points are the same. */
export function samePoints(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/**
 * The required tick boxes not ticked: their wording, in order. `ticked` holds
 * the positions (0-based) ticked on this check-in.
 */
export function missingRequired(items: readonly ChecklistItem[], ticked: ReadonlySet<number> | readonly number[]): string[] {
  const set = ticked instanceof Set ? ticked : new Set(ticked as readonly number[]);
  return items.flatMap((i, n) => (i.required && !set.has(n) ? [i.text] : []));
}

/** The refusal when a required box is not ticked. */
export function missingRequiredMessage(missing: readonly string[]): string {
  if (!missing.length) return '';
  return missing.length === 1
    ? `Tick “${missing[0]}” with the customer before saving the check-in.`
    : `Tick these with the customer before saving the check-in: ${missing.map((m) => `“${m}”`).join(', ')}.`;
}

/** Whether a version has anything to print at all (Terms, notes, tagline or closing). */
export function hasPrintableTerms(t: DocumentTerms | null | undefined): t is DocumentTerms {
  return Boolean(t && (t.terms.length || t.notes.length || t.tagline || t.closing));
}

/** A version read from the database row, defensively. */
export function documentTermsOf(row: { version: number; terms?: string[] | null; notes?: string[] | null; tagline?: string | null; closing?: string | null } | null | undefined): DocumentTerms | null {
  if (!row) return null;
  return { version: row.version, terms: cleanPoints(row.terms ?? []), notes: cleanPoints(row.notes ?? [], LIMITS.notes, LIMITS.noteLength), tagline: cleanLine(row.tagline), closing: cleanLine(row.closing) };
}
