import 'server-only';
import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Row 27: while a release is being saved (lib/actions/release.ts, after every check of the release and its record
 * are written), the close and the check-out it makes are the release's own, whoever releases (the MD, or the staff
 * member the MD gave the right to). Set only by the server around that one call, never from a request, so a direct
 * call to close or check out a job is checked as before.
 */
const store = new AsyncLocalStorage<{ jobCardId: string }>();

export function asTheRelease<T>(jobCardId: string, work: () => Promise<T>): Promise<T> {
  return store.run({ jobCardId }, work);
}

export function inTheRelease(jobCardId: string | null | undefined): boolean {
  return Boolean(jobCardId) && store.getStore()?.jobCardId === jobCardId;
}

/** The job whose release is being saved now, if any. */
export function releaseInProgress(): string | null {
  return store.getStore()?.jobCardId ?? null;
}
