/**
 * Stage 5: the one answer to "did the customer approve this estimate, and if not, how did the work go ahead?".
 * Every reader of customerApprovedAt that says anything (to the customer or to staff) asks here, so a job a payment
 * started is never called "approved", and neither is a free rework. A test (tests/go-ahead-readers) fails when a new
 * reader of customerApprovedAt does not.
 *
 *   own       the customer answered themselves (the link, the Client Portal)
 *   recorded  the workshop recorded that the customer agreed (phone, WhatsApp, in person)
 *   imported  approved before EJO, brought in with the records
 *   payment   a payment that covered the deposit started the work (never the customer's approval)
 *   free      a free rework the MD decided (no customer approval needed)
 *   none      no go-ahead yet
 */
export type GoAheadHow = 'own' | 'recorded' | 'imported' | 'payment' | 'free' | 'none';
/** Both fields are required, so a reader that did not select the way it went ahead does not compile. */
export type GoAheadFields = { customerApprovedAt: Date | string | null; customerApprovedVia: string | null } | null | undefined;

export function goAheadHow(e: GoAheadFields): GoAheadHow {
  if (!e?.customerApprovedAt) return 'none';
  switch (e.customerApprovedVia) {
    case 'DEPOSIT': return 'payment';
    case 'FREE_REWORK': return 'free';
    case 'IMPORT': return 'imported';
    case 'PHONE': case 'WHATSAPP': case 'IN_PERSON': return 'recorded';
    default: return 'own';
  }
}

/** The work may go ahead on this estimate (by any of the ways above): the gates use this, never the wording. */
export function wentAhead(e: GoAheadFields): boolean {
  return goAheadHow(e) !== 'none';
}

/** The customer approved it (themselves, recorded by the workshop, or before EJO): the only time anything says "approved". */
export function customerApproved(e: GoAheadFields): boolean {
  const h = goAheadHow(e);
  return h === 'own' || h === 'recorded' || h === 'imported';
}
