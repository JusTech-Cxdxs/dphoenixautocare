import { layoutGuardRoute } from '@/lib/authz/layout-guard';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { canRevealPrivate } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { notFound } from 'next/navigation';
import { getPrincipal } from '@/lib/authz/server';
import { getJobCard } from '@/lib/actions/workshop';
import { getExamination, listJobStaffFor } from '@/lib/actions/examination';
import { listJobCardPhotos } from '@/lib/actions/job-card-photos';
import {
  addFindingFormAction, bringFindingForwardFormAction, declineFindingFormAction, removeFindingFormAction, saveExaminedByFormAction,
  sendAllFindingsToEstimateFormAction, sendFindingToEstimateFormAction, undeclineFindingFormAction,
} from '@/lib/actions/stage3-form-handlers';
import { PhotoButton } from '@/components/JobCardPhotos';
import { SubmitButton } from '@/components/SubmitButton';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { BackLink, PageTitle } from '@/components/ui';
import { FINDING_GRADES, findingSlot, mayGoToEstimate, type FindingGrade } from '@/lib/workshop/examination';

const input = 'min-h-11 w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
const card = 'rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-5';
const lbl = 'mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]';
const pill = 'inline-flex min-h-11 items-center justify-center rounded-full px-4 text-sm font-semibold';
const stamp = (d: Date) => d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' });

/** Grade colours: green OK, amber soon, red urgent (with the word, never colour alone). */
const GRADE_STYLE: Record<FindingGrade, { chip: string; on: string; dot: string }> = {
  GREEN: { chip: 'border-[var(--ejo-success)]/40 text-[var(--ejo-success)]', on: 'peer-checked:bg-[var(--ejo-success)] peer-checked:text-white', dot: 'bg-[var(--ejo-success)]' },
  AMBER: { chip: 'border-[var(--ejo-warning,#b45309)]/40 text-[var(--ejo-warning,#b45309)]', on: 'peer-checked:bg-[var(--ejo-warning,#b45309)] peer-checked:text-white', dot: 'bg-[var(--ejo-warning,#b45309)]' },
  RED: { chip: 'border-[var(--ejo-error)]/40 text-[var(--ejo-error)]', on: 'peer-checked:bg-[var(--ejo-error)] peer-checked:text-white', dot: 'bg-[var(--ejo-error)]' },
};

const MESSAGES: Record<string, string> = {
  examined: 'Saved: the examination is recorded.',
  'finding-added': 'Finding added. Add a photo if it helps.',
  'finding-changed': 'Finding changed.',
  'finding-removed': 'Finding removed.',
  'finding-to-estimate': 'Added to the estimate. Put the price in on the job card.',
  'findings-to-estimate': 'Added to the estimate. Put the prices in on the job card.',
  'finding-declined': 'Saved: the customer declined it. It will show again at the vehicle’s next visit.',
  'finding-undeclined': 'Saved: no longer declined.',
  'finding-brought-forward': 'Brought onto this job.',
};

