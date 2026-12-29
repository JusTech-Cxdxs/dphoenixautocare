import { prisma, type Prisma } from '@ejo/database';
import { missingRequired } from '@ejo/utils/document-terms';
import { continuedBefore, recordSkip } from '@/lib/skips';
import { currentChecklist } from '@/lib/document-terms';
import { tickChanges } from '@/lib/check-in/ticks-core';

/**
 * Phase 3: the check-in tick boxes on one Job Card (server only, not a
 * server action: the callers check who may save the check-in).
 *
 * The list comes from Organisation → Documents when the Job Card is first
 * checked in (the normal check-in or the quick check-in), and is then kept on
 * the Job Card with its wording as it stood: later edits of the list never
 * change it. Each box records who ticked it and when (a colleague with the
 * customer present, or the customer in the client portal). A required box
 * must be ticked before the check-in can be saved.
 *
 * A box the customer ticked never carries a person's name to a staff page
 * (a private client's name would reach colleagues who may not see it): it
 * reads "the customer", with `tickedByName` null. A staff save never removes a
 * tick the customer made (lib/check-in/ticks-core).
 */

export type TickBox = { position: number; text: string; required: boolean; ticked: boolean; tickedAt: Date | null; tickedByName: string | null; tickedByCustomer: boolean };

/** The boxes for the check-in form and printouts: the Job Card's own when it has them, else the organisation's current list (none ticked). */
export async function tickBoxesFor(jobCardId: string | null, organisationId: string | null): Promise<{ boxes: TickBox[]; version: number | null; saved: boolean }> {
  const own = jobCardId ? await prisma.jobCardCheckInTick.findMany({ where: { jobCardId }, orderBy: { position: 'asc' }, select: { position: true, text: true, required: true, version: true, tickedAt: true, tickedByName: true, tickedByCustomer: true } }) : [];
  if (own.length) {
    return {
      // The customer's own name stays in the database (the customer's record of what they ticked); staff pages get none.
      boxes: own.map((t) => ({ position: t.position, text: t.text, required: t.required, tickedAt: t.tickedAt, tickedByCustomer: t.tickedByCustomer, tickedByName: t.tickedByCustomer ? null : t.tickedByName, ticked: Boolean(t.tickedAt) })),
      version: own[0]!.version,
      saved: true,
    };
  }
  const list = await currentChecklist(organisationId);
  return { boxes: list.items.map((i, position) => ({ position, text: i.text, required: i.required, ticked: false, tickedAt: null, tickedByName: null, tickedByCustomer: false })), version: list.version, saved: false };
}

/** The positions sent by a form: whole numbers only, each once. */
export function tickedPositions(raw: unknown): number[] {
  const list = Array.isArray(raw) ? raw : [];
  return [...new Set(list.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n >= 0 && n < 100))];
}

export type TickPlan = { jobCardId: string; boxes: TickBox[]; version: number | null; saved: boolean; tick: number[]; untick: number[]; organisationId?: string | null;
  /** Flexible but documented: the required boxes left unticked (saved unticked, recorded for the MD's page; never printed as ticked). */
  missing?: string[] };

/**
 * Checks the ticks against the boxes before anything is saved. `ticked` is what the form sends as ticked now,
 * `shown` what it showed as ticked when it was opened: only a box shown ticked and unticked on that form is
 * cleared, so a form opened before the customer ticked a box (or before a colleague did) cannot clear it.
 * A required box left unticked no longer stops the check-in (the owner's rule, 28 December): it is saved unticked,
 * shown unticked everywhere, and recorded with who and when for the MD's page.
 */
export async function planTicks(jobCardId: string | null, organisationId: string | null, ticked: readonly number[], shown: readonly number[] = []): Promise<{ ok: true; plan: Omit<TickPlan, 'jobCardId'> } | { ok: false; message: string }> {
  const { boxes, version, saved } = await tickBoxesFor(jobCardId, organisationId);
  const { tick, untick, after } = tickChanges(boxes, ticked, shown);
  const missing = missingRequired(boxes.map((b) => ({ text: b.text, required: b.required })), new Set(boxes.flatMap((b, i) => (after.has(b.position) ? [i] : []))));
  return { ok: true, plan: { boxes, version, saved, tick, untick, organisationId, missing: missing.length ? [...missing] : [] } };
}

/**
 * Writes the ticks of a check-in in its transaction: the boxes (with their wording) the first time, then who
 * ticked each newly ticked box and when; a box unticked on the form that showed it ticked is cleared, unless
 * the customer ticked it (checked again in the statement itself).
 */
export async function writeTicks(tx: Prisma.TransactionClient, plan: TickPlan, by: { id: string; name: string }, now = new Date()): Promise<void> {
  if (!plan.boxes.length || plan.version === null) return;
  if (plan.missing?.length && !(await continuedBefore(tx, plan.jobCardId, 'required-tick', plan.missing.join(' | ')))) {
    await recordSkip(tx, { kind: 'required-tick', userId: by.id, organisationId: plan.organisationId ?? null, jobCardId: plan.jobCardId, fact: plan.missing.join(' | '), detail: { boxes: plan.missing } });
  }
  const tick = new Set(plan.tick);
  if (!plan.saved) {
    await tx.jobCardCheckInTick.createMany({
      data: plan.boxes.map((b) => ({
        jobCardId: plan.jobCardId, position: b.position, text: b.text, required: b.required, version: plan.version!,
        ...(tick.has(b.position) ? { tickedAt: now, tickedById: by.id, tickedByName: by.name } : {}),
      })),
      skipDuplicates: true,
    });
    return;
  }
  for (const position of plan.tick) {
    await tx.jobCardCheckInTick.updateMany({ where: { jobCardId: plan.jobCardId, position, tickedAt: null }, data: { tickedAt: now, tickedById: by.id, tickedByName: by.name, tickedByCustomer: false } });
  }
  for (const position of plan.untick) {
    await tx.jobCardCheckInTick.updateMany({ where: { jobCardId: plan.jobCardId, position, tickedByCustomer: false }, data: { tickedAt: null, tickedById: null, tickedByName: null } });
  }
}
