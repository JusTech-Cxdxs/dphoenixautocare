'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Sign on the screen with a finger, stylus or mouse. The drawing is put in a
 * hidden field as a PNG (data URL) when the form is sent; "Clear" starts
 * again. Works on phones and tablets (pointer events, no page scroll while
 * signing).
 */
export function SignaturePad({ name, label, required = false }: { name: string; label: string; required?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const drawing = useRef(false);
  const [signed, setSigned] = useState(false);

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const ratio = Math.max(1, window.devicePixelRatio || 1);
    const { width, height } = c.getBoundingClientRect();
    c.width = Math.round(width * ratio);
    c.height = Math.round(height * ratio);
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#111';
  }, []);

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const save = () => {
    if (field.current && canvas.current) field.current.value = canvas.current.toDataURL('image/png');
  };

  return (
    <div>
      <p className="mb-1 text-xs font-medium text-[var(--ejo-text-muted)]">{label}{required ? <span className="text-[var(--ejo-error)]"> *</span> : null}</p>
      <canvas
        ref={canvas}
        aria-label={label}
        role="img"
        data-testid={`signature-${name}`}
        className="h-36 w-full touch-none rounded-[var(--ejo-radius-md)] border border-dashed border-[var(--ejo-border)] bg-white"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drawing.current = true;
          const ctx = e.currentTarget.getContext('2d');
          const p = point(e);
          ctx?.beginPath();
          ctx?.moveTo(p.x, p.y);
          ctx?.lineTo(p.x + 0.1, p.y + 0.1);
          ctx?.stroke();
        }}
        onPointerMove={(e) => {
          if (!drawing.current) return;
          const ctx = e.currentTarget.getContext('2d');
          const p = point(e);
          ctx?.lineTo(p.x, p.y);
          ctx?.stroke();
        }}
        onPointerUp={() => { drawing.current = false; setSigned(true); save(); }}
        onPointerLeave={() => { if (drawing.current) { drawing.current = false; setSigned(true); save(); } }}
      />
      {/* A text input (visually hidden) so "required" stops the form until something is drawn. */}
      <input ref={field} name={name} required={required} tabIndex={-1} aria-hidden="true" className="sr-only" onChange={() => undefined} defaultValue="" />
      <div className="mt-1 flex items-center justify-between text-xs text-[var(--ejo-text-muted)]">
        <span>{signed ? 'Signed.' : 'Sign inside the box.'}</span>
        <button
          type="button"
          className="font-medium text-[var(--ejo-primary)] hover:underline"
          onClick={() => {
            const c = canvas.current;
            c?.getContext('2d')?.clearRect(0, 0, c.width, c.height);
            if (field.current) field.current.value = '';
            setSigned(false);
          }}
        >
          Clear
        </button>
      </div>
    </div>
  );
}
