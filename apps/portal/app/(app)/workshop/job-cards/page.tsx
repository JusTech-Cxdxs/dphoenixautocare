import { VehicleRecordLink } from '@/components/VehicleRecordLink';
import { layoutGuardRoute } from '@/lib/authz/layout-guard';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { canRevealPrivate } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { FormJumpLink } from '@/components/ui/FormJumpLink';
import { ResponsiveTable } from '@/components/ui/ResponsiveTable';
import { allows, jobsAssignedOnly } from '@/lib/authz/server';
import { OrgTrail } from '@/components/OrgTrail';
import { LoadingLink } from '@/components/LoadingLink';
import { getJobCardOutcomes } from '@/lib/actions/visit-outcomes';
import { OutcomeFilterTabs } from '@/components/OutcomeFilterTabs';
import { matchesOutcomeFilter, outcomeBadge, parseOutcomeFilter, OUTCOME_FILTERS } from '@/lib/visit-outcome';
import { actsForAnyRole, listFinishedJobCardIds, listJobCardPage, listStaffForNewJobCard } from '@/lib/actions/workshop';
import { ListPager } from '@/components/ListPager';
import { readPaging } from '@/lib/list-paging';
import { getWorkshopBranchId } from '@/lib/workshop-core';
import { JOB_STATES, isJobState } from '@/lib/job-card-states';
import { createJobCardFormAction } from '@/lib/actions/workshop-form-handlers';
import { OneTapResend } from '@/components/OneTapWarning';
import { readDraft } from '@/lib/skips-core';
import { SubmitButton } from '@/components/SubmitButton';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { CustomerVehiclePicker } from '@/components/CustomerVehiclePicker';
import { CategoryFilterTabs } from '@/components/CategoryFilterTabs';
import { ComplaintListInput } from '@/components/ComplaintListInput';
import { BinnedNotice } from '@/components/RecycleBinPanel';
import { LiveSearchInput } from '@/components/LiveSearchInput';
import { BackLink, PageHeader, StatusChip } from '@/components/ui';
import { OPEN_FOR_TAG, noCustomerApproval } from '@/lib/continue-without-approval-core';
import { CustomerLink } from '@/components/CustomerLink';
import { parseJobCardPrefill } from '@/lib/enyo/prefill';
import { checkJobCardPrefill, checkServiceVehiclePrefill } from '@/lib/enyo/prefill-server';
import { reworkPrefill } from '@/lib/workshop/rework';
import { ServiceJobCardBadge } from '@/components/ServiceJobCardBadge';
import { ExportAction } from '@/components/ExportAction';

const STATUS_LABEL: Record<string, string> = {
  CHECKED_IN: 'Checked In',
  IN_PROGRESS: 'In Progress',
  AWAITING_PARTS: 'Awaiting Parts',
  QUALITY_CHECK: 'Quality Check',
  AWAITING_CUSTOMER_APPROVAL: 'Awaiting Customer Approval',
  COMPLETED: 'Completed',
  READY_FOR_COLLECTION: 'Ready for Collection',
  CLOSED: 'Closed',
  CHECKED_OUT: 'Checked Out',
  CANCELLED: 'Cancelled',
};


/** "What is this visit for?": each choice a pill at least 44px tall, the radio itself covering it (see the form). */
const VISIT_PILL = 'relative flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--ejo-border)] px-4 font-medium has-[:checked]:border-[var(--ejo-primary)] has-[:checked]:bg-[var(--ejo-primary)]/10 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--ejo-primary)]';
const VISIT_RADIO = 'peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer appearance-none rounded-full opacity-0';
const VISIT_DOT = 'h-4 w-4 shrink-0 rounded-full border-2 border-[var(--ejo-border)] peer-checked:border-[var(--ejo-primary)] peer-checked:bg-[var(--ejo-primary)] peer-checked:shadow-[inset_0_0_0_2px_var(--ejo-surface)]';

