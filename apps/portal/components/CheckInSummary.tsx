import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { customerName } from '@ejo/utils/customer-name';
import type { CheckInView } from '@/lib/actions/check-in';
import {
  INVENTORY_SECTIONS, OBSERVATIONS_TITLE, fuelLabel, inventoryStateLabel, isOtherItem, warningLightLabel,
} from '@/lib/check-in/job-order';

const card = 'rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5';
const dt = 'text-xs text-[var(--ejo-text-muted)]';
const dd = 'text-sm font-medium text-[var(--ejo-text)] break-words';
const stamp = (d: Date) => new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' });

/** The check-in Job Order, read only: what was recorded and signed. */
export function CheckInSummary({ view, reveal }: { view: CheckInView; reveal: boolean }) {
  const lights = [...view.warningLights.map(warningLightLabel), ...(view.warningOther ? [view.warningOther] : [])];
  const row = (label: string, value: string | null | undefined) => (
    <div><dt className={dt}>{label}</dt><dd className={dd}>{value || 'Not recorded'}</dd></div>
  );
  return (
    <div className="space-y-5" data-testid="check-in-summary">
      <section className={card}>
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {row('Customer', customerName(view.customer, reveal))}
          {row('Address', view.customer.address)}
          {row('Email', view.customer.email?.endsWith('.invalid') ? null : view.customer.email)}
          {row('Phone (work)', view.customer.phone)}
          {row('Phone (home)', view.customer.altPhone)}
          {row('Registration', vehicleTag(view.vehicle, reveal))}
          {row('Make / model', [view.vehicle.make, view.vehicle.model].filter(Boolean).join(' '))}
          {row('Year', view.vehicle.year ? String(view.vehicle.year) : null)}
          {row('VIN', view.vehicle.chassisNumber)}
          {row('Odometer', view.mileageAtCheckIn != null ? `${view.mileageAtCheckIn.toLocaleString('en-NG')} km` : null)}
          {row('Colour', view.vehicle.colour)}
          {row('Engine capacity', view.vehicle.engineCapacity)}
          {row('Fuel level', fuelLabel(view.fuelLevel))}
          {row('Warning lights on', lights.length ? lights.join(', ') : 'None')}
        </dl>
      </section>
      <section className={card}>
        <h2 className="mb-2 text-base font-semibold text-[var(--ejo-text)]">Service requested and complaints</h2>
        {view.complaints.length ? <ol className="mb-2 list-decimal space-y-1 pl-5 text-sm text-[var(--ejo-text)]">{view.complaints.map((c, i) => <li key={i}>{c}</li>)}</ol> : null}
        {view.serviceRequested ? <p className="whitespace-pre-line text-sm text-[var(--ejo-text)]">{view.serviceRequested}</p> : null}
        {!view.complaints.length && !view.serviceRequested ? <p className="text-sm text-[var(--ejo-text-muted)]">Nothing recorded.</p> : null}
      </section>
      <section className={card}>
        <h2 className="mb-3 text-base font-semibold text-[var(--ejo-text)]">Vehicle inventory</h2>
        <div className="grid gap-4 md:grid-cols-2">
          {INVENTORY_SECTIONS.map((s) => (
            <div key={s.key}>
              <h3 className="mb-1 text-sm font-semibold text-[var(--ejo-text)]">{s.title}</h3>
              <ul className="space-y-1 text-sm">
                {s.items.filter((i) => !isOtherItem(i.code) || view.inventory[i.code]).map((i) => {
                  const a = view.inventory[i.code];
                  const tone = !a ? 'text-[var(--ejo-text-muted)]' : a.state === 'PRESENT' ? 'text-[var(--ejo-success)]' : 'text-[var(--ejo-error)]';
                  return (
                    <li key={i.code} className="flex justify-between gap-3">
                      <span className="text-[var(--ejo-text)]">{i.label}{a?.note ? <span className="text-[var(--ejo-text-muted)]"> ({a.note})</span> : null}</span>
                      <span className={`shrink-0 font-medium ${tone}`}>{inventoryStateLabel(a?.state)}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
        <h3 className="mb-1 mt-4 text-sm font-semibold text-[var(--ejo-text)]">{OBSERVATIONS_TITLE}</h3>
        <p className="whitespace-pre-line text-sm text-[var(--ejo-text)]">{view.observations || 'None recorded.'}</p>
      </section>
      {view.ticks.length ? (
        <section className={card} data-testid="check-in-ticks-summary">
          <h2 className="mb-3 text-base font-semibold text-[var(--ejo-text)]">Agreed with the customer</h2>
          <ul className="space-y-2 text-sm">
            {view.ticks.map((t) => (
              <li key={t.position} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-0.5">
                <span className="min-w-0 flex-1 break-words text-[var(--ejo-text)]">{t.ticked ? '✓' : '○'} {t.text}{t.required ? <span className="text-[var(--ejo-text-muted)]"> (required)</span> : null}</span>
                <span className="text-xs text-[var(--ejo-text-muted)]">
                  {t.ticked && t.tickedAt ? `${t.tickedByCustomer ? (reveal && t.tickedByName ? `${t.tickedByName} (client portal)` : 'The customer (client portal)') : t.tickedByName ?? 'Staff'}, ${stamp(t.tickedAt)}` : 'Not ticked'}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section className={card}>
        <h2 className="mb-3 text-base font-semibold text-[var(--ejo-text)]">Signatures</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <p className={dt}>Customer{view.customerSignedName ? `: ${view.customerSignedName}` : ''}</p>
            {/* eslint-disable-next-line @next/next/no-img-element -- a small drawn signature */}
            {view.customerSignature ? <img src={view.customerSignature} alt="Customer signature" className="mt-1 h-24 w-full max-w-xs rounded border border-[var(--ejo-border)] bg-white object-contain" /> : <p className={dd}>Not signed yet</p>}
            {view.customerSignedAt ? <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">{stamp(view.customerSignedAt)}</p> : null}
          </div>
          <div>
            <p className={dt}>Service consultant{view.consultant ? `: ${view.consultant.fullName}` : ''}</p>
            {/* eslint-disable-next-line @next/next/no-img-element -- a small drawn signature */}
            {view.consultantSignature ? <img src={view.consultantSignature} alt="Service consultant signature" className="mt-1 h-24 w-full max-w-xs rounded border border-[var(--ejo-border)] bg-white object-contain" /> : <p className={dd}>{view.consultant ? 'Signs on the printed sheet' : 'Not signed yet'}</p>}
            {view.consultantSignedAt ? <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">{stamp(view.consultantSignedAt)}</p> : null}
          </div>
        </div>
      </section>
    </div>
  );
}
