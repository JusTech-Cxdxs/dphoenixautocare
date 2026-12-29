import { addressee } from '@/lib/addressee';
import { layoutGuardRoute } from '@/lib/authz/layout-guard';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { canRevealPrivate } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { notFound } from 'next/navigation';
import { allows, getPrincipal } from '@/lib/authz/server';
import { getJobCard } from '@/lib/actions/workshop';
import { getCheckIn, listCheckInConsultants } from '@/lib/actions/check-in';
import { listJobCardPhotos } from '@/lib/actions/job-card-photos';
import { signCheckInFormAction } from '@/lib/actions/check-in-form-handlers';
import { CheckInForm, type CheckInFormValues } from '@/components/CheckInForm';
import { JobCardPhotos } from '@/components/JobCardPhotos';
import { SignaturePad } from '@/components/SignaturePad';
import { SubmitButton } from '@/components/SubmitButton';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { BackLink, PageTitle } from '@/components/ui';
import { CheckInSummary } from '@/components/CheckInSummary';
import { hasEmail } from '@/lib/customer-email';
import { WhatsAppLink } from '@/components/WhatsAppLink';
import { checkInRecordMessage, customerWhatsAppUrl } from '@/lib/whatsapp-messages';
import { workshopContactFor } from '@/lib/workshop-core';
import { websiteBaseUrl } from '@/lib/portal-url';
import { customerLinks } from '@/lib/customer-links-core';

const input = 'min-h-11 w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
const card = 'rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5';
const stamp = (d: Date) => d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' });

/**
 * The check-in Job Order for one Job Card: the form (tap to answer), the
 * guided photos, and the two signatures on the screen. Front Desk or the MD
 * fills it in; everyone who may open the Job Card reads it.
 */
