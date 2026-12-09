'use client';

import { SavingContext, noAnswerWords, useSave, type NoAnswer } from '@/components/useSave';
import { sendEstimateRevisionToCustomerAction, type RevisionSendState } from '@/lib/actions/estimate-revisions-form-handlers';
import { SubmitButton } from './SubmitButton';

/** The request did not reach the server: nothing was saved or sent. */
const notSent = (why: NoAnswer): RevisionSendState => ({ ok: false, message: noAnswerWords(why), at: Date.now() });

/**
 * "Send to the customer" for an MD-approved revision: emails the secure link
 * and offers the one-tap WhatsApp message, with the same link, for Front
 * Desk to send from their own phone. The link is shown only here, once.
 */
export function RevisionSendPanel({ revisionId, sentBefore }: { revisionId: string; sentBefore: boolean }) {
  const { state, pending, onSubmit, fallback } = useSave<RevisionSendState>(sendEstimateRevisionToCustomerAction, null, notSent);
  return (
    <div className="space-y-2" data-testid="revision-send">
      <SavingContext.Provider value={pending}>
        <form action={fallback} onSubmit={onSubmit}>
          <input type="hidden" name="revisionId" value={revisionId} />
          <SubmitButton
            label={sentBefore ? 'Send it to the customer again' : 'Send it to the customer'}
            pendingLabel="Sending…"
            className="inline-flex min-h-11 items-center justify-center rounded-full bg-[var(--ejo-primary)] px-4 text-sm font-semibold text-white"
          />
        </form>
      </SavingContext.Provider>
      {state ? <p role={state.ok ? 'status' : 'alert'} className={`text-sm ${state.ok ? 'text-[var(--ejo-text)]' : 'text-[var(--ejo-error)]'}`}>{state.message}</p> : null}
      {state?.ok && state.whatsAppUrl ? (
        <a key={state.at} href={state.whatsAppUrl} target="_blank" rel="noopener noreferrer" data-testid="revision-whatsapp"
          className="inline-flex min-h-11 items-center rounded-full bg-[var(--ejo-success)] px-4 text-sm font-semibold text-white hover:opacity-90">
          Send on WhatsApp
        </a>
      ) : null}
    </div>
  );
}
