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

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The Terms as an email block (HTML, inline styles): the agree line when
 * asked for, the numbered points, the notes, then the tagline and closing.
 * Empty string when nothing is to be printed and no agree line is wanted.
 */
export function termsEmailHtml(t: DocumentTerms | null | undefined, opts: { agreeLine?: boolean } = {}): string {
  const printable = hasPrintableTerms(t);
  if (!printable && !opts.agreeLine) return '';
  const parts: string[] = [];
  if (opts.agreeLine && t?.terms.length) parts.push(`<p style="margin:0 0 8px 0;font-size:13px;font-weight:600;color:#0F172A;" data-terms-agree>${esc(TERMS_AGREE_LINE)}</p>`);
  if (t?.terms.length) {
    parts.push(`<p style="margin:0 0 4px 0;font-size:12px;font-weight:700;color:#475569;letter-spacing:0.02em;">TERMS AND CONDITIONS (VERSION ${t.version})</p>`);
    parts.push(`<ol style="margin:0 0 8px 0;padding-left:18px;font-size:12px;line-height:18px;color:#334155;">${t.terms.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>`);
  }
  if (t?.notes.length) parts.push(`<p style="margin:0 0 4px 0;font-size:12px;font-weight:700;color:#475569;">NOTES</p><ul style="margin:0 0 8px 0;padding-left:18px;font-size:12px;line-height:18px;color:#334155;">${t.notes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`);
  if (t?.tagline) parts.push(`<p style="margin:0 0 4px 0;font-size:12px;font-style:italic;color:#475569;">${esc(t.tagline)}</p>`);
  if (t?.closing) parts.push(`<p style="margin:0;font-size:12px;font-weight:600;color:#0F172A;">${esc(t.closing)}</p>`);
  if (!parts.length) return '';
  return `<div style="margin-top:16px;padding-top:12px;border-top:1px solid #E2E8F0;" data-terms-version="${t?.version ?? ''}">${parts.join('')}</div>`;
}

/** The same as plain text, for the text part of an email. */
export function termsEmailText(t: DocumentTerms | null | undefined, opts: { agreeLine?: boolean } = {}): string {
  if (!hasPrintableTerms(t)) return '';
  const lines: string[] = [];
  if (opts.agreeLine && t.terms.length) lines.push(TERMS_AGREE_LINE, '');
  if (t.terms.length) lines.push(`Terms and Conditions (version ${t.version}):`, ...t.terms.map((x, i) => `${i + 1}. ${x}`), '');
  if (t.notes.length) lines.push('Notes:', ...t.notes.map((x) => `- ${x}`), '');
  if (t.tagline) lines.push(t.tagline);
  if (t.closing) lines.push(t.closing);
  return lines.join('\n').trim();
}
