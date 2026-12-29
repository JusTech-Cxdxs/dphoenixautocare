import { goAheadHow, wentAhead } from '@ejo/utils/go-ahead';

/**
 * The job's timeline, as the workshop says it:
 *
 *   Checked in → Examined → Estimate → Approved → Work in progress → QC →
 *   Ready → Released
 *
 * "Examined" is optional (recorded, or skipped with a reason). "Estimate" is
 * done once it has gone to the customer; "Approved" once the customer said
 * yes (by link, in the portal, by phone or WhatsApp, or by paying). With
 * "needs sign-off" on a job, two more steps appear: the supervisor's approval
 * of the estimate and the technician's "work done", recorded at the desk on
 * that person's behalf (no login needed).
 *
 * Pure: the job card page, the actions and the tests all read the same steps.
 */

export type FlowStepKey = 'check-in' | 'inspection' | 'estimate' | 'supervisor' | 'approved' | 'work' | 'technician' | 'qc' | 'ready' | 'collected';
export type FlowStepState = 'done' | 'skipped' | 'current' | 'waiting';
/** `underWay`: the work has started and is not finished yet (shown as "Under way", not "Done"). */
export type FlowStep = { key: FlowStepKey; label: string; state: FlowStepState; at: Date | null; detail: string | null; underWay?: boolean };

export type FlowJob = {
  status: string;
  createdAt: Date;
  inspectedAt: Date | null;
  inspectedByName: string | null;
  inspectionSkippedReason: string | null;
  needsSignOff: boolean;
  supervisorName: string | null;
  technicianName: string | null;
  supervisorSignedAt: Date | null;
  technicianSignedAt: Date | null;
  workStartedAt: Date | null;
  readyForCollectionAt: Date | null;
  completedAt: Date | null;
  checkedOutAt: Date | null;
  closedAt: Date | null;
  collectedByName: string | null;
  /** When the quality check passed (Stage 3's checklist); without it, a job past QC counts it done. */
  qcPassedAt?: Date | null;
  estimate: { status: string; managerApprovedAt: Date | null; customerNotifiedAt: Date | null; customerApprovedAt: Date | null; customerApprovedVia: string | null } | null;
  /** Row 16: the job went on with the check not passed (one tap, recorded): exactly what was not checked or Not OK. */
  qcNotPassed?: string | null;
  /** Stage 5: continued without waiting for the customer (CUSTOMER_AGREED or MD_INSTRUCTION). */
  continuedWithoutCustomerHow?: string | null;
};

export const FLOW_LABEL: Record<FlowStepKey, string> = {
  'check-in': 'Checked in',
  inspection: 'Examined',
  estimate: 'Estimate',
  supervisor: 'Supervisor approval',
  approved: 'Approved',
  work: 'Work in progress',
  technician: 'Technician: work done',
  qc: 'QC',
  ready: 'Ready',
  collected: 'Released',
};

/** The timeline in order (without the optional sign-off steps). */
export const TIMELINE: readonly string[] = ['Checked in', 'Examined', 'Estimate', 'Approved', 'Work in progress', 'QC', 'Ready', 'Released'];

const AFTER_QC = ['COMPLETED', 'READY_FOR_COLLECTION', 'CLOSED', 'CHECKED_OUT'];
const AFTER_WORK = ['QUALITY_CHECK', ...AFTER_QC];
const WORKING = ['IN_PROGRESS', 'AWAITING_PARTS', ...AFTER_WORK];

