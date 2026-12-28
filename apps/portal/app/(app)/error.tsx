'use client';

import { useEffect, useState } from 'react';
import { ErrorScreen } from '@/components/ErrorScreen';

/** How long the session check may take before the error is shown anyway. */
const CHECK_MS = 2500;

/**
 * Shown inside the portal when a page fails: plain words, the reference IT can look up, never technical text.
 *
 * Round 8: when the session has ended on the server, a tap in the menu opens the next page without the signed-in
 * layout (the menu around it is kept), so that page fails on its own sign-in check. It used to show "Something went
 * wrong on this page" until the live check noticed, about 6 seconds later. First, a quick check of the session: if it
 * has ended, straight to the sign-in page with the plain "signed out" message; only a real failure shows the error.
 */
export default function PortalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    let done = false;
    const show = () => { if (!done) { done = true; setChecked(true); } };
    const timer = setTimeout(show, CHECK_MS);
    fetch('/api/auth/get-session', { cache: 'no-store', credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : undefined))
      .then((s: { session?: unknown } | null | undefined) => {
        if (s === null || (s !== undefined && !s.session)) { done = true; clearTimeout(timer); window.location.replace('/signed-out'); return; }
        clearTimeout(timer); show();
      })
      .catch(() => { clearTimeout(timer); show(); });
    return () => { done = true; clearTimeout(timer); };
  }, []);
  if (!checked) {
    return <div className="flex min-h-[60vh] items-center justify-center p-6" role="status" aria-live="polite"><p className="text-sm text-[var(--ejo-text-muted)]">Loading…</p></div>;
  }
  return <ErrorScreen error={error} reset={reset} helpLink />;
}
