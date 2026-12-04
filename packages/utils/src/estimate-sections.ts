/**
 * Section headings on a Job Card estimate (Engine, Brakes, Electrical…),
 * worked out once for the estimate screen, the read-only lines, the printed
 * estimate, the PDF and the customer's approval page in both apps. Pure, with
 * no imports.
 *
 * A heading is stored on each line (EstimateLineItem.section) and the lines
 * are kept in the order shown (EstimateLineItem.position). Lines next to each
 * other with the same heading form one section; an estimate whose lines have
 * no heading has no sections and reads exactly as it always has.
 */

export const MAX_SECTION = 60;

/** The heading given to lines without one that come after a section (lines added another way). */
export const OTHER_SECTION = 'Other';

/** A heading as stored: spaces tidied, at most MAX_SECTION characters; null when there is none. */
export function cleanSection(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const s = value.replace(/\s+/g, ' ').trim().slice(0, MAX_SECTION).trim();
  return s || null;
}

/** Whether any line sits under a heading. */
export function hasSections(lines: readonly { section?: unknown }[]): boolean {
  return lines.some((l) => cleanSection(l.section) !== null);
}

export type SectionGroup<T> = {
  /** The heading; null only for lines before the first heading (or when there are no headings at all). */
  title: string | null;
  lines: T[];
  /** Where each of `lines` sits in the list given (for figures worked out per line elsewhere). */
  indexes: number[];
  /** The lines' amounts added up, to the kobo (amountOf decides what counts). */
  subtotal: number;
};

const sameHeading = (a: string | null, b: string | null) => (a ?? '').toLowerCase() === (b ?? '').toLowerCase();

/**
 * The lines in sections, in the order given: a new section starts wherever
 * the heading changes. Lines before the first heading form a section with no
 * title; lines without a heading after a section are put under "Other" (so a
 * heading never seems to cover them). With no headings at all, one untitled
 * section holds every line. The subtotal adds up `amountOf` (by default the
 * line's `amount`), ignoring anything that is not a number.
 */
export function groupBySection<T>(
  lines: readonly T[],
  opts: { sectionOf?: (line: T) => unknown; amountOf?: (line: T) => unknown } = {},
): SectionGroup<T>[] {
  const sectionOf = opts.sectionOf ?? ((l: T) => (l as { section?: unknown }).section);
  const amountOf = opts.amountOf ?? ((l: T) => (l as { amount?: unknown }).amount);
  const groups: (SectionGroup<T> & { kobo: number })[] = [];
  for (const [i, line] of lines.entries()) {
    let title = cleanSection(sectionOf(line));
    const last = groups[groups.length - 1];
    if (title === null && last && last.title !== null) title = OTHER_SECTION;
    const group = last && sameHeading(last.title, title) ? last : undefined;
    const target = group ?? { title, lines: [], indexes: [], subtotal: 0, kobo: 0 };
    if (!group) groups.push(target);
    target.lines.push(line);
    target.indexes.push(i);
    const a = Number(amountOf(line) ?? 0);
    if (Number.isFinite(a)) target.kobo += Math.round(a * 100);
  }
  return groups.map((g) => ({ title: g.title, lines: g.lines, indexes: g.indexes, subtotal: g.kobo / 100 }));
}
