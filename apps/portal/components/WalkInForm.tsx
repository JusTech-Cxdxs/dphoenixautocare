'use client';

import { staffOptionLabel } from '@/lib/staff-label';
import { useActionState, useEffect, useRef, useState, type ReactNode } from 'react';
import { findWalkInCustomers, walkInAction } from '@/lib/actions/walk-in';
import { WALK_IN_EMPTY, type WalkInCustomerHit, type WalkInFormState } from '@/lib/walk-in-state';
import { listEligibleSupervisorsForVehicleType, type EligibleSupervisor } from '@/lib/actions/workshop';
import { SubmitButton } from '@/components/SubmitButton';
import { CheckInTicks } from '@/components/CheckInTicks';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';
import { CustomerFields } from '@/components/crm/CustomerFields';
import { VehicleMakeModelPicker } from '@/components/VehicleMakeModelPicker';
import { SegmentedCodeInput } from '@/components/SegmentedCodeInput';
import { ComplaintListInput } from '@/components/ComplaintListInput';
import { OneTapWarning } from '@/components/OneTapWarning';

const field = 'w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
const labelCls = 'mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]';
const box = 'rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-5';
const PILL = 'relative flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--ejo-border)] px-4 text-sm font-medium has-[:checked]:border-[var(--ejo-primary)] has-[:checked]:bg-[var(--ejo-primary)]/10';

/**
 * Quick check-in for walk-ins: the customer (Individual or Fleet first), the vehicle (make, model,
 * colour, plate or "no plate") and the complaints on one screen. If a step after the customer fails, the
 * earlier steps stay saved (the ids ride along in hidden fields) and the message says so.
 */
