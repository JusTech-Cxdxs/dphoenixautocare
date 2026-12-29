'use client';

import { SavingContext, noAnswerWords, useSave, type NoAnswer } from '@/components/useSave';
import { useState } from 'react';
import { saveCheckInAction, type CheckInFormState } from '@/lib/actions/check-in-form-handlers';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { SubmitButton } from '@/components/SubmitButton';
import { PhotoButton } from '@/components/JobCardPhotos';
import { CheckInTicks } from '@/components/CheckInTicks';

/** The request did not reach the server: nothing was saved or sent. */
const notSent = (why: NoAnswer): CheckInFormState => ({ error: noAnswerWords(why), saved: false });
import {
  FUEL_LEVELS, INVENTORY_SECTIONS, INVENTORY_STATES, OBSERVATIONS_TITLE, WARNING_LIGHTS, isOtherItem,
  type InventoryState,
} from '@/lib/check-in/job-order';

export type CheckInFormValues = {
  customer: { fullName: string; address: string; email: string; emailLocked: boolean; phone: string; altPhone: string };
  vehicle: { plateNumber: string; makeModel: string; year: string; chassisNumber: string; odometer: string; colour: string; engineCapacity: string };
  complaints: string[];
  fuelLevel: string;
  warningLights: string[];
  warningOther: string;
  serviceRequested: string;
  observations: string;
  inventory: Record<string, { state: InventoryState; note: string | null }>;
  /** Phase 3: the check-in tick boxes (Organisation → Documents), ticked with the customer present. */
  ticks: { position: number; text: string; required: boolean; ticked: boolean; tickedByName: string | null; tickedByCustomer: boolean }[];
};

const input = 'min-h-11 w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
const label = 'mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]';
const card = 'rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5';
const chip = (on: boolean, tone: 'ok' | 'warn' | 'bad' | 'plain' = 'plain') =>
  `inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-full border px-3 text-sm font-medium transition sm:px-4 ${
    on
      ? tone === 'ok' ? 'border-[var(--ejo-success)] bg-[var(--ejo-success)] text-white'
        : tone === 'warn' ? 'border-[var(--ejo-warning,#b45309)] bg-[var(--ejo-warning,#b45309)] text-white'
          : tone === 'bad' ? 'border-[var(--ejo-error)] bg-[var(--ejo-error)] text-white'
            : 'border-[var(--ejo-primary)] bg-[var(--ejo-primary)] text-white'
      : 'border-[var(--ejo-border)] bg-[var(--ejo-bg)] text-[var(--ejo-text)] hover:border-[var(--ejo-primary)]'
  }`;
const stateTone = (s: InventoryState) => (s === 'PRESENT' ? 'ok' : s === 'MISSING' ? 'warn' : 'bad') as 'ok' | 'warn' | 'bad';

/**
 * The check-in Job Order, as on the paper form: tap to answer, with "Mark
 * all present" for each inventory section. A missing or damaged item needs a
 * short note and can have its photo taken right there.
 */
