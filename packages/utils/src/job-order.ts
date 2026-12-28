/**
 * The check-in Job Order, as on D'Phoenix's paper form (page 1): dashboard
 * warning lights, fuel level, the vehicle inventory (sections A to E) and the
 * guided check-in photos.
 *
 * Pure: the check-in screen, the actions, the printed sheet, the emails and
 * the tests all read these lists. The codes are stored; the labels are what
 * people see, in the form's own words.
 */

// ── Dashboard warning lights ─────────────────────────────────────────

export const WARNING_LIGHTS = [
  { code: 'check-engine', label: 'Check engine' },
  { code: 'general-warning', label: 'General warning' },
  { code: 'oil-pressure', label: 'Oil pressure' },
  { code: 'abs', label: 'ABS' },
  { code: 'airbag', label: 'Airbag' },
  { code: 'battery', label: 'Battery / charging' },
] as const;
export type WarningLightCode = (typeof WARNING_LIGHTS)[number]['code'];
export const isWarningLight = (v: unknown): v is WarningLightCode => WARNING_LIGHTS.some((w) => w.code === v);
export const warningLightLabel = (code: string): string => WARNING_LIGHTS.find((w) => w.code === code)?.label ?? code;

/** The lights picked, cleaned: known codes only, each once, in the form's order. */
export function cleanWarningLights(picked: readonly unknown[]): WarningLightCode[] {
  return WARNING_LIGHTS.map((w) => w.code).filter((c) => picked.includes(c));
}

// ── Fuel level ───────────────────────────────────────────────────────

export const FUEL_LEVELS = [
  { code: 'FULL', label: 'Full' },
  { code: 'THREE_QUARTERS', label: '¾' },
  { code: 'HALF', label: '½' },
  { code: 'QUARTER', label: '¼' },
  { code: 'EMPTY', label: 'Empty' },
] as const;
export type FuelLevel = (typeof FUEL_LEVELS)[number]['code'];
export const isFuelLevel = (v: unknown): v is FuelLevel => FUEL_LEVELS.some((f) => f.code === v);
export const fuelLabel = (code: string | null | undefined): string => FUEL_LEVELS.find((f) => f.code === code)?.label ?? 'Not recorded';

// ── Vehicle inventory ────────────────────────────────────────────────

export type InventoryState = 'PRESENT' | 'MISSING' | 'DAMAGED';
export const INVENTORY_STATES: readonly { code: InventoryState; label: string }[] = [
  { code: 'PRESENT', label: 'Present' },
  { code: 'MISSING', label: 'Missing' },
  { code: 'DAMAGED', label: 'Damaged' },
];
export const isInventoryState = (v: unknown): v is InventoryState => v === 'PRESENT' || v === 'MISSING' || v === 'DAMAGED';
export const inventoryStateLabel = (s: string | null | undefined): string => INVENTORY_STATES.find((x) => x.code === s)?.label ?? 'Not checked';

export type InventoryItem = { code: string; label: string };
export type InventorySection = { key: 'A' | 'B' | 'C' | 'D'; title: string; items: readonly InventoryItem[] };

export const INVENTORY_SECTIONS: readonly InventorySection[] = [
  {
    key: 'A', title: 'A. Accessories', items: [
      { code: 'a-spare-tyre', label: 'Spare tyre' },
      { code: 'a-jack', label: 'Jack' },
      { code: 'a-wheel-spanner', label: 'Wheel spanner' },
      { code: 'a-tool-kit', label: 'Tool kit' },
      { code: 'a-fire-extinguisher', label: 'Fire extinguisher' },
      { code: 'a-triangle', label: 'Warning triangle' },
      { code: 'a-other', label: 'Other' },
    ],
  },
  {
    key: 'B', title: 'B. Interior', items: [
      { code: 'b-audio', label: 'Audio system' },
      { code: 'b-speakers', label: 'Speakers' },
      { code: 'b-foot-mats', label: 'Foot mats' },
      { code: 'b-door-handles', label: 'Inner door handles' },
      { code: 'b-lighter', label: 'Cigarette lighter' },
      { code: 'b-inner-mirror', label: 'Inner mirror' },
      { code: 'b-other', label: 'Other' },
    ],
  },
  {
    key: 'C', title: 'C. Exterior', items: [
      { code: 'c-mirror-rhs', label: 'Side mirror (RHS)' },
      { code: 'c-mirror-lhs', label: 'Side mirror (LHS)' },
      { code: 'c-wiper-blades', label: 'Wipers (blades)' },
      { code: 'c-wiper-mechanism', label: 'Wipers (mechanism)' },
      { code: 'c-emblem-front', label: 'Emblem (front)' },
      { code: 'c-emblem-rear', label: 'Emblem (rear)' },
      { code: 'c-body-chrome', label: 'Body chrome' },
      { code: 'c-windscreen-front', label: 'Windscreen (front)' },
      { code: 'c-windscreen-rear', label: 'Windscreen (rear)' },
      { code: 'c-washer', label: 'Windscreen washer' },
      { code: 'c-door-glass-front', label: 'Door glass (front)' },
      { code: 'c-door-glass-rear', label: 'Door glass (rear)' },
      { code: 'c-tank-cover', label: 'Tank cover' },
      { code: 'c-other', label: 'Other' },
    ],
  },
  {
    key: 'D', title: 'D. Lamps, lighting and cooling', items: [
      { code: 'd-head-lamps', label: 'Head lamps' },
      { code: 'd-rear-lamps', label: 'Rear lamps' },
      { code: 'd-indicators-front', label: 'Indicators (front)' },
      { code: 'd-indicators-rear', label: 'Indicators (rear)' },
      { code: 'd-brake-lights', label: 'Brake lights' },
      { code: 'd-battery', label: 'Battery' },
      { code: 'd-air-conditioning', label: 'Air conditioning' },
      { code: 'd-other', label: 'Other' },
    ],
  },
];
/** Section E is free text: scratches, dents and other observations. */
export const OBSERVATIONS_TITLE = 'E. Scratches, dents and other observations';

