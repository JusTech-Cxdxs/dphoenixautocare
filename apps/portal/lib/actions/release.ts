'use server';

import { DIRECT_NO_STEPS } from '@/lib/direct-invoice-core';
import { privateContactRefusal, type ContactRefused } from '@/lib/private-customers';
import { addressee } from '@/lib/addressee';
import { randomBytes } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import type { CustomerNameFields } from '@ejo/utils/customer-name';
import { customerNameForStaffText, typedText } from '@ejo/utils/customer-name';
import { prisma, JobCardStatus } from '@ejo/database';
import { allows, refuse, refuseDuringAssist, seeJobCard, NOT_AVAILABLE } from '@/lib/authz/server';
import { workshopContactFor, writeAuditLog } from '@/lib/workshop-core';
import { closeJobAlone, requireUser, updateJobCardStatus } from './workshop';
import { creditStanding } from '@/lib/credit';
import { withJobCreditLock } from '@/lib/credit-lock';
import { creditedOnJobCard, gateJobOf, invoiceBeforeLeaving } from '@/lib/invoices';
import { INVOICE_FIRST, invoiceIssuesItself, invoiceMissing } from '@/lib/invoice-gate-core';
import { releasePayment, releasePaymentText, type ReleasePaymentKind } from '@/lib/money-rules';
import { BILLING_SETTINGS_SELECT, ESTIMATE_TOTALS_SELECT, billingOf, jobCardTotals } from '@/lib/estimate-billing';
import { computeServiceCycle } from '@/lib/vehicle-service-cycle';
import { qcStanding, readQcAnswers, readQcFinal, releaseBlockers } from '@/lib/workshop/qc-checklist';
import { holdsReleaseRight } from '@/lib/release-delegation';
import { asTheRelease } from '@/lib/release-context';
import { recordSkip } from '@/lib/skips';
import { organisationOfBranchId } from '@/lib/branch-org';
import { dispositionLabel, feedbackDueAt, inventoryDifferences } from '@/lib/workshop/examination';
import { inventoryItem } from '@/lib/check-in/job-order';
import { websiteBaseUrl } from '@/lib/portal-url';
import { feedbackUrl } from '@/lib/workshop/feedback-link';
import { customerWhatsAppUrl, feedbackRequestMessage } from '@/lib/whatsapp-messages';
import { paidNet } from '@ejo/utils/billing';

/**
 * Releasing the vehicle (Stage 3): the MD's alone (Front Desk never sees
 * it). Blocked until QC has passed, every Not OK is rechecked OK, the
 * vehicle is ready for collection and the payment rule is met. It records
 * who released it and when, the next-service reminder, the customer's
 * on-screen signature on the Authority to Release (optional), and sets up
 * the feedback request a day later.
 */

class ReleaseError extends Error {}

/** The job, for the MD. */
async function releasing(jobCardId: string, where: string) {
  await refuseDuringAssist(where);
  const user = await requireUser();
  const j = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { id: true, jobNumber: true, status: true, branchId: true, supervisorId: true, assignedTechnicianId: true, createdById: true, directInvoice: true } });
  if (!j) throw new ReleaseError(NOT_AVAILABLE);
  // Phase 5: a direct invoice has no vehicle in the workshop, so nothing to release.
  if (j.directInvoice) throw new ReleaseError(DIRECT_NO_STEPS);
  const rec = { branchId: j.branchId, assigneeIds: [j.supervisorId, j.assignedTechnicianId], ownerIds: [j.createdById] };
  // Row 27: the MD, or the staff member the MD gave the right to (read now, so taking it back works at once).
  const md = await allows('workshop.vehicle.release', rec);
  if (!md) {
    if (!(await holdsReleaseRight(user.id, j.branchId))) await refuse('workshop.vehicle.release', where, 'Releasing the vehicle is the MD’s.');
    await seeJobCard(jobCardId, where);
  }
  return { job: j, user, md };
}