/** The job's steps in order, each done, skipped, current (the next to do) or waiting. */
export function jobFlowSteps(j: FlowJob): FlowStep[] {
  const e = j.estimate;
  const internallyApproved = e?.status === 'MANAGER_APPROVED';
  const sent = Boolean(e?.customerNotifiedAt);
  const working = WORKING.includes(j.status) || Boolean(j.workStartedAt);
  // The step is done once the work may go ahead; its words say how (@ejo/utils/go-ahead).
  const approved = wentAhead(e);
  const how = goAheadHow(e);
  const qc = Boolean(j.qcPassedAt) || AFTER_QC.includes(j.status) || Boolean(j.readyForCollectionAt);
  const ready = ['READY_FOR_COLLECTION', 'CLOSED', 'CHECKED_OUT'].includes(j.status) || Boolean(j.readyForCollectionAt);
  const collected = j.status === 'CHECKED_OUT';
  const rows: (Omit<FlowStep, 'state'> & { done: boolean; skipped: boolean })[] = [];
  const push = (key: FlowStepKey, done: boolean, at: Date | null, detail: string | null, skipped = false) => rows.push({ key, label: FLOW_LABEL[key], at, detail, done, skipped });

  push('check-in', true, j.createdAt, null);
  push('inspection', Boolean(j.inspectedAt) || Boolean(j.inspectionSkippedReason), j.inspectedAt,
    j.inspectionSkippedReason ? `Skipped: ${j.inspectionSkippedReason}` : j.inspectedAt ? (j.inspectedByName ? `By ${j.inspectedByName}` : null) : null,
    Boolean(j.inspectionSkippedReason) && !j.inspectedAt);
  push('estimate', sent, e?.customerNotifiedAt ?? null,
    !e ? null : sent ? 'Sent to the customer' : internallyApproved ? 'Ready to send to the customer' : e.status === 'DRAFT' ? 'Being written' : 'Waiting for approval');
  if (j.needsSignOff) push('supervisor', Boolean(j.supervisorSignedAt), j.supervisorSignedAt, j.supervisorName ? `Supervisor: ${j.supervisorName}` : 'Choose the supervisor');
  // A free rework started without the customer's approval: never "the customer approved".
  // Stage 5: the MD's instruction is never shown as the customer's approval; it is a step gone past, with its reason.
  const mdInstruction = !approved && j.continuedWithoutCustomerHow === 'MD_INSTRUCTION';
  push('approved', approved || mdInstruction, e?.customerApprovedAt ?? null,
    approved ? (how === 'free' ? 'Not needed: a free rework (nothing is charged)' : e?.customerApprovedVia === 'IN_PERSON' ? 'Customer agreed by phone or in person' : how === 'payment' ? 'Started on a payment (not the customer’s approval)' : 'The customer approved')
      : mdInstruction ? 'Continued on the MD’s instruction (no customer approval)' : sent ? "Waiting for the customer's answer" : null,
    mdInstruction);
  push('work', working, j.workStartedAt, j.technicianName ? `Technician: ${j.technicianName}` : null);
  if (j.needsSignOff) push('technician', Boolean(j.technicianSignedAt), j.technicianSignedAt, j.technicianName ? `Technician: ${j.technicianName}` : 'Choose the technician');
  // Row 16: never "passed" when it was gone past: the step shows as skipped, with exactly what is missing or Not OK.
  if (j.qcNotPassed && !j.qcPassedAt) push('qc', true, j.completedAt ?? null, j.qcNotPassed, true);
  else push('qc', qc, j.qcPassedAt ?? j.completedAt ?? null, null);
  push('ready', ready, j.readyForCollectionAt, null);
  push('collected', collected, j.checkedOutAt, j.collectedByName ? `Collected by ${j.collectedByName}` : null);

  // The first step not done is the current one; a step done later never
  // makes an earlier one current again (the examination can be skipped by
  // simply moving on).
  const lastDone = rows.reduce((n, r, i) => (r.done ? i : n), -1);
  let currentGiven = false;
  return rows.map((r, i) => {
    let state: FlowStepState;
    if (r.done) state = r.skipped ? 'skipped' : 'done';
    else if (i < lastDone) state = 'skipped';
    else if (!currentGiven && j.status !== 'CANCELLED') { state = 'current'; currentGiven = true; }
    else state = 'waiting';
    const underWay = r.key === 'work' && state === 'done' && !qc && !AFTER_WORK.includes(j.status);
    return { key: r.key, label: r.label, state, at: r.at, detail: state === 'skipped' && !r.detail ? 'Not recorded' : r.detail, ...(underWay ? { underWay } : {}) };
  });
}

/** The step to do next (null: the job is finished or cancelled). */
export function currentFlowStep(j: FlowJob): FlowStepKey | null {
  return jobFlowSteps(j).find((s) => s.state === 'current')?.key ?? null;
}

export const FLOW_REASON_MIN = 3;
/** A short reason, as the job's history keeps it (trimmed, at most 300 characters); null when too short. */
export function flowReason(raw: string | null | undefined): string | null {
  const r = (raw ?? '').trim().replace(/\s+/g, ' ').slice(0, 300);
  return r.length >= FLOW_REASON_MIN ? r : null;
}
