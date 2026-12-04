'use client';

import { useState, useTransition } from 'react';
import { emailFleetReport, type FleetSent } from '@/lib/actions/fleet';
import { PERIOD_PRESETS, type PeriodPreset } from '@/lib/fleet';
import { SharePdfActions } from '@/components/SharePdfActions';

const field = 'min-h-10 w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
const plain = 'inline-flex min-h-10 items-center rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 py-2 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]';

/**
 * The fleet report for a chosen period: download it as a PDF or as Excel,
 * email both to the fleet contact, or (on a phone) share the PDF straight
 * into WhatsApp. The files are made when asked for, from today's records.
 */
export function FleetReportPanel({ customerId, fleetName, contact, today }: { customerId: string; fleetName: string; contact: { name: string; email: string | null }; today: string }) {
  const [preset, setPreset] = useState<PeriodPreset>('this-month');
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  const [state, setState] = useState<FleetSent | null>(null);
  const [pending, start] = useTransition();

  const custom = preset === 'custom';
  const query = custom ? `preset=custom&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}` : `preset=${preset}`;
  const base = `/api/fleet/${encodeURIComponent(customerId)}/report?${query}`;
  const email = () => start(async () => setState(await emailFleetReport(customerId, custom ? { preset, from, to } : { preset })));

  return (
    <div className="space-y-3" data-testid="fleet-report">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor="fleet-report-period" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Period</label>
          <select id="fleet-report-period" value={preset} onChange={(e) => { setPreset(e.target.value as PeriodPreset); setState(null); }} className={field}>
            {PERIOD_PRESETS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
          </select>
        </div>
        {custom ? (
          <>
            <div>
              <label htmlFor="fleet-report-from" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">From</label>
              <input id="fleet-report-from" type="date" value={from} max={to || today} onChange={(e) => { setFrom(e.target.value); setState(null); }} className={field} />
            </div>
            <div>
              <label htmlFor="fleet-report-to" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">To</label>
              <input id="fleet-report-to" type="date" value={to} max={today} onChange={(e) => { setTo(e.target.value); setState(null); }} className={field} />
            </div>
          </>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <a href={`${base}&format=xlsx`} download data-testid="fleet-report-excel" className={plain}>Download Excel</a>
        <button type="button" onClick={email} disabled={pending || !contact.email} data-testid="fleet-report-email" className="inline-flex min-h-10 items-center rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-semibold text-white shadow-sm hover:opacity-95 disabled:opacity-60">
          {pending ? 'Sending…' : `Email to ${contact.name}`}
        </button>
      </div>
      {/* The PDF: shared as a file on a phone, downloaded everywhere. */}
      <SharePdfActions
        key={query}
        address={{ view: `${base}&format=pdf`, download: `${base}&format=pdf&download=1` }}
        whatsAppUrl={null}
        message={`Fleet report for ${fleetName}.`}
        testId="fleet-report"
      />
      {!contact.email ? <p className="text-xs text-[var(--ejo-text-muted)]">There is no email address on file for this fleet, so the report cannot be emailed from here. Download it, or add a fleet contact on the customer’s page.</p> : null}
      {state ? <p role={state.ok ? 'status' : 'alert'} className={`text-sm ${state.ok ? 'text-[var(--ejo-text)]' : 'text-[var(--ejo-error)]'}`}>{state.ok ? state.note : state.message}</p> : null}
    </div>
  );
}
