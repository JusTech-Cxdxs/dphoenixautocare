import 'server-only';
import { customerApproved, goAheadHow, wentAhead } from '@ejo/utils/go-ahead';
import { after } from 'next/server';
import { prisma, Prisma, keepApprovedPrice, partsStatusReason, settleJobPartsStatus, vehicleAsKnownBy } from '@ejo/database';
import { ESTIMATE_CHANGED, estimatePrice, shownToCustomer, shownKobo, shownMatches, shownTermsMatch, shownTermsVersion } from '@ejo/utils/billing';
import { billingTotals, depositFractionFor, depositOf, vatSettingFor, workMayStart } from '@ejo/utils';
import { hashApprovalToken, isApprovalToken } from '@ejo/utils/approval-link';
import { sendEmail, websiteBaseUrl } from '@/lib/email';
import { portalBaseUrl } from '@/lib/site-urls';
import { logCustomerError } from '@/lib/error-events';
import { renderEstimateAnswerStaffEmail } from '@/lib/email-templates/estimate-answer';
import { naira } from '@/lib/customer-portal/format';
import { whatsAppToStaff } from '@/lib/whatsapp';
import { tellCustomerWorkStarted } from '@/lib/work-started';
import type { EstimateAnswer, PayDetails, ShownNow } from '@/lib/estimate-answer-words';
import { estimateTerms } from './document-terms';
import type { DocumentTerms } from '@ejo/utils/document-terms';

/**
 * The customer's own answer to a Job Card estimate, from the customer
 * website: by the secure link in our email or WhatsApp message (no sign-in),
 * or signed in to the customer portal. Server only — the actions are in
 * lib/estimate-approval.ts.
 *
 *  - Only an estimate the Manager approved and the customer has been told
 *    about, on a Job Card still Awaiting Customer Approval, can be answered.
 *  - A link is used once: claimed with one atomic update (unused, not
 *    revoked, not expired) inside the same transaction as the answer.
 *  - The same answer twice (a double press, two presses at the same
 *    moment, a second tab) changes nothing and sends nothing again: under
 *    the Job Card's row lock the second one finds the answer already
 *    recorded and gets the same thanks (`repeat`). The lock is always taken
 *    before the link's row, as the staff portal does, so the two never wait
 *    on each other.
 *  - Approving starts the work when no deposit applies (or it is already
 *    paid): the same rule as the staff portal (@ejo/utils workMayStart),
 *    under the Job Card's row lock, compare-and-set from Awaiting Customer
 *    Approval. Declining leaves the Job Card waiting, with the note, for the
 *    front desk to follow up.
 *  - Staff hear at once: the audit entry feeds their notification bell, and
 *    the Job Card's opener and supervisor are emailed.
 */

export type { EstimateAnswer, PayDetails } from '@/lib/estimate-answer-words';
export type AnswerVia = 'LINK' | 'PORTAL';

export type AnswerOutcome =
  | { ok: true; answer: EstimateAnswer; workStarted: boolean; pay: PayDetails | null; /** The branch has bank details to pay into (else the customer is told to call). */ bankOnFile: boolean; /** The deposit still to pay before work starts (0 when none). */ depositDue: number; /** What is left to pay on the estimate (total less paid). */ amountLeft: number; /** The branch's phone (else the organisation's), for "call the branch"; null when none. */ branchPhone: string | null; /** The work went ahead without their approval (see answerThanks). */ alreadyUnderWay?: 'payment' | 'free'; /** The same answer was already recorded (a second press, or two at once): nothing was changed or sent again. */ repeat?: boolean }
  | { ok: false; reason: 'not-found' | 'used' | 'revoked' | 'expired' | 'not-waiting' | 'answered' | 'changed'; /** 'changed': the figures that apply now. */ now?: ShownNow };

