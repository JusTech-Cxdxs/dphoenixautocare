'use client';

import { SavingContext, noAnswerWords, useSave, type NoAnswer } from '@/components/useSave';
import { useState } from 'react';
import { saveQualityCheckAction, type QcFormState } from '@/lib/actions/stage3-form-handlers';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { SubmitButton } from '@/components/SubmitButton';
import { PhotoButton } from '@/components/JobCardPhotos';
import { QC_ANSWERS, QC_FINAL, QC_SECTIONS, type QcAnswer } from '@/lib/workshop/qc-checklist';
import { QC_PHOTO_SLOTS } from '@/lib/workshop/examination';
import { INVENTORY_STATES, inventoryStateLabel, type InventoryState } from '@/lib/check-in/job-order';

/** The request did not reach the server: nothing was saved or sent. */
const notSent = (why: NoAnswer): QcFormState => ({ ok: false, message: noAnswerWords(why) });

export type QcFormValues = {
  checkedById: string;
  answers: Record<string, { answer: QcAnswer; note: string | null; was: QcAnswer | null }>;
  final: Record<string, string>;
  roadTestKm: string;
  roadTestPerformed: boolean | null;
  roadTestNotPerformedReason: string;
  mileageOut: string;
  mileageAtCheckIn: number | null;
  newDamage: boolean | null;
  newDamageNote: string;
  inventory: { code: string; label: string; atCheckIn: string; atCheckInNote: string | null; returned: string | null; returnedNote: string | null }[];
};

const input = 'min-h-11 w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
const label = 'mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]';
const card = 'rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-5';
type Tone = 'ok' | 'warn' | 'bad' | 'plain';
const chip = (on: boolean, tone: Tone = 'plain') =>
  `inline-flex min-h-11 min-w-[3.5rem] items-center justify-center rounded-full border px-3 text-sm font-medium transition ${
    on
      ? tone === 'ok' ? 'border-[var(--ejo-success)] bg-[var(--ejo-success)] text-white'
        : tone === 'warn' ? 'border-[var(--ejo-warning,#b45309)] bg-[var(--ejo-warning,#b45309)] text-white'
          : tone === 'bad' ? 'border-[var(--ejo-error)] bg-[var(--ejo-error)] text-white'
            : 'border-[var(--ejo-primary)] bg-[var(--ejo-primary)] text-white'
      : 'border-[var(--ejo-border)] bg-[var(--ejo-bg)] text-[var(--ejo-text)] hover:border-[var(--ejo-primary)]'
  }`;
const answerTone = (a: string): Tone => (a === 'OK' || a === 'YES' ? 'ok' : a === 'NOT_OK' || a === 'NO' ? 'bad' : 'plain');
const finalLabel = (a: string) => (a === 'YES' ? 'Yes' : a === 'NO' ? 'No' : 'N/A');
const invTone = (s: string): Tone => (s === 'PRESENT' ? 'ok' : s === 'MISSING' ? 'warn' : 'bad');

/**
 * The Vehicle Quality Control Checklist, exactly as the paper form: tap OK,
 * Not OK or N/A for each item, with "Mark all OK" for each section. A Not OK
 * needs a note (what is wrong); once fixed, tapping OK is a recheck. Then the
 * road test, the final approval and the mileage out, and the comparison with
 * check-in: the inventory returned and any new damage, with after-photos.
 */
