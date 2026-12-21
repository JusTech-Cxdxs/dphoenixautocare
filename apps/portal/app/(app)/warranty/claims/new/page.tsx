import { layoutGuardAny } from '@/lib/authz/layout-guard';
import { notFound } from 'next/navigation';
import { getCoveredAmountsForClaim } from '@/lib/actions/estimate-billing';
import { pluralize } from '@/lib/utils/pluralize';
import { prisma } from '@ejo/database';
import { getWarranty } from '@/lib/actions/warranty';
import { createWarrantyClaimFormAction } from '@/lib/actions/warranty-claims-form-handlers';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';
import { SubmitButton } from '@/components/SubmitButton';
import { WarrantyClaimFields } from '@/components/WarrantyClaimFields';
import { formatDateOnly } from '@/lib/utils/format-date';
import { coverageLabel } from '@/lib/warranty-claim-status';
import { PageHeader } from '@/components/ui';

/** Start a claim against one warranty. A draft can be incomplete — the
 * readiness check on the claim page says what's still needed. */
export default async function NewWarrantyClaimPage({ searchParams }: { searchParams: Promise<{ warrantyId?: string; jobCardId?: string; error?: string }> }) {
  const refused = await layoutGuardAny(['warranty.view'], '/warranty');
  if (refused) return refused;
  const { warrantyId, jobCardId, error } = await searchParams;
  if (!warrantyId) notFound();
  const w = await getWarranty(warrantyId);
  if (!w) notFound();
  const [jobCards, services] = w.vehicle
    ? await Promise.all([
        prisma.jobCard.findMany({ where: { vehicleId: w.vehicle.id }, orderBy: { createdAt: 'desc' }, take: 30, select: { id: true, jobNumber: true, createdAt: true, mileageAtCheckIn: true } }),
        prisma.vehicleService.findMany({ where: { vehicleId: w.vehicle.id }, orderBy: { createdAt: 'desc' }, take: 30, select: { id: true, serviceNumber: true, createdAt: true, odometerAtService: true } }),
      ])
    : [[], []];
  const covered = jobCardId ? await getCoveredAmountsForClaim(jobCardId, w.id) : null;
  const preselectedJc = jobCardId ? jobCards.find((j: (typeof jobCards)[number]) => j.id === jobCardId) : w.jobCard ? jobCards.find((j: (typeof jobCards)[number]) => j.id === w.jobCard?.id) : undefined;
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' });

  return (
    <div className="p-8">
      <PageHeader
        icon="file"
        back={{ href: `/warranty/${w.id}`, label: <>Back to {w.warrantyNumber}</> }}
        title="Start a warranty claim"
        description={<>Against {w.warrantyNumber} — {w.subjectDescription} ({w.provider.name}). Covered {formatDateOnly(w.startsAt)} – {formatDateOnly(w.endsAt)}
        {w.startReading !== null && w.distanceLimit !== null ? ` or ${(w.startReading + w.distanceLimit).toLocaleString('en-NG')} km` : ''}.
        {' '}Pays for: {coverageLabel(w.policy)}.
        {w.provider.claimSubmissionDays ? ` Claims must reach ${w.provider.name} within ${pluralize(w.provider.claimSubmissionDays, 'day')} of the failure.` : ''}</>}
      />
      {error ? <div className="mb-6 max-w-2xl"><FormFeedbackBanner kind="error" message={error} /></div> : null}
      {covered ? (
        <div className="mb-6 max-w-3xl rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-success)]/40 bg-[var(--ejo-success)]/5 p-4 text-sm text-[var(--ejo-text)]">
          Amounts filled in from the Job Card lines billed to {w.warrantyNumber}: {covered.lines.join(', ')}. Check them before saving.
        </div>
      ) : null}
      <form action={createWarrantyClaimFormAction} className="max-w-3xl space-y-4 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-6">
        <FormPendingOverlay />
        <input type="hidden" name="warrantyId" value={w.id} />
        <WarrantyClaimFields
          defaults={{
            failureDate: today,
            failureReading: preselectedJc?.mileageAtCheckIn ?? w.vehicle?.mileage ?? null,
            causalPart: w.kind === 'PART' ? w.part?.name ?? '' : '',
            causalPartNumber: w.kind === 'PART' ? w.part?.partNumber ?? null : null,
            jobCardId: preselectedJc?.id ?? null,
            ...(covered ? { partsAmount: covered.parts, labourAmount: covered.labour, otherAmount: covered.other, correction: covered.lines.join('; ') } : {}),
            remedy: w.policy.defaultRemedy,
            partReturnRequired: w.provider.partRetentionDays !== null,
          }}
          jobCards={jobCards.map((j: (typeof jobCards)[number]) => ({ id: j.id, label: `${j.jobNumber} — ${formatDateOnly(j.createdAt)}${j.mileageAtCheckIn !== null ? ` — ${j.mileageAtCheckIn.toLocaleString('en-NG')} km` : ''}` }))}
          vehicleServices={services.map((v: (typeof services)[number]) => ({ id: v.id, label: `${v.serviceNumber} — ${formatDateOnly(v.createdAt)}${v.odometerAtService !== null ? ` — ${v.odometerAtService.toLocaleString('en-NG')} km` : ''}` }))}
        />
        <SubmitButton label="Save draft claim" pendingLabel="Saving…" className="w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90" />
      </form>
    </div>
  );
}
