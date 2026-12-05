/**
 * The estimate screen's helpers for sections, units and suggestions. Pure,
 * with relative imports only, so the screen, the save action and the unit
 * tests share them. Grouping lines by heading lives in @ejo/utils (both apps
 * draw sections), re-exported here.
 */
import { UNIT_OF_MEASURE_OPTIONS } from './data/unit-of-measure-catalog';

export { cleanSection, groupBySection, hasSections, MAX_SECTION, OTHER_SECTION, type SectionGroup } from '@ejo/utils/estimate-sections';

/** Headings offered when a section is added; any other text is fine. */
export const COMMON_SECTION_HEADINGS = ['Engine', 'Brakes', 'Suspension', 'Electrical', 'Body', 'Service', 'Tyres', 'Air conditioning', 'Transmission', 'Steering'] as const;

const EVERYDAY_UNITS = ['pcs', 'set', 'pair', 'kit', 'litre', 'gallon', 'drum', 'kg', 'metre', 'hour', 'job'] as const;
// The catalog says some of these in other words.
const SAME_UNIT: Record<string, string> = { piece: 'pcs', pieces: 'pcs', liter: 'litre', kilogram: 'kg', meter: 'metre' };

/**
 * The units offered on every line: the everyday ones first, then any the
 * unit catalog (lib/data/unit-of-measure-catalog) has besides, in lower case.
 * Suggestions only: any text is accepted, and none is needed.
 */
export const ESTIMATE_UNITS: readonly string[] = (() => {
  const out: string[] = [...EVERYDAY_UNITS];
  const seen = new Set<string>(out);
  for (const u of UNIT_OF_MEASURE_OPTIONS) {
    const label = u.label.toLowerCase();
    const code = u.code.toLowerCase();
    if (seen.has(label) || seen.has(code) || seen.has(SAME_UNIT[label] ?? '')) continue;
    seen.add(label);
    out.push(label);
  }
  return out;
})();

/** A line written before in this workshop, offered when a new line is typed. */
export type LineSuggestion = {
  description: string;
  /** The kind it was last saved as (EXTERNAL_PART, LABOUR…). */
  type: string;
  unit: string | null;
  unitPrice: number | null;
  /** How many lines used it (of those looked at). */
  uses: number;
};

export const MAX_SUGGESTIONS = 300;

/** The same words whatever the capitals and spacing: "Brake Pads " and "brake pads" are one. */
export const descriptionKey = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Past lines, newest first, as suggestions: one per description (capitals
 * and spaces ignored), the most used first (the newest first among equals),
 * each with the type, unit and unit price it was last saved with. Blank
 * descriptions are skipped.
 */
export function pastLineSuggestions(
  rows: readonly { description: string; type: string; unitOfMeasure: string | null; unitPrice: unknown }[],
  limit = MAX_SUGGESTIONS,
): LineSuggestion[] {
  const byKey = new Map<string, LineSuggestion & { first: number }>();
  for (const [i, r] of rows.entries()) {
    const key = descriptionKey(r.description ?? '');
    if (!key) continue;
    const seen = byKey.get(key);
    if (seen) { seen.uses += 1; continue; }
    const price = r.unitPrice === null || r.unitPrice === undefined ? null : Number(r.unitPrice);
    byKey.set(key, {
      description: r.description.replace(/\s+/g, ' ').trim(),
      type: r.type,
      unit: r.unitOfMeasure?.trim() || null,
      unitPrice: price !== null && Number.isFinite(price) ? price : null,
      uses: 1,
      first: i,
    });
  }
  return [...byKey.values()]
    .sort((a, b) => b.uses - a.uses || a.first - b.first)
    .slice(0, Math.max(0, limit))
    .map((s) => ({ description: s.description, type: s.type, unit: s.unit, unitPrice: s.unitPrice, uses: s.uses }));
}

/** The descriptions to offer: this workshop's own first, then the common ones not already there. */
export function mergeDescriptionSuggestions(past: readonly { description: string }[], common: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const d of [...past.map((p) => p.description), ...common]) {
    const key = descriptionKey(d);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}

/** The past line a description matches exactly (capitals and spaces ignored), if any. */
export function suggestionFor(past: readonly LineSuggestion[], description: string): LineSuggestion | undefined {
  const key = descriptionKey(description);
  return key ? past.find((p) => descriptionKey(p.description) === key) : undefined;
}

/**
 * The order estimate lines are read in everywhere: as placed on the estimate
 * screen, then (lines saved before positions existed, or added another way)
 * in the order they were added. Postgres puts nulls last for asc anyway; it
 * is said here so it never depends on that.
 */
export const estimateLineOrder = () => [{ position: { sort: 'asc' as const, nulls: 'last' as const } }, { createdAt: 'asc' as const }];