export function QcChecklistForm({ jobCardId, values, staff, photosOn, photoCounts, checkInHref }: {
  jobCardId: string; values: QcFormValues; staff: { id: string; fullName: string; department?: string | null; jobTitle?: string | null }[]; photosOn: boolean; photoCounts: Record<string, number>; checkInHref: string;
}) {
  const { state, pending, onSubmit, fallback } = useSave<QcFormState>(saveQualityCheckAction, null, notSent);
  const [by, setBy] = useState(values.checkedById);
  const [answers, setAnswers] = useState(values.answers);
  const [final, setFinal] = useState(values.final);
  const [roadTestKm, setRoadTestKm] = useState(values.roadTestKm);
  const [roadTestPerformed, setRoadTestPerformed] = useState<boolean | null>(values.roadTestPerformed);
  const [roadTestNotPerformedReason, setRoadTestNotPerformedReason] = useState(values.roadTestNotPerformedReason);
  const [mileageOut, setMileageOut] = useState(values.mileageOut);
  const [newDamage, setNewDamage] = useState<boolean | null>(values.newDamage);
  const [newDamageNote, setNewDamageNote] = useState(values.newDamageNote);
  const [inventory, setInventory] = useState<Record<string, { state: string; note: string }>>(() =>
    Object.fromEntries(values.inventory.filter((i) => i.returned).map((i) => [i.code, { state: i.returned!, note: i.returnedNote ?? '' }])));

  const setAnswer = (code: string, a: QcAnswer) => setAnswers((cur) => ({ ...cur, [code]: { answer: a, note: cur[code]?.note ?? null, was: cur[code]?.was ?? null } }));
  const setNote = (code: string, note: string) => setAnswers((cur) => ({ ...cur, [code]: { ...(cur[code] ?? { answer: 'NOT_OK' as QcAnswer, was: null }), note } }));
  const markAllOk = (key: string) => setAnswers((cur) => {
    const next = { ...cur };
    for (const i of QC_SECTIONS.find((s) => s.key === key)?.items ?? []) next[i.code] = { answer: 'OK', note: cur[i.code]?.note ?? null, was: cur[i.code]?.was ?? null };
    return next;
  });
  const asAtCheckIn = () => setInventory(Object.fromEntries(values.inventory.map((i) => [i.code, { state: i.atCheckIn, note: i.atCheckIn === 'PRESENT' ? '' : (i.atCheckInNote || 'As at check-in') }])));

  const answered = Object.keys(answers).length;
  const total = QC_SECTIONS.reduce((n, s) => n + s.items.length, 0);
  const notOk = Object.values(answers).filter((a) => a.answer === 'NOT_OK').length;
  const payload = JSON.stringify({
    checkedById: by,
    answers: Object.entries(answers).map(([code, a]) => ({ code, answer: a.answer, note: a.note })),
    final, roadTestKm: roadTestPerformed ? roadTestKm : '', roadTestPerformed, roadTestNotPerformedReason, mileageOut, newDamage, newDamageNote,
    inventory: Object.fromEntries(Object.entries(inventory).map(([code, v]) => [code, { state: v.state, note: v.note }])),
  });

  return (
    <SavingContext.Provider value={pending}>
      <form action={fallback} onSubmit={onSubmit} className="space-y-5 pb-24" data-testid="qc-form">
        <input type="hidden" name="jobCardId" value={jobCardId} />
        <input type="hidden" name="payload" value={payload} />

        <section className={card}>
          <label htmlFor="qc-by" className={label}>QC by</label>
          <select data-search="person" id="qc-by" value={by} onChange={(e) => setBy(e.target.value)} required className={input}>
            <option value="">Choose from the staff list…</option>
            {staff.map((s) => <option key={s.id} value={s.id}>{s.fullName}{s.jobTitle || s.department ? ` (${[s.jobTitle, s.department].filter(Boolean).join(', ')})` : ''}</option>)}
          </select>
        </section>

        {QC_SECTIONS.map((s) => (
          <section key={s.key} className={card} data-testid={`qc-section-${s.key}`}>
            {/* On a phone the button sits under the heading on the left, clear of the floating Enyo button. */}
            <div className="flex flex-col items-start gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
              <h2 className="text-base font-semibold text-[var(--ejo-text)]">{s.title}</h2>
              <button type="button" onClick={() => markAllOk(s.key)} className={chip(false)} data-testid={`qc-all-ok-${s.key}`}>Mark all OK</button>
            </div>
            <ul className="mt-3 divide-y divide-[var(--ejo-border)]">
              {s.items.map((i) => {
                const a = answers[i.code];
                return (
                  <li key={i.code} className="py-3" data-testid={`qc-item-${i.code}`} data-answer={a?.answer ?? ''}>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <p className="text-sm text-[var(--ejo-text)]">
                        {i.label}
                        {a?.was === 'NOT_OK' && a.answer === 'OK' ? <span className="ml-2 text-xs font-semibold text-[var(--ejo-success)]">Rechecked OK</span> : null}
                      </p>
                      <div className="flex gap-2" role="group" aria-label={i.label}>
                        {QC_ANSWERS.map((o) => (
                          <button key={o.code} type="button" aria-pressed={a?.answer === o.code} onClick={() => setAnswer(i.code, o.code)} className={chip(a?.answer === o.code, answerTone(o.code))}>{o.label}</button>
                        ))}
                      </div>
                    </div>
                    {a?.answer === 'NOT_OK' ? (
                      <div className="mt-2">
                        <label className={label} htmlFor={`qc-note-${i.code}`}>What is wrong (it must be fixed and rechecked)</label>
                        <input id={`qc-note-${i.code}`} value={a.note ?? ''} onChange={(e) => setNote(i.code, e.target.value)} maxLength={300} className={input} required />
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {s.key === '5' ? (
              <div className="mt-3 space-y-3" data-testid="qc-road-test-status">
                <p className={label}>Was a road test performed?</p>
                <div className="flex flex-wrap gap-2" role="group" aria-label="Was a road test performed?">
                  <button type="button" aria-pressed={roadTestPerformed === true} onClick={() => { setRoadTestPerformed(true); setRoadTestNotPerformedReason(''); }} className={chip(roadTestPerformed === true, 'ok')}>Yes, performed</button>
                  <button type="button" aria-pressed={roadTestPerformed === false} onClick={() => { setRoadTestPerformed(false); setRoadTestKm(''); }} className={chip(roadTestPerformed === false, 'warn')}>Not performed</button>
                </div>
                {roadTestPerformed === true ? (
                  <div className="max-w-xs"><label htmlFor="qc-road-test" className={label}>Actual road-test distance (km)</label><input id="qc-road-test" inputMode="numeric" value={roadTestKm} onChange={(e) => setRoadTestKm(e.target.value.replace(/[^0-9]/g, ''))} className={input} /></div>
                ) : roadTestPerformed === false ? (
                  <div><label htmlFor="qc-road-test-reason" className={label}>Reason road test was not performed (required, at least 10 characters)</label><textarea id="qc-road-test-reason" value={roadTestNotPerformedReason} onChange={(e) => setRoadTestNotPerformedReason(e.target.value)} maxLength={500} rows={3} className={input} placeholder="Explain why it was not possible or not authorised." /></div>
                ) : <p className="text-xs text-[var(--ejo-text-muted)]">Select one option. The system will not assume a road test took place.</p>}
              </div>
            ) : null}
          </section>
        ))}

        <section className={card} data-testid="qc-final">
          <h2 className="text-base font-semibold text-[var(--ejo-text)]">Final approval</h2>
          <ul className="mt-3 space-y-3">
            {QC_FINAL.map((f) => (
              <li key={f.code} className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between" data-testid={`qc-final-${f.code}`}>
                <p className="text-sm text-[var(--ejo-text)]">{f.label}</p>
                <div className="flex gap-2" role="group" aria-label={f.label}>
                  {f.answers.map((o) => (
                    <button key={o} type="button" aria-pressed={final[f.code] === o} onClick={() => setFinal((cur) => ({ ...cur, [f.code]: o }))} className={chip(final[f.code] === o, answerTone(o))}>{finalLabel(o)}</button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
          <div className="mt-4 max-w-xs">
            <label htmlFor="qc-mileage-out" className={label}>Mileage out (km){values.mileageAtCheckIn != null ? `: at check-in ${values.mileageAtCheckIn.toLocaleString('en-NG')}` : ''}</label>
            <input id="qc-mileage-out" inputMode="numeric" value={mileageOut} onChange={(e) => setMileageOut(e.target.value.replace(/[^0-9]/g, ''))} className={input} />
          </div>
        </section>

        <section className={card} data-testid="qc-compare">
          <h2 className="text-base font-semibold text-[var(--ejo-text)]">Compare with check-in</h2>
          {values.inventory.length ? (
            <>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-[var(--ejo-text-muted)]">Is everything returned as it was at check-in?</p>
                <button type="button" onClick={asAtCheckIn} className={chip(false)} data-testid="qc-inventory-as-check-in">All as at check-in</button>
              </div>
              <ul className="mt-3 divide-y divide-[var(--ejo-border)]">
                {values.inventory.map((i) => {
                  const v = inventory[i.code];
                  const worse = i.atCheckIn === 'PRESENT' && v && v.state !== 'PRESENT';
                  return (
                    <li key={i.code} className="py-3" data-testid={`qc-inv-${i.code}`} data-state={v?.state ?? ''}>
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <p className="text-sm text-[var(--ejo-text)]">
                          {i.label} <span className="text-xs text-[var(--ejo-text-muted)]">(check-in: {inventoryStateLabel(i.atCheckIn)})</span>
                          {worse ? <span className="ml-2 text-xs font-semibold text-[var(--ejo-error)]">Not as at check-in</span> : null}
                        </p>
                        <div className="flex gap-2" role="group" aria-label={i.label}>
                          {INVENTORY_STATES.map((o) => (
                            <button key={o.code} type="button" aria-pressed={v?.state === o.code} onClick={() => setInventory((cur) => ({ ...cur, [i.code]: { state: o.code as InventoryState, note: cur[i.code]?.note ?? '' } }))} className={chip(v?.state === o.code, invTone(o.code))}>{o.label}</button>
                          ))}
                        </div>
                      </div>
                      {v && v.state !== 'PRESENT' ? (
                        <input aria-label={`Note: ${i.label}`} value={v.note} onChange={(e) => setInventory((cur) => ({ ...cur, [i.code]: { state: cur[i.code]!.state, note: e.target.value } }))} maxLength={300} className={`${input} mt-2`} placeholder="Note" required />
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </>
          ) : <p className="mt-2 text-sm text-[var(--ejo-text-muted)]">This job has no check-in inventory to compare.</p>}

          <div className="mt-4 border-t border-[var(--ejo-border)] pt-4" data-testid="qc-new-damage">
            <p className="text-sm text-[var(--ejo-text)]">Any new damage, compared with the <a href={checkInHref} className="font-medium text-[var(--ejo-primary)] underline" target="_blank" rel="noopener noreferrer">check-in photos</a>?</p>
            <div className="mt-2 flex gap-2" role="group" aria-label="New damage">
              <button type="button" aria-pressed={newDamage === false} onClick={() => setNewDamage(false)} className={chip(newDamage === false, 'ok')}>No</button>
              <button type="button" aria-pressed={newDamage === true} onClick={() => setNewDamage(true)} className={chip(newDamage === true, 'bad')}>Yes</button>
            </div>
            {newDamage ? (
              <div className="mt-2 space-y-2">
                <label htmlFor="qc-new-damage-note" className={label}>Describe the new damage</label>
                <input id="qc-new-damage-note" value={newDamageNote} onChange={(e) => setNewDamageNote(e.target.value)} maxLength={500} className={input} required />
                {photosOn ? <PhotoButton jobCardId={jobCardId} stage="QUALITY" slot="new-damage" label="Photo of the damage" count={photoCounts['new-damage'] ?? 0} /> : null}
              </div>
            ) : null}
          </div>

          {photosOn ? (
            <div className="mt-4 border-t border-[var(--ejo-border)] pt-4">
              <p className="text-sm font-medium text-[var(--ejo-text)]">After-photos</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {QC_PHOTO_SLOTS.filter((p) => p.slot !== 'new-damage').map((p) => <PhotoButton key={p.slot} jobCardId={jobCardId} stage="QUALITY" slot={p.slot} label={p.label} count={photoCounts[p.slot] ?? 0} />)}
              </div>
            </div>
          ) : null}
        </section>

        {state ? <div aria-live="polite"><FormFeedbackBanner kind={!state.ok ? 'error' : state.passed ? 'success' : 'warning'} message={state.message} /></div> : null}

        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-[var(--ejo-border)] bg-[var(--ejo-surface)]/95 px-4 py-3 backdrop-blur sm:static sm:border-0 sm:bg-transparent sm:p-0">
          <div className="mx-auto flex max-w-4xl items-center justify-between gap-3">
            <p className="text-xs text-[var(--ejo-text-muted)]" data-testid="qc-progress">{answered} of {total} answered{notOk ? ` · ${notOk} Not OK` : ''}</p>
            <SubmitButton label="Save the QC" pendingLabel="Saving…" className="min-h-12 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)] px-5 text-sm font-semibold text-white" />
          </div>
        </div>
      </form>
    </SavingContext.Provider>
  );
}
