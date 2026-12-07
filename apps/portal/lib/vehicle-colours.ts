/**
 * A vehicle's body colour: optional, typed freely, with suggestions. Pure:
 * safe in server and client code and in tests.
 */

/** The colours offered first, the common ones on Nigerian roads. */
export const COMMON_VEHICLE_COLOURS: readonly string[] = [
  'White', 'Black', 'Silver', 'Grey', 'Blue', 'Red', 'Green', 'Gold', 'Champagne', 'Brown', 'Beige', 'Maroon', 'Navy blue', 'Orange', 'Yellow', 'Purple',
];

export const COLOUR_MAX = 40;

/** Tidied for saving and matching: spaces collapsed, first letter capital ("silver" → "Silver", "navy BLUE" → "Navy blue"); empty is null. */
export function cleanColour(raw: string | null | undefined): string | null {
  const s = (raw ?? '').replace(/\s+/g, ' ').trim().slice(0, COLOUR_MAX);
  if (!s) return null;
  const lower = s.toLowerCase();
  // The same spelling as a common colour when it is one.
  const common = COMMON_VEHICLE_COLOURS.find((c) => c.toLowerCase() === lower);
  return common ?? lower.charAt(0).toUpperCase() + lower.slice(1);
}

/** The suggestions: colours already recorded (most used first), then the common ones not yet listed. */
export function colourSuggestions(recorded: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const c of [...recorded, ...COMMON_VEHICLE_COLOURS]) {
    const clean = cleanColour(c);
    if (!clean || seen.has(clean.toLowerCase())) continue;
    seen.add(clean.toLowerCase());
    out.push(clean);
  }
  return out;
}
