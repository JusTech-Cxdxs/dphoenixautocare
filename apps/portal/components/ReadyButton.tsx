'use client';

import type { ButtonHTMLAttributes } from 'react';
import { useHydrated } from '@/lib/hooks/use-hydrated';

/**
 * A plain submit button for server pages (a server-action form with no
 * SubmitButton): greyed out until the page is ready, so a tap before
 * hydration is never silently lost.
 */
export function ReadyButton(props: ButtonHTMLAttributes<HTMLButtonElement>) {
  const ready = useHydrated();
  return <button {...props} disabled={Boolean(props.disabled) || !ready} />;
}