const naira = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export type ReleaseView = {
  jobCardId: string; jobNumber: string; status: string;
  customer: CustomerNameFields & { phone: string | null };
  vehicle: { description: string; plateNumber: string | null; workshopNumber: string | null; isPrivate: boolean; chassisNumber: string | null };
  technician: string | null; examinedBy: string | null;
  mileageIn: number | null; mileageOut: number | null; roadTestKm: number | null; roadTestPerformed: boolean | null; roadTestNotPerformedReason: string | null;
  complaints: string[];
  work: { description: string; oldPart: string | null; disposition: string }[];
  /** Row 16: exactly what was not checked and what is Not OK (empty when it passed). Never "passed" unless it did. */
  qc: { passed: boolean; by: string | null; at: Date | null; notOk: number; rechecks: number; final: Record<string, string>; notChecked: string[]; notOkItems: string[] };
  /** Row 27: the MD (true) or the staff member given the right to release (false). */
  md: boolean;
  /** Row 16: the check is not passed and only that (and the payment rule) stands in the way: the MD releases with a reason. */
  mayOverrideQc: boolean;
  /** Row 27: "Owner collected": the customer as the collector, as staff text shows them. */
  ownerName: string;
  inventory: { checked: boolean; differences: string[] };
  newDamage: { found: boolean | null; note: string | null };
  money: { total: number; credited: number; paid: number; balance: number; onCredit: boolean; withinLimit: boolean; companyName: string | null; ruleMet: boolean; text: string; kind: ReleasePaymentKind; percentPaid: number; minPercent: number; needed: number };
  /** Only the payment rule stands in the way: the MD may release anyway, with a reason. */
  mayOverridePayment: boolean;
  blockers: string[];
  invoiceFirst: boolean;
  mayRelease: boolean;
  suggestedNextService: { date: Date | null; km: number | null };
  released: null | { by: string; at: Date; collectedByName: string; collectedByOwner: boolean; byDelegate: boolean; qcOverrideReason: string | null; qcExceptions: { notChecked: string[]; notOk: string[] } | null; paymentRule: string | null; paidAtRelease: number | null; owedAtRelease: number | null; overrideReason: string | null; customerSignature: string | null; customerSignedName: string | null; customerSignedAt: Date | null; nextServiceDate: Date | null; nextServiceKm: number | null; feedbackRating: number | null; feedbackComment: string | null };
};

const pngUrl = (b: Uint8Array | null | undefined): string | null => (b && b.length ? `data:image/png;base64,${Buffer.from(b).toString('base64')}` : null);

