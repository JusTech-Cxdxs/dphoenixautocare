import 'server-only';
import { after } from 'next/server';
import { prisma, answerEstimateRevision, revisionPrices, revisionRemovals, RevisionAnswerRefused, type Prisma, vehicleAsKnownBy } from '@ejo/database';
import { ESTIMATE_CHANGED, estimatePrice, shownKobo, shownMatches } from '@ejo/utils/billing';
import type { ShownNow } from '@/lib/estimate-answer-words';
import { hashApprovalToken, isApprovalToken } from '@ejo/utils/approval-link';
import { sendEmail, websiteBaseUrl } from '@/lib/email';
import { portalBaseUrl } from '@/lib/site-urls';
import { logCustomerError } from '@/lib/error-events';
import { renderEstimateAnswerStaffEmail } from '@/lib/email-templates/estimate-answer';
import { whatsAppToStaff } from '@/lib/whatsapp';

/**
 * Stage 4: the customer's answer to extra work found (an estimate revision),
 * on the customer website: by the secure link in our email or WhatsApp
 * message, or signed in to the client portal. The customer sees and answers
 * only the new lines (and any approved line the workshop asks to take off);
 * what they approved before never changes. The change itself is applied by
 * answerEstimateRevision (@ejo/database), the same code the staff portal
 * uses when the answer comes by phone or WhatsApp.
 */

export type RevisionLinkState = 'open' | 'used' | 'revoked' | 'expired' | 'not-waiting';

export const REVISION_PROBLEM: Record<Exclude<RevisionLinkState, 'open'> | 'not-found' | 'answered' | 'line-in-use' | 'changed', string> = {
  'not-found': 'We could not find this link. It may be incomplete. Please use the button in our email, or call us.',
  used: 'This link has already been used to answer. If you want to change your answer, please call us.',
  revoked: 'This link no longer works because a newer one was sent to you. Please use the most recent email or message from us.',
  expired: 'This link has expired (links work for 7 days). Please call us and we will send you a new one.',
  'not-waiting': 'This extra work is no longer waiting for your answer. If you have questions, please call us.',
  answered: 'You have already answered. Thank you.',
  'line-in-use': 'We could not record your answer just now. Please call us and we will sort it out.',
  // Stage 5: the change or the new total on the page are not the ones that apply now (or an old page carried none).
  changed: ESTIMATE_CHANGED,
};

const REVISION_SELECT = {
  id: true, number: true, status: true, reason: true, removals: true, customerApprovedAt: true, customerDeclinedAt: true,
  lines: { orderBy: [{ position: 'asc' }, { createdAt: 'asc' }], select: { id: true, type: true, description: true, exactQuantity: true, unitOfMeasure: true, amount: true } },
  estimate: {
    select: {
      jobCardId: true,
      jobCard: {
        select: {
          id: true, jobNumber: true, customerId: true, createdById: true, supervisorId: true, assignedTechnicianId: true,
          customer: { select: { fullName: true } },
          vehicle: { select: { id: true, make: true, model: true, year: true, plateNumber: true, workshopNumber: true } },
          branch: { select: { name: true, businessUnit: { select: { organisationId: true, organisation: { select: { name: true } } } } } },
        },
      },
    },
  },
} satisfies Prisma.EstimateRevisionSelect;

/** The customer's three groups: Parts & Services, Labour, Sundry (never internal kinds). */
const groupOf = (type: string) => (type === 'LABOUR' ? 'Labour' : type === 'SUNDRY' ? 'Sundry' : 'Parts & Services');
const kobo = (n: unknown) => Math.round(Number(n ?? 0) * 100);

export type RevisionView = {
  revisionId: string; number: number; reason: string;
  organisationName: string; branchName: string; jobNumber: string; vehicle: string; plate: string | null;
  lines: { id: string; group: string; description: string; quantity: number; unitOfMeasure: string | null; amount: number }[];
  removals: { id: string; description: string; amount: number; reason: string }[];
  added: number; removed: number;
  /** Stage 5: what it does to the customer's total (discount and VAT included): the change, and the new total. Sent back with Approve. */
  change: number; newTotal: number;
};

type RevisionRow = NonNullable<Awaited<ReturnType<typeof findRevision>>>;
function findRevision(where: { id: string }) {
  return prisma.estimateRevision.findUnique({ where, select: REVISION_SELECT });
}

