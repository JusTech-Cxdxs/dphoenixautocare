'use client';

import { useCallback, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '@/components/ui';

export type ViewerPhoto = { id: string; src: string; caption: string; detail?: string };

/**
 * A simple full-screen photo viewer (no library): opened by tapping a photo,
 * it shows one photo at a time with its caption; swipe left or right, or use
 * the arrows (and the arrow keys), for the next or previous photo; Close (or
 * Escape, or a tap on the dark edge) shuts it.
 */
export function PhotoViewer({ photos, index, onIndex, onClose }: { photos: ViewerPhoto[]; index: number | null; onIndex: (i: number) => void; onClose: () => void }) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const open = index !== null && index >= 0 && index < photos.length;
  const go = useCallback((step: number) => {
    if (index === null || !photos.length) return;
    onIndex((index + step + photos.length) % photos.length);
  }, [index, onIndex, photos.length]);

  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    closeBtn.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
    };
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('keydown', key); document.body.style.overflow = overflow; before?.focus?.(); };
  }, [open, go, onClose]);

  if (!open || typeof document === 'undefined') return null;
  const p = photos[index]!;
  const many = photos.length > 1;
  const arrow = 'absolute top-1/2 z-10 flex h-12 w-12 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80';
  // On the page's body, so no card around it (a transform, an animation) can shrink "full screen" to its own box.
  return createPortal(
    <div
      role="dialog" aria-modal="true" aria-label="Photo viewer" data-testid="photo-viewer" data-index={index}
      className="fixed inset-0 z-[100] flex flex-col bg-black/95 text-white"
      onTouchStart={(e) => { const t = e.touches[0]; start.current = t ? { x: t.clientX, y: t.clientY } : null; }}
      onTouchEnd={(e) => {
        const s = start.current; const t = e.changedTouches[0]; start.current = null;
        if (!s || !t) return;
        const dx = t.clientX - s.x; const dy = t.clientY - s.y;
        if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1);
      }}
    >
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <p className="text-sm tabular-nums text-white/80" data-testid="photo-viewer-count">{index + 1} of {photos.length}</p>
        <button ref={closeBtn} type="button" onClick={onClose} className="flex min-h-11 items-center gap-1.5 rounded-full bg-white/10 px-4 text-sm font-semibold hover:bg-white/20">
          <Icon name="close" size={16} /> Close
        </button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-2" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        {/* eslint-disable-next-line @next/next/no-img-element -- served by the portal's own access-checked route */}
        <img key={p.id} src={p.src} alt={p.caption} className="max-h-full max-w-full select-none object-contain" draggable={false} data-testid="photo-viewer-image" data-photo-id={p.id} />
        {many ? (
          <>
            <button type="button" onClick={() => go(-1)} aria-label="Previous photo" className={`${arrow} left-2`}><Icon name="chevron-left" size={22} /></button>
            <button type="button" onClick={() => go(1)} aria-label="Next photo" className={`${arrow} right-2`}><Icon name="chevron-right" size={22} /></button>
          </>
        ) : null}
      </div>
      <div className="px-4 pb-5 pt-3 text-center">
        <p className="break-words text-sm font-semibold" data-testid="photo-viewer-caption">{p.caption}</p>
        {p.detail ? <p className="mt-0.5 break-words text-xs text-white/70">{p.detail}</p> : null}
        {many ? <p className="mt-1 text-xs text-white/50">Swipe for the next photo.</p> : null}
      </div>
    </div>,
    document.body,
  );
}
