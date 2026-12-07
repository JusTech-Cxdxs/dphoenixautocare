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

type Staff = { id: string; fullName: string; department: string | null; jobTitle?: string | null; hasLogin: boolean };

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
  'flow-inspection': 'The examination is recorded.',
  'flow-inspection-skipped': 'The examination is skipped. The reason is in the job history.',
  'flow-people': 'Saved.',
  'flow-signed': 'Recorded on their behalf. The reason is in the job history.',
  'flow-work': 'Work in progress.',
  'flow-ready': 'Ready for collection. The invoice is issued.',
  'flow-collected': 'Released to the customer.',
  'technician-saved': 'Technician saved.',
  'technician-accepted': 'Accepted. It is in the job history.',
  'technician-declined': 'Declined. The job has no technician now: choose another.',
  'check-in-done': 'Check-in signed. The customer can see it in their portal.',
  'check-in-done-sent': 'Check-in signed. The customer has their copy by email and in their portal.',
};

/**
 * The job's timeline on the job card (Checked in → Examined → Estimate →
 * Approved → Work in progress → QC → Ready → Released) and, for the person
 * running the job (Front Desk or the MD), ONE action: the one for the step
 * that is next. Nothing is repeated elsewhere on the page; moving a job to
 * another step is the "Move to another step" link beside the status.
 * People are always picked from the staff records, never typed.
 */
