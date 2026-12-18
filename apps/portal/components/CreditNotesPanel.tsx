import type { CreditNoteRow } from '@/lib/actions/credit-notes';
import { approveCreditNoteFormAction, declineCreditNoteFormAction, requestCreditNoteFormAction } from '@/lib/actions/credit-notes-form-handlers';
import { formatDateTime } from '@/lib/utils/format-date';
import { SubmitButton } from './SubmitButton';
import { FormPendingOverlay } from './FormPendingOverlay';
import { SaveForm } from '@/components/SaveForm';

const naira = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const STATUS: Record<string, string> = { REQUESTED: 'Waiting for the MD', APPROVED: 'Approved', DECLINED: 'Declined' };
const input = 'w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
const small = 'inline-flex min-h-10 items-center rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 text-xs font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]';

/**
 * Credit notes on an issued invoice. The invoice itself never changes: a
 * correction is a credit note, asked for by Front Desk or the MD and
 * approved only by the MD. Approved ones lower what the customer owes.
 */
export function CreditNotesPanel({ jobCardId, invoiceId, rows, mayAsk, mayApprove, credited, left }: {
  jobCardId: string; invoiceId: string; rows: CreditNoteRow[]; mayAsk: boolean; mayApprove: boolean; credited: number; left: number;
}) {
  if (rows.length === 0 && !mayAsk) return null;
  return (
    <div className="mt-4 border-t border-[var(--ejo-border)] pt-4" data-testid="credit-notes">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--ejo-text-muted)]">Corrections (credit notes)</h3>
      <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">{mayApprove ? 'An issued invoice is never changed. To correct it, raise a credit note, then approve it here.' : 'An issued invoice is never changed. To correct it, ask for a credit note; only the MD can approve it.'}</p>
      {rows.length > 0 ? (
        <ul className="mt-3 space-y-2">
          {rows.map((r) => (
            <li key={r.id} className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] p-3 text-sm" data-testid="credit-note">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[var(--ejo-text)]">{r.number ?? 'Not numbered yet'} · {naira(r.amount)}</span>
                <span className="text-xs text-[var(--ejo-text-muted)]" data-testid="credit-note-status">{STATUS[r.status] ?? r.status}</span>
              </div>
              <p className="mt-1 text-[var(--ejo-text)]">{r.reason}</p>
              <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">
                Asked for by {r.requestedByName ?? 'a colleague'} on {formatDateTime(r.requestedAt)}
                {r.decidedAt ? ` · ${r.status === 'APPROVED' ? 'approved' : 'declined'} by ${r.decidedByName ?? 'the MD'} on ${formatDateTime(r.decidedAt)}` : ''}
              </p>
              {r.declineNote ? <p className="mt-1 text-xs text-[var(--ejo-error)]">Why it was declined: {r.declineNote}</p> : null}
              {r.status === 'REQUESTED' && mayApprove ? (
                <div className="mt-2 flex flex-wrap items-end gap-2">
                  <SaveForm action={approveCreditNoteFormAction}>
                    <FormPendingOverlay />
                    <input type="hidden" name="jobCardId" value={jobCardId} />
                    <input type="hidden" name="creditNoteId" value={r.id} />
                    <SubmitButton label="Approve" pendingLabel="Approving…" className="inline-flex min-h-10 items-center rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-3 text-xs font-semibold text-white" />
                  </SaveForm>
                  <SaveForm action={declineCreditNoteFormAction} className="flex flex-wrap items-end gap-2">
                    <FormPendingOverlay />
                    <input type="hidden" name="jobCardId" value={jobCardId} />
                    <input type="hidden" name="creditNoteId" value={r.id} />
                    <label className="text-xs text-[var(--ejo-text-muted)]">Why decline?
                      <input name="note" required minLength={3} maxLength={300} className={`${input} mt-1`} />
                    </label>
                    <SubmitButton label="Decline" pendingLabel="Declining…" className={small} />
                  </SaveForm>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {credited > 0 ? <p className="mt-2 text-sm text-[var(--ejo-text)]" data-testid="credit-notes-total">Credited so far: {naira(credited)}</p> : null}
      {mayAsk && left > 0 ? (
        <details className="mt-3">
          <summary className="cursor-pointer text-sm font-medium text-[var(--ejo-primary)]" data-testid="credit-note-ask-open">{mayApprove ? 'Raise a credit note' : 'Ask for a credit note'}</summary>
          <SaveForm action={requestCreditNoteFormAction} className="mt-2 grid gap-2 sm:grid-cols-[10rem_1fr_auto] sm:items-end" data-testid="credit-note-ask">
            <FormPendingOverlay />
            <input type="hidden" name="jobCardId" value={jobCardId} />
            <input type="hidden" name="invoiceId" value={invoiceId} />
            <label className="text-xs text-[var(--ejo-text-muted)]">Amount (₦)
              <input name="amount" inputMode="decimal" required className={`${input} mt-1`} placeholder={`Up to ${naira(left)}`} />
            </label>
            <label className="text-xs text-[var(--ejo-text-muted)]">What is wrong on the invoice?
              <input name="reason" required minLength={3} maxLength={300} className={`${input} mt-1`} />
            </label>
            {/* The MD's request waits to be approved on its row (it is not approved at once), so the MD's button says "Raise"; everyone else sends it to the MD. */}
            <SubmitButton label={mayApprove ? 'Raise credit note' : 'Send to the MD'} pendingLabel={mayApprove ? 'Raising…' : 'Sending…'} className={small} />
          </SaveForm>
        </details>
      ) : null}
    </div>
  );
}
