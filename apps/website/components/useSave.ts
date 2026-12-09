'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { saveRace, type NoAnswer } from '@/lib/save-race';

export type { NoAnswer } from '@/lib/save-race';

/** A server action written for a form: the last answer and the form's fields in, the new answer out. */
export type SaveAction<S> = (prev: S, fd: FormData) => Promise<S>;

/** How long a save may take before the form stops waiting and says so. */
export const SAVE_TIME_LIMIT_MS = 20_000;

/** The usual words when a save did not reach us (offline for a moment, or the server did not answer). */
export const NOT_SENT = 'We couldn’t save that just now. Please check your connection and try again.';
/** The usual words when no answer came within the time limit (the save may still have gone through). */
export const TAKING_LONG = 'This is taking longer than usual. Please refresh the page to check whether it went through.';

/**
 * Runs one save and shows its outcome the moment the server answers.
 *
 * Not React's form-action state (useActionState, useFormStatus): its
 * "pending" lasts until the page has also been redrawn with the refreshed
 * data (revalidatePath), and once in a while that redraw never finishes,
 * leaving the buttons disabled and the answer unseen although the change
 * was saved. Here the buttons and the answer follow the server's answer
 * only; the page still refreshes on its own afterwards. A second press
 * while a save is on its way does nothing (the server refuses a repeat too).
 *
 * Never stuck: with no answer after SAVE_TIME_LIMIT_MS the form is usable
 * again and says so (`failed('late')`), or, where it can find out by
 * itself (`check`, a plain request outside the page's router), shows what
 * was actually saved. An answer that still arrives later is shown then.
 *
 * Each form takes both: <form action={fallback} onSubmit={onSubmit}>. Once
 * the page is ready, onSubmit handles the press and React leaves `fallback`
 * alone (the event is already handled); a press before that (the page still
 * loading) posts the form to the same server action the plain way, so it is
 * never lost and its fields never go into an address.
 *
 *   initial  the answer before anything was pressed
 *   failed   the answer to show when there is none from the server
 *   check    optional: what was saved, asked directly (null when unknown)
 */
export function useSave<S>(fn: SaveAction<S>, initial: S, failed: (why: NoAnswer, fd: FormData) => S, opts: { check?: (fd: FormData) => Promise<S | null>; timeLimitMs?: number } = {}) {
  const [state, setState] = useState<S>(initial);
  const [pending, setPending] = useState(false);
  const last = useRef<S>(initial);
  const busy = useRef(false);
  const round = useRef(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const { check, timeLimitMs = SAVE_TIME_LIMIT_MS } = opts;
  const run = useCallback(async (fd: FormData): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    const mine = ++round.current;
    setPending(true);
    const show = (next: S) => { last.current = next; if (alive.current) setState(next); };
    const release = () => { busy.current = false; if (alive.current) setPending(false); };
    await saveRace<S>({
      save: () => fn(last.current, fd),
      limitMs: timeLimitMs,
      check: check ? () => check(fd) : undefined,
      answered: (next) => { release(); show(next); },
      failed: () => { release(); show(failed('error', fd)); },
      late: (known) => { release(); if (round.current === mine) show(known ?? failed('late', fd)); },
      after: (next) => { if (round.current === mine) show(next); },
    });
  }, [fn, failed, check, timeLimitMs]);
  const onSubmit = useCallback((e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent).submitter;
    void run(new FormData(e.currentTarget, submitter ?? undefined));
  }, [run]);
  // The same server action with the first answer filled in, for a press before the page is ready.
  const fallback = useMemo(() => fn.bind(null, initial) as unknown as (fd: FormData) => Promise<void>, [fn]); // eslint-disable-line react-hooks/exhaustive-deps
  return { state, pending, run, onSubmit, fallback };
}
