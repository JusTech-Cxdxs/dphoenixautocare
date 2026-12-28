'use server';

import { claimed, lockExisting } from '@/lib/integrity';
import { prisma } from '@ejo/database';
import { requireUser } from './workshop';
import { writeAuditLog } from '@/lib/workshop-core';
import { getWarrantyRoles } from './warranty';
import { allows, authorizeOnJobCard, seeJobCard } from '@/lib/authz/server';
import { warrantyCoverage } from '@/lib/warranty-state';
import { BILL_TO_LABEL, billingOf, billingSplit, jobCardTotals, JOB_CARD_BILLING_SELECT, type BillTo } from '@/lib/estimate-billing';
import { moduleIsOn } from '@/lib/modules';
import { creditedOnJobCard } from '@/lib/invoices';
import { PriceAboveApproved, withinApprovedPrice } from '@/lib/approved-price';
import { APPROVAL_SET_ASIDE } from '@/lib/approved-price-core';
import { OPEN_REVISION_STATUSES, revisionFreezesWhoPays } from '@/lib/workshop/revisions';
import { keepOriginalIfPreparing } from '@/lib/prepare-original';

class BillingError extends Error {}

const BILL_TOS: BillTo[] = ['CUSTOMER', 'WARRANTY', 'GOODWILL', 'INTERNAL'];
const CLOSED = ['CHECKED_OUT', 'CANCELLED'];

// Who decides who pays: the Warranty HOD or a Branch Manager while Warranty
// is on; with Warranty switched off, the Manager (final approval of estimates).
const WHO_PAYS_KEY = () => (moduleIsOn('warranty') ? 'warranty.claim.approve' : 'workshop.estimate.final_approve') as 'warranty.claim.approve' | 'workshop.estimate.final_approve';

/** Warranties that can cover work on this Job Card's vehicle right now:
 * active and still covering (by date and odometer). */
async function eligibleWarranties(vehicleId: string, mileage: number | null) {
  const rows = await prisma.warranty.findMany({
    where: { vehicleId, status: 'ACTIVE' },
    orderBy: { issuedAt: 'desc' },
    select: { id: true, warrantyNumber: true, kind: true, status: true, subjectDescription: true, startsAt: true, endsAt: true, startReading: true, distanceLimit: true, statusReason: true, provider: { select: { name: true } } },
  });
  return rows.filter((w: (typeof rows)[number]) => {
    const cov = warrantyCoverage(w, mileage);
    return cov.state === 'COVERED' || cov.state === 'EXPIRING_SOON';
  });
}

/** Everything the Job Card's "Who pays" panel needs. */
export async function getJobCardBilling(jobCardId: string) {
  await requireUser();
  await seeJobCard(jobCardId, 'getJobCardBilling');
  if (!(await allows('workshop.job_card.money'))) return null;
  const jc = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      id: true, status: true, vehicleId: true, mileageAtCheckIn: true, branchId: true,
      payments: { select: { amount: true } },
      refunds: { select: { amount: true } },
      estimate: {
        select: {
          discountAmount: true,
          vatRate: true,
          lineItems: {
            orderBy: { createdAt: 'asc' },
            select: { id: true, type: true, description: true, amount: true, discountAmount: true, billTo: true, billToNote: true, coveringWarranty: { select: { id: true, warrantyNumber: true } } },
          },
        },
      },
      ...JOB_CARD_BILLING_SELECT,
    },
  });
  if (!jc) return null;
  // With Warranty switched off no warranty is offered to cover a line.
  const warrantyOn = moduleIsOn('warranty');
  const [warranties, canDecide, openRevision] = await Promise.all([
    warrantyOn ? eligibleWarranties(jc.vehicleId, jc.mileageAtCheckIn) : Promise.resolve([]),
    warrantyOn ? getWarrantyRoles().then((r) => r.canApprove) : allows(WHO_PAYS_KEY(), { branchId: jc.branchId }),
    // Stage 5: while extra work found is open, who pays is frozen (the server refuses it): the controls say so.
    prisma.estimateRevision.findFirst({ where: { estimate: { jobCardId }, status: { in: [...OPEN_REVISION_STATUSES] } }, orderBy: { number: 'desc' }, select: { number: true } }),
  ]);
  const lines = jc.estimate?.lineItems ?? [];
  const split = billingSplit(lines);
  // What the customer owes after discounts and VAT: the one shared calculation.
  const settings = billingOf(jc);
  const totals = jobCardTotals(jc.estimate, settings);
  const paid = jc.payments.reduce((s: number, p: { amount: unknown }) => s + Number(p.amount), 0) - jc.refunds.reduce((s: number, r: { amount: unknown }) => s + Number(r.amount), 0);
  return {
    lines: lines.map((l: (typeof lines)[number]) => ({ ...l, amount: l.amount === null ? null : Number(l.amount), discountAmount: l.discountAmount === null ? null : Number(l.discountAmount) })),
    split,
    totals,
    settings: { vatEnabled: settings.vatEnabled, vatRate: Number(settings.vatRate), vatNumber: settings.vatNumber ?? null, discountApprovalPercent: settings.discountApprovalPercent ?? null, estimateNeedsMdApproval: Boolean(settings.estimateNeedsMdApproval) },
    netPaid: Math.round(paid * 100) / 100,
    // Approved credit notes lower what is owed, so they can leave an overpayment too.
    overpaid: Math.max(0, Math.round((paid - Math.max(0, totals.total - (await creditedOnJobCard(jobCardId)))) * 100) / 100),
    warranties: warranties.map((w: (typeof warranties)[number]) => ({ id: w.id, warrantyNumber: w.warrantyNumber, kind: w.kind, subject: w.subjectDescription, provider: w.provider.name })),
    canEdit: canDecide && !CLOSED.includes(jc.status),
    isClosed: CLOSED.includes(jc.status),
    /** Why who pays cannot change now (an open revision); null when it can. */
    frozen: openRevision ? revisionFreezesWhoPays(openRevision.number) : null,
  };
}

