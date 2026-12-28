/**
 * A value that changes while the page is open (the notification counts, the theme), held outside React context.
 *
 * Why (Phase 4, round 6): a provider that wraps every page and hands down a NEW context value whenever its state
 * changes tells React that everything inside may have changed. While a page is still streaming in or not yet live,
 * React cannot look inside the part it has not taken over yet, so it throws that part away and draws it again from
 * scratch: whatever the person had already typed into the form is lost, and the field is empty again. The provider
 * therefore hands down this store, which never changes; the few components that show the value subscribe to it
 * (useSyncExternalStore), and only they are redrawn when it changes.
 *
 * No React here: each app reads it with `useSyncExternalStore(store.subscribe, store.get, store.getFirst)`.
 *
 * `getFirst` is the value the store was made with, which is what the server drew (round 8). A part of the page that
 * becomes live later (it streamed in after the rest) must first draw exactly what the server drew; React then redraws
 * it with the current value at once. Reading the current value there instead (the notifications kept from the last
 * visit, loaded a moment after the page started) made that part differ from the server's drawing: React reported
 * error #418 and threw the part away and drew it again, which also lost typing and slowed the phone.
 */
export type LiveStore<T> = {
  get: () => T;
  /** The value the store was made with: what the server drew. The server snapshot for useSyncExternalStore. */
  getFirst: () => T;
  set: (next: T) => void;
  subscribe: (listener: () => void) => () => void;
};

export function createLiveStore<T>(initial: T): LiveStore<T> {
  let value = initial;
  const first = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    getFirst: () => first,
    set: (next) => {
      if (Object.is(next, value)) return;
      value = next;
      for (const l of [...listeners]) l();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
