/**
 * The kind of each estimate line, in words, and the subtotals by kind shown
 * above the discount and VAT on the estimate screen and its PDF: Parts,
 * Labour and External (work done by another workshop: machining, panel
 * beating). Pure, so the screen, the PDF, the Excel export and the tests use
 * the same rules.
 */

/** One word per kind, as the customer and the staff read it. */
export const LINE_TYPE_WORD: Record<string, string> = {
  EXTERNAL_PART: 'Part',
  STORE_PART: 'Part',
  LABOUR: 'Labour',
  EXTERNAL_JOB: 'External',
  INTERNAL_JOB: 'Workshop job',
  SUNDRY: 'Sundry',
};

/** A line saved without a kind (or with one this edition does not know) reads as a Part. */
export const DEFAULT_LINE_TYPE = 'EXTERNAL_PART';
export const lineTypeOf = (type: unknown): string => (typeof type === 'string' && type in LINE_TYPE_WORD ? type : DEFAULT_LINE_TYPE);
export const lineTypeWord = (type: unknown): string => LINE_TYPE_WORD[lineTypeOf(type)]!;

export type TypeGroup = 'parts' | 'labour' | 'external' | 'sundry';
const GROUP: Record<string, TypeGroup> = { EXTERNAL_PART: 'parts', STORE_PART: 'parts', LABOUR: 'labour', INTERNAL_JOB: 'labour', EXTERNAL_JOB: 'external', SUNDRY: 'sundry' };
export const typeGroupOf = (type: unknown): TypeGroup => GROUP[lineTypeOf(type)]!;
export const GROUP_LABEL: Record<TypeGroup, string> = { parts: 'Parts', labour: 'Labour', external: 'External', sundry: 'Sundries' };

export type TypeSubtotals = Record<TypeGroup, number>;

/** The lines' own amounts added up by kind (before discounts and VAT), to the kobo. */
export function subtotalsByType(lines: readonly { type: unknown; amount: unknown }[]): TypeSubtotals {
  const kobo: TypeSubtotals = { parts: 0, labour: 0, external: 0, sundry: 0 };
  for (const l of lines) {
    const a = Number(l.amount ?? 0);
    if (Number.isFinite(a)) kobo[typeGroupOf(l.type)] += Math.round(a * 100);
  }
  return { parts: kobo.parts / 100, labour: kobo.labour / 100, external: kobo.external / 100, sundry: kobo.sundry / 100 };
}

/** The rows to show: Parts, Labour and External always; Sundries only when there are any. */
export function subtotalRows(s: TypeSubtotals): { group: TypeGroup; label: string; amount: number }[] {
  return (['parts', 'labour', 'external', 'sundry'] as const)
    .filter((g) => g !== 'sundry' || s.sundry !== 0)
    .map((g) => ({ group: g, label: GROUP_LABEL[g], amount: s[g] }));
}
