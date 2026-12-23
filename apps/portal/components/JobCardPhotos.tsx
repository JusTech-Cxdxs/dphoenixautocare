'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { removeJobCardPhoto, uploadJobCardPhoto, type JobCardPhotoRow } from '@/lib/actions/job-card-photos';
import { PHOTO_STAGES, photoStageLabel, type PhotoStage } from '@/lib/workshop/photo-rules';
import { shrinkPhoto } from '@/lib/workshop/shrink-photo';
import { CHECK_IN_PHOTO_SLOTS, inventoryItem, photoSlotLabel } from '@/lib/check-in/job-order';
import { Icon } from '@/components/ui';
import { PhotoViewer } from '@/components/PhotoViewer';

const when = (d: Date | string) => new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' });
const slotName = (slot: string | null) => (slot ? photoSlotLabel(slot) || inventoryItem(slot)?.label || '' : '');

/** Sends one or more photos (each shrunk first). Returns the first error, or null. */
async function send(jobCardId: string, stage: PhotoStage, slot: string | null, files: FileList, onProgress: (text: string) => void): Promise<string | null> {
  let n = 0;
  for (const file of Array.from(files)) {
    onProgress(files.length > 1 ? `Saving photo ${n + 1} of ${files.length}…` : 'Saving the photo…');
    try {
      const { blob, width, height } = await shrinkPhoto(file);
      const f = new FormData();
      f.set('jobCardId', jobCardId);
      f.set('stage', stage);
      if (slot) f.set('slot', slot);
      f.set('photo', blob, 'photo.jpg');
      f.set('width', String(width));
      f.set('height', String(height));
      const r = await uploadJobCardPhoto(f);
      if (!r.ok) return r.error;
      n++;
    } catch {
      return 'That photo could not be read. Try taking it again.';
    }
  }
  return null;
}

/** A small "Take photo" button: for one guided shot, or a missing or damaged inventory item. */
export function PhotoButton({ jobCardId, stage, slot, label, count = 0 }: { jobCardId: string; stage: PhotoStage; slot: string; label: string; count?: number }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setError(null);
    const e = await send(jobCardId, stage, slot, files, setBusy);
    setBusy(null);
    if (e) setError(e);
    if (input.current) input.current.value = '';
    startTransition(() => router.refresh());
  }
  return (
    <span className="inline-flex shrink-0 flex-col">
      <button type="button" disabled={Boolean(busy)} onClick={() => input.current?.click()} data-testid={`photo-button-${slot}`}
        className="inline-flex min-h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 text-xs font-medium text-[var(--ejo-text)] hover:border-[var(--ejo-primary)] disabled:opacity-60">
        <Icon name="plus" size={14} /> {busy ?? (count ? `${label} (${count})` : label)}
      </button>
      <input ref={input} type="file" accept="image/*" capture="environment" className="hidden" aria-label={label} onChange={(e) => void upload(e.target.files)} data-testid={`photo-input-${slot}`} />
      {error ? <span role="alert" className="mt-1 text-xs text-[var(--ejo-error)]">{error}</span> : null}
    </span>
  );
}

/**
 * Photos on a Job Card (from Rock Foundation's JobCardPhotos): taken with
 * the phone's camera or chosen from the gallery, shrunk before upload, each
 * showing when it was taken, by whom and at which stage. With `guided`, the
 * check-in shots are listed one by one (front, rear, both sides, the
 * dashboard with the ignition on, the VIN plate, tyres, existing damage).
 */