export default async function WorkshopJobCardsPage({
  searchParams,
}: {
  searchParams: Promise<{ draft?: string; page?: string; size?: string; q?: string; type?: string; state?: string; status?: string; error?: string; outcome?: string; binned?: string; prefill?: string; customerId?: string; vehicleId?: string; complaint?: string | string[]; mileage?: string; service?: string; vehicle?: string; rework?: string }>;
}) {
  const refused = await layoutGuardRoute('/workshop/job-cards');
  if (refused) return refused;
  const reveal = await canRevealPrivate();
  const sp = await searchParams;
  // A press that answered with a one-tap warning (a second open Job Card on the vehicle): Continue sends it again.
  const oneTap = readDraft(sp.draft);
  const { q, type, error, outcome: rawOutcome, binned } = sp;
  const canCreateJobCard = await allows('workshop.job_card.create');
  // A form prepared by Enyo is only resolved for people who may open a Job Card.
  const enyoPrefill = canCreateJobCard ? await checkJobCardPrefill(parseJobCardPrefill(sp)) : null;
  // "Open a service Job Card" from a vehicle (?service=1&vehicle=<id>).
  const forService = sp.service === '1';
  // Stage 5: "Open a rework" from a finished job (?rework=<id>): its customer, vehicle and number filled in.
  const reworkFill = canCreateJobCard && !enyoPrefill ? await reworkPrefill(sp.rework) : null;
  const prefill = canCreateJobCard ? enyoPrefill ?? reworkFill ?? (forService ? await checkServiceVehiclePrefill(sp.vehicle) : null) : null;
  // Customer names link to their Customers (CRM) page for those who may open it.
  const canSeeCustomers = await allows('crm.view');
  // Stage 5: the MD's "No customer approval" tag, on open jobs only (information, never a block).
  const seesNoApprovalTag = await allows('workshop.vehicle.release');
  // Front Desk (acting supervisor, while that setting is on) or the MD opens the Job Card and supervises it: no supervisor to choose.
  const runsAlone = canCreateJobCard ? await actsForAnyRole(await getWorkshopBranchId().catch(() => null)) : false;
  // Staff choices are only loaded for people allowed to open a Job Card.
  const technicianStaff = canCreateJobCard ? await listStaffForNewJobCard().catch(() => []) : [];
  const outcomeFilter = parseOutcomeFilter(rawOutcome);
  const vehicleType = type === 'PASSENGER' || type === 'COMMERCIAL' ? type : undefined;
  // A figure's list (the dashboard's workshop boxes): exactly the Job Cards it counts.
  const state = isJobState(sp.state) ? sp.state : null;
  const statuses = state ? JOB_STATES[state].statuses : undefined;
  // How each finished Job Card ended — completed, or cancelled (refunded or
  // not): the counts on the outcome tabs cover every Job Card the search
  // matches, not only this page.
  const finishedIds = await listFinishedJobCardIds({ search: q, vehicleType, statuses });
  const outcomes = await getJobCardOutcomes(finishedIds);
  const outcomeCounts = Object.fromEntries(
    OUTCOME_FILTERS.map((f) => [f.key, finishedIds.filter((id) => outcomes[id] && matchesOutcomeFilter(f.key, outcomes[id]!.outcome, outcomes[id]!.refund)).length]),
  );
  const onlyIds = outcomeFilter ? finishedIds.filter((id) => outcomes[id] && matchesOutcomeFilter(outcomeFilter, outcomes[id]!.outcome, outcomes[id]!.refund)) : undefined;
  // One page at a time (25 or 50 rows); the page and the search stay in the address.
  const paging = readPaging(sp);
  const list = await listJobCardPage({ search: q, vehicleType, statuses, onlyIds, page: paging.page, size: paging.size });
  const jobCards = list.rows;
  const shown = jobCards;
  const shownPaging = { page: list.page, size: list.size, skip: (list.page - 1) * list.size, take: list.size };

  return (
    <div className="p-8">
      <BackLink href="/workshop" label="Back to Workshop" className="mb-4" />
      <BinnedNotice reference={binned} />
      {state ? (
        <p data-testid="job-list-filter" className="mb-4 flex flex-wrap items-center gap-2 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-primary)]/30 bg-[var(--ejo-primary)]/5 px-3 py-2 text-sm">
          <span>Showing <strong>{JOB_STATES[state].label}</strong>: <span data-testid="job-list-count">{list.total}</span> {list.total === 1 ? 'Job Card' : 'Job Cards'}.</span>
          <LoadingLink href="/workshop/job-cards" className="font-medium text-[var(--ejo-primary)] hover:underline">Show all</LoadingLink>
        </p>
      ) : null}
      {error ? <FormFeedbackBanner kind="error" message={error} /> : null}
      {oneTap && canCreateJobCard ? <div id="one-tap" className="scroll-mt-24"><OneTapResend action={createJobCardFormAction} draft={oneTap} /></div> : null}
      {sp.status === 'technician-declined' ? <FormFeedbackBanner kind="success" message="You declined the job. It goes back to the supervisor to assign someone else, and leaves your list." /> : null}
      <PageHeader
        icon="clipboard"
        title="Job Cards"
        description={<><OrgTrail area="Workshop" /></>}
        actions={<span className="flex flex-wrap items-center gap-2"><ExportAction kind="job-cards" params={sp} /><ExportAction kind="invoices" params={{ q: sp.q }} label="Export invoices" /></span>}
      />

      <CategoryFilterTabs basePath="/workshop/job-cards" currentType={vehicleType} preserveParams={{ q }} />
      <OutcomeFilterTabs basePath="/workshop/job-cards" current={outcomeFilter} preserveParams={{ q, type: vehicleType }} counts={outcomeCounts} />

      <form className="mb-6 flex gap-2" action="/workshop/job-cards">
        {vehicleType ? <input type="hidden" name="type" value={vehicleType} /> : null}
        <LiveSearchInput
          type="search" name="q"
          defaultValue={q ?? ''}
          placeholder="Search by job number, customer, vehicle/VIN, or technician…"
          className="w-full max-w-md rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
        />
        <button
          type="submit"
          className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-4 py-2 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-surface)]"
        >
          Search
        </button>
      </form>

      {canCreateJobCard ? <FormJumpLink target="open-job-card" startOpen={Boolean(error || prefill)}>Open a new Job Card</FormJumpLink> : null}
      <div className={canCreateJobCard ? "grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]" : "grid gap-6"}>
        <div className="min-w-0">
        <ResponsiveTable className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)]">
          {shown.length === 0 ? (
            <div className="p-8 text-center text-sm text-[var(--ejo-text-muted)]">
              {q
                ? `No Job Cards match "${q}".`
                : vehicleType || outcomeFilter
                  ? 'No Job Cards match this filter.'
                  : 'No Job Cards yet. Open the first one using the form on the right.'}
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--ejo-border)] text-left text-[var(--ejo-text-muted)]">
                  <th className="px-4 py-3 font-medium">Job #</th>
                  <th className="px-4 py-3 font-medium">Customer</th>
                  <th className="px-4 py-3 font-medium">Vehicle</th>
                  <th className="px-4 py-3 font-medium">Technician</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Outcome</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((jc: (typeof jobCards)[number]) => (
                  <tr key={jc.id} className="border-b border-[var(--ejo-border)] last:border-0">
                    <td className="px-4 py-3 font-medium">
                      <LoadingLink href={`/workshop/job-cards/${jc.id}`} className="inline-flex min-h-11 items-center text-[var(--ejo-primary)] hover:underline md:min-h-0">
                        {jc.jobNumber}
                      </LoadingLink>
                      {/* Phase 5: a direct invoice, issued without the job card steps (its own page reads it first). */}
                      {jc.directInvoice ? <span className="mt-1 block w-fit rounded-full bg-[var(--ejo-primary)]/10 px-2 py-0.5 text-[10px] font-medium text-[var(--ejo-primary)]" data-testid="direct-invoice-chip">Direct invoice</span> : null}
                      {jc.isService ? <ServiceJobCardBadge className="mt-1 block" /> : null}
                      {jc.escalatedFromVehicleService ? (
                        <LoadingLink
                          href={`/workshop/vehicle-service/${jc.escalatedFromVehicleService.id}`}
                          className="mt-1 block w-fit rounded-full bg-[var(--ejo-warning)]/15 px-2 py-0.5 text-[10px] font-medium text-[var(--ejo-warning)] hover:underline"
                          title="This Job Card continues an escalated Vehicle Service"
                        >
                          Escalated from {jc.escalatedFromVehicleService.serviceNumber}
                        </LoadingLink>
                      ) : null}
                    </td>
                    <td data-label="Customer" className="px-4 py-3 text-[var(--ejo-text-muted)]"><CustomerLink id={jc.customerId} name={customerName(jc.customer, reveal)} canView={canSeeCustomers} className="inline-flex min-h-11 items-center md:min-h-0" /></td>
                    <td data-label="Vehicle" className="px-4 py-3 text-[var(--ejo-text-muted)]">
                      <VehicleRecordLink vehicle={jc.vehicle} className="inline-flex min-h-11 items-center hover:underline hover:text-[var(--ejo-text)] md:min-h-0">
                        {vehicleTag(jc.vehicle, reveal) || [jc.vehicle.make, jc.vehicle.model].filter(Boolean).join(' ') || '—'}
                      </VehicleRecordLink>
                    </td>
                    <td data-label="Technician" className="px-4 py-3 text-[var(--ejo-text-muted)]">
                      {jc.assignedTechnician?.fullName ?? 'Unassigned'}
                    </td>
                    <td data-label="Status" className="px-4 py-3">
                      <StatusChip status={jc.status} label={STATUS_LABEL[jc.status]} />
                      {seesNoApprovalTag && OPEN_FOR_TAG.includes(jc.status) && noCustomerApproval({ status: jc.status, workStartedAt: jc.workStartedAt, reworkCharge: jc.reworkCharge ? String(jc.reworkCharge) : null, estimate: jc.estimate ?? null })
                        ? <span className="mt-1 block w-fit" data-testid="no-customer-approval"><StatusChip tone="neutral" label="No customer approval" /></span> : null}
                    </td>
                    <td data-label="Outcome" className="px-4 py-3">
                      {(() => {
                        const o = outcomes[jc.id];
                        const badge = o ? outcomeBadge(o.outcome, o.refund) : null;
                        return badge ? <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${badge.className}`}>{badge.label}</span> : <span className="text-xs text-[var(--ejo-text-muted)]">In progress</span>;
                      })()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </ResponsiveTable>
        <ListPager basePath="/workshop/job-cards" params={sp as Record<string, string | undefined>} paging={shownPaging} total={list.total} noun="Job Cards" testId="job-cards-pager" />
        </div>

        {canCreateJobCard ? (
        <div id="open-job-card" data-panel=""{...(error || prefill ? { "data-open": "" } : {})} className="h-fit rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5 ejo-side-panel scroll-mt-20">
          <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Open Job Card</h2>
          {enyoPrefill ? (
            <p role="status" className="mt-3 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-primary)]/30 bg-[var(--ejo-primary)]/5 px-3 py-2 text-xs text-[var(--ejo-text)]">
              Prepared by Enyo. Check the details, choose the supervisor and press &ldquo;Open Job Card&rdquo; — nothing is saved until you do.
            </p>
          ) : null}
          <form action={createJobCardFormAction} className="mt-4 space-y-3">
            <FormPendingOverlay />
            <fieldset>
              <legend className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">What is this visit for?</legend>
              {/* Two thumb-sized pills. The real radio covers its whole pill (see-through), so the
                  whole pill is the control for touch, keyboard and screen readers; the dot only shows the choice. */}
              <div className="grid grid-cols-2 gap-2 text-sm text-[var(--ejo-text)]">
                <label className={VISIT_PILL}>
                  <input type="radio" name="visitType" value="REPAIR" defaultChecked={!forService} data-testid="visit-type-repair" className={VISIT_RADIO} />
                  <span aria-hidden="true" className={VISIT_DOT} />
                  Repair
                </label>
                <label className={VISIT_PILL}>
                  <input type="radio" name="visitType" value="SERVICE" defaultChecked={forService} data-testid="visit-type-service" className={VISIT_RADIO} />
                  <span aria-hidden="true" className={VISIT_DOT} />
                  Service
                </label>
              </div>
              <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">A routine service starts the vehicle&rsquo;s next-service count when it is checked out. Enter the mileage so the next service can be worked out by distance too.</p>
            </fieldset>
            <CustomerVehiclePicker initialCustomer={prefill?.customer} initialVehicleId={prefill?.vehicleId} runsAlone={runsAlone} staff={technicianStaff} />
            <div>
              <label htmlFor="job-card-mileage" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Mileage at check-in (km) <span className="font-normal">— for a service, the next service by km is worked out from it</span></label>
              <input id="job-card-mileage" name="mileageAtCheckIn" type="number" defaultValue={prefill?.mileage ?? undefined} className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]" />
            </div>
            <details className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 py-2" open={Boolean(reworkFill)} data-testid="rework-field">
              <summary className="cursor-pointer text-xs font-medium text-[var(--ejo-text)]">Is this a comeback (rework) of an earlier job?</summary>
              <label htmlFor="job-card-rework-of" className="mb-1 mt-2 block text-xs font-medium text-[var(--ejo-text-muted)]">Original job card number</label>
              <input id="job-card-rework-of" name="reworkOfJobNumber" defaultValue={reworkFill?.reworkOf ?? ''} placeholder="For example JC-2026-000123" autoCapitalize="characters" className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]" />
              <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">The same vehicle, after that job was collected. The MD decides whether it is free or charged, and is told if the original job is not fully paid.</p>
            </details>
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">
                Complaints / reasons for visit <span className="font-normal">(optional: the job card shows &ldquo;No complaint written&rdquo; until one is)</span>
              </label>
              <ComplaintListInput initial={prefill?.complaints} />
            </div>
            <SubmitButton
              label="Open Job Card"
              pendingLabel="Opening…"
              className="w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90"
            />
          </form>
        </div>
        ) : null}
      </div>
    </div>
  );
}
