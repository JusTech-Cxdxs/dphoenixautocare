import { FREE_REWORK_VIA } from './money-rules';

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

/** The customer approved the estimate (any route), as opposed to a free rework's "not needed" or no approval at all. */
export function customerApproved(e: GateJob['estimate']): boolean {
  return Boolean(e?.customerApprovedAt) && e?.customerApprovedVia !== FREE_REWORK_VIA;
}

export function isFreeRework(j: Pick<GateJob, 'reworkOfId' | 'reworkCharge'>): boolean {
  return Boolean(j.reworkOfId) && j.reworkCharge === 'FREE';
}

/** May the app issue this job's invoice without a person preparing it? */
export function invoiceIssuesItself(j: GateJob): boolean {
  if (j.reworkOfId) return j.reworkCharge === 'FREE' || (j.reworkCharge === 'CHARGED' && customerApproved(j.estimate));
  return customerApproved(j.estimate);
}

export const INVOICE_FIRST = 'Issue the invoice first: the vehicle cannot leave before its invoice is issued. Open “Prepare the invoice” on this job.';
/** Stage 5: the invoice would be issued now, by someone whose role the MD has switched off for invoices. */
export const INVOICE_FIRST_SWITCHED_OFF = 'Issue the invoice first: the vehicle cannot leave before its invoice is issued, and preparing and issuing invoices is switched off for your role. Ask the MD, or someone who issues invoices, to issue it.';
export const REWORK_UNDECIDED_FIRST = 'The MD decides whether this rework is free or charged before the vehicle leaves (Rework, on this job).';

/** What stops the vehicle leaving for want of an invoice (null: nothing). Cancelled jobs and free reworks are never held. */
export function invoiceMissing(j: GateJob): string | null {
  if (j.invoiced || j.status === 'CANCELLED') return null;
  if (isFreeRework(j)) return null;
  if (j.reworkOfId && !j.reworkCharge) return REWORK_UNDECIDED_FIRST;
  return INVOICE_FIRST;
}
