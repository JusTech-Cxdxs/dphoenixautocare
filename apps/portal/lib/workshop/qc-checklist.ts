/**
 * The Vehicle Quality Control Checklist, exactly as D'Phoenix's paper form:
 * five sections of OK / Not OK / N/A, the road-test distance, the final
 * approval questions and the mileage out. Pure: the QC screen, the actions,
 * the Authority to Release printout and the tests all read these lists.
 */

export type QcAnswer = 'OK' | 'NOT_OK' | 'NA';
export const QC_ANSWERS: readonly { code: QcAnswer; label: string }[] = [
  { code: 'OK', label: 'OK' },
  { code: 'NOT_OK', label: 'Not OK' },
  { code: 'NA', label: 'N/A' },
];
export const isQcAnswer = (v: unknown): v is QcAnswer => v === 'OK' || v === 'NOT_OK' || v === 'NA';
export const qcAnswerLabel = (v: string | null | undefined): string => QC_ANSWERS.find((a) => a.code === v)?.label ?? 'Not checked';

export type QcItem = { code: string; label: string };
export type QcSection = { key: '1' | '2' | '3' | '4' | '5'; title: string; items: readonly QcItem[] };

export const QC_SECTIONS: readonly QcSection[] = [
  {
    key: '1', title: '1. Engine and under bonnet', items: [
      { code: 'q1-engine-oil', label: 'Engine oil level' },
      { code: 'q1-coolant', label: 'Coolant level, no leaks' },
      { code: 'q1-fluids', label: 'Brake fluid and power-steering fluid' },
      { code: 'q1-belts-hoses', label: 'Belts and hoses, no cracks or leaks' },
      { code: 'q1-battery', label: 'Battery terminals tight and clean' },
      { code: 'q1-engine-noise', label: 'No engine noise, vibration or warning lights' },
    ],
  },
  {
    key: '2', title: '2. Brakes, tyres and suspension', items: [
      { code: 'q2-hand-brake', label: 'Brake pads and hand brake condition' },
      { code: 'q2-pads-discs', label: 'Brake pads and discs condition' },
      { code: 'q2-tyres', label: 'Tyre pressure (all 4 plus spare) and condition' },
      { code: 'q2-wheel-nuts', label: 'Wheel nuts tightened' },
      { code: 'q2-steering', label: 'Steering, no play or noise, alignment OK' },
    ],
  },
  {
    key: '3', title: '3. Electrical, lights and A/C', items: [
      { code: 'q3-lights', label: 'Headlights, indicators, hazard and brake lights' },
      { code: 'q3-horn-wipers', label: 'Horn, wipers, washers' },
      { code: 'q3-ac', label: 'A/C cold, blower works' },
      { code: 'q3-windows-locks', label: 'Power windows, mirrors, central lock' },
    ],
  },
  {
    key: '4', title: '4. Exterior and interior', items: [
      { code: 'q4-body', label: 'Body, no new scratches or dents from the workshop' },
      { code: 'q4-doors', label: 'Doors, boot and bonnet open and close properly' },
      { code: 'q4-interior', label: 'Seats, seatbelts and interior cleaned' },
      { code: 'q4-spare-jack', label: 'Spare tyre, jack and spanner present' },
    ],
  },
  {
    key: '5', title: '5. Under vehicle and road test', items: [
      { code: 'q5-leaks', label: 'No oil, coolant or transmission leak' },
      { code: 'q5-exhaust', label: 'Exhaust, no leak or loud noise' },
      { code: 'q5-gears-brakes', label: 'Gear change smooth, no pulling when braking' },
      { code: 'q5-road-noise', label: 'No abnormal noise on road, A/C cool when driving' },
    ],
  },
];
export const QC_ITEMS = QC_SECTIONS.flatMap((s) => s.items.map((i) => ({ ...i, section: s.key })));
export const qcItem = (code: string) => QC_ITEMS.find((i) => i.code === code) ?? null;

/** Final approval, as on the form. */
export const QC_FINAL = [
  { code: 'f-work-matches', label: 'Work done matches the job card', answers: ['YES', 'NO'] as const },
  { code: 'f-complaint-resolved', label: 'Customer complaint resolved', answers: ['YES', 'NO'] as const },
  { code: 'f-old-parts-returned', label: 'Old parts returned', answers: ['YES', 'NO', 'NA'] as const },
] as const;

export type QcItemAnswer = { code: string; answer: QcAnswer; note?: string | null };

/** "Not performed" needs a real reason: at least this many characters once trimmed. */
export const ROAD_TEST_REASON_MIN = 10;

/**
 * Where a QC check stands: every item answered; a Not OK needs a note; the
 * check passes only when nothing is Not OK, both final questions are Yes,
 * and the mileage out and road-test distance are recorded.
 */