async function viewOf(r: RevisionRow): Promise<RevisionView> {
  const prices = await revisionPrices(prisma, r.id, estimatePrice);
  const jc = r.estimate.jobCard;
  // Extra A: a car the customer has since sold, as they knew it.
  jc.vehicle = await vehicleAsKnownBy(prisma, jc.customerId, jc.vehicle);
  const removals = revisionRemovals(r.removals);
  return {
    revisionId: r.id, number: r.number, reason: r.reason,
    organisationName: jc.branch.businessUnit.organisation.name, branchName: jc.branch.name, jobNumber: jc.jobNumber,
    vehicle: [jc.vehicle.year, jc.vehicle.make, jc.vehicle.model].filter(Boolean).join(' ') || 'Your vehicle', plate: jc.vehicle.plateNumber ?? jc.vehicle.workshopNumber,
    lines: r.lines.map((l) => ({ id: l.id, group: groupOf(String(l.type)), description: l.description, quantity: Number(l.exactQuantity), unitOfMeasure: l.unitOfMeasure, amount: Number(l.amount) })),
    removals,
    added: r.lines.reduce((s, l) => s + kobo(l.amount), 0) / 100,
    removed: removals.reduce((s, x) => s + kobo(x.amount), 0) / 100,
    change: prices?.change ?? 0, newTotal: prices?.after ?? 0,
  };
}

/**
 * The link's page (GET), when the link is for a revision: null when it is
 * not (the page then treats it as the estimate's own link). Reads only.
 */
export async function viewRevisionLink(token: string, now = new Date()): Promise<{ state: RevisionLinkState; view?: RevisionView; answered?: { answer: 'approved' | 'declined'; at: Date } } | null> {
  if (!isApprovalToken(token)) return null;
  const link = await prisma.estimateApprovalLink.findUnique({ where: { tokenHash: hashApprovalToken(token) }, select: { revisionId: true, usedAt: true, revokedAt: true, expiresAt: true } });
  if (!link?.revisionId) return null;
  const r = await findRevision({ id: link.revisionId });
  if (!r) return { state: 'not-waiting' };
  if (link.usedAt) {
    const answered = r.customerApprovedAt ? { answer: 'approved' as const, at: r.customerApprovedAt } : r.customerDeclinedAt ? { answer: 'declined' as const, at: r.customerDeclinedAt } : undefined;
    return { state: 'used', answered };
  }
  if (link.revokedAt) return { state: 'revoked' };
  if (link.expiresAt.getTime() <= now.getTime()) return { state: 'expired' };
  if (r.status !== 'MD_APPROVED') return { state: 'not-waiting' };
  return { state: 'open', view: await viewOf(r) };
}

/** Is this token a revision's link? (The answer form posts the same way for both.) */
export async function isRevisionToken(token: string): Promise<boolean> {
  if (!isApprovalToken(token)) return false;
  const link = await prisma.estimateApprovalLink.findUnique({ where: { tokenHash: hashApprovalToken(token) }, select: { revisionId: true } });
  return Boolean(link?.revisionId);
}

/** The revision waiting for the signed-in customer on their own job, if any (sent to them, not yet answered). */
export async function waitingRevisionFor(jobCardId: string, customerId: string): Promise<RevisionView | null> {
  const r = await prisma.estimateRevision.findFirst({
    where: { status: 'MD_APPROVED', customerNotifiedAt: { not: null }, estimate: { jobCardId, jobCard: { customerId } } },
    orderBy: { number: 'desc' }, select: REVISION_SELECT,
  });
  return r ? viewOf(r) : null;
}

export type RevisionOutcome = { ok: true; answer: 'approve' | 'decline'; /** This answer was already recorded (a second press, or two at once): nothing changed or sent again. */ repeat?: boolean } | { ok: false; reason: keyof typeof REVISION_PROBLEM; /** 'changed': the figures that apply now. */ now?: ShownNow };

/**
 * Records the customer's answer. By LINK: `token` (claimed once,
 * atomically, in the same transaction). In the PORTAL: `revisionId` on the
 * signed-in customer's own job (`customerId` from the session).
 *
 * The same answer twice (a double press, two at the same moment) changes
 * nothing and tells nobody again: under the Job Card's row lock the second
 * one finds it recorded and gets the same thanks (`repeat`). The Job Card is
 * locked before the link is claimed, the same order as every other answer.
 */
