import { notFound } from 'next/navigation';
import { NOT_AVAILABLE } from '@/lib/authz/server';

/** The refusals a record read gives for a record that is not there for this person (another organisation's, another branch's, removed). */
const UNAVAILABLE = new Set([NOT_AVAILABLE, 'This record no longer exists — refresh the page.']);

export function isUnavailable(err: unknown): boolean {
  return err instanceof Error && UNAVAILABLE.has(err.message);
}

/**
 * For pages (print pages, edit pages): a record the person may not see shows
 * "Page not found", exactly like a record that does not exist — never
 * "Something went wrong" (the refusal is still audited by the read itself).
 * Any other error is passed on unchanged.
 */
export async function orNotFound<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (err) {
    if (isUnavailable(err)) notFound();
    throw err;
  }
}
