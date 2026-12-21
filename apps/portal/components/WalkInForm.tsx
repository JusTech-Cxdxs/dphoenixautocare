'use client';

import { useActionState, useEffect, useRef, useState, type ReactNode } from 'react';
import { walkInAction } from '@/lib/actions/walk-in';
import { WALK_IN_EMPTY, type WalkInFormState } from '@/lib/walk-in-state';
import { listEligibleSupervisorsForVehicleType, type EligibleSupervisor } from '@/lib/actions/workshop';
import { SubmitButton } from '@/components/SubmitButton';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';
import { CustomerFields } from '@/components/crm/CustomerFields';
import { VehicleMakeModelPicker } from '@/components/VehicleMakeModelPicker';
import { SegmentedCodeInput } from '@/components/SegmentedCodeInput';
import { ComplaintListInput } from '@/components/ComplaintListInput';

const field = 'w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
const labelCls = 'mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]';
const box = 'rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-5';
const PILL = 'relative flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--ejo-border)] px-4 text-sm font-medium has-[:checked]:border-[var(--ejo-primary)] has-[:checked]:bg-[var(--ejo-primary)]/10';

/**
 * Quick check-in for walk-ins: the customer (Individual or Fleet first), the vehicle (make, model,
 * colour, plate or "no plate") and the complaints on one screen. If a step after the customer fails, the
 * earlier steps stay saved (the ids ride along in hidden fields) and the message says so.
 */
export function WalkInForm({ canPrivate, runsAlone, staff, colour }: { canPrivate: boolean; runsAlone: boolean; staff: { id: string; fullName: string; department: string | null; jobTitle: string | null }[]; colour: ReactNode }) {
  const [state, action] = useActionState<WalkInFormState, FormData>(walkInAction, WALK_IN_EMPTY);
  const [noPlate, setNoPlate] = useState(state.values.noPlate === 'yes');
  const [vehicleType, setVehicleType] = useState<'PASSENGER' | 'COMMERCIAL'>(state.values.vehicleType === 'COMMERCIAL' ? 'COMMERCIAL' : 'PASSENGER');
  const [supervisors, setSupervisors] = useState<EligibleSupervisor[]>([]);
  const [supState, setSupState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const req = useRef(0);
  const v = state.values;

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

      <section className={box} aria-labelledby="walkin-customer">
        <h2 id="walkin-customer" className="mb-3 text-sm font-semibold text-[var(--ejo-text)]">1. The customer</h2>
        {state.savedCustomerId ? <p className="mb-3 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)]/10 px-3 py-2 text-xs text-[var(--ejo-text)]" data-testid="walk-in-customer-saved">The customer is saved. Do not change them here: press the button to carry on.</p> : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <CustomerFields key={state.savedCustomerId || 'new'} idPrefix="walkin" layout="stack" values={v} canPrivate={canPrivate} />
        </div>
      </section>

      <section className={box} aria-labelledby="walkin-vehicle">
        <h2 id="walkin-vehicle" className="mb-3 text-sm font-semibold text-[var(--ejo-text)]">2. The vehicle</h2>
        {state.savedVehicleId ? <p className="mb-3 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)]/10 px-3 py-2 text-xs text-[var(--ejo-text)]" data-testid="walk-in-vehicle-saved">The vehicle is saved. Press the button to carry on.</p> : null}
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
                {staff.map((t) => <option key={t.id} value={t.id}>{t.fullName}{t.jobTitle || t.department ? ` (${[t.jobTitle, t.department].filter(Boolean).join(', ')})` : ''}</option>)}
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
                {supervisors.map((s) => <option key={s.id} value={s.id}>{s.fullName}</option>)}
              </select>
            )}
          </div>
        )}
      </section>

      {state.error ? (
        <p role="alert" data-testid="walk-in-error" className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-error)]/40 bg-[var(--ejo-error)]/[0.07] px-3 py-2 text-sm text-[var(--ejo-text)]"><span className="font-semibold text-[var(--ejo-error)]">Not finished: </span>{state.error}</p>
      ) : null}
      <SubmitButton label="Check in and open the Job Card" pendingLabel="Checking in…" className="min-h-11 w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-semibold text-white shadow-sm hover:opacity-95" />
    </form>
  );
}