export function qcResult(answers: readonly QcItemAnswer[], final: Record<string, string | undefined>, mileageOut: number | null, roadTestKm: number | null, roadTestPerformed: boolean | null = true, roadTestNotPerformedReason: string | null = null):
  { complete: boolean; passed: boolean; notOk: string[]; missing: string[] } {
  const by = new Map(answers.map((a) => [a.code, a]));
  const missing = QC_ITEMS.filter((i) => !by.has(i.code)).map((i) => i.label);
  for (const f of QC_FINAL) if (!final[f.code]) missing.push(f.label);
  if (mileageOut == null) missing.push('Mileage out');
  if (roadTestPerformed === null) missing.push('Road test (performed or not performed)');
  else if (roadTestPerformed && roadTestKm == null) missing.push('Road-test distance');
  else if (!roadTestPerformed && (roadTestNotPerformedReason ?? '').trim().length < ROAD_TEST_REASON_MIN) missing.push('Reason road test was not performed');
  const notOk = QC_ITEMS.filter((i) => by.get(i.code)?.answer === 'NOT_OK').map((i) => i.label);
  const finalNo = QC_FINAL.filter((f) => final[f.code] === 'NO').map((f) => f.label);
  const complete = missing.length === 0;
  return { complete, passed: complete && notOk.length === 0 && finalNo.filter((l) => l !== 'Old parts returned').length === 0, notOk: [...notOk, ...finalNo], missing };
}

/** How each answer is kept on the check: the answer, a note, and (after a recheck) what it was before. */
export type StoredQcAnswer = { answer: QcAnswer; note?: string | null; at?: string; byId?: string | null; was?: QcAnswer | null };
export type StoredQcAnswers = Record<string, StoredQcAnswer>;

/** Read the stored answers safely (unknown codes and bad answers are dropped). */
export function readQcAnswers(raw: unknown): StoredQcAnswers {
  const out: StoredQcAnswers = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [code, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!qcItem(code) || !v || typeof v !== 'object') continue;
    const a = v as Record<string, unknown>;
    if (!isQcAnswer(a.answer)) continue;
    out[code] = { answer: a.answer, note: typeof a.note === 'string' ? a.note : null, at: typeof a.at === 'string' ? a.at : undefined, byId: typeof a.byId === 'string' ? a.byId : null, was: isQcAnswer(a.was) ? a.was : null };
  }
  return out;
}

/** Read the final-approval answers safely. */
export function readQcFinal(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const f of QC_FINAL) {
    const v = (raw as Record<string, unknown>)[f.code];
    if (typeof v === 'string' && (f.answers as readonly string[]).includes(v)) out[f.code] = v;
  }
  const data = raw as Record<string, unknown>;
  if (typeof data.roadTestPerformed === 'boolean') out.roadTestPerformed = data.roadTestPerformed ? 'YES' : 'NO';
  if (typeof data.roadTestNotPerformedReason === 'string') out.roadTestNotPerformedReason = data.roadTestNotPerformedReason.slice(0, 500);
  return out;
}

/** The stored QC row, as far as where it stands is concerned (lib/actions/release.ts, the job page, the prints). */
export type QcRowForStanding = {
  passedAt: Date | null; answers: unknown; finalAnswers: unknown; mileageOut: number | null; roadTestKm: number | null;
} | null | undefined;

export type QcStanding = {
  /** Passed, with nothing Not OK now. Only then is "Passed" ever printed. */
  passed: boolean;
  /** Exactly what was not checked (every item, the final questions, the mileage out, the road test), by label. */
  notChecked: string[];
  /** Exactly what was marked Not OK (with its note), and a final question answered No. */
  notOk: string[];
};

/**
 * Row 16 (flexible but documented): where the check stands, in plain words, for the papers. A check that was never
 * started is every line not checked. Never "passed" unless it passed.
 */
export function qcStanding(q: QcRowForStanding): QcStanding {
  const answers = readQcAnswers(q?.answers);
  const raw = (q?.finalAnswers ?? null) as Record<string, unknown> | null;
  const final = readQcFinal(raw);
  const performed = typeof raw?.roadTestPerformed === 'boolean' ? Boolean(raw.roadTestPerformed) : q?.roadTestKm != null ? true : null;
  const reason = typeof raw?.roadTestNotPerformedReason === 'string' ? String(raw.roadTestNotPerformedReason) : null;
  const items: QcItemAnswer[] = Object.entries(answers).map(([code, a]) => ({ code, answer: a.answer, note: a.note }));
  const r = qcResult(items, final, q?.mileageOut ?? null, q?.roadTestKm ?? null, performed, reason);
  const notOkItems = QC_ITEMS.filter((i) => answers[i.code]?.answer === 'NOT_OK').map((i) => {
    const note = (answers[i.code]?.note ?? '').trim();
    return note ? `${i.label} (${note})` : i.label;
  });
  const finalNo = QC_FINAL.filter((f) => final[f.code] === 'NO' && f.label !== 'Old parts returned').map((f) => `${f.label}: No`);
  const notOk = [...notOkItems, ...finalNo];
  const passed = Boolean(q?.passedAt) && notOkItems.length === 0;
  return { passed, notChecked: passed ? [] : r.missing, notOk: passed ? [] : notOk };
}

