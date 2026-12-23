import { cache } from 'react';
import { workUnitAsyncStorage } from 'next/dist/server/app-render/work-unit-async-storage.external';

/**
 * Remembers an answer for the rest of one request, wherever the code runs.
 *
 * React's cache() only remembers while a page renders. A server action (saving
 * a form) and a route handler (the top-bar search) run outside that, so every
 * permission check there used to read the session, the person and their roles
 * again: 26 times for one search, hundreds of times for one release.
 *
 * Here: while a page renders, React's cache() as before (a fresh memory for
 * the render that follows an action, so it shows what the action changed).
 * While an action or a route handler runs, one memory per request, dropped
 * with the request. Outside a request (scheduled jobs, after()), nothing is
 * remembered. A failed answer is never remembered.
 *
 * An action that changes who is acting (starting or ending an assisted
 * session) or the person's own roles calls forgetRequestMemo() afterwards.
 */
const memories = new WeakMap<object, Map<string, Promise<unknown>>>();

function actionStore(): object | null {
  const store = workUnitAsyncStorage.getStore() as { type?: string; phase?: string } | undefined;
  return store && store.type === 'request' && store.phase === 'action' ? store : null;
}

export function perRequest<A extends unknown[], R>(name: string, fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  const inRender = cache(fn);
  return (...args: A): Promise<R> => {
    const store = actionStore();
    if (!store) return inRender(...args);
    let memory = memories.get(store);
    if (!memory) {
      memory = new Map();
      memories.set(store, memory);
    }
    const key = `${name}\u0000${JSON.stringify(args)}`;
    const known = memory.get(key) as Promise<R> | undefined;
    if (known) return known;
    const answer = fn(...args);
    memory.set(key, answer);
    const mem = memory;
    answer.catch(() => {
      if (mem.get(key) === answer) mem.delete(key);
    });
    return answer;
  };
}

/** Forget everything remembered for this request (an action changed who is acting, or their roles). */
export function forgetRequestMemo(): void {
  const store = actionStore();
  if (store) memories.delete(store);
}
