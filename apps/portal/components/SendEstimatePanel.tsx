'use client';

import { SavingContext, noAnswerWords, useSave, type NoAnswer } from '@/components/useSave';
import { sendEstimateAction, type SendEstimateState } from '@/lib/actions/workshop-form-handlers';
import { SubmitButton } from './SubmitButton';
import { SharePdfActions } from './SharePdfActions';

/** The request did not reach the server: nothing was saved or sent. */
const notSent = (why: NoAnswer): SendEstimateState => ({ ok: false, message: noAnswerWords(why) });

/**
 * "Send estimate" on the Job Card: one step. The press emails the estimate
 * to the customer with its PDF attached, and WhatsApp is offered right
 * here: "Share PDF on WhatsApp" on a phone (the real PDF through the share
 * sheet), "Open WhatsApp" (the written message with the same approval link
 * and a secure link to the PDF) and "Download PDF". Free: the colleague
 * sends the WhatsApp message from their own phone.
 *
 * It stays in one place on the page before and after sending, so what was
 * just sent is still shown when the page refreshes.
 *
 *   notifiedOn  when the customer was told (already formatted), or null
 *   maySend     this person may send it (the Job Card's opener)
 *   hasEmail    the customer has an email address on file
 */
export function SendEstimatePanel({ jobCardId, notifiedOn, maySend, hasEmail, intro }: { jobCardId: string; notifiedOn: string | null; maySend: boolean; hasEmail: boolean; intro: string }) {
  const { state, pending, onSubmit, fallback } = useSave<SendEstimateState>(sendEstimateAction, null, notSent);
  const sent = state?.ok ? state : null;
  if (!notifiedOn && !maySend && !sent) return null;
  return (
    <div className="mt-4 space-y-2 border-t border-[var(--ejo-border)] pt-4" data-testid="send-estimate-panel">
      {!notifiedOn && !sent ? (
        <SavingContext.Provider value={pending}>
          <form action={fallback} onSubmit={onSubmit}>
            <input type="hidden" name="jobCardId" value={jobCardId} />
            <p className="mb-2 text-xs text-[var(--ejo-text-muted)]">
              {intro} {hasEmail ? 'It is emailed with the PDF attached, and you can send it on WhatsApp in the same step.' : 'There is no email address on file, so nothing is emailed: you can send it on WhatsApp in the same step.'}
            </p>
            <SubmitButton
              label="Send estimate"
              pendingLabel="Sending…"
              className="min-h-10 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)] px-4 py-2 text-sm font-medium text-white hover:opacity-90"
            />
          </form>
        </SavingContext.Provider>
      ) : null}
      {state && !state.ok ? <p role="alert" className="text-xs text-[var(--ejo-error)]">{state.message}</p> : null}
      {sent ? (
        <div className="space-y-2 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-success)]/40 bg-[var(--ejo-success)]/10 px-3 py-2" data-testid="estimate-sent">
          <p role="status" className="text-xs text-[var(--ejo-text)]">
            {sent.emailed ? 'Emailed to the customer with the estimate PDF attached.' : hasEmail ? 'The email could not be sent just now. Send it on WhatsApp below, or use “Send approval link” to email it again.' : 'Not emailed: there is no email address on file for this customer.'}
            {' '}
            {sent.whatsAppUrl ? 'Now send it on WhatsApp too:' : 'There is no mobile number WhatsApp can take on file, so there is no WhatsApp message. You can still download the PDF.'}
          </p>
          <SharePdfActions key={sent.at} doc={{ kind: 'ESTIMATE', id: jobCardId }} whatsAppUrl={sent.whatsAppUrl} testId="send-estimate" />
        </div>
      ) : null}
      {notifiedOn ? <p className="text-xs text-[var(--ejo-text-muted)]">Customer notified on {notifiedOn}.</p> : null}
    </div>
  );
}