/** Everything the release page and the Authority to Release printout show. Anyone who may open the Job Card reads it; only the MD releases. */
export async function getReleaseView(jobCardId: string): Promise<ReleaseView | null> {
  const me = await requireUser();
  await seeJobCard(jobCardId, 'getReleaseView');
  const j = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      id: true, jobNumber: true, status: true, branchId: true, supervisorId: true, assignedTechnicianId: true, createdById: true, mileageAtCheckIn: true, complaint: true,
      inspectedByName: true, technicianName: true,
      assignedTechnician: { select: { fullName: true } },
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, phone: true } },
      vehicle: { select: { workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true, chassisNumber: true, serviceIntervalKm: true, serviceIntervalDays: true } },
      complaints: { select: { description: true } },
      repairs: { orderBy: { createdAt: 'asc' }, select: { description: true, oldPart: true, oldPartDisposition: true } },
      qualityCheck: true,
      inventoryItems: { select: { phase: true, code: true, state: true } },
      release: true,
      payments: { select: { amount: true } },
      refunds: { select: { amount: true } },
      estimate: { select: ESTIMATE_TOTALS_SELECT },
      // The billing settings and the service interval, both from the organisation.
      branch: { select: { businessUnit: { select: { organisation: { select: { ...BILLING_SETTINGS_SELECT, releaseMinPaidPercent: true, primaryServiceIntervalKm: true, primaryServiceIntervalDays: true } } } } } },
    },
  });
  if (!j) return null;
  const rec = { branchId: j.branchId, assigneeIds: [j.supervisorId, j.assignedTechnicianId], ownerIds: [j.createdById] };
  // The release and its record (how it was paid, the MD's override and its reason) are the MD's alone: the pages that
  // show it check the same right, and a replayed call by anyone else is given nothing.
  const md = await allows('workshop.vehicle.release', rec);
  if (!md && !(await holdsReleaseRight(me.id, j.branchId))) return null;
  const q = j.qualityCheck;
  const standing = qcStanding(q);
  const answers = readQcAnswers(q?.answers);
  const notOk = Object.values(answers).filter((a) => a.answer === 'NOT_OK').length;
  const qcPassed = Boolean(q?.passedAt) && notOk === 0;
  const checkIn = j.inventoryItems.filter((i) => i.phase === 'CHECK_IN');
  const back = j.inventoryItems.filter((i) => i.phase === 'RETURN');
  // Stage 4: approved credit notes lower what is owed (releasePayment takes them off).
  const total = jobCardTotals(j.estimate, billingOf(j)).total;
  const credited = await creditedOnJobCard(j.id);
  const paid = paidNet(j.payments, j.refunds);
  const owedNow = Math.max(0, Math.round((total - credited - paid) * 100) / 100);
  const credit = owedNow > 0 ? await creditStanding(j.id, owedNow) : null;
  // Stage 5: in full; an organisation on credit within its limit; an individual with at least the set share paid. Over the
  // limit is the MD's own tick at release, even when a Manager approved the close.
  const rule = releasePayment({
    customerType: String(j.customer.customerType), total, credited, paid,
    minPaidPercent: j.branch.businessUnit.organisation.releaseMinPaidPercent,
    onCredit: Boolean(credit?.onCredit), withinLimit: credit?.withinLimit ?? true,
  });
  const ruleMet = rule.met;
  // Over the limit, the page says by how much and what is counted: every unpaid invoice of the company (another of its
  // vehicles released a moment ago included) with this job's balance once, against the limit.
  const overLimit = rule.kind === 'BLOCKED' && Boolean(credit?.onCredit) && !credit!.withinLimit;
  const moneyText = overLimit
    ? `${naira(rule.balance)} still to pay: with it, ${credit!.companyName ?? 'the company'} would owe ${naira(credit!.owedIncludingThis)} on its unpaid invoices, over its credit limit of ${naira(credit!.limit ?? 0)}`
    : releasePaymentText(rule, naira, credit?.companyName);
  // Stage 5: never out without its invoice. One that issues itself is issued at the release; a job that went ahead
  // without the customer's approval waits for "Prepare the invoice" (lib/invoice-gate-core).
  const gate = await gateJobOf(j.id);
  const invoiceFirst = gate && !invoiceIssuesItself(gate) ? invoiceMissing(gate) : null;
  const blockers = (invoiceFirst ? [invoiceFirst] : []).concat(releaseBlockers({ status: j.status, qcPassed, qcNotOk: notOk, paymentRuleMet: ruleMet, paymentDetail: ruleMet ? null : `Payment: ${moneyText.replace(/\.+$/, '')}. ${overLimit ? 'Record a payment first, or tick “Let it go over the credit limit”.' : 'Record the payment first.'}`, alreadyReleased: Boolean(j.release) }));
  const mileageOut = q?.mileageOut ?? null;
  const cycle = computeServiceCycle(mileageOut ?? j.mileageAtCheckIn, new Date(), j);
  const rel = j.release;
  return {
    jobCardId: j.id, jobNumber: j.jobNumber, status: j.status,
    customer: { fullName: j.customer.fullName, title: j.customer.title, isPrivate: j.customer.isPrivate, privateNumber: j.customer.privateNumber, phone: j.customer.phone },
    vehicle: { description: [j.vehicle.make, j.vehicle.model].filter(Boolean).join(' ') || 'Vehicle', plateNumber: j.vehicle.plateNumber, workshopNumber: j.vehicle.workshopNumber, isPrivate: j.vehicle.isPrivate, chassisNumber: j.vehicle.chassisNumber },
    technician: j.assignedTechnician?.fullName ?? j.technicianName ?? null, examinedBy: j.inspectedByName,
    mileageIn: j.mileageAtCheckIn, mileageOut, roadTestKm: q?.roadTestKm ?? null,
    roadTestPerformed: typeof (q?.finalAnswers as Record<string, unknown> | null)?.roadTestPerformed === 'boolean' ? Boolean((q?.finalAnswers as Record<string, unknown>).roadTestPerformed) : q?.roadTestKm != null ? true : null,
    roadTestNotPerformedReason: typeof (q?.finalAnswers as Record<string, unknown> | null)?.roadTestNotPerformedReason === 'string' ? String((q?.finalAnswers as Record<string, unknown>).roadTestNotPerformedReason) : null,
    complaints: j.complaints.length ? j.complaints.map((c) => c.description) : j.complaint ? [j.complaint] : [],
    work: j.repairs.map((r) => ({ description: r.description, oldPart: r.oldPart, disposition: r.oldPart ? dispositionLabel(r.oldPartDisposition) : '' })),
    qc: { passed: qcPassed, by: q?.checkedByName ?? null, at: q?.passedAt ?? q?.submittedAt ?? null, notOk, rechecks: q?.rechecks ?? 0, final: readQcFinal(q?.finalAnswers), notChecked: qcPassed ? [] : standing.notChecked, notOkItems: qcPassed ? [] : standing.notOk },
    md,
    mayOverrideQc: md && !qcPassed && !j.release && blockers.every((b) => b.startsWith('QC') || b.startsWith('Payment')),
    ownerName: customerNameForStaffText(j.customer),
    inventory: {
      checked: checkIn.length > 0 && back.length >= checkIn.length,
      differences: inventoryDifferences(Object.fromEntries(checkIn.map((i) => [i.code, i.state])), Object.fromEntries(back.map((i) => [i.code, i.state]))).map((c) => inventoryItem(c)?.label ?? c),
    },
    newDamage: { found: q?.newDamage ?? null, note: q?.newDamageNote ?? null },
    money: { total, credited, paid, balance: rule.balance, onCredit: Boolean(credit?.onCredit), withinLimit: credit?.withinLimit ?? true, companyName: credit?.companyName ?? null, ruleMet, text: moneyText, kind: rule.kind, percentPaid: rule.percentPaid, minPercent: rule.minPercent, needed: rule.needed },
    blockers,
    /** "Prepare the invoice" is what stands between this vehicle and its release. */
    invoiceFirst: invoiceFirst === INVOICE_FIRST,
    mayRelease: blockers.length === 0,
    // The MD alone, and with the check not passed both reasons may be needed at once.
    mayOverridePayment: md && !ruleMet && blockers.some((b) => b.startsWith('Payment')) && blockers.every((b) => b.startsWith('Payment') || b.startsWith('QC')),
    suggestedNextService: { date: cycle.nextServiceDueDate ?? null, km: cycle.nextServiceDueOdometer ?? null },
    released: rel ? {
      by: rel.releasedByName, at: rel.releasedAt, collectedByName: rel.collectedByName, collectedByOwner: rel.collectedByOwner, byDelegate: rel.byDelegate,
      qcOverrideReason: rel.qcOverrideReason, qcExceptions: readExceptions(rel.qcExceptions),
      paymentRule: rel.paymentRule, paidAtRelease: rel.paidAtRelease == null ? null : Number(rel.paidAtRelease), owedAtRelease: rel.owedAtRelease == null ? null : Number(rel.owedAtRelease), overrideReason: rel.overrideReason, customerSignature: pngUrl(rel.customerSignature), customerSignedName: rel.customerSignedName,
      customerSignedAt: rel.customerSignedAt, nextServiceDate: rel.nextServiceDate, nextServiceKm: rel.nextServiceKm, feedbackRating: rel.feedbackRating, feedbackComment: rel.feedbackComment,
    } : null,
  };
}