/**
 * Decide who pays for one estimate line. WARRANTY needs an active warranty
 * that covers THIS vehicle right now; GOODWILL / INTERNAL need a reason.
 * Warranty HOD / Branch Manager only; not once the Job Card is checked out
 * or cancelled. Audited on the Job Card (and the warranty).
 */
export async function setEstimateLineBillTo(lineId: string, billTo: BillTo, warrantyId: string | null, note: string): Promise<void> {
  const user = await requireUser();
  if (moduleIsOn('warranty') && !(await getWarrantyRoles()).canApprove) throw new BillingError('Only the Warranty HOD or a Branch Manager can decide who pays for a line.');
  if (!BILL_TOS.includes(billTo)) throw new BillingError('Choose who pays for this line.');
  // Warranty switched off: Customer, Goodwill or Internal only.
  if (billTo === 'WARRANTY' && !moduleIsOn('warranty')) throw new BillingError('Warranty is not used here. Choose Customer, Goodwill or Internal.');
  const why = note.trim();
  const line = await prisma.estimateLineItem.findUnique({
    where: { id: lineId },
    select: { id: true, description: true, amount: true, billTo: true, coveringWarrantyId: true, estimate: { select: { jobCard: { select: { id: true, jobNumber: true, status: true, vehicleId: true, mileageAtCheckIn: true } } } } },
  });
  if (!line) throw new BillingError('Estimate line not found.');
  const jc = line.estimate.jobCard;
  if (CLOSED.includes(jc.status)) throw new BillingError('This Job Card is closed — who pays can no longer change.');
  // The Job Card must also be within this person's reach (its branch).
  await authorizeOnJobCard(WHO_PAYS_KEY(), jc.id, 'setEstimateLineBillTo');
  let coveringWarrantyId: string | null = null;
  let warrantyNumber: string | null = null;
  if (billTo === 'WARRANTY') {
    if (!warrantyId) throw new BillingError('Choose the warranty that covers this line.');
    const eligible = await eligibleWarranties(jc.vehicleId, jc.mileageAtCheckIn);
    const w = eligible.find((x: { id: string }) => x.id === warrantyId);
    if (!w) throw new BillingError('That warranty does not cover this vehicle right now (it must be active and within its dates and km).');
    coveringWarrantyId = w.id;
    warrantyNumber = w.warrantyNumber;
  } else if ((billTo === 'GOODWILL' || billTo === 'INTERNAL') && !why) {
    throw new BillingError(`Give the reason this line is ${billTo === 'GOODWILL' ? 'goodwill' : 'an internal cost'}.`);
  }
  if (line.billTo === billTo && (line.coveringWarrantyId ?? null) === coveringWarrantyId) throw new BillingError('That is already who pays for this line.');
  // Read before saving, so the audit's "from" is the prior value.
  const previous = BILL_TO_LABEL[(line.billTo ?? 'CUSTOMER') as BillTo];
  // Who pays changes what the customer owes, so it takes the same Job Card
  // lock as recording a payment: the two are decided one after the other.
  let originalKept = false;
  const { setAside } = await prisma.$transaction(async (tx) => {
    await lockExisting(tx, 'jobCard', [jc.id]);
    // Stage 5: while extra work found (a revision) is open, from its draft until the customer answers it or it is
    // withdrawn, who pays for every line stays as it is: what the customer is shown (the change and the new total)
    // is worked out from these lines, and an approval counts only for what they were shown.
    const open = await tx.estimateRevision.findFirst({ where: { estimate: { jobCardId: jc.id }, status: { in: [...OPEN_REVISION_STATUSES] } }, orderBy: { number: 'desc' }, select: { number: true } });
    if (open) throw new BillingError(revisionFreezesWhoPays(open.number));
    // Stage 5: never above what the customer agreed to (lib/approved-price-core), on any job: a rework, or an ordinary job once approved.
    // Stage 5: on a job whose invoice is prepared, the estimate the customer was sent is kept first ("Original estimate").
    originalKept = await keepOriginalIfPreparing(tx, jc.id, user.id);
    return withinApprovedPrice(tx, jc.id, 'line', async () => {
      claimed(await tx.estimateLineItem.updateMany({ where: { id: lineId, billTo: line.billTo, coveringWarrantyId: line.coveringWarrantyId }, data: { billTo, coveringWarrantyId, billToNote: why || null } }), 'Who pays for this line was just changed by someone else — refresh the page.');
    });
  }).catch((err: unknown) => { throw err instanceof PriceAboveApproved ? new BillingError(err.message) : err; });
  const metadata = {
    line: line.description,
    amount: line.amount === null ? null : Number(line.amount),
    from: previous,
    to: `${BILL_TO_LABEL[billTo]}${warrantyNumber ? ` (${warrantyNumber})` : ''}`,
    note: why || undefined,
  };
  if (originalKept) await writeAuditLog({ userId: user.id, action: 'estimate.original_kept', entityType: 'JobCard', entityId: jc.id, metadata: { reason: 'Who pays changed' } });
  await writeAuditLog({ userId: user.id, action: 'job_card.line_bill_to_set', entityType: 'JobCard', entityId: jc.id, metadata: { jobNumber: jc.jobNumber, ...metadata } });
  if (setAside) await writeAuditLog({ userId: user.id, action: 'estimate.customer_approval_set_aside', entityType: 'JobCard', entityId: jc.id, metadata: { jobNumber: jc.jobNumber, reason: APPROVAL_SET_ASIDE } });
  if (coveringWarrantyId) {
    await writeAuditLog({ userId: user.id, action: 'warranty.covers_job_card_line', entityType: 'Warranty', entityId: coveringWarrantyId, metadata: { jobNumber: jc.jobNumber, ...metadata } });
  }
}

/** For "Start a claim" from a Job Card: the lines billed to one warranty,
 * split into parts / labour / other for the claim form. */
export async function getCoveredAmountsForClaim(jobCardId: string, warrantyId: string): Promise<{ parts: number; labour: number; other: number; lines: string[] } | null> {
  await requireUser();
  if (!moduleIsOn('warranty')) return null;
  await authorizeOnJobCard('warranty.manage', jobCardId, 'getCoveredAmountsForClaim');
  const lines = await prisma.estimateLineItem.findMany({
    where: { estimate: { jobCardId }, billTo: 'WARRANTY', coveringWarrantyId: warrantyId },
    select: { type: true, description: true, amount: true },
  });
  if (lines.length === 0) return null;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const sumOf = (types: string[]) => r2(lines.filter((l: { type: string }) => types.includes(l.type)).reduce((s: number, l: { amount: unknown }) => s + Number(l.amount ?? 0), 0));
  return {
    parts: sumOf(['STORE_PART', 'EXTERNAL_PART']),
    labour: sumOf(['LABOUR']),
    other: sumOf(['EXTERNAL_JOB', 'INTERNAL_JOB', 'SUNDRY']),
    lines: lines.map((l: { description: string }) => l.description),
  };
}
