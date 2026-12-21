import { layoutGuardAny } from '@/lib/authz/layout-guard';
import { allows } from '@/lib/authz/server';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { canRevealPrivate } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { notFound } from 'next/navigation';
import { getRoadTest, getSecurityRoles, getSecurityHistory, canDecideRoadTest } from '@/lib/actions/security';
import { roadTestActionFormAction, securityFollowUpFormAction } from '@/lib/actions/security-form-handlers';
import { LoadingLink } from '@/components/LoadingLink';
import { SecurityNav } from '@/components/SecurityNav';
import { SecurityHistory } from '@/components/SecurityHistory';
import { PrintMenu } from '@/components/print/PrintMenu';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';
import { SubmitButton } from '@/components/SubmitButton';
import { ROAD_TEST_STATUS_LABEL, durationText, minutesBetween, roadTestOverdueMinutes } from '@/lib/security-rules';
import { formatDateTime } from '@/lib/utils/format-date';
import { BackLink, PageTitle, StatusChip } from '@/components/ui';
import { CustomerLink } from '@/components/CustomerLink';

const DONE: Record<string, string> = {
  approved_now: 'Road test approved on the spot — you have the authority to approve it. Security and the driver have been told; the gate records the time out and odometer.',
  requested: 'Road test requested — the Manager has been asked to approve it.',
  approve: 'Approved — Security has been told.',
  decline: 'Declined — the requester has been told.',
  cancel: 'Road test cancelled.',
  gate_out: 'Out on road test — time and odometer recorded.',
  gate_in: 'Back — time and odometer recorded; the vehicle\u2019s odometer is updated.',
  extend: 'Road test extended.',
  follow_up: 'Follow-up saved.',
};