function GradePicker({ name, value, idPrefix }: { name: string; value?: FindingGrade; idPrefix: string }) {
  return (
    <fieldset>
      <legend className={lbl}>Grade</legend>
      <div className="flex flex-wrap gap-2" role="radiogroup">
        {FINDING_GRADES.map((g) => (
          <label key={g.code} className="relative">
            <input type="radio" name={name} value={g.code} required defaultChecked={value === g.code} className="peer sr-only" id={`${idPrefix}-${g.code}`} data-testid={`${idPrefix}-${g.code}`} />
            <span className={`${pill} cursor-pointer border ${GRADE_STYLE[g.code].chip} ${GRADE_STYLE[g.code].on} peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--ejo-primary)]`}>
              {g.label}: {g.hint}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * The vehicle examination: who examined it (from the staff records) and the
 * findings, graded Green / Amber / Red, each with a remark and a photo. A
 * finding goes to the estimate in one tap; one the customer declines is kept
 * and shown again at the vehicle's next visit.
 */
export default async function ExaminationPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; status?: string; added?: string; lineLeft?: string }> }) {
  const refused = await layoutGuardRoute('/workshop/job-cards/[id]/examination');
  if (refused) return refused;
  const reveal = await canRevealPrivate();
  const { id } = await params;
  const sp = await searchParams;
  const jobCard = await getJobCard(id);
  if (!jobCard) notFound();
  const [ex, staff, photoData, principal] = await Promise.all([getExamination(id), listJobStaffFor(id), listJobCardPhotos(id), getPrincipal()]);
  if (!ex) notFound();
  const photosOn = photoData.canAdd && photoData.storageReady;
  const photoCount = (slot: string) => photoData.photos.filter((p) => p.slot === slot).length;
  const openForEstimate = ex.findings.filter(mayGoToEstimate);
  const message = sp.status ? (sp.lineLeft ? (sp.lineLeft === 'failed' ? 'Saved: the customer declined it, but its line could not be taken off the estimate. Delete that line from the estimate yourself.' : 'Saved: the customer declined it. Its line is on an estimate that is already approved: take it off the estimate too.') : MESSAGES[sp.status] ?? 'Saved.') : null;
  // Whoever examined it; on a new examination, the person at the desk (changed by a name search).
  const me = staff.find((s) => s.id === ex.inspectedById)?.id ?? staff.find((s) => s.id === principal.userId)?.id ?? '';

  return (
    <div className="mx-auto max-w-4xl px-4 py-6 sm:px-8">
      <BackLink href={`/workshop/job-cards/${id}`} label={<>Back to Job Card {jobCard.jobNumber}</>} className="mb-4" />
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <PageTitle icon="search">Vehicle examination</PageTitle>
        <span data-testid="examination-state" className={`rounded-full px-3 py-1 text-xs font-semibold ${ex.inspectedAt ? 'bg-[var(--ejo-success)]/15 text-[var(--ejo-success)]' : 'bg-[var(--ejo-warning,#b45309)]/15 text-[var(--ejo-warning,#b45309)]'}`}>
          {ex.inspectedAt ? `Examined by ${ex.inspectedByName ?? 'staff'}, ${stamp(ex.inspectedAt)}` : ex.inspectionSkippedReason ? 'Skipped' : 'Not recorded yet'}
        </span>
      </div>
      <p className="mb-5 text-sm text-[var(--ejo-text-muted)]">Job Card {jobCard.jobNumber} · {vehicleTag(jobCard.vehicle, reveal) ?? 'no plate'} · {customerName(jobCard.customer, reveal)}</p>

      {sp.error ? <div className="mb-4"><FormFeedbackBanner kind="error" message={sp.error} /></div> : null}
      {message ? <div className="mb-4"><FormFeedbackBanner kind="success" message={message} /></div> : null}

      {ex.declinedEarlier.length ? (
        <section className={`${card} mb-5 border-[var(--ejo-warning,#b45309)]/40 bg-[var(--ejo-warning,#b45309)]/5`} data-testid="declined-earlier">
          <h2 className="text-base font-semibold text-[var(--ejo-text)]">Declined at an earlier visit</h2>
          <p className="mt-1 text-sm text-[var(--ejo-text-muted)]">The customer said no to these last time. Check them again and offer them.</p>
          <ul className="mt-3 space-y-2">
            {ex.declinedEarlier.map((d) => (
              <li key={d.id} className="flex flex-col gap-2 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-sm font-semibold text-[var(--ejo-text)]"><span className={`mr-2 inline-block h-2.5 w-2.5 rounded-full ${GRADE_STYLE[d.grade].dot}`} aria-hidden />{d.title} <span className="font-normal text-[var(--ejo-text-muted)]">({d.grade === 'RED' ? 'Red: urgent' : d.grade === 'AMBER' ? 'Amber: soon' : 'Green'})</span></p>
                  <p className="text-xs text-[var(--ejo-text-muted)]">{d.remark ? `${d.remark} · ` : ''}Declined on Job Card {d.jobNumber}{d.declinedAt ? `, ${stamp(d.declinedAt)}` : ''}</p>
                </div>
                {ex.mayDecide ? (
                  <form action={bringFindingForwardFormAction}>
                    <input type="hidden" name="jobCardId" value={id} />
                    <input type="hidden" name="earlierFindingId" value={d.id} />
                    <SubmitButton label="Add to this job" pendingLabel="Adding…" className={`${pill} border border-[var(--ejo-border)] text-[var(--ejo-text)]`} />
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {ex.mayRecord ? (
        <section className={`${card} mb-5`} data-testid="examined-by">
          <h2 className="text-base font-semibold text-[var(--ejo-text)]">Examined by</h2>
          <form action={saveExaminedByFormAction} className="mt-3 grid gap-3 sm:grid-cols-2">
            <input type="hidden" name="jobCardId" value={id} />
            <div>
              <label htmlFor="exam-by" className={lbl}>Staff member</label>
              <select data-search="person" id="exam-by" name="byStaffId" required defaultValue={me} className={input}>
                <option value="">Choose from the staff list…</option>
                {staff.map((s) => <option key={s.id} value={s.id}>{s.fullName}{s.jobTitle || s.department ? ` (${[s.jobTitle, s.department].filter(Boolean).join(', ')})` : ''}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="exam-notes" className={lbl}>General notes (optional)</label>
              <input id="exam-notes" name="notes" maxLength={2000} defaultValue={ex.inspectionNotes ?? ''} className={input} />
            </div>
            <div className="sm:col-span-2">
              <SubmitButton label={ex.inspectedAt ? 'Save' : 'Examination done'} pendingLabel="Saving…" className={`${pill} bg-[var(--ejo-primary)] text-white`} />
            </div>
          </form>
        </section>
      ) : null}

      <section className={`${card} mb-5`} data-testid="findings">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-[var(--ejo-text)]">Findings and parts needed ({ex.findings.length})</h2>
          {ex.mayRecord && openForEstimate.length > 1 && ex.estimateOpen ? (
            <form action={sendAllFindingsToEstimateFormAction}>
              <input type="hidden" name="jobCardId" value={id} />
              <SubmitButton label={`Add all ${openForEstimate.length} to the estimate`} pendingLabel="Adding…" className={`${pill} bg-[var(--ejo-primary)] text-white`} />
            </form>
          ) : null}
        </div>
        {ex.findings.length === 0 ? <p className="mt-2 text-sm text-[var(--ejo-text-muted)]">No findings yet.</p> : (
          <ul className="mt-3 space-y-3">
            {ex.findings.map((f) => (
              <li key={f.id} id={`finding-${f.id}`} data-testid="finding" data-grade={f.grade} className="scroll-mt-24 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[var(--ejo-text)]">
                      <span className={`mr-2 inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold text-white ${GRADE_STYLE[f.grade].dot}`}>{f.grade === 'RED' ? 'Red' : f.grade === 'AMBER' ? 'Amber' : 'Green'}</span>
                      {f.title}
                    </p>
                    {f.remark ? <p className="mt-0.5 text-sm text-[var(--ejo-text-muted)]">{f.remark}</p> : null}
                    <p className="mt-0.5 text-xs text-[var(--ejo-text-muted)]">
                      {f.createdBy ? `By ${f.createdBy}, ` : ''}{stamp(f.createdAt)}
                      {f.fromFindingId ? ' · declined at an earlier visit' : ''}
                    </p>
                  </div>
                  <span className="text-xs font-semibold" data-testid="finding-state">
                    {f.decision === 'DECLINED' ? <span className="text-[var(--ejo-error)]">Customer declined</span> : f.sentToEstimateAt ? <span className="text-[var(--ejo-success)]">On the estimate</span> : f.grade === 'GREEN' ? <span className="text-[var(--ejo-text-muted)]">OK</span> : <span className="text-[var(--ejo-warning,#b45309)]">Not on the estimate yet</span>}
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {photosOn && ex.mayRecord ? <PhotoButton jobCardId={id} stage="EXAMINATION" slot={findingSlot(f.id)} label="Photo" count={photoCount(findingSlot(f.id))} /> : photoCount(findingSlot(f.id)) ? <span className="text-xs text-[var(--ejo-text-muted)]">{photoCount(findingSlot(f.id))} photo(s) below</span> : null}
                  {ex.mayRecord && mayGoToEstimate(f) && ex.estimateOpen ? (
                    <>
                      <form action={sendFindingToEstimateFormAction}>
                        <input type="hidden" name="jobCardId" value={id} />
                        <input type="hidden" name="findingId" value={f.id} />
                        <input type="hidden" name="as" value="LABOUR" />
                        <SubmitButton label="Add to estimate: labour" pendingLabel="Adding…" className={`${pill} bg-[var(--ejo-primary)] text-white`} />
                      </form>
                      <form action={sendFindingToEstimateFormAction}>
                        <input type="hidden" name="jobCardId" value={id} />
                        <input type="hidden" name="findingId" value={f.id} />
                        <input type="hidden" name="as" value="PART" />
                        <SubmitButton label="Add to estimate: part" pendingLabel="Adding…" className={`${pill} border border-[var(--ejo-border)] text-[var(--ejo-text)]`} />
                      </form>
                    </>
                  ) : null}
                  {ex.mayDecide && f.grade !== 'GREEN' && f.decision !== 'DECLINED' ? (
                    <form action={declineFindingFormAction}>
                      <input type="hidden" name="jobCardId" value={id} />
                      <input type="hidden" name="findingId" value={f.id} />
                      <SubmitButton label="Customer declined" pendingLabel="Saving…" className={`${pill} border border-[var(--ejo-error)]/40 text-[var(--ejo-error)]`} />
                    </form>
                  ) : null}
                  {ex.mayDecide && f.decision === 'DECLINED' ? (
                    <form action={undeclineFindingFormAction}>
                      <input type="hidden" name="jobCardId" value={id} />
                      <input type="hidden" name="findingId" value={f.id} />
                      <SubmitButton label="Customer changed their mind" pendingLabel="Saving…" className={`${pill} border border-[var(--ejo-border)] text-[var(--ejo-text)]`} />
                    </form>
                  ) : null}
                  {ex.mayRecord && !f.sentToEstimateAt && !f.decision ? (
                    <form action={removeFindingFormAction}>
                      <input type="hidden" name="jobCardId" value={id} />
                      <input type="hidden" name="findingId" value={f.id} />
                      <SubmitButton label="Remove" pendingLabel="Removing…" className="min-h-11 px-3 text-sm font-medium text-[var(--ejo-text-muted)] underline" />
                    </form>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
        {!ex.estimateOpen && openForEstimate.length ? <p className="mt-3 text-xs text-[var(--ejo-text-muted)]">The estimate has gone for approval, so findings can no longer be added to it here.</p> : null}
      </section>

      {ex.mayRecord ? (
        <section className={`${card} mb-5`} data-testid="add-finding">
          <h2 className="text-base font-semibold text-[var(--ejo-text)]">Add a finding</h2>
          <form action={addFindingFormAction} className="mt-3 space-y-3">
            <input type="hidden" name="jobCardId" value={id} />
            <GradePicker name="grade" idPrefix="grade" />
            <div>
              <label htmlFor="finding-title" className={lbl}>What was found / part needed</label>
              <input id="finding-title" name="title" required minLength={2} maxLength={160} placeholder="e.g. Front brake pads worn" className={input} />
            </div>
            <div>
              <label htmlFor="finding-remark" className={lbl}>Remark (optional)</label>
              <input id="finding-remark" name="remark" maxLength={500} placeholder="e.g. 2 mm left, replace within a month" className={input} />
            </div>
            <SubmitButton label="Add the finding" pendingLabel="Adding…" className={`${pill} w-full bg-[var(--ejo-primary)] text-white sm:w-auto`} />
          </form>
        </section>
      ) : null}
    </div>
  );
}