export function JobCardPhotos({
  jobCardId, photos, canAdd, storageReady, myUserId, mayRemoveAny = false, stage: fixedStage, guided = false, title = 'Photos',
}: {
  jobCardId: string; photos: JobCardPhotoRow[]; canAdd: boolean; storageReady: boolean; myUserId: string | null; mayRemoveAny?: boolean;
  stage?: PhotoStage; guided?: boolean; title?: string;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [stage, setStage] = useState<PhotoStage>(fixedStage ?? (photos.some((p) => p.stage === 'CHECK_IN') ? 'WORK' : 'CHECK_IN'));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const [, startTransition] = useTransition();
  const shown = fixedStage ? photos.filter((p) => p.stage === fixedStage) : photos;
  const adding = canAdd && storageReady;

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setError(null);
    const e = await send(jobCardId, stage, null, files, setBusy);
    setBusy(null);
    if (e) setError(e);
    if (input.current) input.current.value = '';
    startTransition(() => router.refresh());
  }

  async function remove(id: string) {
    if (!window.confirm('Remove this photo? The job history keeps that it was removed.')) return;
    const r = await removeJobCardPhoto(id);
    if (!r.ok) setError(r.error);
    startTransition(() => router.refresh());
  }

  return (
    <section id="photos" className="scroll-mt-24 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5 print:hidden" data-testid="job-card-photos">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-[var(--ejo-text)]">{title} <span className="font-normal text-[var(--ejo-text-muted)]">({shown.length})</span></h2>
        {adding ? (
          <div className="flex flex-wrap items-center gap-2">
            {fixedStage ? null : (
              <>
                <label className="sr-only" htmlFor={`photo-stage-${jobCardId}`}>When was it taken</label>
                <select id={`photo-stage-${jobCardId}`} value={stage} onChange={(e) => setStage(e.target.value as PhotoStage)} className="min-h-11 rounded-full border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 text-sm">
                  {PHOTO_STAGES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                </select>
              </>
            )}
            <button type="button" disabled={Boolean(busy)} onClick={() => input.current?.click()} className="inline-flex min-h-11 items-center gap-2 rounded-full bg-[var(--ejo-primary)] px-4 text-sm font-semibold text-white disabled:opacity-60">
              <Icon name="plus" size={16} /> {busy ?? (guided ? 'Other photos' : 'Add photos')}
            </button>
            <input ref={input} type="file" accept="image/*" capture="environment" multiple className="hidden" aria-label="Add photos" onChange={(e) => void upload(e.target.files)} data-testid="job-card-photo-input" />
          </div>
        ) : null}
      </div>
      {canAdd && !storageReady ? <p className="mt-2 text-sm text-[var(--ejo-text-muted)]" data-testid="photos-off">Photo storage is not set up yet. Photos can be added once it is.</p> : null}
      {error ? <p role="alert" className="mt-2 text-sm text-[var(--ejo-error)]">{error}</p> : null}

      {guided && adding ? (
        <div className="mt-3" data-testid="guided-photos">
          <p className="text-sm text-[var(--ejo-text-muted)]">Tap each one and take the photo. A tick shows it is done.</p>
          <ul className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {CHECK_IN_PHOTO_SLOTS.map((s) => {
              const n = photos.filter((p) => p.stage === 'CHECK_IN' && p.slot === s.slot).length;
              return (
                <li key={s.slot} className="flex items-center justify-between gap-2 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 py-2" data-testid={`guided-${s.slot}`} data-done={n > 0 ? 'yes' : 'no'}>
                  <span className="flex min-w-0 flex-1 items-center gap-2 break-words text-sm text-[var(--ejo-text)]">
                    <span aria-hidden className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${n ? 'bg-[var(--ejo-success)] text-white' : 'border border-[var(--ejo-border)] text-transparent'}`}>✓</span>
                    {s.label}
                    {n ? <span className="sr-only"> (done)</span> : null}
                  </span>
                  <PhotoButton jobCardId={jobCardId} stage="CHECK_IN" slot={s.slot} label={n ? 'Again' : 'Take photo'} />
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {shown.length ? (
        // auto-fill keeps every card wide enough for its caption (never one letter per line in a narrow column).
        <ul className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-2" data-testid="photo-list">
          {shown.map((p, n) => {
            const name = slotName(p.slot);
            const mayRemove = canAdd && (p.takenById === myUserId || mayRemoveAny);
            return (
              <li key={p.id} className="relative min-w-0 overflow-hidden rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)]" data-testid="photo">
                <button type="button" onClick={() => setViewing(n)} className="block w-full" aria-label={`Open ${name || photoStageLabel(p.stage)} photo full screen`} data-testid="photo-open">
                  {/* eslint-disable-next-line @next/next/no-img-element -- served by the portal's own access-checked route */}
                  <img src={`/api/job-cards/${jobCardId}/photos/${p.id}`} alt={`${name || photoStageLabel(p.stage)} photo`} loading="lazy" className="aspect-[4/3] w-full object-cover" />
                </button>
                {mayRemove ? (
                  <button type="button" onClick={() => void remove(p.id)} aria-label="Remove photo" className="absolute right-1 top-1 flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-white hover:bg-black/75"><Icon name="close" size={14} /></button>
                ) : null}
                <p className="break-words p-2 text-xs leading-snug text-[var(--ejo-text-muted)]" data-testid="photo-caption">
                  <span className="font-medium text-[var(--ejo-text)]">{name || photoStageLabel(p.stage)}</span>
                  <br />{photoStageLabel(p.stage)} · {when(p.takenAt)}
                  {p.takenBy ? <><br />by {p.takenBy}</> : null}
                </p>
              </li>
            );
          })}
        </ul>
      ) : !guided ? (
        <p className="mt-2 text-sm text-[var(--ejo-text-muted)]">{adding ? 'No photos yet. Take photos at each stage so the vehicle’s condition is on record.' : 'No photos yet.'}</p>
      ) : null}
      <PhotoViewer
        photos={shown.map((p) => ({ id: p.id, src: `/api/job-cards/${jobCardId}/photos/${p.id}`, caption: slotName(p.slot) || photoStageLabel(p.stage), detail: `${photoStageLabel(p.stage)} · ${when(p.takenAt)}${p.takenBy ? ` · by ${p.takenBy}` : ''}` }))}
        index={viewing} onIndex={setViewing} onClose={() => setViewing(null)}
      />
    </section>
  );
}
