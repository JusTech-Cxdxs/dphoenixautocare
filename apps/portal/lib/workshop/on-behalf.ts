/**
 * Front Desk (acting supervisor) and the MD run the whole job: they may do a
 * workshop step on a Job Card for the person it belongs to, most of whom have
 * no login in this edition. The job's history says who did it for whom:
 * "Accepted by Mary for Musa", "Done by Front Desk on behalf of the
 * Technician (Musa Bello) — waiting on the car's owner".
 *
 * Taken from Rock Foundation (apps/portal/lib/workshop/on-behalf.ts) and
 * extended with the technician's answer to an assignment.
 *
 * Pure: the rules and the wording. The server side (who may cover a job) is
 * in lib/actions/workshop.ts.
 */

/** Whose step it is. */
export type StepRole = 'Workshop Supervisor' | 'Technician';

/** What is stored with the audit entry of a step done on someone else's behalf. */
export type OnBehalf = { doneBy: string; ofRole: StepRole; ofName?: string | null; reason: string };

export const REASON_MIN = 3;
/** What the job history says when the desk records a step for someone without a login (they can never do it themselves). */
export const NO_LOGIN_REASON = 'Recorded at the desk (no login)';
export const REASON_MAX = 300;

/** The person's own step: they are the job's supervisor or technician for it. */
export function ownsStep(userId: string, owners: (string | null | undefined)[]): boolean {
  return owners.some((o) => Boolean(o) && o === userId);
}

/** The reason, trimmed and checked; an error message when it is missing or too short. */
export function checkReason(reason: string | null | undefined, ofRole: StepRole): { ok: true; reason: string } | { ok: false; message: string } {
  const r = (reason ?? '').replace(/\s+/g, ' ').trim();
  if (r.length < REASON_MIN) {
    return { ok: false, message: `Give a short reason: you are doing this on behalf of the ${ofRole}.` };
  }
  return { ok: true, reason: r.slice(0, REASON_MAX) };
}

/** "Done by Front Desk on behalf of the Technician (Musa Bello) — waiting on the car's owner". */
export function onBehalfLine(o: Partial<OnBehalf> | null | undefined): string | null {
  if (!o || typeof o.doneBy !== 'string' || typeof o.ofRole !== 'string') return null;
  const of = o.ofName ? ` (${o.ofName})` : '';
  return `Done by ${o.doneBy} on behalf of the ${o.ofRole}${of}${o.reason ? ` — ${o.reason}` : ''}`;
}

/**
 * Whose step a status move is: signing the work off (completed, ready for
 * collection, sending it back for rework after sign-off) is the
 * supervisor's; the day-to-day moves are the technician's once one is
 * assigned, otherwise the supervisor's.
 */
export function statusStepRole(from: string, to: string, hasTechnician: boolean): StepRole {
  if (to === 'COMPLETED' || to === 'READY_FOR_COLLECTION') return 'Workshop Supervisor';
  if (to === 'IN_PROGRESS' && ['COMPLETED', 'READY_FOR_COLLECTION'].includes(from)) return 'Workshop Supervisor';
  return hasTechnician ? 'Technician' : 'Workshop Supervisor';
}

/** The label of the person covering: Front Desk, or the MD. */
export function coverLabel(roleSlugs: readonly string[]): string {
  return roleSlugs.includes('owner') ? 'the MD' : roleSlugs.some((r) => r === 'front-desk' || r === 'front-desk-admin') ? 'Front Desk' : 'the supervisor';
}

// ── The technician's answer to an assignment ──────────────────────────────

export type AssignmentAnswer = 'ACCEPTED' | 'REJECTED';

/** First name only, as people say it at the desk ("Mary", "Musa"). */
export function firstName(fullName: string | null | undefined): string {
  return (fullName ?? '').trim().split(/\s+/)[0] || 'someone';
}

/**
 * The line in the job's history: "Accepted by Musa" when the technician
 * answered themselves, "Accepted by Mary for Musa" when Front Desk or the MD
 * answered for them; a decline carries its reason.
 */
export function answerLine(a: { answer: AssignmentAnswer; byName: string; forName?: string | null; reason?: string | null }): string {
  const verb = a.answer === 'ACCEPTED' ? 'Accepted' : 'Declined';
  const by = firstName(a.byName);
  const forWho = a.forName && firstName(a.forName) !== by ? ` for ${firstName(a.forName)}` : '';
  const why = a.answer === 'REJECTED' && a.reason ? `: ${a.reason}` : '';
  return `${verb} by ${by}${forWho}${why}`;
}

/** "Technician: Musa Bello, waiting to accept" on the job card. */
export function technicianStatusWords(status: string | null | undefined, hasTechnician: boolean): string {
  if (!hasTechnician) return 'not assigned yet';
  if (status === 'ACCEPTED') return 'accepted';
  if (status === 'REJECTED') return 'declined';
  return 'waiting to accept';
}
