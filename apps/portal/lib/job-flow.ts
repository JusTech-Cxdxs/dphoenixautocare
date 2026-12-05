/**
 * The short job flow of a small workshop, as on the paper job card:
 *
 *   Check in → Inspection (optional) → Estimate → Send to customer →
 *   Work in progress → Ready for collection → Collected and closed
 *
 * With "needs sign-off" on a job, two more steps appear: the supervisor's
 * approval of the estimate and the technician's "work done". The
 * Administrator records them on that person's behalf (no login needed).
 *
 * Pure: the job card page, the actions and the tests all read the same steps.
 */

export type FlowStepKey = 'check-in' | 'inspection' | 'estimate' | 'supervisor' | 'send' | 'work' | 'technician' | 'ready' | 'collected';
export type FlowStepState = 'done' | 'skipped' | 'current' | 'waiting';
export type FlowStep = { key: FlowStepKey; label: string; state: FlowStepState; at: Date | null; detail: string | null };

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
  estimate: { status: string; managerApprovedAt: Date | null; customerNotifiedAt: Date | null; customerApprovedAt: Date | null } | null;
};

export const FLOW_LABEL: Record<FlowStepKey, string> = {
  'check-in': 'Check in',
  inspection: 'Inspection',
  estimate: 'Estimate',
  supervisor: 'Supervisor approval',
  send: 'Send to customer',
  work: 'Work in progress',
  technician: 'Technician: work done',
  ready: 'Ready for collection',
  collected: 'Collected and closed',
};

const AFTER_WORK = ['QUALITY_CHECK', 'COMPLETED', 'READY_FOR_COLLECTION', 'CLOSED', 'CHECKED_OUT'];
const WORKING = ['IN_PROGRESS', 'AWAITING_PARTS', ...AFTER_WORK];

/** The job's steps in order, each done, skipped, current (the next to do) or waiting. */
export function jobFlowSteps(j: FlowJob): FlowStep[] {
  const e = j.estimate;
  const estimateDone = e?.status === 'MANAGER_APPROVED';
  const sent = Boolean(e?.customerNotifiedAt);
  const working = WORKING.includes(j.status) || Boolean(j.workStartedAt);
  const ready = ['READY_FOR_COLLECTION', 'CLOSED', 'CHECKED_OUT'].includes(j.status) || Boolean(j.readyForCollectionAt);
  const collected = j.status === 'CHECKED_OUT';
  const rows: (Omit<FlowStep, 'state'> & { done: boolean; skipped: boolean })[] = [];
  const push = (key: FlowStepKey, done: boolean, at: Date | null, detail: string | null, skipped = false) => rows.push({ key, label: FLOW_LABEL[key], at, detail, done, skipped });

  push('check-in', true, j.createdAt, null);
  push('inspection', Boolean(j.inspectedAt) || Boolean(j.inspectionSkippedReason), j.inspectedAt,
    j.inspectionSkippedReason ? `Skipped: ${j.inspectionSkippedReason}` : j.inspectedAt ? (j.inspectedByName ? `By ${j.inspectedByName}` : null) : null,
    Boolean(j.inspectionSkippedReason) && !j.inspectedAt);
  push('estimate', estimateDone, e?.managerApprovedAt ?? null, e && !estimateDone ? (e.status === 'DRAFT' ? 'Being written' : 'Waiting for approval') : null);
  if (j.needsSignOff) push('supervisor', Boolean(j.supervisorSignedAt), j.supervisorSignedAt, j.supervisorName ? `Supervisor: ${j.supervisorName}` : 'Choose the supervisor');
  push('send', sent, e?.customerNotifiedAt ?? null, sent ? (e?.customerApprovedAt ? 'The customer approved' : 'Waiting for the customer\'s answer') : null);
  push('work', working, j.workStartedAt, j.technicianName ? `Technician: ${j.technicianName}` : null);
  if (j.needsSignOff) push('technician', Boolean(j.technicianSignedAt), j.technicianSignedAt, j.technicianName ? `Technician: ${j.technicianName}` : 'Choose the technician');
  push('ready', ready, j.readyForCollectionAt, null);
  push('collected', collected, j.checkedOutAt, j.collectedByName ? `Collected by ${j.collectedByName}` : null);

  // The first step not done is the current one; a step done later never
  // makes an earlier one current again (the inspection can be skipped by
  // simply moving on).
  const lastDone = rows.reduce((n, r, i) => (r.done ? i : n), -1);
  let currentGiven = false;
  return rows.map((r, i) => {
    let state: FlowStepState;
    if (r.done) state = r.skipped ? 'skipped' : 'done';
    else if (i < lastDone) state = 'skipped';
    else if (!currentGiven && j.status !== 'CANCELLED') { state = 'current'; currentGiven = true; }
    else state = 'waiting';
    return { key: r.key, label: r.label, state, at: r.at, detail: state === 'skipped' && !r.detail ? 'Not recorded' : r.detail };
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
