'use server';

import { prisma, type Prisma } from '@ejo/database';
import { lineQuantity, toKobo, wholeQuantity, shownMatches, discountNeedsManager } from '@ejo/utils/billing';
import { allows, authorize, getPrincipal, refuseDuringAssist, seeJobCard } from '@/lib/authz/server';
import { givesFinalEstimateWord } from '@/lib/authz/catalogue';
import { claimed, lockExisting } from '@/lib/integrity';
import { writeAuditLog } from '@/lib/workshop-core';
import { BILLING_SETTINGS_SELECT, billingOf, isCustomerLine, jobCardTotals } from '@/lib/estimate-billing';
import { cleanEntry, diffLines, entryTotals, lineTotal, placementChanges, EstimateEntryError, ENTRY_TYPE_LABEL, type EntryType, type SavedLine } from '@/lib/estimate-entry';
import { ensureInvoice, sendInvoiceEmail } from '@/lib/invoices';
import { CONFIRM_ZERO, PREPARED_CHANGED, PREPARED_STATUSES, prepareRefusal } from '@/lib/continue-without-approval-core';
import { requireUser } from './workshop';

/**
 * Stage 5 (the owner's decision): "Prepare the invoice" for a job whose work went ahead without a price the
 * customer agreed to (the MD's instruction, or an old skipped step). The MD or the Front Desk change the lines,
 * quantities and prices to the work actually done (who pays per line stays on the job page), with the discount and
 * VAT by the usual rules, then issue it; or "Use the estimate as it is" in one tap. The invoice number is given only
 * at issue; after that a change is a credit note. The estimate as it stood before the first change is kept once
 * ("Original estimate"); every change is in the job's history.
 */

class PrepareError extends Error {}

const naira = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The people who issue invoices (Finance, the Front Desk, the MD, a Manager), who also see money. */
async function requirePreparer(branchId: string, where: string): Promise<{ id: string }> {
  const user = await requireUser();
  await authorize('workshop.job_card.money', { branchId }, where, 'Only someone who sees the job’s money can prepare its invoice.');
  if (await allows('workshop.payment.record', { branchId, homeBranch: true })) return user;
  await authorize('workshop.close.approve', { branchId, homeBranch: true }, where, 'Only the MD, the Front Desk, Finance or a Manager for this branch can prepare the invoice.');
  return user;
}

const JOB_SELECT = {
  id: true, branchId: true, jobNumber: true, status: true, workStartedAt: true, reworkOfId: true, reworkCharge: true,
  invoice: { select: { id: true } },
  ...{ branch: { select: { businessUnit: { select: { organisation: { select: BILLING_SETTINGS_SELECT } } } } } },
  estimate: {
    select: {
      id: true, status: true, discountAmount: true, discountReason: true, discountApprovedAt: true, vatExempt: true, vatRate: true, customerApprovedAt: true,
      approvedAt: true, submittedAt: true,
      snapshots: { where: { kind: 'ORIGINAL' }, select: { id: true } },
      lineItems: {
        select: {
          id: true, type: true, description: true, quantity: true, exactQuantity: true, unitPrice: true, amount: true, unitOfMeasure: true, section: true, position: true, billTo: true, discountAmount: true,
          _count: { select: { requestSlipLines: true, externalProcurementRequests: true, externalProcurementRequestLines: true } },
        },
      },
    },
  },
} as const;

type Job = NonNullable<Awaited<ReturnType<typeof loadJob>>>;
async function loadJob(tx: Prisma.TransactionClient | typeof prisma, jobCardId: string) {
  return tx.jobCard.findUnique({ where: { id: jobCardId }, select: JOB_SELECT });
}
function refusalOf(j: Job): string | null {
  return prepareRefusal({ status: String(j.status), workStartedAt: j.workStartedAt, reworkOfId: j.reworkOfId, reworkCharge: j.reworkCharge ? String(j.reworkCharge) : null, invoiced: Boolean(j.invoice), approved: Boolean(j.estimate?.customerApprovedAt) });
}

