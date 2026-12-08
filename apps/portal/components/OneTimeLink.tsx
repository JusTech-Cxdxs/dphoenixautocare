'use client';

import { useRef, useState } from 'react';

/**
 * A one-time set-password link, shown once on screen (no email needed): the
 * link, a Copy button and the plain rules. It is never put in the page
 * address, stored or logged; once this screen is left it cannot be shown
 * again (a new link can be made, which stops this one working).
 */
export function OneTimeLink({ link, hours, who, pronoun = 'they', onDone, doneLabel = 'Done' }: { link: string; hours: number; who: string; pronoun?: 'he' | 'she' | 'they'; onDone?: () => void; doneLabel?: string }) {
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const sets = pronoun === 'they' ? 'they set their own password' : `${pronoun} sets ${pronoun === 'he' ? 'his' : 'her'} own password`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      // No clipboard access (an older phone browser): select the link so it can be copied by hand.
      box.current?.select();
      try { setCopied(document.execCommand('copy')); } catch { setCopied(false); }
    }
  };
  return (
    <div role="status" data-testid="one-time-link" className="space-y-3 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-success)]/40 bg-[var(--ejo-success)]/[0.06] p-4">
      <p className="text-sm font-semibold text-[var(--ejo-text)]">One-time set-password link</p>
      <label htmlFor="one-time-link-value" className="sr-only">The one-time set-password link</label>
      <input id="one-time-link-value" ref={box} readOnly value={link} onFocus={(e) => e.currentTarget.select()} data-testid="one-time-link-value" className="min-h-11 w-full min-w-0 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 font-mono text-xs text-[var(--ejo-text)]" />
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={copy} className="min-h-11 rounded-full bg-[var(--ejo-primary)] px-5 text-sm font-semibold text-white">{copied ? 'Copied' : 'Copy the link'}</button>
        {onDone ? <button type="button" onClick={onDone} className="min-h-11 rounded-full border border-[var(--ejo-border)] px-5 text-sm font-medium text-[var(--ejo-text)]">{doneLabel}</button> : null}
        <span className="sr-only" aria-live="polite">{copied ? 'The link is copied.' : ''}</span>
      </div>
      <p className="text-sm text-[var(--ejo-text)]">Open this on {who} phone or computer so {sets}. It works once and expires in {hours} hours. It will not be shown again.</p>
      <p className="text-xs text-[var(--ejo-text-muted)]">Nobody else ever sees the password, not even you. If the link runs out, make a new one here: the old one then stops working.</p>
    </div>
  );
}
