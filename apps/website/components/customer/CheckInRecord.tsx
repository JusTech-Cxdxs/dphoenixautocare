import type { CustomerCheckIn } from '@/lib/customer-portal/check-in';
import { TermsBlock } from '@/components/customer/TermsBlock';

const fmt = (d: Date) => new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' });

/** The customer's copy of the signed check-in: what was recorded about the vehicle as it came in, with the photos. */
export function CheckInRecord({ jobCardId, record }: { jobCardId: string; record: CustomerCheckIn }) {
  const rows: [string, string][] = [
    ['Signed', `${fmt(record.signedAt)}${record.signedBy ? ` by ${record.signedBy}` : ''}`],
    ['Odometer', record.odometer != null ? `${record.odometer.toLocaleString('en-NG')} km` : 'Not recorded'],
    ['Fuel level', record.fuel],
    ['Warning lights on', record.warningLights.length ? record.warningLights.join(', ') : 'None'],
  ];
  return (
    <section id="check-in" className="scroll-mt-24 rounded-[var(--ejo-radius-xl)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5 sm:p-6" data-testid="customer-check-in">
      <h2 className="text-base font-semibold text-[var(--ejo-text)]">Check-in record</h2>
      <p className="mt-1 text-sm text-[var(--ejo-text-muted)]">The vehicle as you left it with us.</p>
      <dl className="mt-4 grid gap-3 sm:grid-cols-2">
        {rows.map(([k, v]) => (
          <div key={k}><dt className="text-xs text-[var(--ejo-text-muted)]">{k}</dt><dd className="text-sm font-medium text-[var(--ejo-text)]">{v}</dd></div>
        ))}
      </dl>
      {record.serviceRequested ? (
        <div className="mt-4"><h3 className="text-xs text-[var(--ejo-text-muted)]">What you asked for</h3><p className="whitespace-pre-line text-sm text-[var(--ejo-text)]">{record.serviceRequested}</p></div>
      ) : null}
      <div className="mt-4">
        <h3 className="text-xs text-[var(--ejo-text-muted)]">Items not present or damaged</h3>
        {record.notPresent.length ? (
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-[var(--ejo-text)]">{record.notPresent.map((n) => <li key={n}>{n}</li>)}</ul>
        ) : <p className="text-sm text-[var(--ejo-text)]">Everything on the inventory was present.</p>}
      </div>
      {record.observations ? (
        <div className="mt-4"><h3 className="text-xs text-[var(--ejo-text-muted)]">Scratches, dents and other observations</h3><p className="whitespace-pre-line text-sm text-[var(--ejo-text)]">{record.observations}</p></div>
      ) : null}
      {record.photos.length ? (
        <ul className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3" data-testid="customer-check-in-photos">
          {record.photos.map((p) => (
            <li key={p.id} className="overflow-hidden rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)]">
              <a href={`/api/customer/job-cards/${jobCardId}/photos/${p.id}`} target="_blank" rel="noopener noreferrer">
                {/* eslint-disable-next-line @next/next/no-img-element -- served by the portal's own access-checked route */}
                <img src={`/api/customer/job-cards/${jobCardId}/photos/${p.id}`} alt={`${p.label} photo`} loading="lazy" className="aspect-[4/3] w-full object-cover" />
              </a>
              <p className="p-2 text-xs text-[var(--ejo-text-muted)]"><span className="font-medium text-[var(--ejo-text)]">{p.label}</span><br />{fmt(p.takenAt)}</p>
            </li>
          ))}
        </ul>
      ) : null}
      <TermsBlock terms={record.terms} className="mt-4" />
    </section>
  );
}