function readExceptions(raw: unknown): { notChecked: string[]; notOk: string[] } | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 60) : []);
  return { notChecked: list(r.notChecked), notOk: list(r.notOk) };
}

/** A drawn signature (data:image/png;base64,…), checked to be a small real PNG. */
function signatureBytes(dataUrl: string | null | undefined): Uint8Array | null {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec((dataUrl ?? '').trim());
  if (!m) return null;
  const bytes = new Uint8Array(Buffer.from(m[1]!, 'base64'));
  if (bytes.length < 100 || bytes.length > 300_000) return null;
  if (!(bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)) return null;
  return bytes;
}

export type ReleaseInput = {
  collectedByName: string;
  customerSignature?: string | null;
  customerSignedName?: string | null;
  nextServiceDate?: string | null;
  nextServiceKm?: number | null;
  overCreditLimit?: boolean;
  /** The MD releases with less paid than the rule asks: why (kept in the history). */
  paymentOverrideReason?: string | null;
  /** Row 16: the MD releases with the quality check not passed: why (kept on the release and the papers). */
  qcOverrideReason?: string | null;
  /** Row 27: "Owner collected": the customer collects the car himself; no name to type. */
  ownerCollected?: boolean;
};

/**
 * Release the vehicle (the MD): the gate is checked again here, the job is
 * closed (the money rules) and checked out to the person collecting it. The
 * release keeps who and when, the next-service reminder, the customer's
 * signature, and the feedback request due a day later.
 */