export function JobFlowPanel({
  jobCardId,
  status,
  steps,
  runsAlone,
  staff,
  needsSignOff,
  supervisorStaffId,
  hasTechnician,
  onCredit,
}: {
  jobCardId: string;
  status: string;
  steps: FlowStep[];
  runsAlone: boolean;
  staff: Staff[];
  needsSignOff: boolean;
  supervisorStaffId: string | null;
  hasTechnician: boolean;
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
  const staffSelect = (id: string, name: string, text: string, required: boolean, defaultValue = '') => (
    <div>
      <label htmlFor={id} className={label}>{text}</label>
      <select data-search="person" id={id} name={name} required={required} defaultValue={defaultValue} className={input}>
        <option value="">{required ? 'Choose from the staff list…' : 'Nobody'}</option>
        {staff.map((p) => <option key={p.id} value={p.id}>{p.fullName}{p.jobTitle || p.department ? ` (${[p.jobTitle, p.department].filter(Boolean).join(', ')})` : ''}</option>)}
      </select>
    </div>
  );

  const action = (s: FlowStep): React.ReactNode => {
    if (!runsAlone || finished || s.state !== 'current') return null;
    switch (s.key as FlowStepKey) {
      case 'inspection':
        return (
          <div className="mt-2 space-y-2">
            <form action={recordInspectionFormAction} className="space-y-2" data-testid="flow-inspection-record">
              {hidden('i1')}
              {staffSelect('flow-inspected-by', 'byStaffId', 'Examined by', true)}
              <div>
                <label htmlFor="flow-inspection-notes" className={label}>What was found (optional)</label>
                <textarea id="flow-inspection-notes" name="notes" rows={2} maxLength={2000} className={input} />
              </div>
              <SubmitButton label="Examined" pendingLabel="Saving…" className={primary} />
            </form>
            <details>
              <summary className="cursor-pointer text-xs font-medium text-[var(--ejo-brand)]">Skip the examination</summary>
              <form action={skipInspectionFormAction} className="mt-2 space-y-2" data-testid="flow-inspection-skip">
                {hidden('i2')}
                {reasonField('flow-inspection-skip-reason', true, 'Reason for skipping')}
                <SubmitButton label="Skip the examination" pendingLabel="Saving…" className={secondary} />
              </form>
            </details>
          </div>
        );
      case 'estimate':
        return <a href="#estimate" className={`mt-2 inline-block ${primary}`}>{s.detail === 'Ready to send to the customer' ? 'Send the estimate to the customer' : 'Go to the estimate'}</a>;
      case 'approved':
        return <a href="#estimate" className={`mt-2 inline-block ${secondary}`}>Record the customer&apos;s approval</a>;
      case 'supervisor':
      case 'technician':
        return (
          <form action={signOffOnBehalfFormAction} className="mt-2 space-y-2" data-testid={`flow-sign-${s.key}`}>
            {hidden('s1')}
            <input type="hidden" name="who" value={s.key} />
            {reasonField(`flow-sign-${s.key}-reason`, true, 'Short reason (kept in the job history)')}
            <SubmitButton label={s.key === 'supervisor' ? 'Approve for the supervisor' : 'Work done, for the technician'} pendingLabel="Saving…" className={primary} />
          </form>
        );
      case 'work':
        if (!beforeWork) return null;
        return (
          <form action={startWorkFormAction} className="mt-2 space-y-2" data-testid="flow-start-work">
            {hidden('w1')}
            {/* Starting before the system has the customer's answer (or the deposit) skips a step: the reason is kept in the job history. */}
            {reasonField('flow-work-reason', true, "Reason (kept in the job history), e.g. the customer approved by phone")}
            <SubmitButton label="Start the work" pendingLabel="Saving…" className={primary} />
          </form>
        );
      case 'qc':
      case 'ready':
        if (!working) return null;
        return (
          <form action={markReadyFormAction} className="mt-2 space-y-2" data-testid="flow-ready">
            {hidden('r1')}
            <SubmitButton label="Work checked: ready for collection" pendingLabel="Saving…" className={primary} />
          </form>
        );
      case 'collected':
        if (!['READY_FOR_COLLECTION', 'CLOSED'].includes(status)) return null;
        return (
          <form action={collectAndCloseFormAction} className="mt-2 space-y-2" data-testid="flow-collect">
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
            <SubmitButton label="Release the vehicle" pendingLabel="Releasing…" className={primary} />
          </form>
        );
      default:
        return null;
    }
  };

  return (
    <section id="job-flow" data-testid="job-flow" className="scroll-mt-20 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-6">
      <h2 className="text-lg font-semibold">Job timeline</h2>
      <ol className="mt-4 space-y-3">
        {steps.map((s, i) => (
          <li key={s.key} data-testid="job-flow-step" data-step={s.key} data-state={s.state} className="flex gap-3">
            <span aria-hidden className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${STATE_STYLE[s.state]}`}>
              {s.underWay ? '…' : s.state === 'done' ? '✓' : s.state === 'skipped' ? '–' : i + 1}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">
                {s.label} <span className="ml-1 text-xs font-normal text-[var(--ejo-text-muted)]">{s.underWay ? 'Under way' : STATE_WORD[s.state]}{s.at ? ` · ${formatDateTime(s.at)}` : ''}</span>
              </p>
              {s.detail ? <p className="text-xs text-[var(--ejo-text-muted)]">{s.detail}</p> : null}
              {action(s)}
            </div>
          </li>
        ))}
      </ol>

      {runsAlone && !finished ? (
        <details className="mt-4 border-t border-[var(--ejo-border)] pt-4" open={needsSignOff && !supervisorStaffId}>
          <summary className="cursor-pointer text-sm font-medium">Supervisor sign-off steps</summary>
          <form action={setJobPeopleFormAction} className="mt-3 grid gap-3 sm:grid-cols-2" data-testid="flow-people">
            <input type="hidden" name="jobCardId" value={jobCardId} />
            {staffSelect('flow-supervisor', 'supervisorStaffId', 'Supervisor', false, supervisorStaffId ?? '')}
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <input type="checkbox" name="needsSignOff" defaultChecked={needsSignOff} data-testid="flow-needs-sign-off" />
              This job needs the supervisor&apos;s approval and the technician&apos;s &quot;work done&quot;
            </label>
            {needsSignOff || hasTechnician ? null : <p className="text-xs text-[var(--ejo-text-muted)] sm:col-span-2">The technician&apos;s step uses the technician assigned on this job.</p>}
            <div className="sm:col-span-2">
              <SubmitButton label="Save" pendingLabel="Saving…" className={secondary} />
            </div>
          </form>
        </details>
      ) : null}
    </section>
  );
}
