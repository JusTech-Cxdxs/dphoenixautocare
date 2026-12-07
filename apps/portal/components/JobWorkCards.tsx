import { LoadingLink } from '@/components/LoadingLink';
import { PhotoButton } from '@/components/JobCardPhotos';
import { SubmitButton } from '@/components/SubmitButton';
import { addRepairFormAction, removeRepairFormAction, setOldPartDispositionFormAction } from '@/lib/actions/stage3-form-handlers';
import { OLD_PART_DISPOSITIONS, REPAIR_PHOTO_KINDS, dispositionLabel, repairSlot } from '@/lib/workshop/examination';
import type { ExaminationView } from '@/lib/actions/examination';
import type { RepairRow } from '@/lib/actions/repairs';

const card = 'rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-5';
const input = 'min-h-11 w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
const lbl = 'mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]';
const link = 'inline-flex min-h-11 items-center justify-center rounded-full px-4 text-sm font-semibold';

/**
 * Stage 3 on the job card: the examination's findings (with any the
 * customer declined at an earlier visit), the repairs with their photos and
 * old parts, and where QC stands. Each opens its own page; nothing here
 * repeats the timeline's one action.
 */
export function JobWorkCards({
  jobCardId, examination, repairs, mayRecordRepairs, photosOn, photoCounts, qc, mayRelease, released,
}: {
  jobCardId: string;
  examination: ExaminationView | null;
  repairs: RepairRow[];
  mayRecordRepairs: boolean;
  photosOn: boolean;
  photoCounts: Record<string, number>;
  qc: { open: boolean; passed: boolean; notOk: number; started: boolean; mayDo: boolean; qcBy: 'MD' | 'FRONT_DESK' } | null;
  mayRelease: boolean;
  released: boolean;
}) {
  const f = examination?.findings ?? [];
  const count = (g: string) => f.filter((x) => x.grade === g).length;
  const declined = examination?.declinedEarlier.length ?? 0;
  return (
    <div className="mb-6 grid gap-4 lg:grid-cols-2">
      {examination ? (
        <section className={card} data-testid="examination-card">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Examination</h2>
              <p className="mt-0.5 text-sm text-[var(--ejo-text-muted)]">
                {examination.inspectedAt ? `By ${examination.inspectedByName ?? 'staff'}. ` : examination.inspectionSkippedReason ? 'Skipped. ' : 'Not recorded yet. '}
                {f.length ? `${f.length} finding${f.length === 1 ? '' : 's'}: ${count('RED')} red, ${count('AMBER')} amber, ${count('GREEN')} green.` : 'No findings.'}
              </p>
              {declined ? <p className="mt-1 text-sm font-semibold text-[var(--ejo-warning,#b45309)]" data-testid="declined-earlier-note">{declined} declined at an earlier visit: check {declined === 1 ? 'it' : 'them'} again.</p> : null}
            </div>
            <LoadingLink href={`/workshop/job-cards/${jobCardId}/examination`} className={`${link} ${examination.mayRecord && !examination.inspectedAt ? 'bg-[var(--ejo-primary)] text-white' : 'border border-[var(--ejo-border)] text-[var(--ejo-text)]'}`} data-testid="examination-open">
              {examination.mayRecord ? 'Findings' : 'See the findings'}
            </LoadingLink>
          </div>
        </section>
      ) : null}

      {qc ? (
        <section className={card} data-testid="qc-card">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Quality check (QC)</h2>
              <p className={`mt-0.5 text-sm ${qc.notOk ? 'font-semibold text-[var(--ejo-error)]' : 'text-[var(--ejo-text-muted)]'}`}>
                {qc.passed ? 'Passed.' : qc.notOk ? `${qc.notOk} Not OK: fix, then recheck.` : qc.open ? (qc.started ? 'Started, not finished.' : `Waiting for QC by ${qc.qcBy === 'FRONT_DESK' ? 'Front Desk or the MD' : 'the MD'}.`) : 'After the work is done.'}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {qc.open || qc.started ? (
                <LoadingLink href={`/workshop/job-cards/${jobCardId}/qc`} className={`${link} ${qc.mayDo && !qc.passed ? 'bg-[var(--ejo-primary)] text-white' : 'border border-[var(--ejo-border)] text-[var(--ejo-text)]'}`} data-testid="qc-open">
                  {qc.mayDo && !qc.passed ? (qc.notOk ? 'Recheck' : 'QC checklist') : 'See the QC'}
                </LoadingLink>
              ) : null}
              {mayRelease && (qc.passed || released) ? (
                <LoadingLink href={`/workshop/job-cards/${jobCardId}/release`} className={`${link} border border-[var(--ejo-border)] text-[var(--ejo-text)]`} data-testid="release-open">{released ? 'Release record' : 'Release'}</LoadingLink>
              ) : null}
            </div>
          </div>
        </section>
      ) : null}

      <section id="repairs" className={`${card} scroll-mt-24 lg:col-span-2`} data-testid="repairs">
        <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Repairs, work photos and old parts</h2>
        {repairs.length === 0 ? <p className="mt-1 text-sm text-[var(--ejo-text-muted)]">No repairs recorded yet.</p> : (
          <ul className="mt-3 space-y-3">
            {repairs.map((r) => (
              <li key={r.id} id={`repair-${r.id}`} className="scroll-mt-24 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] p-3" data-testid="repair">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-[var(--ejo-text)]">{r.description}</p>
                    {r.oldPart ? <p className="text-xs text-[var(--ejo-text-muted)]" data-testid="repair-old-part">Old part: {r.oldPart} · {dispositionLabel(r.oldPartDisposition)}</p> : null}
                  </div>
                  {mayRecordRepairs ? (
                    <form action={removeRepairFormAction}>
                      <input type="hidden" name="jobCardId" value={jobCardId} />
                      <input type="hidden" name="repairId" value={r.id} />
                      <SubmitButton label="Remove" pendingLabel="Removing…" className="min-h-10 px-2 text-xs text-[var(--ejo-text-muted)] underline" />
                    </form>
                  ) : null}
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {REPAIR_PHOTO_KINDS.map((k) => {
                    const slot = repairSlot(r.id, k.kind);
                    return photosOn && mayRecordRepairs
                      ? <PhotoButton key={k.kind} jobCardId={jobCardId} stage="WORK" slot={slot} label={k.label} count={photoCounts[slot] ?? 0} />
                      : photoCounts[slot] ? <span key={k.kind} className="text-xs text-[var(--ejo-text-muted)]">{k.label}: {photoCounts[slot]} photo{photoCounts[slot] === 1 ? '' : 's'}</span> : null;
                  })}
                </div>
                {mayRecordRepairs ? (
                  <form action={setOldPartDispositionFormAction} className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                    <input type="hidden" name="jobCardId" value={jobCardId} />
                    <input type="hidden" name="repairId" value={r.id} />
                    <div>
                      <label className={lbl} htmlFor={`old-part-${r.id}`}>Old part</label>
                      <input id={`old-part-${r.id}`} name="oldPart" defaultValue={r.oldPart ?? ''} maxLength={120} placeholder="e.g. Old brake pads" className={input} />
                    </div>
                    <div>
                      <label className={lbl} htmlFor={`disp-${r.id}`}>What happened to it</label>
                      <select id={`disp-${r.id}`} name="disposition" required defaultValue={r.oldPartDisposition ?? ''} className={input}>
                        <option value="">Choose…</option>
                        {OLD_PART_DISPOSITIONS.map((d) => <option key={d.code} value={d.code}>{d.label}</option>)}
                      </select>
                    </div>
                    <SubmitButton label="Save" pendingLabel="Saving…" className={`${link} border border-[var(--ejo-border)] text-[var(--ejo-text)]`} />
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {mayRecordRepairs ? (
          <form action={addRepairFormAction} className="mt-4 grid gap-2 border-t border-[var(--ejo-border)] pt-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end" data-testid="add-repair">
            <input type="hidden" name="jobCardId" value={jobCardId} />
            <div>
              <label className={lbl} htmlFor="repair-description">Repair</label>
              <input id="repair-description" name="description" required minLength={2} maxLength={160} placeholder="e.g. Replaced front brake pads" className={input} />
            </div>
            <div>
              <label className={lbl} htmlFor="repair-old-part">Old part removed (optional)</label>
              <input id="repair-old-part" name="oldPart" maxLength={120} placeholder="e.g. Old brake pads" className={input} />
            </div>
            <SubmitButton label="Add the repair" pendingLabel="Adding…" className={`${link} bg-[var(--ejo-primary)] text-white`} />
          </form>
        ) : null}
        {mayRecordRepairs && !photosOn ? <p className="mt-2 text-xs text-[var(--ejo-text-muted)]">Photos can be added once photo storage is set up.</p> : null}
      </section>
    </div>
  );
}
