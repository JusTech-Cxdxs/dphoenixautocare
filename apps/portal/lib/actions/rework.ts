'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { prisma } from '@ejo/database';
import { allows, authorize, refuseDuringAssist, seeJobCard } from '@/lib/authz/server';
import { writeAuditLog } from '@/lib/workshop-core';
import { friendlyError } from '@/lib/errors';
import { logFailure } from '@/lib/log';
import { ensureInvoice, reworkFreeNote, sendInvoiceEmail, INVOICEABLE_STATUSES } from '@/lib/invoices';
import { owedOnJob } from '@/lib/workshop/rework';
import { REWORK_CHARGE_LABEL } from '@/lib/money-rules';
import { requireUser } from './workshop';

/**
 * Stage 5: rework (a comeback), on the job card. The link both ways (this
 * job is a rework of …; this job came back as …), the MD's decision (free
 * or charged, with a note, audited) and a flag when the original job is not
 * fully paid. A rework's invoice waits for the decision; "Free" makes every
 * line "Covered by us (no charge)".
 */

class ReworkError extends Error {}

export type ReworkView = {
  /** owed: the amount still owed on the original, or null for someone who does not handle money (a technician): they see only that it is unpaid. */
  original: { id: string; jobNumber: string; owed: number | null; unpaid: boolean } | null;
  comebacks: { id: string; jobNumber: string; status: string; charge: string | null }[];
  charge: string | null; chargeLabel: string | null; decidedBy: string | null; decidedAt: Date | null; note: string | null;
  mayDecide: boolean; invoiced: boolean; mayOpenRework: boolean;
};

export async function getReworkView(jobCardId: string): Promise<ReworkView | null> {
  await seeJobCard(jobCardId, 'getReworkView');
  const j = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      branchId: true, status: true, reworkCharge: true, reworkDecidedAt: true, reworkNote: true, reworkDecidedById: true,
      reworkOf: { select: { id: true, jobNumber: true } },
      reworks: { orderBy: { createdAt: 'asc' }, select: { id: true, jobNumber: true, status: true, reworkCharge: true } },
      invoice: { select: { id: true } },
    },
  });
  if (!j) return null;
  const decidedBy = j.reworkDecidedById ? (await prisma.user.findUnique({ where: { id: j.reworkDecidedById }, select: { fullName: true } }))?.fullName ?? 'Former staff member' : null;
  const finished = ['CHECKED_OUT', 'CLOSED'].includes(String(j.status));
  return {
    original: j.reworkOf ? await (async () => {
      const owed = await owedOnJob(j.reworkOf!.id);
      const handlesMoney = (await allows('workshop.payment.record', { branchId: j.branchId })) || (await allows('workshop.rework.decide', { branchId: j.branchId }));
      return { ...j.reworkOf!, owed: handlesMoney ? owed : null, unpaid: owed > 0 };
    })() : null,
    comebacks: j.reworks.map((r) => ({ id: r.id, jobNumber: r.jobNumber, status: String(r.status), charge: r.reworkCharge })),
    charge: j.reworkCharge, chargeLabel: j.reworkCharge ? REWORK_CHARGE_LABEL[j.reworkCharge] ?? j.reworkCharge : null,
    decidedBy, decidedAt: j.reworkDecidedAt, note: j.reworkNote,
    mayDecide: Boolean(j.reworkOf) && !j.invoice && String(j.status) !== 'CANCELLED' && (await allows('workshop.rework.decide', { branchId: j.branchId })),
    invoiced: Boolean(j.invoice),
    mayOpenRework: finished && (await allows('workshop.job_card.create')),
  };
}

/**
 * The MD decides: FREE (our workmanship: every line covered by us, no
 * charge) or CHARGED (the customer pays as usual). It can be changed until
 * the invoice is issued. When the work is already complete, the invoice is
 * issued at once.
 */
export async function decideRework(jobCardId: string, charge: 'FREE' | 'CHARGED', noteRaw: string): Promise<void> {
  await refuseDuringAssist('decideRework');
  const j = await prisma.jobCard.findUnique({
    where: { id: String(jobCardId ?? '') },
    select: { id: true, jobNumber: true, branchId: true, status: true, reworkOfId: true, reworkCharge: true, reworkOf: { select: { id: true, jobNumber: true } }, invoice: { select: { id: true } } },
  });
  if (!j) throw new ReworkError('Job card not found.');
  await seeJobCard(j.id, 'decideRework');
  await authorize('workshop.rework.decide', { branchId: j.branchId }, 'decideRework', 'Only the MD decides whether a rework is free or charged.');
  const user = await requireUser();
  if (!j.reworkOfId || !j.reworkOf) throw new ReworkError('This job card is not a rework.');
  if (!['FREE', 'CHARGED'].includes(charge)) throw new ReworkError('Choose Free or Charged.');
  if (j.invoice) throw new ReworkError('The invoice is already issued: a change now is made with a credit note.');
  if (String(j.status) === 'CANCELLED') throw new ReworkError('This job card is cancelled.');
  const note = String(noteRaw ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || null;
  const freeNote = reworkFreeNote(j.reworkOf.jobNumber);
  await prisma.$transaction(async (tx) => {
    const moved = await tx.jobCard.updateMany({ where: { id: j.id, reworkCharge: j.reworkCharge }, data: { reworkCharge: charge, reworkDecidedById: user.id, reworkDecidedAt: new Date(), reworkNote: note } });
    if (moved.count !== 1) throw new ReworkError('This was decided by someone else just now. Refresh the page.');
    // Free: every line the customer would pay is covered by us; back to Charged: those lines (only) return to the customer.
    if (charge === 'FREE') await tx.estimateLineItem.updateMany({ where: { estimate: { jobCardId: j.id }, billTo: 'CUSTOMER' }, data: { billTo: 'INTERNAL', billToNote: freeNote } });
    else await tx.estimateLineItem.updateMany({ where: { estimate: { jobCardId: j.id }, billTo: 'INTERNAL', billToNote: freeNote }, data: { billTo: 'CUSTOMER', billToNote: null } });
  });
  const originalOwed = await owedOnJob(j.reworkOf.id);
  await writeAuditLog({ userId: user.id, action: 'job_card.rework_decided', entityType: 'JobCard', entityId: j.id, metadata: { jobNumber: j.jobNumber, reworkOf: j.reworkOf.jobNumber, charge: REWORK_CHARGE_LABEL[charge], from: j.reworkCharge ? REWORK_CHARGE_LABEL[j.reworkCharge] : null, note, originalOwed } });
  // The work already finished: its invoice was waiting for this decision.
  if ((INVOICEABLE_STATUSES as readonly string[]).includes(String(j.status))) {
    try {
      const issued = await ensureInvoice(j.id, user.id);
      if (issued?.created) await sendInvoiceEmail(issued.invoice.id);
    } catch (err) {
      logFailure('Failed to issue the rework invoice after the decision', j.jobNumber, err);
    }
  }
}

export async function decideReworkFormAction(f: FormData): Promise<void> {
  const id = String(f.get('jobCardId') ?? '');
  const charge = String(f.get('charge') ?? '') === 'FREE' ? 'FREE' : 'CHARGED';
  let error = '';
  try {
    await decideRework(id, charge, String(f.get('note') ?? ''));
  } catch (err) {
    error = friendlyError(err, 'Could not save the decision.', 'rework');
  }
  revalidatePath(`/workshop/job-cards/${id}`);
  redirect(`/workshop/job-cards/${encodeURIComponent(id)}?${error ? `error=${encodeURIComponent(error)}` : 'status=rework_decided'}#rework`);
}
