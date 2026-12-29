/**
 * Customer-friendly words for every workshop status — what it means for
 * the customer, in plain, reassuring English. Pure (no database), shared by
 * every customer portal page so a status always reads the same way.
 */
import { goAheadHow } from '@ejo/utils/go-ahead';

export type Tone = 'info' | 'progress' | 'attention' | 'success' | 'neutral' | 'danger';

export type StatusInfo = { label: string; explain: string; tone: Tone };

export const JOB_CARD_STATUS: Record<string, StatusInfo> = {
  CHECKED_IN: { label: 'Checked in', tone: 'info', explain: 'Your vehicle is with us. Our team is inspecting it and preparing your estimate.' },
  AWAITING_CUSTOMER_APPROVAL: { label: 'Waiting for your approval', tone: 'attention', explain: 'Your estimate is ready. Approve it here, with the link in our email, or by calling us, and we can start.' },
  IN_PROGRESS: { label: 'Work in progress', tone: 'progress', explain: 'Our technicians are working on your vehicle right now.' },
  // Stage 4: the internal steps (waiting for parts, quality checks, road tests) read as work in progress.
  AWAITING_PARTS: { label: 'Work in progress', tone: 'progress', explain: 'Our technicians are working on your vehicle right now.' },
  QUALITY_CHECK: { label: 'Work in progress', tone: 'progress', explain: 'Our technicians are working on your vehicle right now.' },
  COMPLETED: { label: 'Work completed', tone: 'success', explain: 'All the work is finished. We’ll let you know as soon as it’s ready to collect.' },
  READY_FOR_COLLECTION: { label: 'Ready for collection', tone: 'success', explain: 'Your vehicle is ready. Settle any balance and come and pick it up.' },
  CLOSED: { label: 'Ready to leave', tone: 'success', explain: 'Everything is settled. Your vehicle is ready to leave with you.' },
  CHECKED_OUT: { label: 'Collected', tone: 'neutral', explain: 'Your vehicle has left the workshop. Thank you for choosing us!' },
  CANCELLED: { label: 'Cancelled', tone: 'danger', explain: 'This job card was cancelled. If you paid anything, our team will talk to you about a refund.' },
};

export const SERVICE_STATUS: Record<string, StatusInfo> = {
  SCHEDULED: { label: 'Booked', tone: 'info', explain: 'Your service is booked. We look forward to seeing you and your vehicle.' },
  CHECKED_IN: { label: 'Checked in', tone: 'info', explain: 'Your vehicle is with us and is being prepared for its service.' },
  IN_SERVICE: { label: 'Being serviced', tone: 'progress', explain: 'Our technicians are servicing your vehicle right now.' },
  COMPLETED: { label: 'Service completed', tone: 'success', explain: 'The service is finished. We’ll let you know as soon as it’s ready to collect.' },
  READY_FOR_COLLECTION: { label: 'Ready for collection', tone: 'success', explain: 'Your vehicle is ready. Settle any balance and come and pick it up.' },
  CLOSED: { label: 'Ready to leave', tone: 'success', explain: 'Everything is settled. Your vehicle is ready to leave with you.' },
  COLLECTED: { label: 'Collected', tone: 'neutral', explain: 'Your vehicle has left the workshop. Thank you for choosing us!' },
  CANCELLED: { label: 'Cancelled', tone: 'danger', explain: 'This service was cancelled. If you paid anything, our team will talk to you about a refund.' },
  ESCALATED: { label: 'Moved to a job card', tone: 'info', explain: 'We found something that needs a fuller repair, so this visit continues as a job card.' },
};

export function jobCardStatus(s: string): StatusInfo {
  return JOB_CARD_STATUS[s] ?? { label: titleCase(s), tone: 'neutral', explain: '' };
}
/** Approved by the customer, still waiting for the deposit before work starts. */
export const APPROVED_AWAITING_DEPOSIT: StatusInfo = { label: 'Approved: waiting for the deposit', tone: 'attention', explain: 'Thank you for approving the estimate. Work starts as soon as the deposit is paid.' };

/**
 * Stage 5: how the go-ahead was given, in the customer's words. Only their own answer (by the link or in the portal)
 * is "you approved"; one the workshop recorded (by phone, WhatsApp or in person) says so; a payment that started the
 * work is never called an approval.
 */
