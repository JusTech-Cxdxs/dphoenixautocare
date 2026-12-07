/**
 * The vehicle examination and the work on it (pure): finding grades, what
 * happens to the old parts, and the feedback stars. Shared by the screens,
 * the actions, the printouts and the tests.
 */

export type FindingGrade = 'GREEN' | 'AMBER' | 'RED';
export const FINDING_GRADES: readonly { code: FindingGrade; label: string; hint: string }[] = [
  { code: 'GREEN', label: 'Green', hint: 'OK' },
  { code: 'AMBER', label: 'Amber', hint: 'Needs attention soon' },
  { code: 'RED', label: 'Red', hint: 'Urgent' },
];
export const isFindingGrade = (v: unknown): v is FindingGrade => v === 'GREEN' || v === 'AMBER' || v === 'RED';
export const gradeLabel = (v: string): string => {
  const g = FINDING_GRADES.find((x) => x.code === v);
  return g ? `${g.label} (${g.hint})` : v;
};
/** Red first, then Amber, then Green. */
export const GRADE_ORDER: Record<FindingGrade, number> = { RED: 0, AMBER: 1, GREEN: 2 };

/** Which findings go to the estimate: a Green one (OK) has nothing to price. */
export const mayGoToEstimate = (f: { grade: string; sentToEstimateAt: Date | null; decision: string | null }): boolean =>
  f.grade !== 'GREEN' && !f.sentToEstimateAt && f.decision !== 'DECLINED';

/** The estimate line a finding becomes: its title, with the remark when there is one. */
export function findingLineText(f: { title: string; remark: string | null }): string {
  const t = f.title.trim();
  const r = (f.remark ?? '').trim();
  return (r ? `${t}: ${r}` : t).slice(0, 200);
}

/** The photo slot of a finding. */
export const findingSlot = (id: string) => `finding-${id}`;

export type OldPartDisposition = 'RETURNED' | 'KEPT' | 'DISPOSED';
export const OLD_PART_DISPOSITIONS: readonly { code: OldPartDisposition; label: string }[] = [
  { code: 'RETURNED', label: 'Returned to the customer' },
  { code: 'KEPT', label: 'Kept by the workshop' },
  { code: 'DISPOSED', label: 'Disposed of' },
];
export const isDisposition = (v: unknown): v is OldPartDisposition => v === 'RETURNED' || v === 'KEPT' || v === 'DISPOSED';
export const dispositionLabel = (v: string | null | undefined): string => OLD_PART_DISPOSITIONS.find((d) => d.code === v)?.label ?? 'Not decided yet';

/** The photos of one repair: before and after, the old part removed, the new part fitted. */
export const REPAIR_PHOTO_KINDS = [
  { kind: 'before', label: 'Before' },
  { kind: 'after', label: 'After' },
  { kind: 'old', label: 'Old part removed' },
  { kind: 'new', label: 'New part fitted' },
] as const;
export type RepairPhotoKind = (typeof REPAIR_PHOTO_KINDS)[number]['kind'];
export const repairSlot = (id: string, kind: RepairPhotoKind) => `repair-${id}-${kind}`;

/** QC after-photos and the photo of new damage. */
export const QC_PHOTO_SLOTS = [
  { slot: 'after-front', label: 'After: front' },
  { slot: 'after-rear', label: 'After: rear' },
  { slot: 'after-left', label: 'After: left side' },
  { slot: 'after-right', label: 'After: right side' },
  { slot: 'after-dashboard', label: 'After: dashboard (mileage out)' },
  { slot: 'new-damage', label: 'New damage' },
] as const;

/**
 * Whether a photo slot is one a Job Card photo may carry: the check-in slots
 * and inventory items (Stage 2) are checked by the caller; these are Stage
 * 3's (a finding, a repair, the QC photos). Ids are cuid-like.
 */
export function isStage3Slot(s: string): boolean {
  if (QC_PHOTO_SLOTS.some((x) => x.slot === s)) return true;
  if (/^finding-[a-z0-9]{8,40}$/.test(s)) return true;
  return /^repair-[a-z0-9]{8,40}-(before|after|old|new)$/.test(s);
}

/** The inventory compared with check-in: an item present then and missing or damaged now. */
export function inventoryDifferences(checkIn: Record<string, string>, returned: Record<string, string>): string[] {
  return Object.entries(checkIn)
    .filter(([code, state]) => state === 'PRESENT' && returned[code] && returned[code] !== 'PRESENT')
    .map(([code]) => code);
}

/** Feedback: 1 to 5 stars. */
export const isRating = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5;
export const FEEDBACK_DELAY_HOURS = 24;
/** When the feedback request is due: a day after release. */
export const feedbackDueAt = (releasedAt: Date) => new Date(releasedAt.getTime() + FEEDBACK_DELAY_HOURS * 3600_000);

/** The next-service reminder given at release: a date, a mileage, or both. */
export function nextServiceText(n: { date: Date | null; km: number | null }): string | null {
  const parts: string[] = [];
  if (n.date) parts.push(`on ${n.date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Lagos' })}`);
  if (n.km != null) parts.push(`at ${n.km.toLocaleString('en-NG')} km`);
  if (!parts.length) return null;
  return `Next service due ${parts.join(' or ')}${parts.length > 1 ? ', whichever comes first' : ''}.`;
}

/** The statement on the Authority to Release Vehicle, word for word. */
export const RELEASE_STATEMENT = 'I confirm that this vehicle is in good condition and I further certify this vehicle fit to be released to the customer (Owner).';
