'use client';

import { useEffect, useState } from 'react';

/**
 * After a tap or a form send, the answer reaches the browser in a few hundred
 * milliseconds, but React sometimes holds the new screen back until some other
 * update happens on the page. Measured (Phase 4, round 2): the server answered
 * in 200 to 300 ms, nothing else was on the network and the browser was idle,
 * and the screen changed 2 to 5 seconds later, each time at the moment the
 * notification check updated its own state. Any update makes React try the
 * held render again, and by then everything it waited for is there.
 *
 * So for a few seconds after each tap, Enter or form send, this tiny
 * component updates itself (it draws nothing). Where nothing is held, React
 * re-renders this component alone; where something is held, it is shown at
 * the next update instead of seconds later. Mounted once in the root layout.
 */
// Every 100 ms for the first 3 s (an answer shows within 100 ms of arriving), then every 500 ms up to 8 s for a slow
// connection. Each nudge re-renders this component alone (it draws nothing), so 50 of them cost next to nothing.
const AFTER_MS = [...Array.from({ length: 30 }, (_, i) => (i + 1) * 100), ...Array.from({ length: 10 }, (_, i) => 3500 + i * 500)];

export function CommitNudge() {
  const [, setTick] = useState(0);
  useEffect(() => {
    // Switched off only by the speed measurements (scripts/perf), to show the difference it makes.
    if ((window as { __ejoNoCommitNudge?: boolean }).__ejoNoCommitNudge) return;
    let timers: number[] = [];
    const nudge = () => {
      for (const t of timers) window.clearTimeout(t);
      timers = AFTER_MS.map((ms) => window.setTimeout(() => setTick((n) => (n + 1) % 1_000_000), ms));
    };
    document.addEventListener('submit', nudge, true);
    document.addEventListener('click', nudge, true);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') nudge(); };
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('popstate', nudge);
    return () => {
      for (const t of timers) window.clearTimeout(t);
      document.removeEventListener('submit', nudge, true);
      document.removeEventListener('click', nudge, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('popstate', nudge);
    };
  }, []);
  return null;
}