export type GoAhead = 'approved' | 'recorded' | 'payment';
export function goAheadOf(via: string | null | undefined): GoAhead {
  // The one answer, shared with the staff portal (@ejo/utils/go-ahead); a free rework is never shown as an answer.
  const how = goAheadHow({ customerApprovedAt: new Date(0), customerApprovedVia: via ?? null });
  return how === 'payment' ? 'payment' : how === 'recorded' ? 'recorded' : 'approved';
}
/** "Thank you — you approved the estimate on 28 Dec." in the right words for how the go-ahead was given. */
export function goAheadSentence(via: string | null | undefined, date: string): string {
  const g = goAheadOf(via);
  if (g === 'payment') return `The work went ahead on your payment of ${date}.`;
  if (g === 'recorded') return `Thank you. The workshop recorded on ${date} that you agreed to the estimate.`;
  return `Thank you — you approved the estimate on ${date}.`;
}
const RECORDED_AWAITING_DEPOSIT: StatusInfo = { ...APPROVED_AWAITING_DEPOSIT, label: 'Agreed: waiting for the deposit', explain: 'The workshop recorded that you agreed to the estimate. Work starts as soon as the deposit is paid.' };

/** Phase 5: a direct invoice: billed without a visit (no vehicle came in), so it has no steps, only its invoice. */
export const DIRECT_INVOICE_STATUS: StatusInfo = { label: 'Invoice', tone: 'neutral', explain: 'An invoice for work or parts agreed with you. It is not a visit: your vehicle did not need to come in for it.' };

/** The job's status for the customer, once they have answered: an approved estimate never reads "Waiting for your approval". */
export function jobCardStatusFor(s: string, approved: boolean, via?: string | null): StatusInfo {
  if (s !== 'AWAITING_CUSTOMER_APPROVAL' || !approved || goAheadOf(via) === 'payment') return jobCardStatus(s);
  return goAheadOf(via) === 'recorded' ? RECORDED_AWAITING_DEPOSIT : APPROVED_AWAITING_DEPOSIT;
}
export function serviceStatus(s: string): StatusInfo {
  return SERVICE_STATUS[s] ?? { label: titleCase(s), tone: 'neutral', explain: '' };
}

