import { layoutGuardAny } from '@/lib/authz/layout-guard';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { canRevealPrivate } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { notFound } from 'next/navigation';
import { jobCardVisible, allows } from '@/lib/authz/server';
import { listUnmatchedStorePartLinesForJobCard, getFittingPartsForVehicle, getStoreBranchId } from '@/lib/actions/store';
import { getJobCard } from '@/lib/actions/workshop';
import { matchEstimateStorePartLineFormAction } from '@/lib/actions/store-form-handlers';
import { LoadingLink } from '@/components/LoadingLink';
import { SubmitButton } from '@/components/SubmitButton';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { pluralize } from '@/lib/utils/pluralize';
import { BackLink, PageTitle } from '@/components/ui';
import { CustomerLink } from '@/components/CustomerLink';

const WRENCH_ICON = (
  <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4 shrink-0 text-[var(--ejo-warning)]">
    <path
      d="M14.5 3.5a3 3 0 00-3.86 3.86L4 14l2 2 6.64-6.64a3 3 0 003.86-3.86l-2.1 2.1-1.9-.5-.5-1.9 2.1-2.1z"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
    />
  </svg>
);

/**
 * Store matching for one Job Card. Matched lines drop off the list; when
 * none are left, the Store can notify the workshop that matching is complete.
 */
export default async function JobCardMatchingPage({
  params,
  searchParams,
}: {
  params: Promise<{ jobCardId: string }>;
  searchParams: Promise<{ error?: string; status?: string }>;
}) {
  const refused = await layoutGuardAny(['store.view'], '/inventory');
  if (refused) return refused;
  const reveal = await canRevealPrivate();
  const { jobCardId } = await params;
  // An id the viewer can't see is a 404.
  if (!(await jobCardVisible(jobCardId, 'page'))) notFound();
  const { error, status } = await searchParams;
  const [branchId, jobCard, lines] = await Promise.all([
    getStoreBranchId(),
    getJobCard(jobCardId),
    listUnmatchedStorePartLinesForJobCard(jobCardId),
  ]);
  if (!jobCard) notFound();
  // Customer names link to their Customers (CRM) page for those who may open it.
  const canSeeCustomers = await allows('crm.view');

  const linesWithFittingParts = await Promise.all(
    lines.map(async (line: (typeof lines)[number]) => ({
      line,
      fittingParts: await getFittingPartsForVehicle(branchId, jobCard.vehicle, undefined, line.partTypeId ?? undefined),
    })),
  );

  const vehicleLine = [jobCard.vehicle.year, jobCard.vehicle.make, jobCard.vehicle.model, jobCard.vehicle.engineType].filter(Boolean).join(' ') || 'No vehicle details on file';

  return (
    <div className="p-8">
      <BackLink href="/inventory/estimate-matching" label="Back to Estimate Matching" className="mb-4" />
      <div className="mb-2 flex items-center gap-2">
        <PageTitle icon="match">Match — {jobCard.jobNumber}</PageTitle>
        <LoadingLink href={`/workshop/job-cards/${jobCard.id}`} className="text-xs text-[var(--ejo-primary)] hover:underline">
          Open Job Card
        </LoadingLink>
      </div>
      <p className="mb-6 text-sm text-[var(--ejo-text-muted)]">
        <CustomerLink id={jobCard.customerId} name={customerName(jobCard.customer, reveal)} canView={canSeeCustomers} /> —{' '}
        <LoadingLink href={`/workshop/vehicles/${jobCard.vehicle.id}/edit`} className="hover:underline">
          {vehicleLine}
        </LoadingLink>
        {vehicleTag(jobCard.vehicle, reveal) ? ` — ${vehicleTag(jobCard.vehicle, reveal)}` : ''}
      </p>

      {error ? (
        <div className="mb-6 max-w-xl">
          <FormFeedbackBanner kind="error" message={error} />
        </div>
      ) : null}
      {status === 'line_matched' ? (
        <div className="mb-6 max-w-xl">
          <FormFeedbackBanner kind="success" message="Matched." />
        </div>
      ) : null}

      {linesWithFittingParts.length === 0 ? (
        <div className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-success)]/30 bg-[var(--ejo-success)]/5 p-6">
          <p className="text-sm font-medium text-[var(--ejo-text)]">Every requested line for this Job Card is matched.</p>
          <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">
            The supervisor and technician have been notified. The estimate is ready to submit.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {linesWithFittingParts.map(({ line, fittingParts }) => (
            <div key={line.id} className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-warning)]/30 bg-[var(--ejo-warning)]/5 p-5">
              <div className="flex flex-wrap items-center gap-2">
                {WRENCH_ICON}
                <span className="text-sm font-medium text-[var(--ejo-text)]">{line.partType?.name ?? line.description}</span>
                {line.partType ? (
                  <span className="rounded-full bg-[var(--ejo-text-muted)]/10 px-2 py-0.5 text-[10px] font-medium text-[var(--ejo-text-muted)]">
                    {line.partType.category.name}
                  </span>
                ) : null}
                <span className="text-xs text-[var(--ejo-text-muted)]">× {line.quantity}</span>
              </div>

              {fittingParts.length === 0 ? (
                <p className="mt-2 pl-6 text-xs text-[var(--ejo-error)]">
                  No catalog Part for this vehicle and Part Type yet — add one under Parts Catalog before this line can be matched.
                </p>
              ) : (
                <form action={matchEstimateStorePartLineFormAction} className="mt-2 flex flex-wrap items-center gap-2 pl-6">
                  <FormPendingOverlay />
                  <input type="hidden" name="lineItemId" value={line.id} />
                  <input type="hidden" name="jobCardId" value={jobCard.id} />
                  <select aria-label="Part"
                    name="partId"
                    required
                    className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
                  >
                    {fittingParts.map((part: (typeof fittingParts)[number]) => (
                      <option key={part.id} value={part.id}>
                        {part.name} — {pluralize(Number(part.stock?.quantityOnHand ?? 0), part.baseUnitOfMeasure)} on hand
                      </option>
                    ))}
                  </select>
                  <SubmitButton
                    label="Match"
                    pendingLabel="Matching…"
                    className="rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-3 py-2 text-sm font-medium text-white hover:opacity-90"
                  />
                </form>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
