import { goAheadHow } from '@ejo/utils/go-ahead';

/**
 * Stage 5: a vehicle the customer pays for never leaves without its invoice (money and the records would be wrong).
 *
 * The invoice is issued by itself (at completion, the rework decision, the release, the close or check-out) only
 * where the price is settled: the customer approved the estimate, or a free rework (nothing is charged). A job the
 * work went ahead on without the customer's approval (the MD's instruction, or an old skipped step) is invoiced
 * by a person, from "Prepare the invoice", so the invoice can follow the work actually done.
 */
export type GateJob = {
  status: string;
  reworkOfId: string | null;
  reworkCharge: string | null;
  invoiced: boolean;
  estimate: { customerApprovedAt: Date | null; customerApprovedVia: string | null } | null;
};

/** The work went ahead on a price the customer was given (their approval, or their payment against the estimate they
 * were sent), as opposed to a free rework's "not needed" or no go-ahead at all (@ejo/utils/go-ahead). */
export function agreedPrice(e: GateJob['estimate']): boolean {
  const how = goAheadHow(e);
  return how !== 'none' && how !== 'free';
}

export function isFreeRework(j: Pick<GateJob, 'reworkOfId' | 'reworkCharge'>): boolean {
  return Boolean(j.reworkOfId) && j.reworkCharge === 'FREE';
}

/** May the app issue this job's invoice without a person preparing it? */
export function invoiceIssuesItself(j: GateJob): boolean {
  if (j.reworkOfId) return j.reworkCharge === 'FREE' || (j.reworkCharge === 'CHARGED' && agreedPrice(j.estimate));
  return agreedPrice(j.estimate);
}

export const INVOICE_FIRST = 'Issue the invoice first: the vehicle cannot leave before its invoice is issued. Open “Prepare the invoice” on this job.';
/** Stage 5: the invoice would be issued now, by someone whose role the MD has switched off for invoices. */
export const INVOICE_FIRST_SWITCHED_OFF = 'Issue the invoice first: the vehicle cannot leave before its invoice is issued, and preparing and issuing invoices is switched off for your role. Ask the MD, or someone who issues invoices, to issue it.';
/**
 * Stage 5 (tester round 5, N3): the invoice a step issues by itself (completing the work on an agreed price, the MD's
 * rework decision on finished work). Who issues it follows the MD's invoice switch:
 *  - person:    the person's role issues invoices (the MD always): issued in their name, as before;
 *  - automatic: the switch is not for the person's role (it does not handle the job's money, e.g. a supervisor): the
 *               step issues it and every copy says so, never as that person's act;
 *  - wait:      the person's role handles the money and the MD switched invoices off for it: the step is saved, the
 *               invoice waits ("Invoice waiting") for the MD or someone switched on, and nothing is emailed.
 */
export type SelfIssuer = 'person' | 'automatic' | 'wait';
export function selfIssuer(o: { issuesInvoices: boolean; handlesMoney: boolean }): SelfIssuer {
  if (o.issuesInvoices) return 'person';
  return o.handlesMoney ? 'wait' : 'automatic';
}
export const AUTO_ISSUE_WORDS = {
  JOB_COMPLETED: 'Issued automatically when the job was completed',
  REWORK_DECIDED: 'Issued automatically when the rework was decided',
} as const;
export type AutoIssue = keyof typeof AUTO_ISSUE_WORDS;
/** The words for an invoice's issuer on every copy: the person, or the step that issued it. */
/** `issuedAutomatically` is required: a copy that forgot to read it named a person (tester round 6). */
export function issuedByWords(inv: { issuedAutomatically: string | null; issuedBy?: { fullName: string } | null }): string {
  const auto = inv.issuedAutomatically ? AUTO_ISSUE_WORDS[inv.issuedAutomatically as AutoIssue] ?? 'Issued automatically' : null;
  return auto ?? `Issued by ${inv.issuedBy?.fullName ?? 'a former colleague'}`;
}
/** The job and the to-do list of those who issue invoices (and the MD) while it waits. */
export const INVOICE_WAITING = 'Invoice waiting';
export const INVOICE_WAITING_NOTE = 'The work is finished and its invoice is waiting: preparing and issuing invoices is switched off for your role. The MD, or someone who issues invoices, issues it.';

export const REWORK_UNDECIDED_FIRST = 'The MD decides whether this rework is free or charged before the vehicle leaves (Rework, on this job).';

/** What stops the vehicle leaving for want of an invoice (null: nothing). Cancelled jobs and free reworks are never held. */
export function invoiceMissing(j: GateJob): string | null {
  if (j.invoiced || j.status === 'CANCELLED') return null;
  if (isFreeRework(j)) return null;
  if (j.reworkOfId && !j.reworkCharge) return REWORK_UNDECIDED_FIRST;
  return INVOICE_FIRST;
}
