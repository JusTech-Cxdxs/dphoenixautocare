/**
 * A second press of "Customer approved by phone or WhatsApp" (a double
 * click, a resend after a slow answer, or the same form open twice): pure,
 * unit-tested. The approval already on record is this colleague's own, the
 * same way (phone or WhatsApp), moments ago, so it is the same approval:
 * the colleague sees the same "approved" result, and nothing is recorded or
 * sent again. Anything else (another colleague, the customer's own answer,
 * an approval from earlier) is still refused with its usual message.
 */

/** How recent the colleague's own approval must be to count as the same press. */
export const SAME_APPROVAL_MS = 5 * 60 * 1000;

export function sameStaffApproval(
  est: { customerApprovedAt: Date | null; customerApprovedVia: string | null; customerApprovedByStaffId: string | null } | null | undefined,
  via: string,
  userId: string,
  now: number = Date.now(),
): boolean {
  if (!est?.customerApprovedAt) return false;
  const age = now - new Date(est.customerApprovedAt).getTime();
  return est.customerApprovedVia === via && est.customerApprovedByStaffId === userId && age >= -60_000 && age <= SAME_APPROVAL_MS;
}