/** The estimate as it stands now, kept once as "Original estimate" before the first change here. */
async function keepOriginal(tx: Prisma.TransactionClient, j: Job, takenById: string): Promise<boolean> {
  const e = j.estimate;
  if (!e || e.snapshots.length > 0 || e.lineItems.length === 0) return false;
  const t = jobCardTotals(e, billingOf(j));
  await tx.estimateSnapshot.create({
    data: {
      estimateId: e.id, kind: 'ORIGINAL', status: String(e.status), takenById,
      lines: e.lineItems.map((l) => ({ type: l.type, description: l.description, quantity: lineQuantity(l), unitOfMeasure: l.unitOfMeasure, unitPrice: l.unitPrice === null ? null : Number(l.unitPrice), amount: l.amount === null ? null : Number(l.amount), billTo: l.billTo, discountAmount: l.discountAmount === null ? null : Number(l.discountAmount), section: l.section, position: l.position })) as unknown as Prisma.InputJsonValue,
      subtotal: t.subtotal, discountAmount: t.discountAmount > 0 ? t.discountAmount : null, discountReason: e.discountReason, vatRate: t.vatRate, vatAmount: t.vatAmount, total: t.total,
    },
  });
  return true;
}

/**
 * Saves the invoice's lines as they stand on the screen (the estimate editor), under the Job Card's lock. Lines from
 * the Store are left as they are; a line already requested from the Store or bought outside cannot be removed (its
 * quantity or price can change). Every amount is worked out here.
 */