/** Why a link cannot be used, in the customer's words. */
export const LINK_PROBLEM: Record<Exclude<AnswerOutcome, { ok: true }>['reason'], string> = {
  'not-found': 'We could not find this link. It may be incomplete — please use the button in our email, or call the branch.',
  used: 'This link has already been used to answer the estimate. If you want to change your answer, please call the branch.',
  revoked: 'This link no longer works because a newer one was sent to you. Please use the most recent email or message from us.',
  expired: 'This link has expired (links work for 7 days). Please call the branch and we will send you a new one.',
  'not-waiting': 'This estimate is no longer waiting for an answer. If you have questions about it, please call the branch.',
  answered: 'You have already approved this estimate. Thank you.',
  // Stage 5: the total or the Terms on the page are not the ones that apply now (or an old page carried none).
  changed: ESTIMATE_CHANGED,
};

const JOB_SELECT = {
  id: true, status: true, jobNumber: true, branchId: true, customerId: true, createdById: true, supervisorId: true, workStartedAt: true,
  customer: { select: { fullName: true, customerType: true } },
  vehicle: { select: { id: true, make: true, model: true, year: true, plateNumber: true, workshopNumber: true } },
  branch: { select: { name: true, hotlines: true, bankName: true, bankAccountName: true, bankAccountNumber: true, businessUnit: { select: { organisationId: true, organisation: { select: { name: true, hotlines: true, vatEnabled: true, vatRate: true, depositRequired: true, depositPercent: true } } } } } },
  payments: { select: { amount: true } },
  refunds: { select: { amount: true } },
  estimate: {
    select: {
      id: true, status: true, customerNotifiedAt: true, customerApprovedAt: true, customerApprovedVia: true, customerDeclinedAt: true, discountAmount: true, vatRate: true,
      // Only the lines the customer pays for; never internal types, costs or who entered them.
      // In the order shown on the estimate (lines saved before that existed: the order they were added), with their headings.
      lineItems: { where: { billTo: 'CUSTOMER' as const }, orderBy: [{ position: { sort: 'asc' as const, nulls: 'last' as const } }, { createdAt: 'asc' as const }], select: { id: true, description: true, quantity: true, exactQuantity: true, unitOfMeasure: true, amount: true, discountAmount: true, section: true } },
      // Stage 5: the estimate as the customer was sent it, kept when the invoice is being prepared (shown until it is issued).
      snapshots: { where: { kind: 'ORIGINAL' as const }, select: { kind: true, lines: true, discountAmount: true, vatRate: true } },
    },
  },
  invoice: { select: { id: true } },
} satisfies Prisma.JobCardSelect;
type JobRow = Prisma.JobCardGetPayload<{ select: typeof JOB_SELECT }>;

const sum = (rows: { amount: unknown }[]) => rows.reduce((s, r) => s + Number(r.amount ?? 0), 0);

/** The figures the customer sees (the one shared calculation) and the deposit that applies, if any. */
export function estimateFigures(jc: JobRow) {
  const org = jc.branch.businessUnit.organisation;
  // Stage 5: until the invoice is issued, what the customer was sent (never the half-prepared invoice).
  const shown = jc.estimate ? shownToCustomer(jc.estimate, { snapshots: jc.estimate.snapshots, invoiced: Boolean(jc.invoice), customerOnly: true }) : null;
  const lines = shown?.lineItems ?? [];
  const t = billingTotals({ lines, discountAmount: shown?.discountAmount, vat: vatSettingFor(shown, org) });
  const fraction = depositFractionFor(org, String(jc.customer.customerType));
  const deposit = depositOf(t.total, fraction);
  const paid = Math.max(0, Math.round((sum(jc.payments) - sum(jc.refunds)) * 100) / 100);
  return { totals: t, lines, deposit, depositPercent: Math.round(fraction * 100), depositDue: Math.max(0, Math.round((deposit - paid) * 100) / 100), paid };
}

/** Waiting for the customer: the Manager approved it, they were told, the Job Card waits on them. */
export function awaitingAnswer(jc: Pick<JobRow, 'status' | 'estimate'>): boolean {
  return String(jc.status) === 'AWAITING_CUSTOMER_APPROVAL' && jc.estimate?.status === 'MANAGER_APPROVED' && Boolean(jc.estimate.customerNotifiedAt);
}

