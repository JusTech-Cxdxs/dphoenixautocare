import Link from 'next/link';
import type { ReworkView } from '@/lib/actions/rework';
import { decideReworkFormAction, startFreeReworkFormAction } from '@/lib/actions/rework';
import { SubmitButton } from '@/components/SubmitButton';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';
import { SaveForm } from '@/components/SaveForm';
import { formatDateTimeCompact } from '@/lib/utils/format-date';

const naira = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pill = 'relative flex min-h-11 cursor-pointer items-center gap-2 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 text-sm text-[var(--ejo-text)] has-[:checked]:border-[var(--ejo-primary)] has-[:checked]:bg-[var(--ejo-primary)]/10';

/**
 * Stage 5: rework (comeback) on the job card. On a rework: which job it
 * came back from, a flag when that job is not fully paid, and the MD's
 * decision (free or charged). On a finished job: the comebacks opened after
 * it, and "Open a rework" for Front Desk or the MD.
 */
export function ReworkPanel({ jobCardId, v }: { jobCardId: string; v: ReworkView }) {
  if (!v.original && v.comebacks.length === 0 && !v.mayOpenRework) return null;
  return (
    <section id="rework" className="mb-6 scroll-mt-20 space-y-3" data-testid="rework-panel">
      {v.original ? (
        <div className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-warning)]/50 bg-[var(--ejo-warning)]/10 p-4" data-testid="rework-of">
          <p className="text-sm font-semibold text-[var(--ejo-text)]">
            Rework (comeback) of <Link href={`/workshop/job-cards/${v.original.id}`} prefetch={false} className="text-[var(--ejo-primary)] hover:underline">job card {v.original.jobNumber}</Link>
          </p>
          {v.original.unpaid ? (
            <p className="mt-1 text-sm font-semibold text-[var(--ejo-error)]" role="alert" data-testid="rework-original-unpaid">
              The original job is not fully paid{v.original.owed !== null ? `: ${naira(v.original.owed)} is still owed on it` : ''}. The MD has been told.
            </p>
          ) : <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">The original job is fully paid.</p>}
          {v.charge ? (
            <p className="mt-2 text-sm text-[var(--ejo-text)]" data-testid="rework-decision">
              <span className="font-semibold">{v.chargeLabel}</span>
              {v.decidedBy ? ` · decided by ${v.decidedBy}` : ''}{v.decidedAt ? `, ${formatDateTimeCompact(v.decidedAt)}` : ''}
              {v.note ? <span className="block text-xs text-[var(--ejo-text-muted)]">“{v.note}”</span> : null}
            </p>
          ) : (
            <p className="mt-2 text-sm text-[var(--ejo-text)]" data-testid="rework-undecided">Waiting for the MD: free or charged? The invoice is issued once this is decided.</p>
          )}
          {v.mayStartFree ? (
            <SaveForm action={startFreeReworkFormAction} className="mt-3 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-success)]/40 bg-[var(--ejo-success)]/10 p-3" data-testid="rework-start-free">
              <input type="hidden" name="jobCardId" value={jobCardId} />
              <p className="text-sm text-[var(--ejo-text)]">This rework is free, so the customer has nothing to approve. Start the work now: no estimate is sent and nothing is charged.</p>
              <SubmitButton label="Start the work (no customer approval needed)" pendingLabel="Starting…" testId="rework-start-free-button" className="mt-2 inline-flex min-h-11 items-center rounded-full bg-[var(--ejo-success)] px-4 text-sm font-semibold text-white" />
            </SaveForm>
          ) : null}
          {v.startedFree ? <p className="mt-2 text-xs text-[var(--ejo-text-muted)]" data-testid="rework-started-free">The work started as a free rework, without asking the customer: they have approved no price.</p> : null}
          {/* Charged is offered only when the server would accept it (never above what the customer agreed to); otherwise, why not. */}
          {v.mayDecide && !v.mayCharge && v.chargeRefusal ? <p className="mt-2 text-xs text-[var(--ejo-text-muted)]" data-testid="rework-charge-refused">{v.chargeRefusal}</p> : null}
          {v.mayDecide && (v.mayCharge || v.charge !== 'FREE') ? (
            <SaveForm action={decideReworkFormAction} className="relative mt-3 space-y-2" data-testid="rework-decide">
              <FormPendingOverlay />
              <input type="hidden" name="jobCardId" value={jobCardId} />
              <fieldset>
                <legend className="mb-1 text-xs font-medium text-[var(--ejo-text-muted)]">{v.charge ? 'Change the decision (until the invoice is issued)' : 'Your decision'}</legend>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <label className={pill}><input type="radio" name="charge" value="FREE" required defaultChecked={v.charge === 'FREE'} data-testid="rework-free" /> Free (our workmanship)</label>
                  {v.mayCharge ? <label className={pill}><input type="radio" name="charge" value="CHARGED" required defaultChecked={v.charge === 'CHARGED'} data-testid="rework-charged" /> Charged to the customer</label> : null}
                </div>
                {v.mayCharge && v.chargeAsksAgain ? <p className="mt-1 text-[11px] text-[var(--ejo-text-muted)]" data-testid="rework-charge-asks-again">The customer approved a lower price. Charged sets that approval aside: they are asked again at the full price before the work starts.</p> : null}
              </fieldset>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Note (optional)</span>
                <input name="note" maxLength={300} className="w-full min-h-11 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] px-3 text-sm text-[var(--ejo-text)]" placeholder="For example: same fault, our fitting" data-testid="rework-note" />
              </label>
              <p className="text-[11px] text-[var(--ejo-text-muted)]">Free makes every line “Covered by us (no charge)”. Saved with your name in the activity history.</p>
              <SubmitButton label="Save decision" pendingLabel="Saving…" className="inline-flex min-h-11 items-center rounded-full bg-[var(--ejo-primary)] px-4 text-sm font-semibold text-white" />
            </SaveForm>
          ) : null}
        </div>
      ) : null}
      {v.comebacks.length || v.mayOpenRework ? (
        <div className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 text-sm" data-testid="rework-comebacks">
          {v.comebacks.length ? (
            <p className="text-[var(--ejo-text)]">
              Came back as rework:{' '}
              {v.comebacks.map((c, i) => (
                <span key={c.id}>{i ? ', ' : ''}<Link href={`/workshop/job-cards/${c.id}`} prefetch={false} className="font-medium text-[var(--ejo-primary)] hover:underline">job card {c.jobNumber}</Link>{c.charge === 'FREE' ? ' (free)' : c.charge === 'CHARGED' ? ' (charged)' : ' (not decided yet)'}</span>
              ))}
            </p>
          ) : null}
          {v.mayOpenRework ? (
            <p className={v.comebacks.length ? 'mt-2' : ''}>
              <Link href={`/workshop/job-cards?rework=${jobCardId}#open-job-card`} prefetch={false} className="inline-flex min-h-11 items-center rounded-full border border-[var(--ejo-border)] px-4 font-medium text-[var(--ejo-text)] hover:border-[var(--ejo-primary)]" data-testid="open-rework">
                Open a rework (comeback) for this job
              </Link>
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