export async function recordRevisionAnswer(o: {
  via: 'LINK' | 'PORTAL'; answer: 'approve' | 'decline'; note: string | null; token?: string; revisionId?: string; customerId?: string; ipAddress?: string | null;
  /** Approve only: the change and the new total the page showed, as its form sent them (whole kobo). */
  shown?: { changeKobo: unknown; newTotalKobo: unknown } | null;
}): Promise<RevisionOutcome> {
  const now = new Date();
  class Stop extends Error { constructor(readonly reason: keyof typeof REVISION_PROBLEM) { super(reason); } }
  try {
    const done = await prisma.$transaction(async (tx) => {
      let revisionId: string;
      let tokenHash: string | null = null;
      if (o.via === 'LINK') {
        if (!isApprovalToken(o.token)) throw new Stop('not-found');
        tokenHash = hashApprovalToken(o.token);
        const link = await tx.estimateApprovalLink.findUnique({ where: { tokenHash }, select: { revisionId: true } });
        if (!link?.revisionId) throw new Stop('not-found');
        revisionId = link.revisionId;
      } else {
        if (!o.revisionId || !o.customerId) throw new Stop('not-found');
        revisionId = o.revisionId;
      }
      const r = await tx.estimateRevision.findUnique({ where: { id: revisionId }, select: { estimate: { select: { jobCardId: true, jobCard: { select: { customerId: true } } } } } });
      if (!r || (o.via === 'PORTAL' && r.estimate.jobCard.customerId !== o.customerId)) throw new Stop('not-found');
      // The Job Card's row lock, as for the estimate's own answer and a payment (always before the link's row).
      await tx.$queryRaw`SELECT "id" FROM "job_cards" WHERE "id" = ${r.estimate.jobCardId} FOR UPDATE`;
      const was = await tx.estimateRevision.findUnique({ where: { id: revisionId }, select: { customerApprovedAt: true, customerDeclinedAt: true } });
      const repeat = Boolean(was && revisionAnswered(was, o.answer));
      if (tokenHash) {
        const claim = await tx.estimateApprovalLink.updateMany({ where: { tokenHash, revisionId: { not: null }, usedAt: null, revokedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
        if (claim.count !== 1) {
          const l = await tx.estimateApprovalLink.findUnique({ where: { tokenHash }, select: { usedAt: true, revokedAt: true } });
          // Used just now for this same answer (pressed twice, or two at once): the same thanks, nothing again.
          if (l?.usedAt && repeat) return null;
          throw new Stop(!l ? 'not-found' : l.usedAt ? 'used' : l.revokedAt ? 'revoked' : 'expired');
        }
      }
      if (repeat) return null;
      if (await tx.invoice.findUnique({ where: { jobCardId: r.estimate.jobCardId }, select: { id: true } })) throw new Stop('not-waiting');
      const applied = await answerEstimateRevision(tx, { revisionId, answer: o.answer, via: o.via, note: o.note, now, priceOf: estimatePrice, shown: o.shown, matches: shownMatches });
      const row = (await tx.estimateRevision.findUnique({ where: { id: revisionId }, select: REVISION_SELECT }))!;
      await tx.auditLog.create({
        data: {
          organisationId: row.estimate.jobCard.branch.businessUnit.organisationId, userId: null,
          action: o.answer === 'approve' ? 'estimate.revision_customer_approved' : 'estimate.revision_customer_declined',
          entityType: 'JobCard', entityId: row.estimate.jobCardId,
          metadata: { actor: 'customer', via: o.via, revision: applied.number, added: applied.added, removed: applied.removed, noted: Boolean(o.note) },
          ipAddress: o.ipAddress ?? null,
        },
      });
      return row;
    });
    // A repeat: the same thanks, and nobody is told twice.
    if (!done) return { ok: true, answer: o.answer, repeat: true };
    tellStaff(done, o);
    return { ok: true, answer: o.answer };
  } catch (err) {
    if (err instanceof Stop) return { ok: false, reason: err.reason };
    if (err instanceof RevisionAnswerRefused) {
      // 'changed': with the change and the new total that apply now, so the customer's page shows them at once.
      if (err.reason === 'changed') return { ok: false, reason: 'changed', ...(err.now ? { now: { kind: 'revision', change: err.now.change, newTotal: err.now.after, fields: { changeKobo: shownKobo(err.now.change), newTotalKobo: shownKobo(err.now.after) } } } : {}) };
      return { ok: false, reason: err.reason === 'not-found' ? 'not-found' : err.reason === 'line-in-use' ? 'line-in-use' : err.reason === 'answered' ? 'answered' : 'not-waiting' };
    }
    throw err;
  }
}

/**
 * Is this answer the one on record for the revision? Read only (for a form
 * whose answer did not come back in time: app/api/estimate-answer). By the
 * link's `token`, or the signed-in customer's own `revisionId`.
 */
export async function revisionAnswerOnRecord(o: { answer: 'approve' | 'decline'; token?: string; revisionId?: string; customerId?: string }): Promise<boolean> {
  let revisionId = o.revisionId ?? null;
  if (o.token) {
    if (!isApprovalToken(o.token)) return false;
    revisionId = (await prisma.estimateApprovalLink.findUnique({ where: { tokenHash: hashApprovalToken(o.token) }, select: { revisionId: true } }))?.revisionId ?? null;
  }
  if (!revisionId) return false;
  const r = await prisma.estimateRevision.findUnique({ where: { id: revisionId }, select: { customerApprovedAt: true, customerDeclinedAt: true, estimate: { select: { jobCard: { select: { customerId: true } } } } } });
  if (!r || (!o.token && r.estimate.jobCard.customerId !== o.customerId)) return false;
  return revisionAnswered(r, o.answer);
}

/** This answer is the one already on record for the revision (approved, or declined). */
export function revisionAnswered(r: { customerApprovedAt: Date | null; customerDeclinedAt: Date | null }, answer: 'approve' | 'decline'): boolean {
  return answer === 'approve' ? Boolean(r.customerApprovedAt) : Boolean(r.customerDeclinedAt) && !r.customerApprovedAt;
}

function tellStaff(r: RevisionRow, o: { via: 'LINK' | 'PORTAL'; answer: 'approve' | 'decline'; note: string | null }): void {
  const jc = r.estimate.jobCard;
  const run = async () => {
    try {
      const people = await prisma.user.findMany({
        where: { id: { in: [jc.createdById, jc.supervisorId, jc.assignedTechnicianId].filter((x): x is string => Boolean(x)) }, organisationId: jc.branch.businessUnit.organisationId, isActive: true, emailVerified: true },
        select: { fullName: true, email: true },
      });
      // On WhatsApp too, to those who switched it on.
      await whatsAppToStaff({
        to: people, key: 'staff_update', related: { type: 'JobCard', id: jc.id },
        values: {
          what: `${jc.customer.fullName} ${o.answer === 'approve' ? 'approved' : 'declined'} the extra work (revision ${Math.max(1, r.number - 1)}) on job card ${jc.jobNumber}`,
          details: o.answer === 'approve' ? 'The new items are now on the estimate; the work can go ahead.' : (o.note ? `Their note: ${o.note.slice(0, 300)}` : 'Only the work already on the estimate goes ahead.'),
          link: `${portalBaseUrl()}/workshop/job-cards/${jc.id}/revisions`,
        },
      });
      for (const p of people) {
        const m = renderEstimateAnswerStaffEmail({
          companyName: jc.branch.businessUnit.organisation.name, logoUrl: `${websiteBaseUrl()}/images/logo/email-logo.png`,
          recipientName: p.fullName, jobNumber: jc.jobNumber, customerName: jc.customer.fullName, branchName: jc.branch.name,
          answer: o.answer === 'approve' ? 'approved' : 'declined', via: o.via, note: o.note, workStarted: false,
          url: `${portalBaseUrl()}/workshop/job-cards/${jc.id}/revisions`, what: `the extra work (revision ${Math.max(1, r.number - 1)})`,
        });
        await sendEmail(p.email, m.subject, m.html);
      }
    } catch (err) {
      await logCustomerError('estimate.revision_answer.email', err);
    }
  };
  try { after(run); } catch { void run(); }
}