export async function savePreparedLines(jobCardId: string, raw: unknown): Promise<{ lines: number; total: number; ids: string[] }> {
  let entry;
  try {
    entry = cleanEntry(raw);
  } catch (err) {
    if (err instanceof EstimateEntryError) throw new PrepareError(err.message);
    throw err;
  }
  await refuseDuringAssist('savePreparedLines');
  await seeJobCard(jobCardId, 'savePreparedLines');
  const first = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { branchId: true } });
  if (!first) throw new PrepareError('Job Card not found.');
  const user = await requirePreparer(first.branchId, 'savePreparedLines');

  const done = await prisma.$transaction(async (tx) => {
    await lockExisting(tx, 'jobCard', [jobCardId], 'This Job Card no longer exists — refresh the page.');
    const j = await loadJob(tx, jobCardId);
    if (!j) throw new PrepareError('Job Card not found.');
    const refusal = refusalOf(j);
    if (refusal) throw new PrepareError(refusal);
    const settings = billingOf(j);
    const existing = j.estimate?.lineItems ?? [];
    const mine: SavedLine[] = existing.filter((l) => l.type !== 'STORE_PART').map((l) => ({ id: l.id, type: l.type, description: l.description, quantity: lineQuantity(l), unitPrice: l.unitPrice === null ? null : Number(l.unitPrice), unitOfMeasure: l.unitOfMeasure }));
    const diff = diffLines(mine, entry.lines);
    if (diff.unknownIds.length > 0) throw new PrepareError('These lines were changed by someone else — refresh the page and enter your changes again.');
    const linked = new Map(existing.map((l) => [l.id, l._count.requestSlipLines + l._count.externalProcurementRequests + l._count.externalProcurementRequestLines > 0]));
    const kept = diff.removed.filter((l) => linked.get(l.id));
    if (kept.length) throw new PrepareError(`“${kept[0]!.description}” was already requested from the Store or bought, so it stays on the invoice: change its quantity or price instead.`);
    const freeIds = new Set(existing.filter((l) => !isCustomerLine(l)).map((l) => l.id));
    const totals = entryTotals({ lines: entry.lines.filter((l) => !l.id || !freeIds.has(l.id)), discountAmount: entry.discountAmount, vatOn: entry.vatOn }, settings);
    if (entry.discountAmount > totals.subtotal) throw new PrepareError(`A discount can't be more than the customer's subtotal (${naira(totals.subtotal)}).`);
    const currentDiscount = j.estimate?.discountAmount == null ? 0 : Number(j.estimate.discountAmount);
    const discountChanged = currentDiscount !== entry.discountAmount || (entry.discountAmount > 0 && (j.estimate?.discountReason ?? '') !== entry.discountReason);
    const vatExempt = settings.vatEnabled ? !entry.vatOn : (j.estimate?.vatExempt ?? false);
    const vatChanged = vatExempt !== (j.estimate?.vatExempt ?? false);
    const placement = placementChanges(existing.filter((l) => l.type !== 'STORE_PART'), entry.lines);
    const nothing = diff.added.length + diff.changed.length + diff.removed.length === 0 && !discountChanged && !vatChanged;
    if (nothing && placement.length === 0) return { j, diff, totals, discountChanged, vatChanged, vatExempt, original: false, currentDiscount, nothing: true, newIds: new Map<object, string>() };

    const original = await keepOriginal(tx, j, user.id);
    const estimate = j.estimate ?? await tx.estimate.create({ data: { jobCardId, createdById: user.id }, select: { id: true } });
    const savedDiscount = new Map(existing.map((l) => [l.id, l.discountAmount === null ? null : Number(l.discountAmount)]));
    const placed = new Map(placement.map((p) => [p.id, { section: p.section, position: p.position }]));
    const newIds = new Map<object, string>();
    for (const l of diff.removed) await tx.estimateLineItem.delete({ where: { id: l.id } });
    for (const c of diff.changed) {
      const amount = lineTotal(c.after);
      const lineDiscount = savedDiscount.get(c.before.id) ?? null;
      await tx.estimateLineItem.update({
        where: { id: c.before.id },
        data: {
          type: c.after.type, description: c.after.description, quantity: wholeQuantity(c.after.quantity), exactQuantity: c.after.quantity, unitPrice: c.after.unitPrice, amount,
          unitOfMeasure: c.after.unitOfMeasure ?? null,
          ...(placed.get(c.before.id) ?? {}),
          ...(lineDiscount !== null && (amount === null || lineDiscount > amount) ? { discountAmount: amount !== null && amount > 0 ? amount : null } : {}),
        },
      });
      placed.delete(c.before.id);
    }
    for (const [id, data] of placed) await tx.estimateLineItem.update({ where: { id }, data });
    for (const l of diff.added) {
      const made = await tx.estimateLineItem.create({
        data: { estimateId: estimate.id, type: l.type, description: l.description, quantity: wholeQuantity(l.quantity), exactQuantity: l.quantity, unitPrice: l.unitPrice, amount: lineTotal(l), unitOfMeasure: l.unitOfMeasure ?? null, section: l.section ?? null, position: entry.lines.indexOf(l), enteredById: user.id },
        select: { id: true },
      });
      newIds.set(l, made.id);
    }
    if (discountChanged || vatChanged) {
      const approved = j.estimate?.status === 'MANAGER_APPROVED';
      await tx.estimate.update({
        where: { id: estimate.id },
        data: {
          ...(discountChanged ? { discountAmount: entry.discountAmount > 0 ? entry.discountAmount : null, discountReason: entry.discountAmount > 0 ? entry.discountReason : null, discountApprovedById: null, discountApprovedAt: null } : {}),
          // An approved estimate holds its VAT rate; the organisation's applies again once VAT is switched back on.
          ...(vatChanged ? { vatExempt, vatRate: vatExempt ? 0 : approved ? (settings.vatEnabled ? Number(settings.vatRate) : 0) : null } : {}),
        },
      });
    }
    return { j, diff, totals, discountChanged, vatChanged, vatExempt, original, currentDiscount, nothing: false, newIds };
  });
  const ids = entry.lines.map((l) => l.id ?? done.newIds.get(l) ?? '');
  if (done.nothing) return { lines: entry.lines.length, total: done.totals.total, ids };
  const brief = (l: { type: string; description: string; quantity: number; unitPrice: number | null }) => ({ type: ENTRY_TYPE_LABEL[l.type as EntryType] ?? l.type, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice });
  if (done.original) await writeAuditLog({ userId: user.id, action: 'estimate.original_kept', entityType: 'JobCard', entityId: jobCardId, metadata: { reason: 'Prepare the invoice' } });
  await writeAuditLog({
    userId: user.id, action: 'invoice.prepared', entityType: 'JobCard', entityId: jobCardId,
    metadata: {
      ...(done.diff.added.length ? { added: done.diff.added.map(brief) } : {}),
      ...(done.diff.changed.length ? { changed: done.diff.changed.map((c) => ({ from: brief(c.before), to: brief(c.after) })) } : {}),
      ...(done.diff.removed.length ? { removed: done.diff.removed.map(brief) } : {}),
      ...(done.discountChanged ? { discount: { from: done.currentDiscount || null, to: entry.discountAmount || null, reason: entry.discountReason || undefined } } : {}),
      ...(done.vatChanged ? { vat: done.vatExempt ? 'No VAT on this invoice' : 'VAT charged' } : {}),
      lines: entry.lines.length,
      total: done.totals.total,
    },
  });
  return { lines: entry.lines.length, total: done.totals.total, ids };
}

