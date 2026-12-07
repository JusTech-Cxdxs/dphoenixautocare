'use client';

import { useActionState } from 'react';
import { emailPaymentReminderAction, whatsAppPaymentReminderAction, type ReminderActionState } from '@/lib/actions/receivables';
import { SubmitButton } from '@/components/SubmitButton';

const btn = 'inline-flex min-h-10 items-center justify-center rounded-full px-4 text-sm font-semibold';

/**
 * Stage 5: "Email reminder" and "Remind on WhatsApp" for one invoice on
 * Owed and overdue. Each is logged on the invoice with who sent it. The
 * WhatsApp one is two taps, so it works on phones and past pop-up blockers:
 * the press logs it and writes the message, then "Open WhatsApp" sends it
 * from the MD's own phone.
 */
export function ReminderButtons({ invoiceId, canEmail, canWhatsApp }: { invoiceId: string; canEmail: boolean; canWhatsApp: boolean }) {
  const [mail, mailAction] = useActionState<ReminderActionState, FormData>(emailPaymentReminderAction, null);
  const [wa, waAction] = useActionState<ReminderActionState, FormData>(whatsAppPaymentReminderAction, null);
  return (
    <div className="space-y-2" data-testid="reminder-buttons">
      <div className="flex flex-wrap gap-2">
        {canEmail ? (
          <form action={mailAction}>
            <input type="hidden" name="invoiceId" value={invoiceId} />
            <SubmitButton label="Email reminder" pendingLabel="Sending…" className={`${btn} border border-[var(--ejo-border)] text-[var(--ejo-text)] hover:border-[var(--ejo-primary)]`} />
          </form>
        ) : null}
        {canWhatsApp ? (
          wa?.ok && wa.whatsAppUrl ? (
            <a key={wa.at} href={wa.whatsAppUrl} target="_blank" rel="noopener noreferrer" data-testid="reminder-whatsapp-open" className={`${btn} bg-[var(--ejo-success)] text-white hover:opacity-90`}>
              Open WhatsApp
            </a>
          ) : (
            <form action={waAction}>
              <input type="hidden" name="invoiceId" value={invoiceId} />
              <SubmitButton label="Remind on WhatsApp" pendingLabel="Preparing…" className={`${btn} bg-[var(--ejo-success)] text-white hover:opacity-90`} />
            </form>
          )
        ) : null}
      </div>
      {mail ? <p role={mail.ok ? 'status' : 'alert'} className={`text-xs ${mail.ok ? 'text-[var(--ejo-text-muted)]' : 'text-[var(--ejo-error)]'}`} data-testid="reminder-email-result">{mail.message}</p> : null}
      {wa ? <p role={wa.ok ? 'status' : 'alert'} className={`text-xs ${wa.ok ? 'text-[var(--ejo-text-muted)]' : 'text-[var(--ejo-error)]'}`} data-testid="reminder-whatsapp-result">{wa.message}</p> : null}
      {!canEmail && !canWhatsApp ? <p className="text-xs text-[var(--ejo-text-muted)]">No email address or WhatsApp number on file: call the customer, and add their details on their page.</p> : null}
    </div>
  );
}
