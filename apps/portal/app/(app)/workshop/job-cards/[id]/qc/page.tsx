import { layoutGuardRoute } from '@/lib/authz/layout-guard';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { canRevealPrivate } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { notFound } from 'next/navigation';
import { getPrincipal } from '@/lib/authz/server';
import { getJobCard } from '@/lib/actions/workshop';
import { getQualityCheck } from '@/lib/actions/quality-check';
import { listJobStaffFor } from '@/lib/actions/examination';
import { listJobCardPhotos } from '@/lib/actions/job-card-photos';
import { QcChecklistForm, type QcFormValues } from '@/components/QcChecklistForm';
import { JobCardPhotos } from '@/components/JobCardPhotos';
import { BackLink, PageTitle } from '@/components/ui';
import { QC_FINAL, QC_SECTIONS, qcAnswerLabel } from '@/lib/workshop/qc-checklist';

const card = 'rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-5';
const stamp = (d: Date) => d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' });

/**
 * The QC checklist for one job: filled in by the person who does QC (the MD,
 * or Front Desk too, by the organisation's setting); read by everyone who may
 * open the Job Card.
 */
export default async function QcPage({ params }: { params: Promise<{ id: string }> }) {
  const refused = await layoutGuardRoute('/workshop/job-cards/[id]/qc');
  if (refused) return refused;
  const reveal = await canRevealPrivate();
  const { id } = await params;
  const jobCard = await getJobCard(id);
  if (!jobCard) notFound();
  const [qc, staff, photoData, me] = await Promise.all([getQualityCheck(id), listJobStaffFor(id, 'qc'), listJobCardPhotos(id), getPrincipal()]);
  if (!qc) notFound();
  const photoCounts: Record<string, number> = {};
  for (const p of photoData.photos) if (p.stage === 'QUALITY' && p.slot) photoCounts[p.slot] = (photoCounts[p.slot] ?? 0) + 1;
  const passed = Boolean(qc.passedAt) && qc.result.notOk.length === 0;
  const state = passed ? `Passed${qc.passedAt ? ` ${stamp(qc.passedAt)}` : ''}${qc.checkedByName ? `, by ${qc.checkedByName}` : ''}`
    : qc.result.notOk.length ? `${qc.result.notOk.length} Not OK: fix and recheck`
      : qc.submittedAt ? 'Saved, not finished' : 'Not started';
  const values: QcFormValues = {
    checkedById: qc.checkedById ?? (staff.some((s) => s.id === me.userId) ? me.userId ?? '' : ''),
    answers: Object.fromEntries(Object.entries(qc.answers).map(([code, a]) => [code, { answer: a.answer, note: a.note ?? null, was: a.was ?? null }])),
    final: qc.final,
    roadTestKm: qc.roadTestKm != null ? String(qc.roadTestKm) : '',
    roadTestPerformed: qc.roadTestPerformed,
    roadTestNotPerformedReason: qc.roadTestNotPerformedReason ?? '',
    mileageOut: qc.mileageOut != null ? String(qc.mileageOut) : '',
    mileageAtCheckIn: qc.mileageAtCheckIn,
    newDamage: qc.newDamage,
    newDamageNote: qc.newDamageNote ?? '',
    inventory: qc.inventory.map((i) => ({ code: i.code, label: i.label, atCheckIn: i.atCheckIn, atCheckInNote: i.atCheckInNote, returned: i.returned, returnedNote: i.returnedNote })),
  };

  return (
    <div className="mx-auto max-w-4xl px-4 py-6 sm:px-8">
      <BackLink href={`/workshop/job-cards/${id}`} label={<>Back to Job Card {jobCard.jobNumber}</>} className="mb-4" />
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <PageTitle icon="shield-check">Vehicle Quality Control Checklist</PageTitle>
        <span data-testid="qc-state" className={`rounded-full px-3 py-1 text-xs font-semibold ${passed ? 'bg-[var(--ejo-success)]/15 text-[var(--ejo-success)]' : qc.result.notOk.length ? 'bg-[var(--ejo-error)]/15 text-[var(--ejo-error)]' : 'bg-[var(--ejo-warning,#b45309)]/15 text-[var(--ejo-warning,#b45309)]'}`}>{state}</span>
      </div>
      <p className="mb-5 text-sm text-[var(--ejo-text-muted)]">
        Job Card {jobCard.jobNumber} · {vehicleTag(jobCard.vehicle, reveal) ?? 'no plate'} · {customerName(jobCard.customer, reveal)} · QC by {qc.qcBy === 'FRONT_DESK' ? 'Front Desk or the MD' : 'the MD'}
      </p>

      {qc.mayDo ? (
        <QcChecklistForm jobCardId={id} values={values} staff={staff} photosOn={photoData.canAdd && photoData.storageReady} photoCounts={photoCounts} checkInHref={`/workshop/job-cards/${id}/check-in`} />
      ) : (
        <div className="space-y-4" data-testid="qc-read-only">
          {!qc.open ? <p className={`${card} text-sm text-[var(--ejo-text-muted)]`}>QC opens once the work is done and the job is sent to QC.</p> : null}
          {QC_SECTIONS.map((s) => (
            <section key={s.key} className={card}>
              <h2 className="text-base font-semibold text-[var(--ejo-text)]">{s.title}</h2>
              <ul className="mt-2 divide-y divide-[var(--ejo-border)] text-sm">
                {s.items.map((i) => (
                  <li key={i.code} className="flex justify-between gap-3 py-2">
                    <span>{i.label}{qc.answers[i.code]?.note ? <span className="block text-xs text-[var(--ejo-text-muted)]">{qc.answers[i.code]!.note}</span> : null}</span>
                    <span className={`font-semibold ${qc.answers[i.code]?.answer === 'NOT_OK' ? 'text-[var(--ejo-error)]' : ''}`}>{qcAnswerLabel(qc.answers[i.code]?.answer)}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <section className={card}>
            <h2 className="text-base font-semibold text-[var(--ejo-text)]">Final approval</h2>
            <ul className="mt-2 text-sm">
              {QC_FINAL.map((f) => <li key={f.code} className="flex justify-between py-1"><span>{f.label}</span><span className="font-semibold">{qc.final[f.code] === 'YES' ? 'Yes' : qc.final[f.code] === 'NO' ? 'No' : qc.final[f.code] === 'NA' ? 'N/A' : 'Not answered'}</span></li>)}
              <li className="flex justify-between py-1"><span>Road test</span><span className="font-semibold">{qc.roadTestPerformed === true ? `Performed · ${qc.roadTestKm ?? 'Distance not recorded'} km` : qc.roadTestPerformed === false ? `Not performed · ${qc.roadTestNotPerformedReason ?? 'No reason recorded'}` : 'Not answered'}</span></li>
              <li className="flex justify-between py-1"><span>Mileage out</span><span className="font-semibold">{qc.mileageOut != null ? `${qc.mileageOut.toLocaleString('en-NG')} km` : 'Not recorded'}</span></li>
            </ul>
          </section>
        </div>
      )}

      <div className="mt-5">
        <JobCardPhotos jobCardId={id} photos={photoData.photos} canAdd={false} storageReady={photoData.storageReady} myUserId={me.userId ?? null} stage="QUALITY" title="QC photos" />
      </div>
    </div>
  );
}