export async function releaseVehicle(jobCardId: string, input: ReleaseInput): Promise<void> {
  await refuseDuringAssist('release.releaseVehicle');
  const { job, user, md } = await releasing(jobCardId, 'release.releaseVehicle');
  // Stage 5: what the company owes is read, the invoice issued and the release saved under one hold of the
  // company's credit lock (lib/credit-lock: the company first, then the Job Card), so two vehicles of one company
  // released at the same moment are decided one after the other and the second reads the first one's invoice.
  await withJobCreditLock(job.id, () => releaseVehicleNow(job, user, md, input));
}

async function releaseVehicleNow(job: Awaited<ReturnType<typeof releasing>>['job'], user: Awaited<ReturnType<typeof releasing>>['user'], md: boolean, input: ReleaseInput): Promise<void> {
  const ownerCollected = Boolean(input.ownerCollected);
  const typed = (input.collectedByName ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
  if (!ownerCollected && typed.length < 2) throw new ReleaseError('Write the name of the person collecting the vehicle, or tap “Owner collected”.');
  // Stage 5: the invoice first (issued now where it issues itself), so a charged job never leaves without one.
  const noInvoice = await invoiceBeforeLeaving(job.id, user.id);
  if (noInvoice) throw new ReleaseError(noInvoice);
  const view = await getReleaseView(job.id);
  if (!view) throw new ReleaseError(NOT_AVAILABLE);
  const who = ownerCollected ? view.ownerName.slice(0, 120) : typed;
  // Row 16: with the check not finished or an item Not OK, only the MD releases, with a short reason. The right the MD
  // gives (row 27) covers an ordinary release only.
  const qcOverride = !view.qc.passed;
  const qcReason = typedText(input.qcOverrideReason, 300);
  if (qcOverride && !md) throw new ReleaseError('Only the MD can release a car with the quality check not passed.');
  if (qcOverride && qcReason.length < 5) throw new ReleaseError('Say why the car is released with the quality check not passed (a few words).');
  // The payment rule: "over the credit limit" is the MD's tick for an organisation on credit; anything
  // else short of the rule needs the MD's reason. The close and the checkout check the money again.
  // A reason that only looks written (zero-width, filler or blank-pattern characters) is no reason: at least one letter or digit.
  const overrideReason = typedText(input.paymentOverrideReason, 300);
  // Over the credit limit: only for an organisation on credit that is over it, and only the MD's own decision.
  const overLimitTick = Boolean(input.overCreditLimit && view.money.onCredit && !view.money.withinLimit && !view.money.ruleMet);
  if (overLimitTick && !(await allows('finance.credit_terms.set'))) throw new ReleaseError('Only the MD can let a release go over the credit limit.');
  const overriding = !view.money.ruleMet && !overLimitTick && overrideReason.length > 0;
  if (overriding && overrideReason.length < 5) throw new ReleaseError('Say why the vehicle is released with less paid (a few words).');
  if ((overriding || overLimitTick) && !md) throw new ReleaseError('Only the MD can release a car with less paid than the rule asks.');
  const blockers = view.blockers.filter((b) => !((overLimitTick || overriding) && b.startsWith('Payment')) && !(qcOverride && b.startsWith('QC')));
  if (blockers.length) throw new ReleaseError(blockers.join(' '));
  const paymentRule: string = view.money.ruleMet ? view.money.kind : overLimitTick ? 'CREDIT_OVER_LIMIT' : 'MD_OVERRIDE';
  const signature = input.customerSignature ? signatureBytes(input.customerSignature) : null;
  if (input.customerSignature && !signature) throw new ReleaseError('The signature could not be read. Clear it and sign again.');
  const date = input.nextServiceDate ? new Date(`${input.nextServiceDate}T09:00:00+01:00`) : null;
  if (date && (Number.isNaN(date.getTime()) || date.getTime() < Date.now() - 86400_000)) throw new ReleaseError('The next service date must be a date from today on.');
  const km = input.nextServiceKm == null || Number.isNaN(Number(input.nextServiceKm)) ? null : Math.round(Number(input.nextServiceKm));
  if (km != null && (km <= 0 || (view.mileageOut != null && km <= view.mileageOut))) throw new ReleaseError(`The next service mileage must be more than the mileage out${view.mileageOut != null ? ` (${view.mileageOut.toLocaleString('en-NG')} km)` : ''}.`);
  const me = await prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true } });
  const now = new Date();
  const exceptions = qcOverride ? { notChecked: view.qc.notChecked, notOk: view.qc.notOkItems } : null;
  const organisationId = await organisationOfBranchId(job.branchId);
  const created = await prisma.$transaction(async (tx) => {
   const made = await tx.jobCardRelease.create({
    data: {
      jobCardId: job.id, releasedById: user.id, releasedByName: me?.fullName ?? 'The MD', releasedAt: now, collectedByName: who,
      collectedByOwner: ownerCollected, byDelegate: !md,
      qcOverrideReason: qcOverride ? qcReason : null, ...(exceptions ? { qcExceptions: exceptions } : {}),
      customerSignature: signature ? Buffer.from(signature) : null, customerSignedName: signature ? ((input.customerSignedName ?? '').trim().slice(0, 120) || who) : null, customerSignedAt: signature ? now : null,
      nextServiceDate: date, nextServiceKm: km,
      feedbackToken: randomBytes(24).toString('base64url'), feedbackDueAt: feedbackDueAt(now),
      paymentRule, paidAtRelease: view.money.paid, owedAtRelease: view.money.balance, overrideReason: paymentRule === 'MD_OVERRIDE' ? overrideReason : null,
    },
    select: { id: true },
   });
   // Row 16: the MD's page of everything gone past lists it, with exactly what was not checked or Not OK.
   if (exceptions) await recordSkip(tx, { kind: 'qc-release', userId: user.id, organisationId, jobCardId: job.id, reason: qcReason, detail: exceptions });
   return made;
  }).catch((err: { code?: string }) => {
    if (err?.code === 'P2002') throw new ReleaseError('This vehicle has already been released.');
    throw err;
  });
  try {
    // Row 27: the close and the check-out are the release's own (lib/release-context), whoever releases.
    await asTheRelease(job.id, async () => {
      if (view.status === 'READY_FOR_COLLECTION') await closeJobAlone(job.id, overLimitTick, { byRelease: true });
      await updateJobCardStatus(job.id, JobCardStatus.CHECKED_OUT, who, undefined, undefined, true);
    });
  } catch (err) {
    await prisma.jobCardRelease.delete({ where: { id: created.id } }).catch(() => undefined);
    throw err;
  }
  await writeAuditLog({ userId: user.id, action: 'job_card.released', entityType: 'JobCard', entityId: job.id, metadata: { collectedBy: who, ownerCollected, byDelegate: !md, qcOverride: qcOverride ? { reason: qcReason, ...exceptions } : null, signed: Boolean(signature), nextServiceDate: date?.toISOString().slice(0, 10) ?? null, nextServiceKm: km, paymentRule, paid: view.money.paid, owed: view.money.balance } });
  if (paymentRule === 'CREDIT_OVER_LIMIT') {
    const credit = await creditStanding(job.id, view.money.balance);
    await writeAuditLog({ userId: user.id, action: 'job_card.release_over_credit_limit', entityType: 'JobCard', entityId: job.id, metadata: { company: credit.companyName, owedIncludingThis: credit.owedIncludingThis, limit: credit.limit, owed: view.money.balance } });
  }
  if (paymentRule === 'MD_OVERRIDE') {
    await writeAuditLog({ userId: user.id, action: 'job_card.release_payment_override', entityType: 'JobCard', entityId: job.id, metadata: { reason: overrideReason, paid: view.money.paid, owed: view.money.balance, percentPaid: view.money.percentPaid, minPercent: view.money.minPercent } });
  }
  revalidatePath(`/workshop/job-cards/${job.id}`);
  revalidatePath(`/workshop/job-cards/${job.id}/release`);
}

