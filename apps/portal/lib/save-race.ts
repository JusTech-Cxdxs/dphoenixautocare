/**
 * One save against a time limit (pure, unit-tested; components/useSave).
 * The same file is in apps/website/lib/save-race.ts (the two apps never
 * import each other).
 *
 * Exactly one of `answered`, `failed` or `late` is called, and only once:
 *   answered(s)   the server answered in time
 *   failed(err)   the request failed in time (offline, an error, a redirect)
 *   late(known)   no answer within limitMs: `known` is what `check` found
 *                 was saved (null when there is no check or it found nothing)
 * After `late`, a real answer that still arrives goes to `after`.
 */

export type NoAnswer = 'error' | 'late';

const withLimit = <T>(p: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([p, new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);

export async function saveRace<S>(o: {
  save: () => Promise<S>;
  limitMs: number;
  check?: () => Promise<S | null>;
  answered: (s: S) => void;
  failed: (err: unknown) => void;
  late: (known: S | null) => void;
  after?: (s: S) => void;
}): Promise<'answered' | 'failed' | 'late'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<{ kind: 'late' }>((resolve) => { timer = setTimeout(() => resolve({ kind: 'late' }), o.limitMs); });
  const answer = Promise.resolve()
    .then(o.save)
    .then((s) => ({ kind: 'answered' as const, s }), (err: unknown) => ({ kind: 'failed' as const, err }));
  const first = await Promise.race([answer, limit]);
  clearTimeout(timer);
  if (first.kind === 'answered') { o.answered(first.s); return 'answered'; }
  if (first.kind === 'failed') { o.failed(first.err); return 'failed'; }
  let known: S | null = null;
  if (o.check) known = await withLimit(o.check(), Math.max(1000, Math.round(o.limitMs / 2))).catch(() => null);
  o.late(known);
  void answer.then((a) => { if (a.kind === 'answered') o.after?.(a.s); });
  return 'late';
}
