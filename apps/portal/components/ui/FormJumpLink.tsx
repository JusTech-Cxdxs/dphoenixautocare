'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

/**
 * The button that opens a page's side form (Open Job Card, Add customer,
 * Register vehicle, Add part) where the screen is too narrow to show the form
 * beside the list (below 1280 px: laptops at 125% scaling, tablets, phones).
 * It opens the form right under the button, above the list, and closes it
 * again. On wide screens the form is always shown beside the list and the
 * button is hidden. The form's panel carries data-panel (and data-open when
 * the page already has something to show in it: Enyo's draft, a booking, an
 * error to correct); styles in app/globals.css.
 */
export function FormJumpLink({ target, children, icon = 'plus', startOpen = false }: { target: string; children: ReactNode; icon?: IconName; startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  useEffect(() => {
    if (window.location.hash === `#${target}`) setOpen(true);
  }, [target]);
  useEffect(() => {
    const panel = document.getElementById(target);
    if (!panel) return;
    if (open) panel.setAttribute('data-open', '');
    else panel.removeAttribute('data-open');
  }, [open, target]);
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={target}
      onClick={() => {
        const next = !open;
        setOpen(next);
        if (next) requestAnimationFrame(() => document.getElementById(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      }}
      className="ejo-press mb-4 inline-flex min-h-11 items-center gap-1.5 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 text-sm font-semibold text-white shadow-sm shadow-[var(--ejo-primary)]/20 transition hover:brightness-110 xl:hidden print:hidden"
    >
      <Icon name={icon} size={16} />
      {open ? 'Close the form' : children}
    </button>
  );
}
