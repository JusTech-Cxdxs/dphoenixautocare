import { layoutGuardAny } from '@/lib/authz/layout-guard';
import { allows } from '@/lib/authz/server';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { canRevealPrivate } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { notFound } from 'next/navigation';
import { getClearedVehicle, getSecurityRoles } from '@/lib/actions/security';
import { confirmVehicleExitFormAction } from '@/lib/actions/security-form-handlers';
import { LoadingLink } from '@/components/LoadingLink';
import { SecurityNav } from '@/components/SecurityNav';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';
import { SubmitButton } from '@/components/SubmitButton';
import { formatDateTime } from '@/lib/utils/format-date';
import { BackLink, PageTitle } from '@/components/ui';

/** One released vehicle — check it against what is at the gate, then
 * confirm the exit. */
export default async function ReleaseVehiclePage({ params, searchParams }: { params: Promise<{ kind: string; id: string }>; searchParams: Promise<{ error?: string }> }) {
  const refused = await layoutGuardAny(['security.view'], '/security/vehicles');
  if (refused) return refused;
  const reveal = await canRevealPrivate();
  const { kind: slug, id } = await params;
  const { error } = await searchParams;
  const kind = slug === 'job-card' ? 'JOB_CARD' : slug === 'vehicle-service' ? 'VEHICLE_SERVICE' : null;
  if (!kind) notFound();
  const [v, roles] = await Promise.all([getClearedVehicle(kind, id), getSecurityRoles()]);
  if (!v) notFound();
  const naira = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2 })}`;
  const input = 'w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
  const Row = ({ k, val }: { k: string; val: string | null | undefined }) => <div className="flex justify-between gap-3 py-1.5 text-sm"><dt className="text-[var(--ejo-text-muted)]">{k}</dt><dd className="text-right font-medium text-[var(--ejo-text)]">{val || '—'}</dd></div>;
  return (
    <div className="p-4 sm:p-8">
      <BackLink href="/security/vehicles" label="Back to Vehicles cleared to leave" className="mb-4" />
      <PageTitle icon="car">{[v.vehicle.make, v.vehicle.model].filter(Boolean).join(' ') || 'Vehicle'}{vehicleTag(v.vehicle, reveal) ? ` — ${vehicleTag(v.vehicle, reveal)}` : ''}</PageTitle>
      <p className="mb-4 mt-1 text-sm text-[var(--ejo-text-muted)]">Released with {v.number}</p>
      <SecurityNav active="/security/vehicles" />
      {error ? <div className="mb-6 max-w-2xl"><FormFeedbackBanner kind="error" message={error} /></div> : null}
      <div className="grid gap-6 lg:grid-cols-2">
        <dl className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-6">
          <Row k="Plate" val={vehicleTag(v.vehicle, reveal)} />
          <Row k="VIN" val={v.vehicle.chassisNumber} />
          <Row k="Odometer" val={v.vehicle.mileage !== null && v.vehicle.mileage !== undefined ? `${v.vehicle.mileage.toLocaleString('en-NG')} km` : null} />
          <Row k="Record" val={`${v.number}${v.cancelled ? ' (handed back)' : ''}`} />
          <Row k="Customer" val={`${customerName(v.customer, reveal)}${v.customer.phone ? ` · ${v.customer.phone}` : ''}`} />
          <Row k="Released by the Workshop" val={v.releasedAt ? formatDateTime(v.releasedAt) : null} />
          <Row k="Collected by (at checkout)" val={v.collectedBy} />
          {v.total !== null ? <Row k="Customer total / paid" val={`${naira(v.total)} / ${naira(v.paid)}`} /> : <Row k="Paid" val={naira(v.paid)} />}
          {(await allows('workshop.job_card.view')) ? <p className="mt-2 text-xs"><LoadingLink href={kind === 'JOB_CARD' ? `/workshop/job-cards/${v.id}` : `/workshop/vehicle-service/${v.id}`} className="text-[var(--ejo-primary)] hover:underline">Open {v.number} →</LoadingLink></p> : null}
        </dl>
        <div className="h-fit rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-6">
          {v.exit ? (
            <>
              <p className="text-sm text-[var(--ejo-text)]">This vehicle has already left — {v.exit.exitNumber}.</p>
              <LoadingLink href={`/security/vehicles/exits/${v.exit.id}`} className="mt-2 inline-block text-sm text-[var(--ejo-primary)] hover:underline">Open the exit record →</LoadingLink>
            </>
          ) : !v.released ? (
            <p className="text-sm text-[var(--ejo-error)]">Not released by the Workshop — this vehicle may not leave.</p>
          ) : roles.isGate ? (
            <form action={confirmVehicleExitFormAction} className="space-y-3">
              <FormPendingOverlay />
              <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Confirm exit through the gate</h2>
              <input type="hidden" name="kind" value={kind} />
              <input type="hidden" name="recordId" value={v.id} />
              <div><label htmlFor="vehicles-release-collectedBy" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Collected by (person taking the vehicle out)</label><input id="vehicles-release-collectedBy" name="collectedBy" defaultValue={v.collectedBy ?? ''} required className={input} /></div>
              <div><label htmlFor="vehicles-release-notes" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Notes (optional)</label><input id="vehicles-release-notes" name="notes" placeholder="e.g. plate and VIN checked" className={input} /></div>
              <p className="text-xs text-[var(--ejo-text-muted)]">Check the plate and VIN on the vehicle against this record before confirming.</p>
              <SubmitButton label="Confirm exit" pendingLabel="Recording…" className="rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90" />
            </form>
          ) : (
            <p className="text-sm text-[var(--ejo-text-muted)]">Security confirms the exit at the gate.</p>
          )}
        </div>
      </div>
    </div>
  );
}