export default async function CheckInPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; edit?: string }> }) {
  const refused = await layoutGuardRoute('/workshop/job-cards/[id]/check-in');
  if (refused) return refused;
  const reveal = await canRevealPrivate();
  const { id } = await params;
  const { error, edit } = await searchParams;
  const jobCard = await getJobCard(id);
  if (!jobCard) notFound();
  const [checkIn, photoData, consultants, me] = await Promise.all([getCheckIn(id), listJobCardPhotos(id), listCheckInConsultants(id), getPrincipal()]);
  if (!checkIn) notFound();
  const finished = ['CHECKED_OUT', 'CANCELLED'].includes(jobCard.status);
  const mayFill = !finished && (await allows('workshop.job_card.create', { branchId: jobCard.branchId, assigneeIds: [jobCard.supervisorId, jobCard.assignedTechnicianId], ownerIds: [jobCard.createdById] }));
  const mayRemoveAny = await allows('workshop.close.approve');
  const done = Boolean(checkIn.completedAt);
  const editing = mayFill && (!done || edit === '1');
  const saved = Object.keys(checkIn.inventory).length > 0;
  const photoCounts: Record<string, number> = {};
  for (const p of photoData.photos) if (p.stage === 'CHECK_IN' && p.slot) photoCounts[p.slot] = (photoCounts[p.slot] ?? 0) + 1;

  // The free one-tap WhatsApp: the colleague sends the customer's copy from their own phone (no usable phone, no button).
  const recordWhatsApp = done
    ? customerWhatsAppUrl(checkIn.customer, checkInRecordMessage({ ...(await addressee(checkIn.customer)), organisation: jobCard.customer.customerType === 'ORGANIZATION', vehicle: checkIn.vehicle, jobNumber: jobCard.jobNumber, portalUrl: customerLinks(websiteBaseUrl()).jobCard(id), workshop: await workshopContactFor(jobCard.branchId) }))
    : null;

  const values: CheckInFormValues = {
    customer: {
      fullName: customerName(checkIn.customer, reveal), address: checkIn.customer.address ?? '', email: hasEmail(checkIn.customer.email) ? checkIn.customer.email : '',
      emailLocked: hasEmail(checkIn.customer.email), phone: checkIn.customer.phone ?? '', altPhone: checkIn.customer.altPhone ?? '',
    },
    vehicle: {
      plateNumber: vehicleTag(checkIn.vehicle, reveal) ?? '', makeModel: [checkIn.vehicle.make, checkIn.vehicle.model].filter(Boolean).join(' '),
      year: checkIn.vehicle.year ? String(checkIn.vehicle.year) : '', chassisNumber: checkIn.vehicle.chassisNumber ?? '',
      odometer: checkIn.mileageAtCheckIn != null ? String(checkIn.mileageAtCheckIn) : '', colour: checkIn.vehicle.colour ?? '', engineCapacity: checkIn.vehicle.engineCapacity ?? '',
    },
    complaints: checkIn.complaints,
    fuelLevel: checkIn.fuelLevel ?? '',
    warningLights: checkIn.warningLights,
    warningOther: checkIn.warningOther ?? '',
    serviceRequested: checkIn.serviceRequested ?? '',
    observations: checkIn.observations ?? '',
    inventory: checkIn.inventory,
    ticks: checkIn.ticks,
  };

  return (
    <div className="mx-auto max-w-4xl px-4 pb-24 pt-6 sm:px-8">
      <BackLink href={`/workshop/job-cards/${id}`} label={<>Back to Job Card {jobCard.jobNumber}</>} className="mb-4" />
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <PageTitle icon="clipboard">Check-in: Job Order</PageTitle>
        <div className="flex flex-wrap items-center gap-2">
          <span data-testid="check-in-state" className={`rounded-full px-3 py-1 text-xs font-semibold ${done ? 'bg-[var(--ejo-success)]/15 text-[var(--ejo-success)]' : 'bg-[var(--ejo-warning,#b45309)]/15 text-[var(--ejo-warning,#b45309)]'}`}>
            {done ? `Signed ${stamp(checkIn.completedAt!)}` : saved ? 'Saved, not signed yet' : 'Not filled in yet'}
          </span>
          <a href={`/print/job-cards/${id}/check-in`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-[var(--ejo-border)] px-4 text-sm font-medium text-[var(--ejo-text)] hover:border-[var(--ejo-primary)]" data-testid="check-in-print">Print the check-in sheet</a>
          {recordWhatsApp && !editing ? <WhatsAppLink href={recordWhatsApp} label="Send the customer's copy on WhatsApp" testId="check-in-whatsapp" /> : null}
          {done && mayFill && !editing ? (
            <a href={`/workshop/job-cards/${id}/check-in?edit=1`} className="inline-flex min-h-11 items-center rounded-full border border-[var(--ejo-border)] px-4 text-sm font-medium text-[var(--ejo-text)] hover:border-[var(--ejo-primary)]">Correct something</a>
          ) : null}
        </div>
      </div>
      <p className="mb-5 text-sm text-[var(--ejo-text-muted)]">
        Job Card {jobCard.jobNumber} · {vehicleTag(checkIn.vehicle, reveal) || 'No plate'} · {customerName(checkIn.customer, reveal)}
      </p>

      {error ? <div className="mb-4"><FormFeedbackBanner kind="error" message={error} /></div> : null}

      {editing ? (
        <CheckInForm jobCardId={id} values={values} photoCounts={photoCounts} photosReady={photoData.canAdd && photoData.storageReady && !done} />
      ) : (
        <CheckInSummary view={checkIn} reveal={reveal} />
      )}

      <div className="mt-5">
        <JobCardPhotos
          jobCardId={id} photos={photoData.photos} canAdd={photoData.canAdd && editing && !done} storageReady={photoData.storageReady}
          myUserId={me.userId ?? null} mayRemoveAny={mayRemoveAny} stage="CHECK_IN" guided={editing} title="Check-in photos"
        />
      </div>

      {editing ? (
        <section id="sign" className={`${card} mt-5 scroll-mt-24`} data-testid="check-in-sign">
          <h2 className="text-base font-semibold text-[var(--ejo-text)]">Signatures</h2>
          {!saved ? (
            <p className="mt-2 text-sm text-[var(--ejo-text-muted)]">Save the Job Order first. Then the customer signs here.</p>
          ) : (
            <form action={signCheckInFormAction} className="mt-3 space-y-4">
              <input type="hidden" name="jobCardId" value={id} />
              <p className="text-sm text-[var(--ejo-text-muted)]">
                The customer confirms the vehicle’s condition, the items listed and the work requested. {done ? 'Signing again replaces the earlier signatures.' : 'They get a copy by email and in their portal.'}
              </p>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]" htmlFor="sign-name">Name of the person signing for the vehicle</label>
                <input id="sign-name" name="customerName" required minLength={2} className={input} defaultValue={checkIn.customerSignedName ?? customerName(checkIn.customer, reveal)} />
              </div>
              <SignaturePad name="customerSignature" label="Customer signature" required />
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]" htmlFor="sign-consultant">Service consultant</label>
                <select data-search="person" id="sign-consultant" name="consultantId" required className={input} defaultValue={checkIn.consultant?.id ?? (consultants.some((c) => c.id === me.userId) ? me.userId : consultants[0]?.id) ?? ''}>
                  {consultants.map((c) => <option key={c.id} value={c.id}>{c.fullName}</option>)}
                </select>
              </div>
              <SignaturePad name="consultantSignature" label="Service consultant signature (optional)" />
              <SubmitButton label={done ? 'Save the signatures' : 'Finish the check-in'} pendingLabel="Saving…" className="min-h-12 w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)] px-4 text-sm font-semibold text-white sm:w-auto" />
            </form>
          )}
        </section>
      ) : null}
    </div>
  );
}
