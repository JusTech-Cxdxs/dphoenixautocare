'use client';

import { createContext, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { redirectTarget, sameAddress } from '@/lib/save-redirect';
import { saveRace, type NoAnswer } from '@/lib/save-race';

export type { NoAnswer } from '@/lib/save-race';

/** A server action written for a form: the last answer and the form's fields in, the new answer out. */
export type SaveAction<S> = (prev: S, fd: FormData) => Promise<S>;

/**
 * Inside a form saved with useSave / SaveForm: whether its save is on its
 * way. SubmitButton, ConfirmDeleteButton and FormPendingOverlay follow this
 * instead of React's form status when it is there (null outside).
 */
export const SavingContext = createContext<boolean | null>(null);

/** The words when a save did not reach the server (offline for a moment, or no answer). */
export const NOT_SENT = 'That did not reach the server. Check your connection and try again.';

/** How long a save may take before the form stops waiting and says so. */
export const SAVE_TIME_LIMIT_MS = 20_000;
/** The words when no answer came within the time limit (the save may still have gone through). */
export const TAKING_LONG = 'This is taking longer than usual. Please refresh the page to check whether it went through.';
/** The usual words for a save with no answer: not sent, or no answer in time. */
export const noAnswerWords = (why: NoAnswer): string => (why === 'late' ? TAKING_LONG : NOT_SENT);

/** How long a save that answered with a new address waits for the router to show it before opening it the plain way. */
export const LANDING_MS = 12_000;

/**
 * Runs one save and shows its outcome the moment the server answers.
 *
 * Not React's form-action state (useActionState, useFormStatus): its
 * "pending" lasts until the page has also been redrawn with the refreshed
 * data (revalidatePath), and once in a while that redraw does not finish,
 * leaving the button on "Saving…" and the answer unseen although the change
 * was saved. Here the button and the answer follow the server's answer; the
 * page still refreshes on its own afterwards. A second press while a save is
 * on its way does nothing (and the server refuses a repeat as well).
 *
 * A save that ends by going to a page (redirect) stays "on its way" until
 * the address is the new one; if the router has not shown it after
 * LANDING_MS, the page is opened the plain way, so the outcome is always seen.
 *
 * Never stuck: with no answer after SAVE_TIME_LIMIT_MS the form is usable
 * again and says so (`failed('late')`, usually TAKING_LONG). An answer that
 * still arrives later is shown then.
 *
 * Each form takes both: <form action={fallback} onSubmit={onSubmit}>. Once
 * the page is ready, onSubmit handles the press and React leaves `fallback`
 * alone; a press while the page is still loading posts the form to the same
 * server action the plain way, so it is never lost.
 *
 *   initial  the answer before anything was pressed
 *   failed   the answer when there is none: 'error' (did not get through; `err` is why) or 'late'
 *            (no answer in time), with what was sent, to keep it on screen
 */
export function useSave<S>(fn: SaveAction<S>, initial: S, failed: (why: NoAnswer, fd: FormData, err?: unknown) => S, opts: { timeLimitMs?: number } = {}) {
  const [state, setState] = useState<S>(initial);
  const [pending, setPending] = useState(false);
  const last = useRef<S>(initial);
  const busy = useRef(false);
  const round = useRef(0);
  const alive = useRef(true);
  const going = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { timeLimitMs = SAVE_TIME_LIMIT_MS } = opts;
  const release = useCallback(() => {
    going.current = null;
    busy.current = false;
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (alive.current) setPending(false);
  }, []);
  // Going to a page: done once the router shows it (this form is drawn again there, or is gone).
  useEffect(() => { if (going.current && sameAddress(going.current, window.location.href)) release(); });
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; if (timer.current) clearTimeout(timer.current); };
  }, []);
  const run = useCallback(async (fd: FormData): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    const mine = ++round.current;
    setPending(true);
    const show = (next: S) => { last.current = next; if (alive.current) setState(next); };
    await saveRace<S>({
      save: () => fn(last.current, fd),
      limitMs: timeLimitMs,
      answered: (next) => { show(next); release(); },
      failed: (err) => {
        const to = redirectTarget(err);
        if (!to) { show(failed('error', fd, err)); release(); return; }
        going.current = to;
        timer.current = setTimeout(() => {
          timer.current = null;
          if (going.current !== to) return;
          if (sameAddress(to, window.location.href)) release();
          else window.location.assign(to);
        }, LANDING_MS);
      },
      late: () => { release(); if (round.current === mine) show(failed('late', fd)); },
      after: (next) => { if (round.current === mine) show(next); },
    });
  }, [fn, failed, release, timeLimitMs]);
  const onSubmit = useCallback((e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent).submitter;
    void run(new FormData(e.currentTarget, submitter ?? undefined));
  }, [run]);
  // The same server action with the first answer filled in, for a press before the page is ready.
  const fallback = useMemo(() => fn.bind(null, initial) as unknown as (fd: FormData) => Promise<void>, [fn]); // eslint-disable-line react-hooks/exhaustive-deps
  return { state, pending, run, onSubmit, fallback };
}