/** Row 27: may the person signed in open this job's release page as the one given the right to release? */
export async function mayReleaseAsGiven(jobCardId: string): Promise<boolean> {
  const user = await requireUser();
  if (!(await seeJobCard(jobCardId, 'release.mayReleaseAsGiven').then(() => true, () => false))) return false;
  const j = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { branchId: true } });
  return Boolean(j) && (await holdsReleaseRight(user.id, j!.branchId));
}

/** The customer signs the Authority to Release on the screen after the release (e.g. the paper copy was signed first). */
export async function signRelease(jobCardId: string, input: { customerSignature: string; customerSignedName: string }): Promise<void> {
  const { job, user } = await releasing(jobCardId, 'release.signRelease');
  const signature = signatureBytes(input.customerSignature);
  if (!signature) throw new ReleaseError('Sign in the box first.');
  const name = (input.customerSignedName ?? '').trim().slice(0, 120);
  if (name.length < 2) throw new ReleaseError('Write the name of the person signing.');
  const r = await prisma.jobCardRelease.updateMany({ where: { jobCardId: job.id }, data: { customerSignature: Buffer.from(signature), customerSignedName: name, customerSignedAt: new Date() } });
  if (!r.count) throw new ReleaseError('Release the vehicle first.');
  await writeAuditLog({ userId: user.id, action: 'job_card.release_signed', entityType: 'JobCard', entityId: job.id, metadata: { name } });
  revalidatePath(`/workshop/job-cards/${job.id}/release`);
}