export function WalkInForm({ canPrivate, runsAlone, staff, colour, ticks = [] }: { canPrivate: boolean; runsAlone: boolean; staff: { id: string; fullName: string; department: string | null; jobTitle: string | null; employeeId?: string | null }[]; colour: ReactNode;
  /** Phase 3: the check-in tick boxes (Organisation → Documents), ticked with the customer present. */
  ticks?: { position: number; text: string; required: boolean }[] }) {
  const [ticked, setTicked] = useState<number[]>([]);
  const [state, action] = useActionState<WalkInFormState, FormData>(walkInAction, WALK_IN_EMPTY);
  const [noPlate, setNoPlate] = useState(state.values.noPlate === 'yes');
  const [vehicleType, setVehicleType] = useState<'PASSENGER' | 'COMMERCIAL'>(state.values.vehicleType === 'COMMERCIAL' ? 'COMMERCIAL' : 'PASSENGER');
  const [supervisors, setSupervisors] = useState<EligibleSupervisor[]>([]);
  const [supState, setSupState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const req = useRef(0);
  const v = state.values;
  // A number for this press of the button: a double tap that reaches the server twice is answered once.
  const [attempt, setAttempt] = useState('');
  useEffect(() => { setAttempt(`${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`); }, [state]);
  // A returning customer, looked up by phone, and the vehicle chosen from theirs.
  const [lookup, setLookup] = useState('');
  const [hits, setHits] = useState<WalkInCustomerHit[] | null>(null);
  const [looking, setLooking] = useState(false);
  const [chosen, setChosen] = useState<WalkInCustomerHit | null>(null);
  const [vehicleId, setVehicleId] = useState('');
  const lookReq = useRef(0);
  useEffect(() => {
    // A phone after four digits; a name, plate, system number or job number after two characters.
    const phoneLike = /^[\d\s+()-]+$/.test(lookup.trim());
    if (chosen || (phoneLike ? lookup.replace(/\D/g, '').length < 4 : lookup.trim().length < 2)) { setHits(null); return; }
    const id = ++lookReq.current;
    setLooking(true);
    const t = setTimeout(() => {
      findWalkInCustomers(lookup)
        .then((r) => { if (id === lookReq.current) { setHits(r); setLooking(false); } })
        .catch(() => { if (id === lookReq.current) { setHits([]); setLooking(false); } });
    }, 350);
    return () => clearTimeout(t);
  }, [lookup, chosen]);

  useEffect(() => {
    if (runsAlone) return;
    const id = ++req.current;
    setSupState('loading');
    listEligibleSupervisorsForVehicleType(vehicleType)
      .then((r) => { if (id === req.current) { setSupervisors(r.supervisors); setSupState('ready'); } })
      .catch(() => { if (id === req.current) { setSupervisors([]); setSupState('error'); } });
  }, [vehicleType, runsAlone]);

  return (
    <form action={action} autoComplete="off" className="relative space-y-5" data-testid="walk-in-form">
      <FormPendingOverlay />
      <input type="hidden" name="savedCustomerId" value={state.savedCustomerId} />
      <input type="hidden" name="savedVehicleId" value={state.savedVehicleId} />
      <input type="hidden" name="attempt" value={attempt} />
      {chosen ? <input type="hidden" name="existingCustomerId" value={chosen.id} /> : null}
      {chosen && vehicleId ? <input type="hidden" name="existingVehicleId" value={vehicleId} /> : null}

      {!state.savedCustomerId ? (
        <section className={box} aria-labelledby="walkin-lookup" data-testid="walk-in-lookup">
          <h2 id="walkin-lookup" className="mb-1 text-sm font-semibold text-[var(--ejo-text)]">Been here before?</h2>
          {chosen ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)]/10 px-3 py-2 text-sm text-[var(--ejo-text)]" data-testid="walk-in-chosen">
              <span><span className="font-semibold">{chosen.name}</span>{chosen.phone ? <span className="text-[var(--ejo-text-muted)]"> · {chosen.phone}</span> : null} is used. Nothing new is made for them.</span>
              <button type="button" className="min-h-11 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 text-xs font-medium" data-testid="walk-in-not-this" onClick={() => { setChosen(null); setVehicleId(''); setHits(null); }}>Not this customer</button>
            </div>
          ) : (
            <>
              <p className="mb-2 text-xs text-[var(--ejo-text-muted)]">Type their phone, name, plate or system number. If they are already here, choose them and their vehicle instead of adding them again.</p>
              <input type="search" value={lookup} onChange={(e) => setLookup(e.target.value)} className={field} placeholder="Phone, name, plate or system number" aria-label="Look up by phone, name, plate or system number" data-testid="walk-in-lookup-phone" autoComplete="off" />
              {looking ? <p className="mt-2 text-xs text-[var(--ejo-text-muted)]">Looking…</p> : null}
              {hits && hits.length > 0 ? (
                <ul className="mt-2 space-y-2" data-testid="walk-in-lookup-results">
                  {hits.map((h) => (
                    <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 py-2 text-sm">
                      <span><span className="font-medium">{h.name}</span>{h.phone ? <span className="text-[var(--ejo-text-muted)]"> · {h.phone}</span> : null}<span className="block text-xs text-[var(--ejo-text-muted)]">{h.vehicles.length ? h.vehicles.map((x) => `${x.label}${x.tag ? ` (${x.tag})` : ''}`).join(', ') : 'No vehicles yet'}</span></span>
                      <button type="button" className="min-h-11 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-3 text-xs font-semibold text-white" data-testid="walk-in-use-customer" onClick={() => { setChosen(h); setVehicleId(h.vehicles.length === 1 ? h.vehicles[0]!.id : ''); setHits(null); }}>Use this customer</button>
                    </li>
                  ))}
                </ul>
              ) : null}
              {hits && hits.length === 0 && !looking ? <p className="mt-2 text-xs text-[var(--ejo-text-muted)]" data-testid="walk-in-lookup-none">Nobody with that number: add them below.</p> : null}
            </>
          )}
        </section>
      ) : null}

      <section className={box} aria-labelledby="walkin-customer">
        <h2 id="walkin-customer" className="mb-3 text-sm font-semibold text-[var(--ejo-text)]">1. The customer</h2>
        {state.savedCustomerId ? <p className="mb-3 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)]/10 px-3 py-2 text-xs text-[var(--ejo-text)]" data-testid="walk-in-customer-saved">The customer is saved. Do not change them here: press the button to carry on.</p> : null}
        {chosen && !state.savedCustomerId ? (
          <p className="text-sm text-[var(--ejo-text-muted)]">{chosen.name}, chosen above.</p>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            <CustomerFields key={state.savedCustomerId || 'new'} idPrefix="walkin" layout="stack" values={v} canPrivate={canPrivate} />
          </div>
        )}
      </section>

      <section className={box} aria-labelledby="walkin-vehicle">
        <h2 id="walkin-vehicle" className="mb-3 text-sm font-semibold text-[var(--ejo-text)]">2. The vehicle</h2>
        {state.savedVehicleId ? <p className="mb-3 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)]/10 px-3 py-2 text-xs text-[var(--ejo-text)]" data-testid="walk-in-vehicle-saved">The vehicle is saved. Press the button to carry on.</p> : null}
        {chosen && chosen.vehicles.length > 0 && !state.savedVehicleId ? (
          <fieldset className="mb-4" data-testid="walk-in-vehicles">
            <legend className={labelCls}>Which vehicle is it?</legend>
            <div className="space-y-2">
              {chosen.vehicles.map((x) => (
                <label key={x.id} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 text-sm has-[:checked]:border-[var(--ejo-primary)] has-[:checked]:bg-[var(--ejo-primary)]/10">
                  <input type="radio" name="pickVehicle" checked={vehicleId === x.id} onChange={() => setVehicleId(x.id)} data-testid="walk-in-pick-vehicle" />
                  {x.label}{x.tag ? ` (${x.tag})` : ''}
                </label>
              ))}
              <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 text-sm has-[:checked]:border-[var(--ejo-primary)] has-[:checked]:bg-[var(--ejo-primary)]/10">
                <input type="radio" name="pickVehicle" checked={vehicleId === ''} onChange={() => setVehicleId('')} data-testid="walk-in-new-vehicle" />
                A different vehicle
              </label>
            </div>
          </fieldset>
        ) : null}
        {vehicleId && !state.savedVehicleId ? null : (<>
        <div className="space-y-4" onChange={(e) => { const t = e.target as HTMLInputElement; if (t.name === 'vehicleType') setVehicleType(t.value === 'COMMERCIAL' ? 'COMMERCIAL' : 'PASSENGER'); }}>
          <VehicleMakeModelPicker defaultCategory={vehicleType} defaultMake={v.make} defaultModel={v.model} defaultEngineType={v.engineType} colour={colour} />
        </div>
        <div className="mt-4">
          <label className={labelCls}>Plate number</label>
          <label className="mb-2 flex items-center gap-2 text-sm text-[var(--ejo-text)]">
            <input type="checkbox" name="noPlate" value="yes" checked={noPlate} onChange={(e) => setNoPlate(e.target.checked)} data-testid="no-plate" className="h-4 w-4" />
            No plate: give the vehicle the workshop&rsquo;s own number
          </label>
          {noPlate ? (
            <p className="text-[11px] text-[var(--ejo-text-muted)]">The vehicle gets a workshop number such as DPX-V-0012, shown wherever the plate would be. The plate can be added later; the number stays.</p>
          ) : (
            <SegmentedCodeInput label="Plate number" name="plateNumber" length={8} groups={[3, 3, 2]} placeholder="LAGXXXAA" defaultValue={v.plateNumber ?? ''} />
          )}
        </div>
        </>)}
        <div className="mt-4">
          <label htmlFor="walkin-mileage" className={labelCls}>Mileage at check-in (km) <span className="font-normal">(optional)</span></label>
          <input id="walkin-mileage" name="mileageAtCheckIn" type="number" min={0} defaultValue={v.mileageAtCheckIn ?? ''} className={field} />
        </div>
      </section>

      <section className={box} aria-labelledby="walkin-complaints">
        <h2 id="walkin-complaints" className="mb-3 text-sm font-semibold text-[var(--ejo-text)]">3. What is wrong</h2>
        <fieldset className="mb-4">
          <legend className={labelCls}>What is this visit for?</legend>
          <div className="grid grid-cols-2 gap-2">
            <label className={PILL}><input type="radio" name="visitType" value="REPAIR" defaultChecked={v.visitType !== 'SERVICE'} className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer appearance-none rounded-full opacity-0" />Repair</label>
            <label className={PILL}><input type="radio" name="visitType" value="SERVICE" defaultChecked={v.visitType === 'SERVICE'} className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer appearance-none rounded-full opacity-0" />Service</label>
          </div>
        </fieldset>
        <label className={labelCls}>Complaints / reasons for visit <span className="text-[var(--ejo-error)]">*</span></label>
        <ComplaintListInput key={state.complaints.join('|')} initial={state.complaints.length ? state.complaints : undefined} />

        {runsAlone ? (
          staff.length ? (
            <div className="mt-4">
              <label htmlFor="walkin-technician" className={labelCls}>Technician <span className="font-normal">(optional, can be chosen later)</span></label>
              <select data-search="person" id="walkin-technician" name="technicianId" defaultValue={v.technicianId ?? ''} className={field}>
                <option value="">Choose later</option>
                {staff.map((t) => <option key={t.id} value={t.id}>{staffOptionLabel(t)}</option>)}
              </select>
            </div>
          ) : null
        ) : (
          <div className="mt-4">
            <label htmlFor="walkin-supervisor" className={labelCls}>Assign to supervisor <span className="text-[var(--ejo-error)]">*</span></label>
            {supState === 'loading' ? <p className="text-xs text-[var(--ejo-text-muted)]">Loading supervisors…</p> : supState === 'ready' && supervisors.length === 0 ? (
              <p className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-error)]/30 bg-[var(--ejo-error)]/5 px-3 py-2 text-xs text-[var(--ejo-error)]">No eligible supervisor is currently active: a Job Card cannot be opened until there is one.</p>
            ) : (
              <select data-search="person" id="walkin-supervisor" name="supervisorId" required defaultValue={v.supervisorId ?? ''} className={field}>
                <option value="" disabled>Select a supervisor…</option>
                {supervisors.map((s) => <option key={s.id} value={s.id}>{staffOptionLabel(s)}</option>)}
              </select>
            )}
          </div>
        )}
      </section>

      {ticks.length ? <CheckInTicks boxes={ticks} ticked={ticked} onChange={setTicked} name="ticks" /> : null}

      {state.warning ? <OneTapWarning warning={state.warning} confirmed={state.confirmed} /> : null}
      {state.error ? (
        <p role="alert" data-testid="walk-in-error" className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-error)]/40 bg-[var(--ejo-error)]/[0.07] px-3 py-2 text-sm text-[var(--ejo-text)]"><span className="font-semibold text-[var(--ejo-error)]">Not finished: </span>{state.error}</p>
      ) : null}
      <SubmitButton label="Check in and open the Job Card" pendingLabel="Checking in…" className="min-h-11 w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-semibold text-white shadow-sm hover:opacity-95" />
    </form>
  );
}
