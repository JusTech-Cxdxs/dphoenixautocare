import { prisma, type Prisma } from '@ejo/database';
import { missingRequired, missingRequiredMessage } from '@ejo/utils/document-terms';
import { currentChecklist } from '@/lib/document-terms';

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
 */

export type TickBox = { position: number; text: string; required: boolean; ticked: boolean; tickedAt: Date | null; tickedByName: string | null; tickedByCustomer: boolean };

/** The boxes for the check-in form: the Job Card's own when it has them, else the organisation's current list (none ticked). */
export async function tickBoxesFor(jobCardId: string | null, organisationId: string | null): Promise<{ boxes: TickBox[]; version: number | null; saved: boolean }> {
  const own = jobCardId ? await prisma.jobCardCheckInTick.findMany({ where: { jobCardId }, orderBy: { position: 'asc' }, select: { position: true, text: true, required: true, version: true, tickedAt: true, tickedByName: true, tickedByCustomer: true } }) : [];
  if (own.length) return { boxes: own.map((t) => ({ ...t, ticked: Boolean(t.tickedAt) })), version: own[0]!.version, saved: true };
  const list = await currentChecklist(organisationId);
  return { boxes: list.items.map((i, position) => ({ position, text: i.text, required: i.required, ticked: false, tickedAt: null, tickedByName: null, tickedByCustomer: false })), version: list.version, saved: false };
}

/** The positions ticked on a form, as sent: whole numbers only, each once. */
export function tickedPositions(raw: unknown): number[] {
  const list = Array.isArray(raw) ? raw : [];
  return [...new Set(list.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n >= 0 && n < 100))];
}

export type TickPlan = { jobCardId: string; boxes: TickBox[]; version: number | null; saved: boolean; ticked: Set<number> };

/**
 * Checks the ticks against the boxes before anything is saved: the refusal names each required box that is
 * not ticked (the server's own check; the form says the same).
 */
export async function planTicks(jobCardId: string | null, organisationId: string | null, ticked: readonly number[]): Promise<{ ok: true; plan: Omit<TickPlan, 'jobCardId'> } | { ok: false; message: string }> {
  const { boxes, version, saved } = await tickBoxesFor(jobCardId, organisationId);
  const set = new Set(ticked.filter((n) => boxes.some((b) => b.position === n)));
  const missing = missingRequired(boxes.map((b) => ({ text: b.text, required: b.required })), new Set(boxes.flatMap((b, i) => (set.has(b.position) ? [i] : []))));
  if (missing.length) return { ok: false, message: missingRequiredMessage(missing) };
  return { ok: true, plan: { boxes, version, saved, ticked: set } };
}

/**
 * Writes the ticks of a check-in in its transaction: the boxes (with their wording) the first time, then who
 * ticked each newly ticked box and when; a box unticked by a colleague is cleared. A box the customer ticked
 * keeps the customer as the one who ticked it.
 */
export async function writeTicks(tx: Prisma.TransactionClient, plan: TickPlan, by: { id: string; name: string }, now = new Date()): Promise<void> {
  if (!plan.boxes.length || plan.version === null) return;
  if (!plan.saved) {
    await tx.jobCardCheckInTick.createMany({
      data: plan.boxes.map((b) => ({
        jobCardId: plan.jobCardId, position: b.position, text: b.text, required: b.required, version: plan.version!,
        ...(plan.ticked.has(b.position) ? { tickedAt: now, tickedById: by.id, tickedByName: by.name } : {}),
      })),
      skipDuplicates: true,
    });
    return;
  }
  for (const b of plan.boxes) {
    const on = plan.ticked.has(b.position);
    if (on && !b.ticked) await tx.jobCardCheckInTick.updateMany({ where: { jobCardId: plan.jobCardId, position: b.position, tickedAt: null }, data: { tickedAt: now, tickedById: by.id, tickedByName: by.name, tickedByCustomer: false } });
    if (!on && b.ticked) await tx.jobCardCheckInTick.updateMany({ where: { jobCardId: plan.jobCardId, position: b.position }, data: { tickedAt: null, tickedById: null, tickedByName: null, tickedByCustomer: false } });
  }
}