/**
 * The free one-tap WhatsApp for the feedback request: the MD (who released
 * the vehicle) sends it from their own phone. Only while no feedback is in;
 * the link (with its token) is built here for the release holder alone and
 * never put in the release view the print page reads.
 */
export async function feedbackWhatsApp(jobCardId: string): Promise<string | null | ContactRefused> {
  await requireUser();
  await seeJobCard(jobCardId, 'feedbackWhatsApp');
  const j = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: { jobNumber: true, branchId: true, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, fullName: true, phone: true, altPhone: true, customerType: true } }, vehicle: { select: { workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true } }, release: { select: { feedbackToken: true, feedbackAt: true } } },
  });
  if (!j?.release?.feedbackToken || j.release.feedbackAt) return null;
  if (!(await allows('workshop.vehicle.release', { branchId: j.branchId }))) return null;
  const refused = await privateContactRefusal(j.customer);
  if (refused) return refused;
  return customerWhatsAppUrl(j.customer, feedbackRequestMessage({
    ...(await addressee(j.customer)), organisation: j.customer.customerType === 'ORGANIZATION', vehicle: j.vehicle, jobNumber: j.jobNumber,
    feedbackUrl: feedbackUrl(websiteBaseUrl(), j.release.feedbackToken), workshop: await workshopContactFor(j.branchId),
  }));
}