export type LinkView =
  | { state: 'open' | 'answered'; organisationName: string; branchName: string; jobNumber: string; vehicle: string; plate: string | null; figures: ReturnType<typeof estimateFigures>; /** Fleet (company) customers approve without paying: no "Approve and pay". */ mayPay: boolean; /** Phase 3: the Terms the customer agrees to by approving. */ terms: DocumentTerms | null }
  | { state: Exclude<Exclude<AnswerOutcome, { ok: true }>['reason'], 'answered'>; answered?: { answer: 'approved' | 'declined'; at: Date } };

/**
 * A link that stopped working: "a newer one was sent to you" only when one was. Otherwise the estimate was answered
 * another way (the workshop recorded the customer's agreement, or the work went ahead on the MD's instruction): it is
 * no longer waiting for an answer.
 */
async function revokedWhy(db: Pick<Prisma.TransactionClient, 'estimateApprovalLink'>, l: { estimateId: string; createdAt: Date }): Promise<'revoked' | 'not-waiting'> {
  const newer = await db.estimateApprovalLink.count({ where: { estimateId: l.estimateId, createdAt: { gt: l.createdAt } } });
  return newer > 0 ? 'revoked' : 'not-waiting';
}

/**
 * What the link page shows (GET): reads only, never changes anything (so an
 * email scanner following the link answers nothing). Nothing about the
 * customer beyond this one estimate.
 */
export async function viewApprovalLink(token: string, now = new Date()): Promise<LinkView> {
  if (!isApprovalToken(token)) return { state: 'not-found' };
  const link = await prisma.estimateApprovalLink.findUnique({ where: { tokenHash: hashApprovalToken(token) }, select: { estimateId: true, createdAt: true, usedAt: true, revokedAt: true, expiresAt: true, estimate: { select: { jobCardId: true, customerApprovedAt: true, customerApprovedVia: true, customerDeclinedAt: true } } } });
  if (!link) return { state: 'not-found' };
  // A used link says what was answered, so the customer is never left wondering.
  if (link.usedAt) {
    const e = link.estimate;
    // Only the customer's own approval reads "You approved" (@ejo/utils/go-ahead); a payment or a free rework says nothing here.
    const answered = customerApproved(e) ? { answer: 'approved' as const, at: e.customerApprovedAt! } : e.customerDeclinedAt && !wentAhead(e) ? { answer: 'declined' as const, at: e.customerDeclinedAt } : undefined;
    return { state: 'used', answered };
  }
  if (link.revokedAt) return { state: await revokedWhy(prisma, link) };
  if (link.expiresAt.getTime() <= now.getTime()) return { state: 'expired' };
  const jc = await prisma.jobCard.findUnique({ where: { id: link.estimate.jobCardId }, select: JOB_SELECT });
  if (!jc || !awaitingAnswer(jc)) return { state: 'not-waiting' };
  // Extra A: a car the customer has since sold, as they knew it.
  jc.vehicle = await vehicleAsKnownBy(prisma, jc.customerId, jc.vehicle);
  return {
    state: wentAhead(jc.estimate) ? 'answered' : 'open',
    organisationName: jc.branch.businessUnit.organisation.name,
    branchName: jc.branch.name,
    jobNumber: jc.jobNumber,
    vehicle: [jc.vehicle.year, jc.vehicle.make, jc.vehicle.model].filter(Boolean).join(' ') || 'Your vehicle',
    plate: jc.vehicle.plateNumber ?? jc.vehicle.workshopNumber,
    figures: estimateFigures(jc),
    mayPay: mayPayFirst(jc),
    terms: jc.estimate ? await estimateTerms(jc.estimate.id) : null,
  };
}

/** Individual customers may approve and pay at once; fleet (company) customers approve only. */
export function mayPayFirst(jc: Pick<JobRow, 'customer'>): boolean {
  return String(jc.customer.customerType) !== 'ORGANIZATION';
}

/**
 * What to pay and where, after "Approve and pay": the deposit still due when
 * one applies, otherwise what is left on the estimate. Null when nothing is
 * owed or the branch has no bank account on file (the customer is then told
 * to ask the branch).
 */
