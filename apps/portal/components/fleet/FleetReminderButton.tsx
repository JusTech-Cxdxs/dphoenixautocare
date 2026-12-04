'use client';

import { useState, useTransition } from 'react';
import { sendFleetServiceReminder, type FleetSent } from '@/lib/actions/fleet';

/**
 * "Send service reminder" on a fleet's page: one message to the fleet
 * contact naming every vehicle due or overdue. It is emailed when the
 * contact has an email address; the same words come back as a WhatsApp
 * message the colleague sends from their own phone ("Open WhatsApp").
 */
export function FleetReminderButton({ customerId, vehicles, contactName }: { customerId: string; vehicles: number; contactName: string }) {
  const [state, setState] = useState<FleetSent | null>(null);
  const [pending, start] = useTransition();
  const send = () => start(async () => setState(await sendFleetServiceReminder(customerId)));
  const done = state?.ok === true;
  return (
    <div className="space-y-2" data-testid="fleet-reminder">
      <button
        type="button"
        onClick={send}
        disabled={pending || done}
        className="inline-flex min-h-10 items-center rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-semibold text-white shadow-sm hover:opacity-95 disabled:opacity-60"
      >
        {pending ? 'Sending…' : done ? 'Reminder sent' : `Send service reminder (${vehicles} ${vehicles === 1 ? 'vehicle' : 'vehicles'})`}
      </button>
      {!state ? <p className="text-xs text-[var(--ejo-text-muted)]">One message to {contactName}, naming each vehicle and when it is due.</p> : null}
      {state ? <p role={state.ok ? 'status' : 'alert'} className={`text-sm ${state.ok ? 'text-[var(--ejo-text)]' : 'text-[var(--ejo-error)]'}`}>{state.ok ? state.note : state.message}</p> : null}
      {state?.ok && state.whatsAppUrl ? (
        <a
          href={state.whatsAppUrl}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="fleet-reminder-whatsapp"
          className="inline-flex min-h-9 items-center rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)] px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"
        >
          Open WhatsApp
        </a>
      ) : null}
    </div>
  );
}
