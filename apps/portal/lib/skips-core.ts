/**
 * "Flexible but documented" (the owner's rule of 28 December): a step that used to stop staff now warns in one line
 * with one button, "Continue". The server decides, never the page: without the confirmation it answers with the
 * warning; with it, it saves and records who continued, when and why (lib/skips.ts), in the same transaction.
 * Once continued, the same warning is not shown again on that job; a new fact (another item marked Not OK) is a new one.
 *
 * Pure: no database, no 'use server' (classes and constants may live here).
 */

/** Every kind of step that can be continued past, with how the MD's page names it. */
export const SKIP_KINDS = {
  'same-name': 'Registered although someone with this name is already here',
  'second-open-job': 'Opened a second job card on a vehicle that already has an open one',
  'no-supervisor-approval': 'Wrote the estimate before the supervisor approved the job card',
  'required-tick': 'Checked the vehicle in with a required tick box not ticked',
  'qc-unfinished': 'Went on with the quality check not finished',
  'qc-not-ok': 'Went on with an item of the quality check marked Not OK',
  'qc-release': 'Released the car with the quality check not passed (the MD, with a reason)',
  'overpayment': 'Recorded more than the balance (kept as the customer’s credit)',
  'over-credit-limit': 'Went over a company’s credit limit',
  'purchase-before-go-ahead': 'Raised a Purchase Request before the customer’s go-ahead (the MD still approves the cash)',
} as const;
export type SkipKind = keyof typeof SKIP_KINDS;
export const SKIPPED_ACTION = 'step.skipped' as const;

export function isSkipKind(v: unknown): v is SkipKind {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(SKIP_KINDS, v);
}

/** The one-line warning a step answers with until it is confirmed. `fact` tells one warning of a kind from another. */
export type StepWarning = { kind: SkipKind; message: string; fact?: string };

/** Thrown by a server step that needs "Continue"; the form handler turns it into the one-line warning. */
export class NeedsConfirmation extends Error {
  readonly warning: StepWarning;
  constructor(warning: StepWarning) {
    super(warning.message);
    this.name = 'NeedsConfirmation';
    this.warning = warning;
  }
}

/** The kinds the person has already pressed "Continue" for, as the form sends them back (confirm=kind, repeated). */
export function confirmedKinds(f: { getAll(name: string): unknown[] } | null | undefined): SkipKind[] {
  if (!f) return [];
  return [...new Set(f.getAll('confirm').map((v) => String(v)).filter(isSkipKind))];
}

/** "Someone with this name is already here": the same name, ignoring case and spacing. */
export function sameName(a: string | null | undefined, b: string | null | undefined): boolean {
  const k = (s: string | null | undefined) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  return Boolean(k(a)) && k(a) === k(b);
}

/**
 * For a form that answers by redirecting (a server page, not a client form): the press is carried in the address as
 * a short draft, and the page shows the warning with one "Continue" that sends the same fields again. The server checks
 * everything again on that press, so a draft changed by hand gets no further than the form itself would.
 */
export type WarningDraft = { warning: StepWarning; entries: [string, string][]; confirmed: SkipKind[] };

export function draftParam(f: { entries(): IterableIterator<[string, unknown]> }, warning: StepWarning, confirmed: readonly SkipKind[]): string {
  const entries: [string, string][] = [];
  for (const [k, v] of f.entries()) {
    if (k === 'confirm' || k.startsWith('$ACTION') || typeof v !== 'string') continue;
    entries.push([k, v]);
  }
  return encodeURIComponent(JSON.stringify({ warning, entries: entries.slice(0, 80), confirmed }));
}

export function readDraft(raw: string | null | undefined): WarningDraft | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as Partial<WarningDraft>;
    if (!d.warning || !isSkipKind(d.warning.kind) || typeof d.warning.message !== 'string' || !Array.isArray(d.entries)) return null;
    const entries = d.entries.filter((e): e is [string, string] => Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string').slice(0, 80);
    return { warning: { kind: d.warning.kind, message: d.warning.message.slice(0, 300), ...(typeof d.warning.fact === 'string' ? { fact: d.warning.fact.slice(0, 80) } : {}) }, entries, confirmed: (d.confirmed ?? []).filter(isSkipKind) };
  } catch {
    return null;
  }
}