/**
 * Issues the prepared invoice (or the estimate as it is): exactly the total on the screen, under the Job Card's lock.
 * An estimate not yet approved is approved here ("approved at invoice", in the history). Every line needs a price;
 * no lines or ₦0 asks once to confirm. A discount above the share that needs approval needs the MD (or whoever gives
 * the final word on estimates). The number is given now; the customer is emailed as for any invoice.
 */
export async function issuePreparedInvoice(jobCardId: string, shownTotalKobo: unknown, confirmZero: boolean): Promise<{ invoiceNumber: string }> {
  await refuseDuringAssist('issuePreparedInvoice');
  await seeJobCard(jobCardId, 'issuePreparedInvoice');
  const first = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { branchId: true } });
  if (!first) throw new PrepareError('Job Card not found.');
  const user = await requirePreparer(first.branchId, 'issuePreparedInvoice');
  const p = await getPrincipal();

  const approvedHere = await prisma.$transaction(async (tx) => {
    await lockExisting(tx, 'jobCard', [jobCardId], 'This Job Card no longer exists — refresh the page.');
    const j = await loadJob(tx, jobCardId);
    if (!j) throw new PrepareError('Job Card not found.');
    const refusal = refusalOf(j);
    if (refusal) throw new PrepareError(refusal);
    if (!PREPARED_STATUSES.includes(String(j.status))) throw new PrepareError('The invoice is issued once the work is finished (QC passed and the job completed). The lines can be prepared now.');
    const settings = billingOf(j);
    const lines = j.estimate?.lineItems ?? [];
    const unpriced = lines.filter((l) => l.unitPrice === null);
    if (unpriced.length) throw new PrepareError(`Every line needs a price before the invoice is issued. No price yet: ${unpriced.slice(0, 3).map((l) => l.description).join('; ')}${unpriced.length > 3 ? '…' : ''}.`);
    const t = j.estimate ? jobCardTotals(j.estimate, settings) : { total: 0, subtotal: 0, discountAmount: 0 };
    if (!shownMatches(shownTotalKobo, t.total)) throw new PrepareError(PREPARED_CHANGED);
    if ((lines.length === 0 || toKobo(t.total) === 0) && !confirmZero) throw new PrepareError(CONFIRM_ZERO);
    const estimate = j.estimate ?? await tx.estimate.create({ data: { jobCardId, createdById: user.id }, select: { id: true, status: true, discountApprovedAt: true, approvedAt: true, submittedAt: true, vatExempt: true } });
    const discountToApprove = !j.estimate?.discountApprovedAt && discountNeedsManager({ subtotal: t.subtotal, discountAmount: t.discountAmount }, settings.discountApprovalPercent);
    const finalWord = givesFinalEstimateWord(p, settings.estimateNeedsMdApproval);
    if (discountToApprove && !finalWord) throw new PrepareError('This discount needs the MD’s approval: ask the MD to issue the invoice, or lower the discount.');
    if (estimate.status === 'MANAGER_APPROVED' && !discountToApprove) return false;
    const now = new Date();
    claimed(await tx.estimate.updateMany({
      where: { id: estimate.id, status: estimate.status },
      data: {
        ...(estimate.status !== 'MANAGER_APPROVED' ? {
          status: 'MANAGER_APPROVED', submittedAt: estimate.submittedAt ?? now, approvedAt: estimate.approvedAt ?? now, ...(estimate.approvedAt ? {} : { approvedById: user.id }),
          managerApprovedAt: now, managerApprovedById: user.id, vatRate: estimate.vatExempt ? 0 : settings.vatEnabled ? Number(settings.vatRate) : 0,
        } : {}),
        ...(discountToApprove ? { discountApprovedById: user.id, discountApprovedAt: now } : {}),
      },
    }), 'This estimate was just changed by someone else — refresh the page.');
    return estimate.status !== 'MANAGER_APPROVED';
  });
  if (approvedHere) await writeAuditLog({ userId: user.id, action: 'estimate.approved_at_invoice', entityType: 'JobCard', entityId: jobCardId, metadata: { reason: 'Prepare the invoice' } });
  const issued = await ensureInvoice(jobCardId, user.id, { totalKobo: Number(shownTotalKobo), changed: PREPARED_CHANGED }).catch((err: unknown) => {
    if (err instanceof Error && err.message === PREPARED_CHANGED) throw new PrepareError(PREPARED_CHANGED);
    throw err;
  });
  if (!issued) throw new PrepareError('This invoice could not be issued — refresh the page and try again.');
  if (issued.created) {
    await writeAuditLog({ userId: user.id, action: 'invoice.issued_prepared', entityType: 'JobCard', entityId: jobCardId, metadata: { invoiceNumber: issued.invoice.invoiceNumber } });
    await sendInvoiceEmail(issued.invoice.id);
  }
  return { invoiceNumber: issued.invoice.invoiceNumber };
}

