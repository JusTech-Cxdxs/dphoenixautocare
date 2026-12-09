/**
 * Which message (email and WhatsApp) a customer gets when their Job Card
 * changes status (Stage 4). Pure, so the action and the tests use one rule.
 *
 * In this edition the customer hears only about the steps that matter to
 * them: work started (the first time only) and ready for collection. The
 * invoice email tells them the work is complete. The internal steps (the
 * quality check and road test, passing it, rework after a check, parts
 * arriving) are never sent, unless the organisation switches on
 * Organisation.customerHearsInternalSteps (off by default): then the
 * EJO 100 messages for those steps go as before.
 */

export type CustomerStatusMessage = 'work_started' | 'work_resumed' | 'rework' | 'quality_check' | 'work_completed' | 'ready_for_collection';

/** The messages that tell the customer about an internal step: never sent while the setting is off. */
export const INTERNAL_STEP_MESSAGES: readonly CustomerStatusMessage[] = ['work_resumed', 'rework', 'quality_check', 'work_completed'];

/** The moves where the setting can change what the customer is told (so it is read only then). */
export const INTERNAL_STEP_STATUSES: readonly string[] = ['IN_PROGRESS', 'QUALITY_CHECK', 'COMPLETED', 'READY_FOR_COLLECTION'];

export function customerStatusMessage(o: {
  status: string;
  priorStatus: string;
  /** Moving back to In progress after a failed quality check. */
  rework: boolean;
  /** The work starts for the first time on this Job Card. */
  firstStart: boolean;
  /** The Job Card was sent back for rework before (the quality-check message then goes once only). */
  reworkedBefore: boolean;
  /** Organisation.customerHearsInternalSteps. */
  internalSteps: boolean;
}): CustomerStatusMessage | null {
  if (o.status === o.priorStatus) return null;
  switch (o.status) {
    case 'IN_PROGRESS':
      if (o.rework) return o.internalSteps ? 'rework' : null;
      if (o.priorStatus === 'AWAITING_PARTS') return o.internalSteps ? 'work_resumed' : null;
      return o.firstStart ? 'work_started' : null;
    case 'QUALITY_CHECK':
      return o.internalSteps && !o.reworkedBefore ? 'quality_check' : null;
    case 'COMPLETED':
      return o.internalSteps ? 'work_completed' : null;
    case 'READY_FOR_COLLECTION':
      return 'ready_for_collection';
    default:
      return null;
  }
}
