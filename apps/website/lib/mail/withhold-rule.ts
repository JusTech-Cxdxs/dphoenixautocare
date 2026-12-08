/**
 * The demo never sends real email. Pure (tested in tests/demo-mail.test.ts (the staff portal has the same rule: apps/portal/lib/mail/withhold-rule.ts)).
 *
 * A message is withheld for a recipient on a reserved `.example` domain
 * (the demo's people are all on one, and no such address can ever be
 * delivered), for a recipient who is a person or customer of the demo
 * organisation, and — for every recipient — when the demo organisation is
 * the one acting (its scheduled pulse, a demo person signed in). A withheld
 * message is never counted as sent: the sender raises EmailWithheldError,
 * so every caller's existing "could not be sent" path runs (logs record
 * "not sent"), and the platform owner's blind copy is never made for it.
 */

export const WITHHELD_MESSAGE = 'Not sent: the demo never sends real email.';

export class EmailWithheldError extends Error {
  constructor(message: string = WITHHELD_MESSAGE) {
    super(message);
    this.name = 'EmailWithheldError';
  }
}

export function isEmailWithheld(err: unknown): boolean {
  return err instanceof Error && err.name === 'EmailWithheldError';
}

/** The addresses in a To line ("a@x, b@y" or "a@x; b@y"), lower case. */
export function recipientsOf(to: string): string[] {
  return to.split(/[,;]/).map((x) => x.trim().toLowerCase()).filter(Boolean);
}

/** An address on a reserved .example domain (RFC 2606): never deliverable, the demo's. */
export function onExampleDomain(email: string): boolean {
  const domain = email.trim().toLowerCase().replace(/>$/, '').split('@')[1] ?? '';
  return domain === 'example' || domain.endsWith('.example');
}

/**
 * Who of these recipients may be sent to. `demoPeople`: the addresses that
 * belong to the demo organisation's people or customers. `demoActing`: the
 * demo organisation is the one sending (then nobody is).
 */
export function deliverableRecipients(recipients: string[], demoPeople: ReadonlySet<string>, demoActing: boolean): { send: string[]; withheld: string[] } {
  if (demoActing) return { send: [], withheld: [...recipients] };
  const send: string[] = [];
  const withheld: string[] = [];
  for (const r of recipients) (onExampleDomain(r) || demoPeople.has(r) ? withheld : send).push(r);
  return { send, withheld };
}

/** For sends that must look the same whatever happens (sign-in links): a withheld email is quietly not sent; any other error is passed on. */
export function unlessWithheld(err: unknown): void {
  if (!isEmailWithheld(err)) throw err;
}
