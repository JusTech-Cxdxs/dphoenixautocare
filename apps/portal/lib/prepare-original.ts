import { prisma, type Prisma } from '@ejo/database';
import { goAheadHow, wentAhead } from '@ejo/utils/go-ahead';
import { lineQuantity } from '@ejo/utils/billing';
import { BILLING_SETTINGS_SELECT, billingOf, jobCardTotals } from '@/lib/estimate-billing';
import { prepareRefusal } from '@/lib/continue-without-approval-core';

/**
 * Stage 5, "Prepare the invoice" (server only, never a 'use server' file): the job as it is prepared, and the
 * "Original estimate" kept once: what the customer was last sent, before the first change to it (a line, a price,
 * the discount or VAT at "Prepare the invoice", or who pays on the job page).
 */

export const PREPARE_JOB_SELECT = {
  id: true, branchId: true, jobNumber: true, status: true, workStartedAt: true, reworkOfId: true, reworkCharge: true,
  invoice: { select: { id: true, invoiceNumber: true } },
  ...{ branch: { select: { businessUnit: { select: { organisation: { select: BILLING_SETTINGS_SELECT } } } } } },
  estimate: {
    select: {
      id: true, status: true, discountAmount: true, discountReason: true, discountApprovedAt: true, vatExempt: true, vatRate: true, customerApprovedAt: true, customerApprovedVia: true,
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

export type PrepareJob = NonNullable<Awaited<ReturnType<typeof loadPrepareJob>>>;
export async function loadPrepareJob(tx: Prisma.TransactionClient | typeof prisma, jobCardId: string) {
  return tx.jobCard.findUnique({ where: { id: jobCardId }, select: PREPARE_JOB_SELECT });
}

/** Why this job's invoice cannot be prepared (null: it can). */
export function prepareRefusalOf(j: PrepareJob): string | null {
  return prepareRefusal({ status: String(j.status), workStartedAt: j.workStartedAt, reworkOfId: j.reworkOfId, reworkCharge: j.reworkCharge ? String(j.reworkCharge) : null, invoiced: Boolean(j.invoice), approved: wentAhead(j.estimate), how: goAheadHow(j.estimate) });
}

/** The estimate as it stands now, kept once as "Original estimate" before the first change to it. True when kept now. */
export async function keepOriginal(tx: Prisma.TransactionClient, j: PrepareJob, takenById: string): Promise<boolean> {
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
 * Before who pays for a line changes on the job page: on a job whose invoice is prepared (work gone ahead without a
 * price the customer agreed to, not yet invoiced), the estimate the customer was sent is kept first. Called under
 * the Job Card's lock. True when the original was kept now.
 */
export async function keepOriginalIfPreparing(tx: Prisma.TransactionClient, jobCardId: string, takenById: string): Promise<boolean> {
  const j = await loadPrepareJob(tx, jobCardId);
  if (!j || prepareRefusalOf(j)) return false;
  return keepOriginal(tx, j, takenById);
}