export default async function RoadTestPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ status?: string; error?: string }> }) {
  const refused = await layoutGuardAny(['security.view', 'workshop.job_card.view'], '/security/road-tests');
  if (refused) return refused;
  const reveal = await canRevealPrivate();
  const { id } = await params;
  const { status, error } = await searchParams;
  const [r, roles, history, canDecide] = await Promise.all([getRoadTest(id), getSecurityRoles(), getSecurityHistory('RoadTestPermit', id), canDecideRoadTest(id)]);
  if (!r) notFound();
  // Customer names link to their Customers (CRM) page for those who may open it.
  const canSeeCustomers = await allows('crm.view');
  const away = minutesBetween(r.gateOutAt, r.gateInAt);
  const km = r.startOdometer !== null && r.endOdometer !== null ? r.endOdometer - r.startOdometer : null;
  const over = roadTestOverdueMinutes(r);
  const rec = r.jobCard ? { number: r.jobCard.jobNumber, href: `/workshop/job-cards/${r.jobCard.id}`, customer: customerName(r.jobCard.customer, reveal), customerId: r.jobCard.customer.id } : r.vehicleService ? { number: r.vehicleService.serviceNumber, href: `/workshop/vehicle-service/${r.vehicleService.id}`, customer: customerName(r.vehicleService.customer, reveal), customerId: r.vehicleService.customer.id } : null;
  const input = 'rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
  const btn = 'rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90';
  const line = 'rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-4 py-2 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]';
  const Hidden = ({ action }: { action: string }) => (<><FormPendingOverlay /><input type="hidden" name="permitId" value={r.id} /><input type="hidden" name="action" value={action} /></>);
  const Row = ({ k, val }: { k: string; val: string | null | undefined }) => (val ? <div className="flex justify-between gap-3 py-1 text-sm"><dt className="text-[var(--ejo-text-muted)]">{k}</dt><dd className="text-right text-[var(--ejo-text)]">{val}</dd></div> : null);
  const kmText = (n: number | null) => (n === null ? null : `${n.toLocaleString('en-NG')} km`);
  return (
    <div className="p-4 sm:p-8">
      <BackLink href="/security/road-tests" label="Back to Road tests" className="mb-4" />
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <PageTitle icon="road">Road test {r.permitNumber}</PageTitle>
          <p className="mt-1 text-sm text-[var(--ejo-text-muted)]">{[r.vehicle.make, r.vehicle.model].filter(Boolean).join(' ')}{vehicleTag(r.vehicle, reveal) ? ` — ${vehicleTag(r.vehicle, reveal)}` : ''} · requested by {r.requestedBy.fullName} on {formatDateTime(r.createdAt)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {['APPROVED', 'OUT', 'RETURNED'].includes(r.status) ? <PrintMenu orgHref={`/print/road-test/${r.id}`} clientHref={`/print/road-test/${r.id}?variant=client`} clientLabel="Driver Copy" align="right" /> : null}
          <StatusChip status={r.status} label={ROAD_TEST_STATUS_LABEL[r.status]} className="px-3 py-1 text-sm" />
        </div>
      </div>
      <SecurityNav active="/security/road-tests" />
      {status && DONE[status] ? <div className="mb-6 max-w-2xl"><FormFeedbackBanner kind="success" message={DONE[status]!} /></div> : null}
      {error ? <div className="mb-6 max-w-2xl"><FormFeedbackBanner kind="error" message={error} /></div> : null}
      {over > 0 ? <div className="mb-6 max-w-2xl"><FormFeedbackBanner kind="error" message={`Past its expected return by ${durationText(over)}.`} /></div> : null}
      <div className="mb-6 grid gap-6 lg:grid-cols-2">
        <dl className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-6">
          <Row k="Record" val={rec?.number} />
          {rec?.customer ? <div className="flex justify-between gap-3 py-1 text-sm"><dt className="text-[var(--ejo-text-muted)]">Customer</dt><dd className="text-right text-[var(--ejo-text)]"><CustomerLink id={rec.customerId} name={rec.customer} canView={canSeeCustomers} /></dd></div> : null}
          <Row k="Plate / VIN" val={[vehicleTag(r.vehicle, reveal), r.vehicle.chassisNumber].filter(Boolean).join(' · ') || null} />
          <Row k="Driver" val={`${r.driver.fullName}${r.driver.phone ? ` · ${r.driver.phone}` : ''}`} />
          {r.people.length ? <Row k="Going along" val={r.people.map((x: { name: string; employeeId: string | null }) => `${x.name}${x.employeeId ? ` (${x.employeeId})` : ''}`).join(', ')} /> : null}
          <Row k="Checking" val={r.purpose} />
          <Row k="Route" val={r.route} />
          <Row k="Expected duration" val={durationText(r.expectedDurationMinutes)} />
          <Row k="Approved by" val={r.managerApprovedBy && r.managerApprovedAt ? `${r.managerApprovedBy.fullName} · ${formatDateTime(r.managerApprovedAt)}` : null} />
          <Row k="Declined" val={r.declinedBy && r.declinedAt ? `${r.declinedBy.fullName} · ${formatDateTime(r.declinedAt)} — ${r.declineReason ?? ''}` : null} />
          <Row k="Cancelled because" val={r.cancelReason} />
          <Row k="Time out" val={r.gateOutAt ? `${formatDateTime(r.gateOutAt)}${r.gateOutBy ? ` · ${r.gateOutBy.fullName}` : ''}` : null} />
          <Row k="Odometer out" val={kmText(r.startOdometer)} />
          <Row k="Time in" val={r.gateInAt ? `${formatDateTime(r.gateInAt)}${r.gateInBy ? ` · ${r.gateInBy.fullName}` : ''}` : null} />
          <Row k="Odometer in" val={kmText(r.endOdometer)} />
          <Row k="Distance driven" val={kmText(km)} />
          <Row k="Time out of the compound" val={away !== null ? durationText(away) : null} />
          <Row k="Return notes" val={r.returnNotes} />
          <p className="mt-2 flex flex-wrap gap-4 text-xs">
            {rec && (await allows('workshop.job_card.view')) ? <LoadingLink href={rec.href} className="text-[var(--ejo-primary)] hover:underline">Open {rec.number} →</LoadingLink> : null}
            <LoadingLink href={`/workshop/vehicles/${r.vehicle.id}/edit`} className="text-[var(--ejo-primary)] hover:underline">Open the vehicle →</LoadingLink>
          </p>
        </dl>
        <div className="h-fit space-y-3 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-6">
          <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Actions</h2>
          {canDecide ? (
            <>
              <form action={roadTestActionFormAction}><Hidden action="approve" /><SubmitButton label="Approve road test" pendingLabel="Saving…" className={btn} /></form>
              {r.requestedBy.id === roles.userId ? null : <form action={roadTestActionFormAction} className="flex flex-wrap gap-2"><Hidden action="decline" /><input name="reason" required placeholder="Reason for declining" className={`${input} min-w-0 flex-1`} /><SubmitButton label="Decline" pendingLabel="Saving…" className={line} /></form>}
            </>
          ) : r.status === 'PENDING_MANAGER' ? <p className="text-sm text-[var(--ejo-text-muted)]">Waiting for the Manager to approve.</p> : null}
          {r.status === 'APPROVED' && roles.isGate ? (
            <form action={roadTestActionFormAction} className="flex flex-wrap gap-2"><Hidden action="gate_out" /><p className="w-full text-xs text-[var(--ejo-text-muted)]">Read the vehicle&apos;s <b>odometer</b> (total km, not the trip meter). Last recorded: {r.vehicle.mileage !== null ? `${r.vehicle.mileage.toLocaleString('en-NG')} km` : 'not recorded yet'}.</p><input aria-label="Odometer reading now (km)" placeholder="Odometer reading now (km)" name="odometer" type="number" min={0} step={1} required defaultValue={r.vehicle.mileage ?? ''} className={`${input} min-w-0 flex-1`} /><SubmitButton label="Record time out" pendingLabel="Saving…" className={btn} /></form>
          ) : null}
          {r.status === 'OUT' && roles.isGate ? (
            <>
              <form action={roadTestActionFormAction} className="space-y-2"><Hidden action="gate_in" /><p className="text-xs text-[var(--ejo-text-muted)]">Read the <b>odometer</b> now (total km). It went out at {r.startOdometer !== null ? `${r.startOdometer.toLocaleString('en-NG')} km` : '—'}.</p><div className="flex flex-wrap gap-2"><input aria-label="Odometer reading now (km)" placeholder="Odometer reading now (km)" name="odometer" type="number" min={r.startOdometer ?? 0} step={1} required className={`${input} min-w-0 flex-1`} /><input name="notes" placeholder="Notes (optional)" className={`${input} min-w-0 flex-1`} /></div><SubmitButton label="Record time in" pendingLabel="Saving…" className={btn} /></form>
              <form action={roadTestActionFormAction} className="flex flex-wrap gap-2 border-t border-[var(--ejo-border)] pt-3"><Hidden action="extend" />
                <select aria-label="Extra time" name="extraMinutes" required defaultValue="" className={input}><option value="" disabled>Extend by…</option>{[15, 30, 45, 60, 90, 120].map((m) => <option key={m} value={m}>{durationText(m)}</option>)}</select>
                <input name="reason" required placeholder="Reason" className={`${input} min-w-0 flex-1`} /><SubmitButton label="Extend" pendingLabel="Saving…" className={line} />
              </form>
            </>
          ) : null}
          {roles.isFrontDesk && ['APPROVED', 'OUT'].includes(r.status) ? (
            <form action={securityFollowUpFormAction} className="flex flex-wrap gap-2 border-t border-[var(--ejo-border)] pt-3"><FormPendingOverlay /><input type="hidden" name="entityType" value="RoadTestPermit" /><input type="hidden" name="entityId" value={r.id} /><input name="note" required placeholder="Follow-up note" className={`${input} min-w-0 flex-1`} /><SubmitButton label="Add note" pendingLabel="Saving…" className={line} /></form>
          ) : null}
          {['PENDING_MANAGER', 'APPROVED'].includes(r.status) && (r.requestedBy.id === roles.userId || roles.isManager || roles.isMaster) ? (
            <form action={roadTestActionFormAction} className="flex flex-wrap gap-2 border-t border-[var(--ejo-border)] pt-3"><Hidden action="cancel" /><input name="reason" required placeholder="Reason for cancelling" className={`${input} min-w-0 flex-1`} /><SubmitButton label="Cancel road test" pendingLabel="Saving…" className="text-sm font-medium text-[var(--ejo-error)] hover:underline" /></form>
          ) : null}
          {['RETURNED', 'DECLINED', 'CANCELLED'].includes(r.status) ? <p className="text-sm text-[var(--ejo-text-muted)]">This road test is closed.</p> : null}
        </div>
      </div>
      <SecurityHistory history={history} />
    </div>
  );
}