/** One line for a paper or a message: "Not finished: 3 not checked (…); Not OK: …". Never says it passed unless it did. */
export function qcStandingLine(s: QcStanding): string {
  if (s.passed) return 'Passed';
  const parts: string[] = [];
  if (s.notChecked.length) parts.push(`Not checked: ${s.notChecked.join(', ')}`);
  if (s.notOk.length) parts.push(`Not OK: ${s.notOk.join(', ')}`);
  return parts.length ? `Not passed. ${parts.join('. ')}` : 'Not passed';
}

const few = (xs: readonly string[]) => (xs.length > 3 ? `${xs.slice(0, 3).join(', ')} and ${xs.length - 3} more` : xs.join(', '));

/** A short, stable mark for one set of exceptions: another item marked Not OK is a new warning, the same set is not. */
export function qcFact(s: QcStanding): string {
  const text = [...s.notOk].sort().join('|') + '#' + [...s.notChecked].sort().join('|');
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return `${s.notOk.length ? 'not-ok' : 'unfinished'}-${h.toString(36)}`;
}

/** The one-line warning at "finished" or "ready" with the check not passed. It names who releases the car. */
export function qcWarning(s: QcStanding): string {
  const release = 'Continue, and only the MD can release the car, with a short reason.';
  if (s.notOk.length) return `QC: ${s.notOk.length} Not OK (${few(s.notOk)}). ${release}`;
  return `QC is not finished: ${s.notChecked.length} not checked (${few(s.notChecked)}). ${release}`;
}

/** "Mark all OK" for one section: every item of it OK (notes kept; a Not OK becomes a recheck). */
export function markSectionOk(answers: StoredQcAnswers, section: string): StoredQcAnswers {
  const s = QC_SECTIONS.find((x) => x.key === section);
  if (!s) return answers;
  const next = { ...answers };
  for (const i of s.items) next[i.code] = { ...(next[i.code] ?? {}), answer: 'OK', was: next[i.code]?.answer === 'NOT_OK' ? 'NOT_OK' : next[i.code]?.was ?? null };
  return next;
}

/**
 * Merge a new set of answers onto the saved ones. An item that was Not OK
 * and is now OK counts as a recheck (kept as was: NOT_OK). Returns the merged
 * answers and how many items were rechecked this time.
 */
export function mergeQcAnswers(saved: StoredQcAnswers, incoming: readonly QcItemAnswer[], byId: string, at: Date): { answers: StoredQcAnswers; rechecked: number } {
  const out: StoredQcAnswers = { ...saved };
  let rechecked = 0;
  for (const a of incoming) {
    if (!qcItem(a.code) || !isQcAnswer(a.answer)) continue;
    const before = saved[a.code];
    const note = (a.note ?? '').trim().slice(0, 300) || null;
    if (before && before.answer === a.answer && (before.note ?? null) === note) continue;
    const isRecheck = before?.answer === 'NOT_OK' && a.answer === 'OK';
    if (isRecheck) rechecked += 1;
    out[a.code] = { answer: a.answer, note, at: at.toISOString(), byId, was: isRecheck ? 'NOT_OK' : before?.was ?? null };
  }
  return { answers: out, rechecked };
}

/** Each Not OK needs a short note saying what is wrong. */
export function notOkWithoutNote(answers: readonly QcItemAnswer[]): string[] {
  return answers.filter((a) => a.answer === 'NOT_OK' && !(a.note ?? '').trim()).map((a) => qcItem(a.code)?.label ?? a.code);
}

export type ReleaseCheck = {
  status: string;
  qcPassed: boolean;
  qcNotOk: number;
  /** Stage 5's payment rule; today: paid in full, or an organisation on credit within its limit. */
  paymentRuleMet: boolean;
  paymentDetail?: string | null;
  alreadyReleased: boolean;
};

/** Why the vehicle cannot be released yet (empty: it can). Plain words, one line each. */
export function releaseBlockers(c: ReleaseCheck): string[] {
  if (c.alreadyReleased || c.status === 'CHECKED_OUT') return ['The vehicle has already been released.'];
  if (c.status === 'CANCELLED') return ['This job is cancelled: hand the vehicle back from the job card.'];
  const out: string[] = [];
  if (!c.qcPassed) out.push(c.qcNotOk > 0 ? `QC: ${c.qcNotOk} item${c.qcNotOk === 1 ? '' : 's'} Not OK. Fix and recheck ${c.qcNotOk === 1 ? 'it' : 'them'} first.` : 'QC has not passed yet.');
  if (!['READY_FOR_COLLECTION', 'CLOSED'].includes(c.status)) out.push('Mark the vehicle ready for collection first.');
  if (!c.paymentRuleMet) out.push(c.paymentDetail || 'Payment is not complete.');
  return out;
}
