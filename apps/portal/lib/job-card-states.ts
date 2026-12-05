/**
 * The lists behind the workshop figures on the dashboard: each figure counts
 * the Job Cards in these statuses, and its box opens /workshop/job-cards?state=…
 * listing exactly those (lib/actions/leadership.ts counts with the same sets).
 */
export const JOB_STATES = {
  // lib/custody.ts jobCardActive(): every status but checked out and cancelled.
  active: { label: 'Active Job Cards', statuses: ['CHECKED_IN', 'IN_PROGRESS', 'AWAITING_PARTS', 'QUALITY_CHECK', 'AWAITING_CUSTOMER_APPROVAL', 'COMPLETED', 'READY_FOR_COLLECTION', 'CLOSED'] },
  in: { label: 'In the workshop', statuses: ['CHECKED_IN', 'IN_PROGRESS', 'AWAITING_PARTS', 'QUALITY_CHECK', 'AWAITING_CUSTOMER_APPROVAL', 'COMPLETED', 'READY_FOR_COLLECTION'] },
  ready: { label: 'Ready to collect', statuses: ['READY_FOR_COLLECTION'] },
  parts: { label: 'Waiting for parts', statuses: ['AWAITING_PARTS'] },
  customer: { label: 'Waiting for the customer', statuses: ['AWAITING_CUSTOMER_APPROVAL'] },
} as const;
export type JobState = keyof typeof JOB_STATES;
export const isJobState = (v: unknown): v is JobState => typeof v === 'string' && v in JOB_STATES;
