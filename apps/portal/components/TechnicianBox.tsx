import { SubmitButton } from '@/components/SubmitButton';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';
import { acceptTechnicianAssignmentFormAction, assignTechnicianFormAction, rejectTechnicianAssignmentFormAction } from '@/lib/actions/workshop-form-handlers';
import { firstName, technicianStatusWords } from '@/lib/workshop/on-behalf';

export type TechnicianOption = { id: string; fullName: string; department: string | null; jobTitle: string | null; verified: boolean };

const input = 'w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
const primary = 'min-h-11 w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)] px-4 py-2 text-sm font-semibold text-white hover:opacity-90';
const secondary = 'min-h-11 w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-4 py-2 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]';

/** "Technician: Musa Bello, waiting to accept" — the one line used in the main area and the sidebar. */
export function technicianLine(name: string | null | undefined, status: string | null | undefined): string {
  return name ? `${name}, ${technicianStatusWords(status, true)}` : technicianStatusWords(null, false);
}

/**
 * The job's technician, in one place (the right sidebar): who it is and where
 * they stand, a "Change" link, and — while they have not answered — Accept
 * and Decline. The technician answers for themselves; Front Desk (acting
 * supervisor) or the MD answers for them in one tap ("Accept for Musa").
 * Picking is always from the staff records, never typed.
 */
export function TechnicianBox({
  jobCardId,
  technician,
  acceptance,
  declinedNote,
  viewerIsTechnician,
  mayRun,
  staff,
  changing,
  finished,
}: {
  jobCardId: string;
  technician: { id: string; fullName: string; verified: boolean } | null;
  acceptance: string | null;
  declinedNote: string | null;
  viewerIsTechnician: boolean;
  mayRun: boolean;
  staff: TechnicianOption[];
  changing: boolean;
  finished: boolean;
}) {
  const waiting = Boolean(technician) && acceptance === 'PENDING';
  const mayAnswer = waiting && !finished && (viewerIsTechnician || mayRun);
  const forWho = technician && !viewerIsTechnician ? ` for ${firstName(technician.fullName)}` : '';
  const showPicker = mayRun && !finished && (!technician || changing);
  return (
    <section id="technician" data-testid="technician-box" className="h-fit scroll-mt-24 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5">
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm text-[var(--ejo-text)]" data-testid="technician-line">
          <span className="font-semibold">Technician:</span> {technicianLine(technician?.fullName, acceptance)}
        </p>
        {mayRun && !finished && technician && !changing ? (
          <a href={`/workshop/job-cards/${jobCardId}?technician=change#technician`} className="shrink-0 text-sm font-medium text-[var(--ejo-primary)] hover:underline" data-testid="technician-change">Change</a>
        ) : null}
      </div>
      {technician && !technician.verified ? (
        <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">No login: answered and told at the desk.</p>
      ) : null}
      {!technician && declinedNote ? <p className="mt-1 text-xs text-[var(--ejo-warning)]">{declinedNote}</p> : null}

      {mayAnswer && !changing ? (
        <div className="mt-3 space-y-2" data-testid="technician-answer">
          <form action={acceptTechnicianAssignmentFormAction}>
            <FormPendingOverlay />
            <input type="hidden" name="jobCardId" value={jobCardId} />
            <SubmitButton label={`Accept${forWho}`} pendingLabel="Saving…" className={primary} />
          </form>
          <details>
            <summary className="cursor-pointer text-xs font-medium text-[var(--ejo-text-muted)] hover:text-[var(--ejo-text)]">Decline{forWho}</summary>
            <form action={rejectTechnicianAssignmentFormAction} className="mt-2 space-y-2">
              <FormPendingOverlay />
              <input type="hidden" name="jobCardId" value={jobCardId} />
              <label htmlFor="technician-decline-reason" className="block text-xs font-medium text-[var(--ejo-text-muted)]">Reason (optional)</label>
              <input id="technician-decline-reason" name="reason" maxLength={300} placeholder="e.g. On leave this week" className={input} />
              <SubmitButton label={`Decline${forWho}`} pendingLabel="Saving…" className={secondary} />
            </form>
          </details>
        </div>
      ) : null}

      {showPicker ? (
        <form action={assignTechnicianFormAction} className="mt-3 space-y-2" data-testid="technician-pick">
          <FormPendingOverlay />
          <input type="hidden" name="jobCardId" value={jobCardId} />
          <label htmlFor="technician-pick" className="block text-xs font-medium text-[var(--ejo-text-muted)]">{technician ? 'Change the technician' : 'Choose the technician'}</label>
          <select data-search="person" id="technician-pick" name="technicianId" required={!technician} defaultValue={technician?.id ?? ''} className={input}>
            <option value="">{technician ? 'No technician for now' : 'Search the staff list…'}</option>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>{s.fullName}{s.jobTitle || s.department ? ` (${[s.jobTitle, s.department].filter(Boolean).join(', ')})` : ''}</option>
            ))}
          </select>
          <SubmitButton label={technician ? 'Save' : 'Assign'} pendingLabel="Saving…" className={secondary} />
          {technician ? <a href={`/workshop/job-cards/${jobCardId}#technician`} className="block text-center text-xs text-[var(--ejo-text-muted)] hover:underline">Cancel</a> : null}
        </form>
      ) : null}
    </section>
  );
}
