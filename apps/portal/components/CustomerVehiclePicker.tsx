'use client';

import { staffOptionLabel } from '@/lib/staff-label';
import { vehicleRef } from '@ejo/utils/vehicle-ref';
import { useEffect, useRef, useState } from 'react';
import { LoadingLink } from './LoadingLink';
import { CustomerSearchField } from './CustomerSearchField';
import {
  listVehiclesForCustomer,
  listEligibleSupervisorsForVehicleType,
  type VehicleSearchResult,
  type EligibleSupervisor,
} from '@/lib/actions/workshop';

type AsyncState = 'idle' | 'loading' | 'success' | 'error';

/**
 * Customer → Vehicle → Supervisor picker for new Job Cards and Vehicle
 * Services. The vehicle's Passenger/Commercial type decides which
 * department's supervisors are listed.
 */
export function CustomerVehiclePicker({
  initialCustomer,
  initialVehicleId,
  runsAlone = false,
  staff = [],
}: {
  /** Front Desk or the MD opens the Job Card and supervises it: no supervisor to choose. */
  runsAlone?: boolean;
  /** The staff list to choose the technician from (empty: the technician is chosen later on the job card). */
  staff?: { id: string; fullName: string; department: string | null; jobTitle: string | null; employeeId?: string | null }[];
  /** Pre-filled customer (an Enyo draft, checked on the server against the person's organisation). */
  initialCustomer?: { id: string; label: string } | null;
  /** Pre-filled vehicle: chosen once that customer's vehicles have loaded, if it is one of them. */
  initialVehicleId?: string | null;
} = {}) {
  const [customerId, setCustomerId] = useState(initialCustomer?.id ?? '');
  const pendingVehicleId = useRef(initialVehicleId ?? '');
  const [vehicles, setVehicles] = useState<VehicleSearchResult[]>([]);
  const [vehiclesState, setVehiclesState] = useState<AsyncState>('idle');
  const vehiclesRequestId = useRef(0);

  const [selectedVehicleId, setSelectedVehicleId] = useState('');
  const [supervisors, setSupervisors] = useState<EligibleSupervisor[]>([]);
  const [usingFallbackSupervisors, setUsingFallbackSupervisors] = useState(false);
  const [supervisorsState, setSupervisorsState] = useState<AsyncState>('idle');
  const supervisorsRequestId = useRef(0);

  useEffect(() => {
    if (!customerId) {
      setVehicles([]);
      setVehiclesState('idle');
      setSelectedVehicleId('');
      return;
    }
    const requestId = ++vehiclesRequestId.current;
    setVehiclesState('loading');
    listVehiclesForCustomer(customerId)
      .then((found) => {
        if (requestId !== vehiclesRequestId.current) return;
        setVehicles(found);
        setVehiclesState('success');
        // A pre-filled vehicle wins once, if it belongs to this customer; otherwise
        // the first one (the browser's own default for a <select>).
        const wanted = pendingVehicleId.current && found.some((v) => v.id === pendingVehicleId.current) ? pendingVehicleId.current : '';
        pendingVehicleId.current = '';
        setSelectedVehicleId(wanted || (found[0]?.id ?? ''));
      })
      .catch(() => {
        if (requestId !== vehiclesRequestId.current) return;
        setVehicles([]);
        setVehiclesState('error');
        setSelectedVehicleId('');
      });
  }, [customerId]);

  const selectedVehicle = vehicles.find((v) => v.id === selectedVehicleId);
  // The technician: picked from the staff records, never typed. Optional: it can be chosen later on the job card.
  const technicianPicker = staff.length > 0 ? (
    <div className="mt-3">
      <label htmlFor="job-card-technician" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Technician <span className="font-normal">(optional, can be chosen later)</span></label>
      <select data-search="person" id="job-card-technician" name="technicianId" defaultValue="" className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]">
        <option value="">Choose later</option>
        {staff.map((t) => (
          <option key={t.id} value={t.id}>{staffOptionLabel(t)}</option>
        ))}
      </select>
    </div>
  ) : null;

  useEffect(() => {
    if (!selectedVehicle || !selectedVehicle.vehicleType) {
      setSupervisors([]);
      setSupervisorsState('idle');
      return;
    }
    const requestId = ++supervisorsRequestId.current;
    setSupervisorsState('loading');
    listEligibleSupervisorsForVehicleType(selectedVehicle.vehicleType)
      .then((result) => {
        if (requestId !== supervisorsRequestId.current) return;
        setSupervisors(result.supervisors);
        setUsingFallbackSupervisors(result.usingFallback);
        setSupervisorsState('success');
      })
      .catch(() => {
        if (requestId !== supervisorsRequestId.current) return;
        setSupervisors([]);
        setSupervisorsState('error');
      });
  }, [selectedVehicle?.id, selectedVehicle?.vehicleType]);

  return (
    <>
      <div>
        <label className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Customer</label>
        <CustomerSearchField required onSelect={setCustomerId} defaultValue={initialCustomer?.id} defaultLabel={initialCustomer?.label} />
      </div>

      <div>
        <label className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Vehicle</label>
        {!customerId ? (
          <p className="rounded-[var(--ejo-radius-md)] border border-dashed border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-xs text-[var(--ejo-text-muted)]">
            Select a customer above first.
          </p>
        ) : vehiclesState === 'loading' ? (
          <p className="flex items-center gap-2 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-xs text-[var(--ejo-text-muted)]">
            <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
            Loading this customer&apos;s vehicles…
          </p>
        ) : vehiclesState === 'error' ? (
          <p className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-error)]/30 bg-[var(--ejo-error)]/5 px-3 py-2 text-xs text-[var(--ejo-error)]">
            Could not load this customer&apos;s vehicles — try selecting them again.
          </p>
        ) : vehicles.length === 0 ? (
          <p className="rounded-[var(--ejo-radius-md)] border border-dashed border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-xs text-[var(--ejo-text-muted)]">
            This customer has no registered vehicles yet.{' '}
            <LoadingLink href="/workshop/vehicles" className="text-[var(--ejo-primary)] underline">
              Register one
            </LoadingLink>{' '}
            first.
          </p>
        ) : (
          <select aria-label="Vehicle"
            name="vehicleId"
            required
            value={selectedVehicleId}
            onChange={(e) => setSelectedVehicleId(e.target.value)}
            className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
          >
            {vehicles.map((v) => (
              <option key={v.id} value={v.id}>
                {vehicleRef(v, true)} — {[v.year, v.make, v.model].filter(Boolean).join(' ') || 'Vehicle'}
              </option>
            ))}
          </select>
        )}
        <p className="mt-1 text-[11px] text-[var(--ejo-text-muted)]">
          Only this customer&apos;s vehicles are listed.
        </p>
      </div>

      {selectedVehicle && runsAlone ? (
        <div>
          {!selectedVehicle.vehicleType ? (
            <p className="mb-2 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-warning)]/30 bg-[var(--ejo-warning)]/5 px-3 py-2 text-xs text-[var(--ejo-warning)]">
              This vehicle has no Passenger/Commercial type on file — set it on the{' '}
              <LoadingLink href="/workshop/vehicles" className="underline">Vehicles page</LoadingLink> before opening a Job Card for it.
            </p>
          ) : null}
          {technicianPicker}
          <p className="mt-1 text-[11px] text-[var(--ejo-text-muted)]">You supervise this job: nothing waits for a supervisor.</p>
        </div>
      ) : selectedVehicle ? (
        <div>
          <label className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">
            Assign to supervisor <span className="text-[var(--ejo-error)]">*</span>
          </label>
          {!selectedVehicle.vehicleType ? (
            <p className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-warning)]/30 bg-[var(--ejo-warning)]/5 px-3 py-2 text-xs text-[var(--ejo-warning)]">
              This vehicle has no Passenger/Commercial type on file — set it on the{' '}
              <LoadingLink href="/workshop/vehicles" className="underline">Vehicles page</LoadingLink> before opening a Job Card
              for it.
            </p>
          ) : supervisorsState === 'loading' ? (
            <p className="flex items-center gap-2 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-xs text-[var(--ejo-text-muted)]">
              <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
              Loading eligible supervisors…
            </p>
          ) : supervisorsState === 'error' ? (
            <p className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-error)]/30 bg-[var(--ejo-error)]/5 px-3 py-2 text-xs text-[var(--ejo-error)]">
              Could not load eligible supervisors — try selecting the vehicle again.
            </p>
          ) : supervisors.length === 0 ? (
            <p className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-error)]/30 bg-[var(--ejo-error)]/5 px-3 py-2 text-xs text-[var(--ejo-error)]">
              No eligible supervisor is currently active — a Job Card cannot be opened
              until at least one exists.
            </p>
          ) : (
            <select data-search="person" aria-label="Supervisor"
              name="supervisorId"
              required
              defaultValue=""
              className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
            >
              <option value="" disabled>Select a supervisor…</option>
              {supervisors.map((s) => (
                <option key={s.id} value={s.id}>{staffOptionLabel(s)}</option>
              ))}
            </select>
          )}
          {supervisorsState === 'success' && usingFallbackSupervisors ? (
            <p className="mt-1 text-[11px] text-[var(--ejo-warning)]">
              No supervisor is set up for this vehicle&apos;s workshop department yet, so Master Administrators
              are listed instead.
            </p>
          ) : (
            <p className="mt-1 text-[11px] text-[var(--ejo-text-muted)]">
              They&apos;ll be emailed to come inspect the vehicle and begin the assessment.
            </p>
          )}
          {technicianPicker}
        </div>
      ) : null}
    </>
  );
}