export function CheckInForm({ jobCardId, values, photoCounts, photosReady }: { jobCardId: string; values: CheckInFormValues; photoCounts: Record<string, number>; photosReady: boolean }) {
  const { state, pending, onSubmit, fallback } = useSave<CheckInFormState>(saveCheckInAction, { error: null, saved: false }, notSent);
  const [customer, setCustomer] = useState(values.customer);
  const [vehicle, setVehicle] = useState(values.vehicle);
  const [lights, setLights] = useState<string[]>(values.warningLights);
  const [warningOther, setWarningOther] = useState(values.warningOther);
  const [otherOn, setOtherOn] = useState(Boolean(values.warningOther));
  const [fuel, setFuel] = useState(values.fuelLevel);
  const [serviceRequested, setServiceRequested] = useState(values.serviceRequested);
  const [observations, setObservations] = useState(values.observations);
  const [inventory, setInventory] = useState(values.inventory);
  const [ticked, setTicked] = useState<number[]>(values.ticks.filter((t) => t.ticked).map((t) => t.position));

  const setItem = (code: string, s: InventoryState) => setInventory((cur) => ({ ...cur, [code]: { state: s, note: cur[code]?.note ?? null } }));
  const setNote = (code: string, note: string) => setInventory((cur) => ({ ...cur, [code]: { state: cur[code]?.state ?? 'MISSING', note } }));
  const markAll = (key: string) => setInventory((cur) => {
    const next = { ...cur };
    for (const i of INVENTORY_SECTIONS.find((s) => s.key === key)?.items ?? []) {
      if (isOtherItem(i.code) && !cur[i.code]) continue;
      next[i.code] = { state: 'PRESENT', note: cur[i.code]?.note ?? null };
    }
    return next;
  });
  // One tap for the usual case: everything is there. Items already answered Missing or Damaged keep their answer.
  const markEverything = () => setInventory((cur) => {
    const next = { ...cur };
    for (const s of INVENTORY_SECTIONS) for (const i of s.items) {
      if (isOtherItem(i.code) && !cur[i.code]) continue;
      if (cur[i.code] && cur[i.code]!.state !== 'PRESENT') continue;
      next[i.code] = { state: 'PRESENT', note: cur[i.code]?.note ?? null };
    }
    return next;
  });
  const unanswered = INVENTORY_SECTIONS.flatMap((s) => s.items).filter((i) => !isOtherItem(i.code) && !inventory[i.code]).length;

  const payload = JSON.stringify({
    customer: { address: customer.address, email: customer.emailLocked ? '' : customer.email, phone: customer.phone, altPhone: customer.altPhone },
    vehicle: { year: vehicle.year, chassisNumber: vehicle.chassisNumber, colour: vehicle.colour, engineCapacity: vehicle.engineCapacity, odometer: vehicle.odometer },
    fuelLevel: fuel,
    warningLights: lights,
    warningOther: otherOn ? warningOther : '',
    serviceRequested,
    observations,
    inventory: Object.entries(inventory).map(([code, a]) => ({ code, state: a.state, note: a.note })),
    ticks: ticked,
    // What this form showed as ticked when it was opened: a tick made since (the customer's, a colleague's) is never cleared by it.
    ticksShown: values.ticks.filter((t) => t.ticked).map((t) => t.position),
  });

  return (
    <SavingContext.Provider value={pending}>
      <form action={fallback} onSubmit={onSubmit} className="space-y-5" data-testid="check-in-form">
        <input type="hidden" name="jobCardId" value={jobCardId} />
        <input type="hidden" name="payload" value={payload} />

        <section className={card}>
          <h2 className="text-base font-semibold text-[var(--ejo-text)]">Customer</h2>
          <p className="mb-3 mt-0.5 text-xs text-[var(--ejo-text-muted)]" data-testid="check-in-customer-note">A changed address or phone number here also updates the customer’s record.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <span className={label}>Name</span>
              <p className="text-sm font-medium text-[var(--ejo-text)]">{customer.fullName}</p>
            </div>
            <div className="sm:col-span-2">
              <label className={label} htmlFor="ci-address">Address</label>
              <input id="ci-address" className={input} value={customer.address} onChange={(e) => setCustomer({ ...customer, address: e.target.value })} autoComplete="street-address" />
            </div>
            <div className="sm:col-span-2">
              <label className={label} htmlFor="ci-email">Email</label>
              <input id="ci-email" type="email" className={input} value={customer.email} readOnly={customer.emailLocked} onChange={(e) => setCustomer({ ...customer, email: e.target.value })} autoComplete="email" />
              {customer.emailLocked ? <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">Changed on the customer’s page.</p> : null}
            </div>
            <div>
              <label className={label} htmlFor="ci-phone">Phone (work)</label>
              <input id="ci-phone" type="tel" inputMode="tel" className={input} value={customer.phone} onChange={(e) => setCustomer({ ...customer, phone: e.target.value })} />
            </div>
            <div>
              <label className={label} htmlFor="ci-alt-phone">Phone (home)</label>
              <input id="ci-alt-phone" type="tel" inputMode="tel" className={input} value={customer.altPhone} onChange={(e) => setCustomer({ ...customer, altPhone: e.target.value })} />
            </div>
          </div>
        </section>

        <section className={card}>
          <h2 className="mb-3 text-base font-semibold text-[var(--ejo-text)]">Vehicle</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <span className={label}>Registration</span>
              <p className="text-sm font-medium text-[var(--ejo-text)]">{vehicle.plateNumber}</p>
            </div>
            <div>
              <span className={label}>Make / model</span>
              <p className="text-sm font-medium text-[var(--ejo-text)]">{vehicle.makeModel || 'Not recorded'}</p>
            </div>
            <div>
              <label className={label} htmlFor="ci-year">Year</label>
              <input id="ci-year" inputMode="numeric" maxLength={4} className={input} value={vehicle.year} onChange={(e) => setVehicle({ ...vehicle, year: e.target.value })} />
            </div>
            <div>
              <label className={label} htmlFor="ci-vin">VIN</label>
              <input id="ci-vin" className={`${input} uppercase`} value={vehicle.chassisNumber} onChange={(e) => setVehicle({ ...vehicle, chassisNumber: e.target.value })} autoCapitalize="characters" />
            </div>
            <div>
              <label className={label} htmlFor="ci-odometer">Odometer (km)</label>
              <input id="ci-odometer" inputMode="numeric" className={input} value={vehicle.odometer} onChange={(e) => setVehicle({ ...vehicle, odometer: e.target.value })} />
            </div>
            <div>
              <label className={label} htmlFor="ci-colour">Colour</label>
              <input id="ci-colour" className={input} value={vehicle.colour} onChange={(e) => setVehicle({ ...vehicle, colour: e.target.value })} />
            </div>
            <div>
              <label className={label} htmlFor="ci-engine">Engine capacity</label>
              <input id="ci-engine" className={input} placeholder="e.g. 2.0L" value={vehicle.engineCapacity} onChange={(e) => setVehicle({ ...vehicle, engineCapacity: e.target.value })} />
            </div>
          </div>
        </section>

        <section className={card}>
          <h2 className="mb-1 text-base font-semibold text-[var(--ejo-text)]">Dashboard warning lights</h2>
          <p className="mb-3 text-sm text-[var(--ejo-text-muted)]">Ignition on. Tap each light that is on.</p>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Warning lights on" data-testid="warning-lights">
            {WARNING_LIGHTS.map((w) => {
              const on = lights.includes(w.code);
              return (
                <button key={w.code} type="button" aria-pressed={on} className={chip(on, 'bad')} onClick={() => setLights(on ? lights.filter((x) => x !== w.code) : [...lights, w.code])}>{w.label}</button>
              );
            })}
            <button type="button" aria-pressed={otherOn} className={chip(otherOn, 'bad')} onClick={() => setOtherOn(!otherOn)}>Others</button>
          </div>
          {otherOn ? (
            <div className="mt-3">
              <label className={label} htmlFor="ci-warning-other">Which other lights</label>
              <input id="ci-warning-other" className={input} value={warningOther} onChange={(e) => setWarningOther(e.target.value)} />
            </div>
          ) : null}
          {!lights.length && !otherOn ? <p className="mt-2 text-xs text-[var(--ejo-text-muted)]">No lights on.</p> : null}
        </section>

        <section className={card}>
          <h2 className="mb-3 text-base font-semibold text-[var(--ejo-text)]">Fuel level</h2>
          <div className="grid grid-cols-5 gap-2" role="radiogroup" aria-label="Fuel level" data-testid="fuel-level">
            {FUEL_LEVELS.map((f) => (
              <button key={f.code} type="button" role="radio" aria-checked={fuel === f.code} className={chip(fuel === f.code)} onClick={() => setFuel(f.code)}>{f.label}</button>
            ))}
          </div>
        </section>

        <section className={card}>
          <h2 className="mb-3 text-base font-semibold text-[var(--ejo-text)]">Service requested and complaints</h2>
          {values.complaints.length ? (
            <ol className="mb-3 list-decimal space-y-1 pl-5 text-sm text-[var(--ejo-text)]">
              {values.complaints.map((c, i) => <li key={i}>{c}</li>)}
            </ol>
          ) : null}
          <label className={label} htmlFor="ci-service">Service requested (in the customer’s words)</label>
          <textarea id="ci-service" rows={3} className={input} value={serviceRequested} onChange={(e) => setServiceRequested(e.target.value)} />
        </section>

        <section className={card} data-testid="inventory">
          <h2 className="mb-1 text-base font-semibold text-[var(--ejo-text)]">Vehicle inventory</h2>
          <p className="mb-3 text-sm text-[var(--ejo-text-muted)]">
            Tap Present, Missing or Damaged for each item. Anything left unanswered is saved and printed as not checked. {unanswered ? <span data-testid="inventory-left">{unanswered} left to answer.</span> : <span data-testid="inventory-left">All answered.</span>}
          </p>
          {unanswered ? (
            <button type="button" onClick={markEverything} data-testid="inventory-all-present" className="mb-4 min-h-11 w-full rounded-full bg-[var(--ejo-success)] px-4 text-sm font-semibold text-white hover:opacity-90 sm:w-auto">Everything is present (change any item after)</button>
          ) : null}
          <div className="space-y-5">
            {INVENTORY_SECTIONS.map((s) => (
              <div key={s.key} data-testid={`inventory-${s.key}`}>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[var(--ejo-text)]">{s.title}</h3>
                  <button type="button" onClick={() => markAll(s.key)} className="min-h-11 rounded-full border border-[var(--ejo-success)] px-4 text-sm font-medium text-[var(--ejo-success)] hover:bg-[var(--ejo-success)] hover:text-white">Mark all present</button>
                </div>
                <ul className="divide-y divide-[var(--ejo-border)] rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)]">
                  {s.items.map((i) => {
                    const a = inventory[i.code];
                    const other = isOtherItem(i.code);
                    return (
                      <li key={i.code} className="p-3" data-testid={`item-${i.code}`}>
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <span className="text-sm text-[var(--ejo-text)]">{i.label}{other ? <span className="text-[var(--ejo-text-muted)]"> (optional)</span> : null}</span>
                          <div className="grid grid-cols-3 gap-2 sm:flex" role="radiogroup" aria-label={i.label}>
                            {INVENTORY_STATES.map((st) => (
                              <button key={st.code} type="button" role="radio" aria-checked={a?.state === st.code} className={chip(a?.state === st.code, stateTone(st.code))} onClick={() => setItem(i.code, st.code)}>{st.label}</button>
                            ))}
                          </div>
                        </div>
                        {a && (a.state !== 'PRESENT' || other) ? (
                          <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-start">
                            <div className="flex-1">
                              <label className="sr-only" htmlFor={`note-${i.code}`}>Note for {i.label}</label>
                              <input id={`note-${i.code}`} className={input} placeholder={other ? 'What is it?' : 'What is missing or damaged?'} value={a.note ?? ''} onChange={(e) => setNote(i.code, e.target.value)} />
                            </div>
                            {photosReady && a.state !== 'PRESENT' ? <PhotoButton jobCardId={jobCardId} stage="CHECK_IN" slot={i.code} label="Photo" count={photoCounts[i.code] ?? 0} /> : null}
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
            <div>
              <label className="mb-2 block text-sm font-semibold text-[var(--ejo-text)]" htmlFor="ci-observations">{OBSERVATIONS_TITLE}</label>
              <textarea id="ci-observations" rows={3} className={input} value={observations} onChange={(e) => setObservations(e.target.value)} />
            </div>
          </div>
        </section>

        {values.ticks.length ? <CheckInTicks boxes={values.ticks} ticked={ticked} onChange={setTicked} /> : null}

        {state.error ? <FormFeedbackBanner kind="error" message={state.error} /> : null}
        {state.saved && !state.error ? <FormFeedbackBanner kind="success" message="Job Order saved. Take the photos, then the customer signs below." /> : null}
        {/* In the page's flow, never floating over the fields (it hid them on phones). */}
        <div className="pt-1" data-testid="check-in-save-bar">
          <SubmitButton label="Save the Job Order" pendingLabel="Saving…" className="min-h-12 w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 text-sm font-semibold text-white sm:w-auto" />
        </div>
      </form>
    </SavingContext.Provider>
  );
}