function titleCase(s: string): string {
  return s.toLowerCase().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

/** Which stage of the journey a record is in. */
export type Phase = 'active' | 'completed' | 'cancelled';

export function jobCardPhase(status: string): Phase {
  if (status === 'CANCELLED') return 'cancelled';
  if (status === 'CHECKED_OUT') return 'completed';
  return 'active';
}
export function servicePhase(status: string): Phase {
  if (status === 'CANCELLED') return 'cancelled';
  if (status === 'COLLECTED' || status === 'ESCALATED') return 'completed';
  return 'active';
}

/** The progress stepper — the steps every Job Card / service goes through. */
// Stage 4: no "Final checks" step: quality checks and road tests are internal.
export const JOB_CARD_STEPS = ['Checked in', 'Approval', 'Repair', 'Ready', 'Collected'] as const;
export const SERVICE_STEPS = ['Booked', 'Checked in', 'Servicing', 'Ready', 'Collected'] as const;

/** Index of the current step (all earlier steps are done). -1 = cancelled. */
export function jobCardStep(status: string): number {
  switch (status) {
    case 'CHECKED_IN': return 0;
    case 'AWAITING_CUSTOMER_APPROVAL': return 1;
    case 'IN_PROGRESS':
    case 'AWAITING_PARTS':
    case 'QUALITY_CHECK': return 2;
    case 'COMPLETED':
    case 'READY_FOR_COLLECTION':
    case 'CLOSED': return 3;
    case 'CHECKED_OUT': return 5; // every step done
    default: return -1;
  }
}
export function serviceStep(status: string): number {
  switch (status) {
    case 'SCHEDULED': return 0;
    case 'CHECKED_IN': return 1;
    case 'IN_SERVICE': return 2;
    case 'COMPLETED':
    case 'READY_FOR_COLLECTION':
    case 'CLOSED': return 3;
    case 'COLLECTED':
    case 'ESCALATED': return 5;
    default: return -1;
  }
}

/** Tone → badge classes (semantic colours; blue only for neutral information). */
export const TONE_BADGE: Record<Tone, string> = {
  info: 'bg-[var(--ejo-info)]/10 text-[var(--ejo-info)] ring-[var(--ejo-info)]/20',
  progress: 'bg-[var(--ejo-primary)]/10 text-[var(--ejo-primary)] ring-[var(--ejo-primary)]/20',
  attention: 'bg-[var(--ejo-warning)]/12 text-[#b45309] ring-[var(--ejo-warning)]/30 dark:text-[var(--ejo-warning)]',
  success: 'bg-[var(--ejo-success)]/12 text-[var(--ejo-success)] ring-[var(--ejo-success)]/25',
  neutral: 'bg-[var(--ejo-text-muted)]/10 text-[var(--ejo-text-muted)] ring-[var(--ejo-text-muted)]/20',
  danger: 'bg-[var(--ejo-error)]/10 text-[var(--ejo-error)] ring-[var(--ejo-error)]/20',
};

// ---------------------------------------------------------------- Warranties

export type WarrantyState = 'active' | 'expiring' | 'expired' | 'void' | 'pending' | 'other';

/** Warranties ending within this many days are "expiring soon". */
export const WARRANTY_EXPIRY_NOTICE_DAYS = 30;

export function warrantyState(w: { status: string; endsAt: Date }, now = new Date()): WarrantyState {
  if (w.status === 'VOID' || w.status === 'SUSPENDED') return 'void';
  if (w.status === 'PENDING_VERIFICATION') return 'pending';
  if (w.status === 'TRANSFERRED') return 'other';
  if (w.endsAt.getTime() < now.getTime()) return 'expired';
  if (w.endsAt.getTime() - now.getTime() <= WARRANTY_EXPIRY_NOTICE_DAYS * 86_400_000) return 'expiring';
  return 'active';
}

export const WARRANTY_STATE_INFO: Record<WarrantyState, { label: string; tone: Tone }> = {
  active: { label: 'Active', tone: 'success' },
  expiring: { label: 'Expiring soon', tone: 'attention' },
  expired: { label: 'Expired', tone: 'neutral' },
  void: { label: 'Void', tone: 'danger' },
  pending: { label: 'Being verified', tone: 'info' },
  other: { label: 'Transferred', tone: 'neutral' },
};

export const CLAIM_STATUS: Record<string, StatusInfo> = {
  DRAFT: { label: 'Being prepared', tone: 'info', explain: 'Our team is preparing your claim.' },
  PENDING_HOD: { label: 'Under review', tone: 'info', explain: 'Your claim is being reviewed by our team.' },
  PENDING_MANAGER: { label: 'Under review', tone: 'info', explain: 'Your claim is being reviewed by our team.' },
  APPROVED_TO_SUBMIT: { label: 'Sending to the provider', tone: 'progress', explain: 'Approved by us and being sent to the warranty provider.' },
  SUBMITTED: { label: 'With the provider', tone: 'progress', explain: 'The warranty provider is considering your claim.' },
  ACCEPTED: { label: 'Accepted', tone: 'success', explain: 'Good news — the claim was accepted.' },
  PARTIALLY_ACCEPTED: { label: 'Partly accepted', tone: 'attention', explain: 'Part of the claim was accepted. Our team will explain the details.' },
  REJECTED: { label: 'Not accepted', tone: 'danger', explain: 'The provider did not accept this claim. Our team will talk you through your options.' },
  SETTLED: { label: 'Settled', tone: 'success', explain: 'This claim is complete.' },
  CANCELLED: { label: 'Withdrawn', tone: 'neutral', explain: 'This claim was withdrawn.' },
};

export const CUSTOMER_RESOLUTION: Record<string, string> = {
  REPAIRED_NO_CHARGE: 'Repaired at no charge',
  REPLACED_NO_CHARGE: 'Replaced at no charge',
  GOODWILL_REFUND: 'Goodwill refund',
  CUSTOMER_PAID: 'Paid by you',
  NOT_COVERED: 'Not covered',
};

// ------------------------------------------------------------------- Support

/** A support request (hand-over to the team), in the customer's words. */
export const SUPPORT_STATUS: Record<string, StatusInfo> = {
  OPEN: { label: 'With our team', tone: 'info', explain: 'Our customer care team has your request and will reply here.' },
  WAITING_ON_CUSTOMER: { label: 'Waiting for your reply', tone: 'attention', explain: 'Our team replied and needs an answer from you.' },
  // Waiting on the manufacturer, a supplier or an insurer: still with the team.
  ON_HOLD: { label: 'With our team', tone: 'info', explain: 'Our team is waiting on someone else (for example the manufacturer or a supplier) and will update you here.' },
  RESOLVED: { label: 'Resolved', tone: 'success', explain: 'Our team marked this as sorted. Reply below if it is not.' },
  CLOSED: { label: 'Closed', tone: 'neutral', explain: 'This request is closed.' },
};
export function supportStatus(s: string): StatusInfo {
  return SUPPORT_STATUS[s] ?? { label: titleCase(s), tone: 'neutral', explain: '' };
}
