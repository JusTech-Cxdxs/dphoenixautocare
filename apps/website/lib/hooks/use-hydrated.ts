'use client';

import { useEffect, useState } from 'react';

/**
 * False on the server and until this page's JavaScript has started (React
 * has hydrated), then true. Submit buttons stay greyed out until then: a tap
 * before hydration would otherwise be lost without a word (or, on a form
 * that handles its own submit, sent the browser's way instead of the app's).
 */
export function useHydrated(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return ready;
}
