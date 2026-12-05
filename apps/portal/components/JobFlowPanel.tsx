import type { FlowStep, FlowStepKey } from '@/lib/job-flow';
import { formatDateTime } from '@/lib/utils/format-date';
import { SubmitButton } from '@/components/SubmitButton';
import {
  collectAndCloseFormAction,
  markReadyFormAction,
  recordInspectionFormAction,
  setJobPeopleFormAction,
  signOffOnBehalfFormAction,
  skipInspectionFormAction,
  startWorkFormAction,
} from '@/lib/actions/job-flow-form-handlers';

type Staff = { id: string; fullName: string; department: string | null; hasLogin: boolean };

const STATE_STYLE: Record<FlowStep['state'], string> = {
  done: 'bg-[var(--ejo-success)] text-white',
  skipped: 'bg-[var(--ejo-text-muted)]/30 text-[var(--ejo-text-muted)]',
  current: 'bg-[var(--ejo-brand)] text-white ring-4 ring-[var(--ejo-brand)]/20',
  waiting: 'bg-[var(--ejo-surface-muted,#f1f1f1)] text-[var(--ejo-text-muted)] border border-[var(--ejo-border)]',
};
const STATE_WORD: Record<FlowStep['state'], string> = { done: 'Done', skipped: 'Skipped', current: 'Next', waiting: 'Waiting' };

const input = 'mt-1 w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] px-3 py-2 text-sm';
const label = 'block text-xs font-medium text-[var(--ejo-text-muted)]';
const primary = 'rounded-[var(--ejo-radius-md)] bg-[var(--ejo-brand)] px-3 py-2 text-sm font-semibold text-white';
const secondary = 'rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 py-2 text-sm font-medium';

export const FLOW_STATUS_MESSAGE: Record<string, string> = {
  'flow-inspection': 'The inspection is recorded.',
  'flow-inspection-skipped': 'The inspection is skipped. The reason is in the job history.',
  'flow-people': 'The people on this job are saved.',
  'flow-signed': 'Recorded on their behalf. The reason is in the job history.',
  'flow-work': 'Work in progress.',
  'flow-ready': 'Ready for collection. The invoice is issued.',
  'flow-collected': 'Collected and closed.',
};

/**
 * The short job flow on the job card: every step with its state, and for the
 * person running the job (the Administrator or the MD) the one-tap action for
 * each step not done yet. Steps done for someone else, or skipped, ask for a
 * short reason that the job history keeps.
 */