export type PrepareView = {
  jobCardId: string; jobNumber: string; status: string;
  /** Why it cannot be prepared (null: it can). */
  refusal: string | null;
  mayIssueNow: boolean;
  original: { at: Date; by: string | null; total: number } | null;
  paid: number;
};

/** What "Prepare the invoice" shows besides the editor. */
export async function getPrepareView(jobCardId: string): Promise<PrepareView | null> {
  await seeJobCard(jobCardId, 'getPrepareView');
  const j = await loadJob(prisma, jobCardId);
  if (!j) return null;
  await requirePreparer(j.branchId, 'getPrepareView');
  const snap = j.estimate ? await prisma.estimateSnapshot.findUnique({ where: { estimateId_kind: { estimateId: j.estimate.id, kind: 'ORIGINAL' } }, select: { takenAt: true, total: true, takenBy: { select: { fullName: true } } } }) : null;
  const money = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { payments: { select: { amount: true } }, refunds: { select: { amount: true } } } });
  const sum = (rows: { amount: unknown }[] | undefined) => (rows ?? []).reduce((s, r) => s + Number(r.amount ?? 0), 0);
  return {
    jobCardId, jobNumber: j.jobNumber, status: String(j.status), refusal: refusalOf(j), mayIssueNow: PREPARED_STATUSES.includes(String(j.status)),
    original: snap ? { at: snap.takenAt, by: snap.takenBy?.fullName ?? null, total: Number(snap.total) } : null,
    paid: Math.round((sum(money?.payments) - sum(money?.refunds)) * 100) / 100,
  };
}
