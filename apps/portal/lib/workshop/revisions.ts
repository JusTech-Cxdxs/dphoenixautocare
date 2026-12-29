/**
 * Estimate revisions (Stage 4), the pure rules: when extra work found may
 * be added to an approved estimate, what each revision status reads as, and
 * what a revision changes the total by. The staff screens, the actions and
 * the tests use these; the customer's answer itself is applied by
 * answerEstimateRevision (@ejo/database), shared with the customer website.
 */

/** An approved line a revision asks to remove (the revision's `removals` JSON). */
export type RevisionRemoval = { id: string; description: string; amount: number; reason: string };

/** The removals a revision holds, read defensively (the same reading as @ejo/database's revisionRemovals, kept here so this file stays pure). */
export function revisionRemovals(raw: unknown): RevisionRemoval[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object' && typeof (r as { id?: unknown }).id === 'string')
    .map((r) => ({ id: String(r.id), description: String(r.description ?? ''), amount: Number(r.amount ?? 0) || 0, reason: String(r.reason ?? '') }));
}

export type RevisionStatus = 'DRAFT' | 'SUBMITTED' | 'MD_APPROVED' | 'APPROVED' | 'DECLINED' | 'WITHDRAWN';
/** Statuses a revision is still being worked on or waiting in: only one per estimate at a time. */
export const OPEN_REVISION_STATUSES: readonly RevisionStatus[] = ['DRAFT', 'SUBMITTED', 'MD_APPROVED'];
export const isOpenRevision = (status: string) => (OPEN_REVISION_STATUSES as readonly string[]).includes(status);

/**
 * Stage 5: while a revision is open, who pays for a line cannot change (on any line, kept or being taken off): the
 * figures the customer is shown are worked out from them. Why, and how to change it anyway.
 */
export const revisionFreezesWhoPays = (n: number) =>
  `${revisionName(n)} is open on this job, so who pays for a line cannot change until the customer answers it or it is withdrawn: the customer is shown figures from these lines. To change it now, withdraw the revision (Estimate versions, then Withdraw).`;

/** Staff words for each status. */
export const REVISION_STATUS_LABEL: Record<RevisionStatus, string> = {
  DRAFT: 'Being written',
  SUBMITTED: 'Waiting for the MD',
  MD_APPROVED: 'Waiting for the customer',
  APPROVED: 'Approved by the customer',
  DECLINED: 'Declined by the customer',
  WITHDRAWN: 'Withdrawn',
};
export const revisionStatusLabel = (s: string) => REVISION_STATUS_LABEL[s as RevisionStatus] ?? s;

/** Job Card statuses after which the work is complete: no more revisions. */
const WORK_DONE = new Set(['QUALITY_CHECK', 'COMPLETED', 'READY_FOR_COLLECTION', 'CLOSED', 'CHECKED_OUT', 'CANCELLED']);

/**
 * May extra work be added now? Only once the customer has approved the
 * estimate, before the work is complete and before the invoice. Null = yes;
 * otherwise the reason, in plain words.
 */
export function revisionRefusal(o: {
  estimateStatus: string | null | undefined;
  /** The work went ahead on the estimate (@ejo/utils/go-ahead wentAhead): the customer's approval or a payment. */
  customerApproved: boolean;
  jobStatus: string;
  invoiced: boolean;
  openRevision: boolean;
}): string | null {
  if (o.estimateStatus !== 'MANAGER_APPROVED' || !o.customerApproved) return 'Extra work is added once the work has gone ahead on the estimate. Until then, change the estimate itself.';
  if (o.invoiced) return 'The invoice has been issued, so the estimate can no longer change.';
  if (WORK_DONE.has(o.jobStatus)) return 'The work is complete, so the estimate can no longer change.';
  if (o.openRevision) return 'A revision is already open on this job. Finish or withdraw it first.';
  return null;
}

/** Work cannot be marked complete while extra work waits for the MD or the customer. */
export function completionBlockedByRevision(statuses: readonly string[]): string | null {
  if (statuses.some((s) => s === 'SUBMITTED' || s === 'MD_APPROVED')) return 'Extra work on this job is still waiting for approval. Get the answer, or withdraw the revision, before marking the work complete.';
  return null;
}

const kobo = (n: unknown) => Math.round(Number(n ?? 0) * 100);

/** What a revision adds, takes off, and the difference, to the kobo (before VAT and discounts). */
export function revisionChange(lines: readonly { amount: unknown }[], removalsRaw: unknown): { added: number; removed: number; net: number; removals: RevisionRemoval[] } {
  const removals = revisionRemovals(removalsRaw);
  const added = lines.reduce((s, l) => s + kobo(l.amount), 0);
  const removed = removals.reduce((s, r) => s + kobo(r.amount), 0);
  return { added: added / 100, removed: removed / 100, net: (added - removed) / 100, removals };
}

/**
 * "Revision 1" for the first extra work, "Revision 2" for the next, on every
 * screen, email and notice. The estimate the customer first approved is the
 * estimate (stored as version 1), so a revision's stored number (2, 3…) reads
 * one less; lines keep the stored number (revisionNumber 1 = the estimate).
 */
export const revisionName = (n: number) => `Revision ${Math.max(1, n - 1)}`;