export function payDetailsFor(jc: JobRow, f: ReturnType<typeof estimateFigures>): PayDetails | null {
  const left = Math.max(0, Math.round((f.totals.total - f.paid) * 100) / 100);
  const amount = f.depositDue > 0 ? f.depositDue : left;
  const b = jc.branch;
  if (amount <= 0 || !b.bankName || !b.bankAccountName || !b.bankAccountNumber) return null;
  return { amount, isDeposit: f.depositDue > 0, bankName: b.bankName, accountName: b.bankAccountName, accountNumber: b.bankAccountNumber, reference: [jc.jobNumber, jc.vehicle.plateNumber ?? jc.vehicle.workshopNumber].filter(Boolean).join(' ') };
}

/** How to pay when there is no account to pay into: what is left on the estimate, and the number to call. */
export function callDetailsFor(jc: Pick<JobRow, 'branch'>, f: ReturnType<typeof estimateFigures>): { amountLeft: number; branchPhone: string | null } {
  const phone = [...(jc.branch.hotlines ?? []), ...(jc.branch.businessUnit.organisation.hotlines ?? [])].map((h) => h.trim()).find(Boolean) ?? null;
  return { amountLeft: Math.max(0, Math.round((f.totals.total - f.paid) * 100) / 100), branchPhone: phone };
}

class Refused extends Error {
  constructor(readonly reason: Exclude<AnswerOutcome, { ok: true }>['reason'], readonly now?: ShownNow) { super(reason); }
}

/**
 * Records the customer's answer. By LINK: `token` (claimed once, atomically).
 * In the PORTAL: `jobCardId` of the signed-in customer's own Job Card
 * (`customerId` from the session, never from the browser).
 */