export const INVENTORY_ITEMS: readonly (InventoryItem & { section: InventorySection['key'] })[] =
  INVENTORY_SECTIONS.flatMap((s) => s.items.map((i) => ({ ...i, section: s.key })));
export const inventoryItem = (code: string) => INVENTORY_ITEMS.find((i) => i.code === code) ?? null;

/** "Other" items are only worth keeping when something was written. */
export const isOtherItem = (code: string): boolean => code.endsWith('-other');

export type InventoryAnswer = { code: string; state: InventoryState; note?: string | null };

/**
 * Checks the answers given (flexible but documented: nothing has to be answered). Each item is answered at most once;
 * an item not answered is kept as not checked (printed "Not checked", never "Present"); a note on a missing or damaged
 * item is optional; notes are trimmed and kept short. An "Other" left Present with no note is dropped. Returns the
 * cleaned answers, or the first problem in plain words.
 */
export function checkInventory(answers: readonly InventoryAnswer[]): { ok: true; answers: InventoryAnswer[] } | { ok: false; message: string } {
  const byCode = new Map<string, InventoryAnswer>();
  for (const a of answers) {
    const item = inventoryItem(a.code);
    if (!item) return { ok: false, message: 'Something on the inventory is not on the Job Order. Refresh the page.' };
    if (!isInventoryState(a.state)) return { ok: false, message: `Choose Present, Missing or Damaged for ${item.label}, or leave it unanswered.` };
    byCode.set(a.code, { code: a.code, state: a.state, note: (a.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || null });
  }
  for (const item of INVENTORY_ITEMS) {
    const a = byCode.get(item.code);
    if (a && isOtherItem(item.code) && !a.note && a.state === 'PRESENT') byCode.delete(item.code);
  }
  return { ok: true, answers: INVENTORY_ITEMS.map((i) => byCode.get(i.code)).filter((a): a is InventoryAnswer => Boolean(a)) };
}

/** The items of the Job Order no one answered: printed "Not checked". */
export function notCheckedItems(answers: readonly { code: string }[]): string[] {
  const answered = new Set(answers.map((a) => a.code));
  return INVENTORY_ITEMS.filter((i) => !isOtherItem(i.code) && !answered.has(i.code)).map((i) => i.label);
}

/** "Mark all present" for one section: every item Present, keeping notes already written on the others' items. */
export function markSectionPresent(section: InventorySection['key'], current: Record<string, InventoryState | undefined>): Record<string, InventoryState | undefined> {
  const next = { ...current };
  for (const i of INVENTORY_SECTIONS.find((s) => s.key === section)?.items ?? []) next[i.code] = 'PRESENT';
  return next;
}

/** What to tell the customer about the inventory: the items not present, in plain words. */
export function inventoryExceptions(answers: readonly InventoryAnswer[]): string[] {
  return answers.filter((a) => a.state !== 'PRESENT').map((a) => `${inventoryItem(a.code)?.label ?? a.code}: ${inventoryStateLabel(a.state).toLowerCase()}${a.note ? ` (${a.note})` : ''}`);
}

// ── Guided check-in photos ───────────────────────────────────────────

export const CHECK_IN_PHOTO_SLOTS = [
  { slot: 'front', label: 'Front' },
  { slot: 'rear', label: 'Rear' },
  { slot: 'left', label: 'Left side' },
  { slot: 'right', label: 'Right side' },
  { slot: 'dashboard', label: 'Dashboard, ignition on (mileage, fuel, warning lights)' },
  { slot: 'vin', label: 'VIN plate' },
  { slot: 'tyres', label: 'Tyres (if relevant)' },
  { slot: 'damage', label: 'Existing damage' },
] as const;
export type CheckInPhotoSlot = (typeof CHECK_IN_PHOTO_SLOTS)[number]['slot'];
export const photoSlotLabel = (slot: string | null | undefined): string => CHECK_IN_PHOTO_SLOTS.find((s) => s.slot === slot)?.label ?? '';