export function JobFlowPanel({
  jobCardId,
  status,
  steps,
  runsAlone,
  staff,
  needsSignOff,
  supervisorStaffId,
  technicianStaffId,
  onCredit,
}: {
  jobCardId: string;
  status: string;
  steps: FlowStep[];
  runsAlone: boolean;
  staff: Staff[];
  needsSignOff: boolean;
  supervisorStaffId: string | null;
  technicianStaffId: string | null;
  onCredit: boolean;
}) {
  const finished = status === 'CHECKED_OUT' || status === 'CANCELLED';
  const working = ['IN_PROGRESS', 'AWAITING_PARTS', 'QUALITY_CHECK', 'COMPLETED'].includes(status);
  const beforeWork = ['CHECKED_IN', 'AWAITING_CUSTOMER_APPROVAL'].includes(status);
  const hidden = (k: string) => <input type="hidden" name="jobCardId" value={jobCardId} key={k} />;
  const reasonField = (id: string, required: boolean, hint: string) => (
    <div>
      <label htmlFor={id} className={label}>{hint}</label>
      <input id={id} name="reason" required={required} minLength={required ? 3 : undefined} maxLength={300} className={input} placeholder="e.g. Customer approved by phone" />
    </div>
  );

  const action = (s: FlowStep): React.ReactNode => {
    if (!runsAlone || finished || s.state === 'done') return null;
    const key: FlowStepKey = s.key;
    const isNext = s.state === 'current';
    const wrap = (summary: string, body: React.ReactNode) =>
      isNext ? <div className="mt-2 space-y-2">{body}</div> : (
        <details className="mt-1">
          <summary className="cursor-pointer text-xs font-medium text-[var(--ejo-brand)]">{summary}</summary>
          <div className="mt-2 space-y-2">{body}</div>
        </details>
      );
    switch (key) {
      case 'inspection':
        if (s.state === 'skipped' && steps.find((x) => x.key === 'inspection')?.detail?.startsWith('Skipped')) return null;
        return wrap('Record or skip the inspection', (
          <div className="grid gap-3 sm:grid-cols-2">
            <form action={recordInspectionFormAction} className="space-y-2" data-testid="flow-inspection-record">
              {hidden('i1')}
              <div>
                <label htmlFor="flow-inspected-by" className={label}>Inspected by (optional)</label>
                <input id="flow-inspected-by" name="byName" maxLength={120} className={input} list="flow-staff-names" />
              </div>
              <div>
                <label htmlFor="flow-inspection-notes" className={label}>What was found (optional)</label>
                <textarea id="flow-inspection-notes" name="notes" rows={2} maxLength={2000} className={input} />
              </div>
              <SubmitButton label="Inspection done" pendingLabel="Saving…" className={primary} />
            </form>
            <form action={skipInspectionFormAction} className="space-y-2" data-testid="flow-inspection-skip">
              {hidden('i2')}
              {reasonField('flow-inspection-skip-reason', true, 'Reason for skipping')}
              <SubmitButton label="Skip the inspection" pendingLabel="Saving…" className={secondary} />
            </form>
          </div>
        ));
      case 'estimate':
        return isNext ? <a href="#estimate" className={`mt-2 inline-block ${primary}`}>Go to the estimate</a> : null;
      case 'send':
        return isNext ? <a href="#estimate" className={`mt-2 inline-block ${primary}`}>Send the estimate to the customer</a> : null;
      case 'supervisor':
      case 'technician':
        return wrap(key === 'supervisor' ? 'Approve on the supervisor\'s behalf' : 'Record "work done" on the technician\'s behalf', (
          <form action={signOffOnBehalfFormAction} className="space-y-2" data-testid={`flow-sign-${key}`}>
            {hidden('s1')}
            <input type="hidden" name="who" value={key} />
            {reasonField(`flow-sign-${key}-reason`, true, 'Short reason (kept in the job history)')}
            <SubmitButton label={key === 'supervisor' ? 'Approve for the supervisor' : 'Work done, for the technician'} pendingLabel="Saving…" className={primary} />
          </form>
        ));
      case 'work':
        if (!beforeWork) return null;
        return wrap('Start the work now', (
          <form action={startWorkFormAction} className="space-y-2" data-testid="flow-start-work">
            {hidden('w1')}
            {reasonField('flow-start-reason', false, 'Reason, if a step before this one is not recorded')}
            <SubmitButton label="Start the work" pendingLabel="Saving…" className={isNext ? primary : secondary} />
          </form>
        ));
      case 'ready':
        if (!working && !beforeWork) return null;
        return wrap('Mark ready for collection now', (
          <form action={markReadyFormAction} className="space-y-2" data-testid="flow-ready">
            {hidden('r1')}
            {working ? null : reasonField('flow-ready-reason', true, 'Reason for skipping the work steps')}
            <SubmitButton label="Ready for collection" pendingLabel="Saving…" className={isNext ? primary : secondary} />
          </form>
        ));
      case 'collected':
        if (!['READY_FOR_COLLECTION', 'CLOSED'].includes(status)) return null;
        return wrap('Collected and closed', (
          <form action={collectAndCloseFormAction} className="space-y-2" data-testid="flow-collect">
            {hidden('c1')}
            <div>
              <label htmlFor="flow-collected-by" className={label}>Name of the person collecting the vehicle</label>
              <input id="flow-collected-by" name="collectedByName" required minLength={2} maxLength={120} className={input} />
            </div>
            {onCredit ? (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="overCreditLimit" /> Let it go over the credit limit
              </label>
            ) : null}
            <SubmitButton label="Collected and closed" pendingLabel="Closing…" className={primary} />
          </form>
        ));
      default:
        return null;
    }
  };

  return (
    <section id="job-flow" data-testid="job-flow" className="scroll-mt-20 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-6">
      <h2 className="text-lg font-semibold">Job steps</h2>
      <ol className="mt-4 space-y-3">
        {steps.map((s, i) => (
          <li key={s.key} data-testid="job-flow-step" data-step={s.key} data-state={s.state} className="flex gap-3">
            <span aria-hidden className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${STATE_STYLE[s.state]}`}>
              {s.state === 'done' ? '✓' : s.state === 'skipped' ? '–' : i + 1}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">
                {s.label} <span className="ml-1 text-xs font-normal text-[var(--ejo-text-muted)]">{STATE_WORD[s.state]}{s.at ? ` · ${formatDateTime(s.at)}` : ''}</span>
              </p>
              {s.detail ? <p className="text-xs text-[var(--ejo-text-muted)]">{s.detail}</p> : null}
              {action(s)}
            </div>
          </li>
        ))}
      </ol>

      {runsAlone && !finished ? (
        <details className="mt-4 border-t border-[var(--ejo-border)] pt-4" open={needsSignOff && (!supervisorStaffId || !technicianStaffId)}>
          <summary className="cursor-pointer text-sm font-medium">Supervisor and technician on this job</summary>
          <form action={setJobPeopleFormAction} className="mt-3 grid gap-3 sm:grid-cols-2" data-testid="flow-people">
            <input type="hidden" name="jobCardId" value={jobCardId} />
            <div>
              <label htmlFor="flow-supervisor" className={label}>Supervisor</label>
              <select id="flow-supervisor" name="supervisorStaffId" defaultValue={supervisorStaffId ?? ''} className={input}>
                <option value="">Nobody</option>
                {staff.map((p) => <option key={p.id} value={p.id}>{p.fullName}{p.department ? ` (${p.department})` : ''}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="flow-technician" className={label}>Technician</label>
              <select id="flow-technician" name="technicianStaffId" defaultValue={technicianStaffId ?? ''} className={input}>
                <option value="">Nobody</option>
                {staff.map((p) => <option key={p.id} value={p.id}>{p.fullName}{p.department ? ` (${p.department})` : ''}</option>)}
              </select>
            </div>
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <input type="checkbox" name="needsSignOff" defaultChecked={needsSignOff} data-testid="flow-needs-sign-off" />
              This job needs the supervisor&apos;s approval and the technician&apos;s &quot;work done&quot;
            </label>
            <div className="sm:col-span-2">
              <SubmitButton label="Save" pendingLabel="Saving…" className={secondary} />
            </div>
          </form>
          <datalist id="flow-staff-names">
            {staff.map((p) => <option key={p.id} value={p.fullName} />)}
          </datalist>
        </details>
      ) : null}
    </section>
  );
}