export async function recordEstimateAnswer(o: {
  via: AnswerVia; answer: EstimateAnswer; note: string | null; token?: string; jobCardId?: string; customerId?: string; ipAddress?: string | null;
  /** Approve only: what the page showed, as its form sent it (the total in whole kobo, and the Terms version or ''). */
  shown?: { totalKobo: unknown; termsVersion: unknown } | null;
}): Promise<AnswerOutcome> {
  const now = new Date();
  try {
    const done = await prisma.$transaction(async (tx) => {
      let jobCardId: string;
      let tokenHash: string | null = null;
      if (o.via === 'LINK') {
        if (!isApprovalToken(o.token)) throw new Refused('not-found');
        tokenHash = hashApprovalToken(o.token);
        const link = await tx.estimateApprovalLink.findUnique({ where: { tokenHash }, select: { estimate: { select: { jobCardId: true } } } });
        if (!link) throw new Refused('not-found');
        jobCardId = link.estimate.jobCardId;
      } else {
        if (!o.jobCardId || !o.customerId) throw new Refused('not-found');
        jobCardId = o.jobCardId;
      }
      // The Job Card's row lock, as the staff portal takes for a payment: the answer and any payment are decided one at a time.
      await tx.$queryRaw`SELECT "id" FROM "job_cards" WHERE "id" = ${jobCardId} FOR UPDATE`;
      const jc = await tx.jobCard.findUnique({ where: { id: jobCardId }, select: JOB_SELECT });
      // In the portal, only the signed-in customer's own Job Card; anything else reads as "not found".
      if (!jc || (o.via === 'PORTAL' && jc.customerId !== o.customerId)) throw new Refused('not-found');
      if (tokenHash) {
        // Single use: only an unused, unrevoked, unexpired link is claimed — one answer, ever.
        const claim = await tx.estimateApprovalLink.updateMany({ where: { tokenHash, usedAt: null, revokedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
        if (claim.count !== 1) {
          const l = await tx.estimateApprovalLink.findUnique({ where: { tokenHash }, select: { estimateId: true, createdAt: true, usedAt: true, revokedAt: true } });
          // The link was just used for this same answer (pressed twice, or two at once): the same thanks, nothing again.
          if (l && sameAnswer(jc, o.answer, Boolean(l.usedAt))) return { jc, workStarted: workUnderWay(jc), figures: estimateFigures(jc), repeat: true, firstStart: false };
          throw new Refused(!l ? 'not-found' : l.usedAt ? 'used' : l.revokedAt ? await revokedWhy(tx, l) : 'expired');
        }
      }
      // Already approved (a second press, two at once, or another tab): the same thanks, nothing recorded or sent again.
      if (o.answer === 'approve' && wentAhead(jc.estimate)) return { jc, workStarted: workUnderWay(jc), figures: estimateFigures(jc), repeat: true, firstStart: false };
      // A repeated decline in the client portal (a double press, or another tab) is recognised before the waiting-state guard: the first decline leaves the job awaiting follow-up, not an open answer.
      // By a link, a double press was already caught where the link is claimed; a FRESH link sent after a decline is a new decline (its note is kept, staff are told, the other links stop).
      if (o.via === 'PORTAL' && o.answer === 'decline' && jc.estimate?.customerDeclinedAt && sameAnswer(jc, o.answer, true)) return { jc, workStarted: false, figures: estimateFigures(jc), repeat: true, firstStart: false };
      if (!awaitingAnswer(jc)) throw new Refused('not-waiting');
      if (wentAhead(jc.estimate)) throw new Refused('answered');
      const estimateId = jc.estimate!.id;
      if (o.answer === 'approve') {
        // Phase 3: the approval notes the Terms version the customer agreed to (shown on the approval screen).
        const agreed = (await estimateTerms(estimateId, tx))?.version ?? null;
        // Stage 5: an approval counts only for what was on the customer's screen. The total and the Terms version the
        // page showed must be the ones that apply now, to the kobo; otherwise nothing is stored, the link is not used
        // up (the claim above is undone with everything else) and the page shows the new price.
        // The refusal carries the figures that apply now, so the customer's page shows them without waiting to be read again.
        const total = estimateFigures(jc).totals.total;
        if (!o.shown || !shownMatches(o.shown.totalKobo, total) || !shownTermsMatch(o.shown.termsVersion, agreed)) {
          throw new Refused('changed', { kind: 'estimate', total, fields: { totalKobo: shownKobo(total), termsVersion: shownTermsVersion(agreed) }, termsOnly: Boolean(o.shown) && shownMatches(o.shown!.totalKobo, total) });
        }
        const set = await tx.estimate.updateMany({
          where: { id: estimateId, status: 'MANAGER_APPROVED', customerApprovedAt: null },
          data: { customerApprovedAt: now, customerApprovedVia: o.via, customerApprovedByStaffId: null, customerApprovalNote: o.note, customerDeclinedAt: null, customerDeclineNote: null, customerApprovedTermsVersion: agreed },
        });
        if (set.count !== 1) throw new Refused('answered');
        // Stage 5: the price the customer agreed to (the figures they were shown, as the invoice reads them).
        // Exactly the total on the customer's screen (the invoice's own calculation must agree with the page's, to the kobo).
        const kept = await keepApprovedPrice(tx, estimateId, estimatePrice);
        if (!shownMatches(o.shown?.totalKobo, kept)) throw new Refused('changed');
      } else {
        await tx.estimate.updateMany({ where: { id: estimateId, customerApprovedAt: null }, data: { customerDeclinedAt: now, customerDeclineNote: o.note } });
      }
      // Answered: any other unused link stops working.
      await tx.estimateApprovalLink.updateMany({ where: { estimateId, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
      const f = estimateFigures(jc);
      let workStarted = false;
      if (o.answer === 'approve' && workMayStart({ approved: true, deposit: f.deposit, paid: Math.max(0, sum(jc.payments)) })) {
        const moved = await tx.jobCard.updateMany({ where: { id: jobCardId, status: 'AWAITING_CUSTOMER_APPROVAL' }, data: { status: 'IN_PROGRESS', workStartedAt: jc.workStartedAt ?? now } });
        workStarted = moved.count === 1;
      }
      // The first start of the work on this job (none recorded before, read under the lock): the customer hears once.
      const firstStart = workStarted && !jc.workStartedAt;
      // A part already being bought for this job (raised by the MD before this approval): the job waits for it,
      // the same rule the staff portal applies (@ejo/database settleJobPartsStatus).
      const parts = workStarted ? await settleJobPartsStatus(tx, jobCardId) : null;
      if (parts) {
        await tx.auditLog.create({
          data: {
            organisationId: jc.branch.businessUnit.organisationId, userId: null, action: 'job_card.status_updated', entityType: 'JobCard', entityId: jobCardId,
            metadata: { jobNumber: parts.jobNumber, from: parts.from, to: parts.to, automatic: true, reason: partsStatusReason(parts.to) },
          },
        });
      }
      // The business event (no note text, never the link): drives the staff portal's bell and the Job Card's history.
      await tx.auditLog.create({
        data: {
          organisationId: jc.branch.businessUnit.organisationId, userId: null,
          action: o.answer === 'approve' ? 'estimate.customer_approved' : 'estimate.customer_declined',
          entityType: 'JobCard', entityId: jobCardId,
          metadata: { actor: 'customer', via: o.via, workStarted, noted: Boolean(o.note) },
          ipAddress: o.ipAddress ?? null,
        },
      });
      // The move itself, in the Job Card's history, as when staff record the approval.
      if (workStarted) {
        await tx.auditLog.create({
          data: {
            organisationId: jc.branch.businessUnit.organisationId, userId: null,
            action: 'job_card.status_updated', entityType: 'JobCard', entityId: jobCardId,
            metadata: { from: 'AWAITING_CUSTOMER_APPROVAL', to: 'IN_PROGRESS', actor: 'customer', reason: o.via === 'LINK' ? 'The customer approved by the link' : 'The customer approved in the client portal' },
            ipAddress: o.ipAddress ?? null,
          },
        });
      }
      return { jc, workStarted, figures: f, repeat: false, firstStart };
    });
    // Staff hear once (never again for a repeat), and the customer gets
    // "work has started" once: only when this answer started it for the first time.
    if (!done.repeat) tellStaff(done.jc, o, done.workStarted, done.figures.depositDue);
    if (done.firstStart) {
      const id = done.jc.id;
      const send = () => tellCustomerWorkStarted(id).catch((err) => logCustomerError('estimate.answer.work_started', err));
      try { after(send); } catch { void send(); }
    }
    return { ok: true, answer: o.answer, workStarted: done.workStarted, pay: o.answer === 'approve' && mayPayFirst(done.jc) ? payDetailsFor(done.jc, done.figures) : null, bankOnFile: bankOnFile(done.jc), depositDue: done.figures.depositDue, ...callDetailsFor(done.jc, done.figures), ...(done.repeat ? { repeat: true, ...underWayWithoutApproval(done.jc, o.answer) } : {}) };
  } catch (err) {
    if (err instanceof Refused) return { ok: false, reason: err.reason, ...(err.now ? { now: err.now } : {}) };
    throw err;
  }
}

/** The branch has an account to pay into (else the customer is told to call the branch). */
export function bankOnFile(jc: Pick<JobRow, 'branch'>): boolean {
  const b = jc.branch;
  // The same test as the visit page's pay box (components/customer/PayHow bankUsable).
  return Boolean(b.bankName && b.bankAccountName && b.bankAccountNumber && /\d{6,}/.test(b.bankAccountNumber));
}

/**
 * What the customer's answer on record is, read only (for a form whose
 * answer did not come back in time: app/api/estimate-answer). By the link's
 * `token`, or the signed-in customer's own `jobCardId`. Null when the
 * estimate has no such answer, or the job is not theirs.
 */
export async function answerOnRecord(o: { answer: EstimateAnswer; token?: string; jobCardId?: string; customerId?: string }): Promise<Extract<AnswerOutcome, { ok: true }> | null> {
  let jobCardId = o.jobCardId ?? null;
  if (o.token) {
    if (!isApprovalToken(o.token)) return null;
    const link = await prisma.estimateApprovalLink.findUnique({ where: { tokenHash: hashApprovalToken(o.token) }, select: { estimate: { select: { jobCardId: true } } } });
    jobCardId = link?.estimate.jobCardId ?? null;
  }
  if (!jobCardId) return null;
  const jc = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: JOB_SELECT });
  if (!jc || (!o.token && jc.customerId !== o.customerId)) return null;
  if (!sameAnswer(jc, o.answer, true)) return null;
  const f = estimateFigures(jc);
  return { ok: true, answer: o.answer, workStarted: o.answer === 'approve' && workUnderWay(jc), pay: o.answer === 'approve' && mayPayFirst(jc) ? payDetailsFor(jc, f) : null, bankOnFile: bankOnFile(jc), depositDue: f.depositDue, ...callDetailsFor(jc, f), repeat: true, ...underWayWithoutApproval(jc, o.answer) };
}

/**
 * This answer is already the one on record: approved (whatever happened
 * since), or declined and not approved since. A decline counts as the same
 * only when `declineCounts` (the link that took it, or the portal, which no
 * longer offers Decline once given); a fresh link after a decline takes a
 * new one.
 */
export function sameAnswer(jc: Pick<JobRow, 'estimate'>, answer: EstimateAnswer, declineCounts: boolean): boolean {
  const e = jc.estimate;
  if (!e) return false;
  if (answer === 'approve') return wentAhead(e);
  return declineCounts && Boolean(e.customerDeclinedAt) && !wentAhead(e);
}

/** Approve pressed after the work went ahead without the customer's approval (a payment, a free rework): the thanks says so, never "approved". */
function underWayWithoutApproval(jc: Pick<JobRow, 'estimate'>, answer: EstimateAnswer): { alreadyUnderWay?: 'payment' | 'free' } {
  const how = goAheadHow(jc.estimate);
  return answer === 'approve' && (how === 'payment' || how === 'free') ? { alreadyUnderWay: how } : {};
}

/** The work has started (the approval, or a payment, moved the Job Card on). */
function workUnderWay(jc: Pick<JobRow, 'status' | 'workStartedAt'>): boolean {
  return String(jc.status) !== 'AWAITING_CUSTOMER_APPROVAL' && Boolean(jc.workStartedAt);
}

/** The Job Card's opener and supervisor are emailed, after the response (a slow mail server never delays the customer). */
function tellStaff(jc: JobRow, o: { via: AnswerVia; answer: EstimateAnswer; note: string | null }, workStarted: boolean, depositDue: number): void {
  const run = async () => {
    try {
      const people = await prisma.user.findMany({
        where: { id: { in: [jc.createdById, jc.supervisorId].filter((x): x is string => Boolean(x)) }, organisationId: jc.branch.businessUnit.organisationId, isActive: true },
        select: { fullName: true, email: true },
      });
      // On WhatsApp too, to those who switched it on: the answer, and whether the work can start.
      await whatsAppToStaff({
        to: people, key: 'staff_update', related: { type: 'JobCard', id: jc.id },
        values: {
          what: `${jc.customer.fullName} ${o.answer === 'approve' ? 'approved' : 'declined'} the estimate on Job Card ${jc.jobNumber}`,
          details: o.answer === 'approve' ? (workStarted ? 'The work can start now.' : depositDue > 0 ? `The work starts once the deposit of ${naira(depositDue)} is recorded.` : 'Check the Job Card for the next step.') : (o.note ? `Their note: ${o.note.slice(0, 300)}` : 'Contact the customer about what to do next.'),
          link: `${portalBaseUrl()}/workshop/job-cards/${jc.id}`,
        },
      });
      for (const p of people) {
        const m = renderEstimateAnswerStaffEmail({
          companyName: jc.branch.businessUnit.organisation.name, logoUrl: `${websiteBaseUrl()}/images/logo/email-logo.png`,
          recipientName: p.fullName, jobNumber: jc.jobNumber, customerName: jc.customer.fullName, branchName: jc.branch.name,
          answer: o.answer === 'approve' ? 'approved' : 'declined', via: o.via, note: o.note, workStarted,
          depositWaiting: depositDue > 0 ? naira(depositDue) : null, url: `${portalBaseUrl()}/workshop/job-cards/${jc.id}`,
        });
        await sendEmail(p.email, m.subject, m.html);
      }
    } catch (err) {
      await logCustomerError('estimate.answer.email', err);
    }
  };
  try { after(run); } catch { void run(); }
}
