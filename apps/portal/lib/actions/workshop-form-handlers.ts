'use server';

import { flashPaymentError } from '@/lib/payment-flash';
import { applyCustomerCredit } from '@/lib/actions/customer-credit';
import { changeVehicleOwner } from '@/lib/actions/vehicle-owner';
import { throwIfRefused } from '@/lib/private-customers';
import { jobsAssignedOnly } from '@/lib/authz/server';
import { friendlyError } from '@/lib/errors';
import { syncJobPartsStatusQuietly } from '@/lib/job-parts-status';
import { NeedsConfirmation, confirmedKinds, draftParam } from '@/lib/skips-core';

/**
 * <form action={...}> wrappers around lib/actions/workshop.ts: FormData in,
 * redirect or revalidatePath out.
 *
 * Create actions redirect back to their list page with `?status=` (success)
 * or `?error=` (failure), which the page renders as a FormFeedbackBanner.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { JobCardStatus } from '@ejo/database';
import {
  createVehicle,
  updateVehicle,
  createJobCard,
  updateJobCardStatus,
  assignTechnician,
  approveJobCard,
  rejectJobCard,
  acceptTechnicianAssignment,
  rejectTechnicianAssignment,
  reassignSupervisor,
  addEstimateLineItem,
  updateEstimateLineItem,
  deleteEstimateLineItem,
  notifySupervisorAboutEstimate,
  notifyTechnicianAboutEstimate,
  submitEstimateForValidation,
  approveEstimate,
  approveEstimateAsManager,
  setEstimateDiscount,
  saveEstimate,
  estimateLineSuggestions,
  approveEstimateAlone,
  closeJobAlone,
  setEstimateLineDiscount,
  returnEstimateForChanges,
  notifyCustomerOfApprovedEstimate,
  recordPayment,
  requestJobCardCancellation,
  approveCancellationRequest,
  declineCancellationRequest,
  requestJobCardClose,
  approveCloseRequest,
  declineCloseRequest,
  sendApprovalReminder,
  runApprovalDeadlineChecks,
  notifyOverdueCancelledVehicle,
  sendReadyForCollectionReminder,
  type EstimateLineItemType,
} from './workshop';
import type { LineSuggestion } from '@/lib/estimate-sections';

function str(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === 'string' ? value.trim() : '';
}

function num(formData: FormData, key: string): number | undefined {
  const raw = str(formData, key);
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export async function createVehicleFormAction(formData: FormData) {
  try {
    const vehicleTypeRaw = str(formData, 'vehicleType');
    await createVehicle({
      customerId: str(formData, 'customerId'),
      make: str(formData, 'make') || undefined,
      model: str(formData, 'model') || undefined,
      vehicleType: vehicleTypeRaw === 'PASSENGER' || vehicleTypeRaw === 'COMMERCIAL' ? vehicleTypeRaw : undefined,
      year: num(formData, 'year'),
      plateNumber: str(formData, 'plateNumber') || undefined,
      chassisNumber: str(formData, 'chassisNumber') || undefined,
      engineNumber: str(formData, 'engineNumber') || undefined,
      engineType: str(formData, 'engineType') || undefined,
      colour: str(formData, 'colour') || undefined,
      mileage: num(formData, 'mileage'),
    });
  } catch (err) {
    const message = friendlyError(err, 'Could not register vehicle.', 'workshop-form-handlers');
    redirect(`/workshop/vehicles?error=${encodeURIComponent(message)}`);
  }
  revalidatePath('/workshop/vehicles');
  redirect('/workshop/vehicles?status=vehicle_created');
}

export async function updateVehicleFormAction(formData: FormData) {
  const id = str(formData, 'id');
  try {
    const vehicleTypeRaw = str(formData, 'vehicleType');
    await updateVehicle({
      id,
      make: str(formData, 'make') || undefined,
      model: str(formData, 'model') || undefined,
      vehicleType: vehicleTypeRaw === 'PASSENGER' || vehicleTypeRaw === 'COMMERCIAL' ? vehicleTypeRaw : undefined,
      year: num(formData, 'year'),
      plateNumber: str(formData, 'plateNumber') || undefined,
      chassisNumber: str(formData, 'chassisNumber') || undefined,
      engineNumber: str(formData, 'engineNumber') || undefined,
      engineType: str(formData, 'engineType') || undefined,
      colour: str(formData, 'colour') || undefined,
      mileage: num(formData, 'mileage'),
      serviceIntervalKm: num(formData, 'serviceIntervalKm'),
      serviceIntervalDays: num(formData, 'serviceIntervalDays'),
    });
  } catch (err) {
    const message = friendlyError(err, 'Could not update this vehicle.', 'workshop-form-handlers');
    redirect(`/workshop/vehicles/${id}/edit?edit=true&error=${encodeURIComponent(message)}`);
  }
  revalidatePath('/workshop/vehicles');
  revalidatePath(`/workshop/vehicles/${id}/edit`);
  redirect(`/workshop/vehicles/${id}/edit?status=vehicle_updated`);
}

export async function createJobCardFormAction(formData: FormData) {
  let jobCardId: string;
  const confirmed = confirmedKinds(formData);
  try {
    const jobCard = await createJobCard({
      customerId: str(formData, 'customerId'),
      vehicleId: str(formData, 'vehicleId'),
      complaints: formData.getAll('complaints').map((v) => String(v)),
      supervisorId: str(formData, 'supervisorId'),
      mileageAtCheckIn: num(formData, 'mileageAtCheckIn'),
      technicianId: str(formData, 'technicianId') || undefined,
      // "What is this visit for?" — a routine service starts the next-service count at checkout.
      isService: str(formData, 'visitType') === 'SERVICE',
      // Stage 5: "This is a rework (comeback) of job card …".
      reworkOfJobNumber: str(formData, 'reworkOfJobNumber') || undefined,
      confirmed,
    });
    jobCardId = jobCard.id;
  } catch (err) {
    if (err instanceof NeedsConfirmation) redirect(`/workshop/job-cards?draft=${draftParam(formData, err.warning, confirmed)}#one-tap`);
    const message = friendlyError(err, 'Could not open Job Card.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards?error=${encodeURIComponent(message)}`);
  }
  revalidatePath('/workshop/job-cards');
  redirect(`/workshop/job-cards/${jobCardId}?status=job_card_created`);
}

export async function updateJobCardStatusFormAction(formData: FormData) {
  const id = str(formData, 'jobCardId');
  try {
    const status = str(formData, 'status') as JobCardStatus;
    await updateJobCardStatus(id, status, str(formData, 'collectedByName'), str(formData, 'reworkReason'), str(formData, 'skipReason'), false, confirmedKinds(formData));
    // Back to In progress while a request on the job is still open: it waits for that part.
    if (status === 'IN_PROGRESS') await syncJobPartsStatusQuietly(id, 'job_card.status.parts_status');
  } catch (err) {
    if (err instanceof NeedsConfirmation) redirect(`/workshop/job-cards/${id}?oneTap=status&draft=${draftParam(formData, err.warning, confirmedKinds(formData))}#one-tap`);
    const message = friendlyError(err, 'Could not update status.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${id}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${id}`);
  revalidatePath('/workshop/job-cards');
  // Redirect to the plain URL to clear ?editStatus=; revalidatePath alone
  // would keep the dropdown in edit mode after a successful save.
  redirect(`/workshop/job-cards/${id}`);
}

export async function approveJobCardFormAction(formData: FormData) {
  const id = str(formData, 'jobCardId');
  try {
    await approveJobCard(id, str(formData, 'notes') || undefined);
  } catch (err) {
    const message = friendlyError(err, 'Could not approve Job Card.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${id}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${id}`);
}

export async function rejectJobCardFormAction(formData: FormData) {
  const id = str(formData, 'jobCardId');
  try {
    await rejectJobCard(id, str(formData, 'reason'), str(formData, 'notes') || undefined);
  } catch (err) {
    const message = friendlyError(err, 'Could not reject Job Card.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${id}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${id}`);
}

export async function acceptTechnicianAssignmentFormAction(formData: FormData) {
  const id = str(formData, 'jobCardId');
  try {
    await acceptTechnicianAssignment(id);
  } catch (err) {
    const message = friendlyError(err, 'Could not accept the assignment.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${id}?error=${encodeURIComponent(message)}#technician`);
  }
  revalidatePath(`/workshop/job-cards/${id}`);
  redirect(`/workshop/job-cards/${id}?status=technician-accepted#technician`);
}

export async function rejectTechnicianAssignmentFormAction(formData: FormData) {
  const id = str(formData, 'jobCardId');
  try {
    await rejectTechnicianAssignment(id, str(formData, 'reason'));
  } catch (err) {
    const message = friendlyError(err, 'Could not decline the assignment.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${id}?error=${encodeURIComponent(message)}#technician`);
  }
  revalidatePath(`/workshop/job-cards/${id}`);
  // A technician sees only the jobs assigned to them: once declined, the job leaves their list.
  if (await jobsAssignedOnly()) redirect('/workshop/job-cards?status=technician-declined');
  redirect(`/workshop/job-cards/${id}?status=technician-declined#technician`);
}

export async function reassignSupervisorFormAction(formData: FormData) {
  const id = str(formData, 'jobCardId');
  try {
    await reassignSupervisor(id, str(formData, 'supervisorId'));
  } catch (err) {
    const message = friendlyError(err, 'Could not reassign supervisor.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${id}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${id}`);
}

export async function addEstimateLineItemFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    await addEstimateLineItem(jobCardId, {
      type: str(formData, 'type') as EstimateLineItemType,
      description: str(formData, 'description'),
      quantity: num(formData, 'quantity') ?? NaN,
      // No `?? NaN` fallback (unlike quantity): a blank price stays undefined,
      // which is allowed on a draft.
      unitPrice: num(formData, 'unitPrice'),
      partTypeId: str(formData, 'partTypeId') || undefined,
      unitOfMeasure: str(formData, 'unitOfMeasure') || undefined,
    });
  } catch (err) {
    const message = friendlyError(err, 'Could not add estimate line item.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
}

export async function updateEstimateLineItemFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    await updateEstimateLineItem(str(formData, 'lineItemId'), {
      description: str(formData, 'description'),
      quantity: num(formData, 'quantity') ?? NaN,
      unitPrice: num(formData, 'unitPrice'),
      unitOfMeasure: str(formData, 'unitOfMeasure') || undefined,
    });
  } catch (err) {
    const message = friendlyError(err, 'Could not update estimate line item.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  // Redirect to the plain URL to clear ?editLineId=; revalidatePath alone
  // would keep the row in edit mode. redirect() works by throwing internally.
  redirect(`/workshop/job-cards/${jobCardId}`);
}

export async function deleteEstimateLineItemFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    await deleteEstimateLineItem(str(formData, 'lineItemId'));
  } catch (err) {
    const message = friendlyError(err, 'Could not remove estimate line item.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
}

export async function notifySupervisorAboutEstimateFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    await notifySupervisorAboutEstimate(jobCardId, str(formData, 'note') || undefined);
  } catch (err) {
    const message = friendlyError(err, 'Could not notify supervisor.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
}

export async function notifyTechnicianAboutEstimateFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    await notifyTechnicianAboutEstimate(jobCardId, str(formData, 'note') || undefined);
  } catch (err) {
    const message = friendlyError(err, 'Could not notify technician.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
}

export async function submitEstimateForValidationFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    await submitEstimateForValidation(jobCardId);
  } catch (err) {
    const message = friendlyError(err, 'Could not submit estimate.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
}

export async function approveEstimateFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    await approveEstimate(jobCardId);
  } catch (err) {
    const message = friendlyError(err, 'Could not approve estimate.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
}

export async function approveEstimateAsManagerFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    await approveEstimateAsManager(jobCardId, formData.get('approveDiscount') === 'on');
  } catch (err) {
    const message = friendlyError(err, 'Could not approve estimate as manager.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
}

export async function returnEstimateForChangesFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    await returnEstimateForChanges(jobCardId, str(formData, 'reason'));
  } catch (err) {
    const message = friendlyError(err, 'Could not send the estimate back.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  redirect(`/workshop/job-cards/${jobCardId}?status=estimate_returned`);
}

export async function notifyCustomerOfApprovedEstimateFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    throwIfRefused(await notifyCustomerOfApprovedEstimate(jobCardId));
  } catch (err) {
    const message = friendlyError(err, 'Could not send the estimate.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
}

/** What the "Send estimate" step shows next: the email's outcome and the WhatsApp message to send. */
export type SendEstimateState = { ok: true; at: number; emailed: boolean; whatsAppUrl: string | null } | { ok: false; message: string } | null;

/**
 * "Send estimate": one step. The estimate is emailed with its PDF attached,
 * and the answer carries the WhatsApp message (the same approval link) for
 * the colleague to send from their own phone (components/SendEstimatePanel).
 */
export async function sendEstimateAction(_prev: SendEstimateState, formData: FormData): Promise<SendEstimateState> {
  const jobCardId = str(formData, 'jobCardId');
  try {
    const sent = throwIfRefused(await notifyCustomerOfApprovedEstimate(jobCardId));
    revalidatePath(`/workshop/job-cards/${jobCardId}`);
    return { ok: true, at: Date.now(), emailed: sent.emailed, whatsAppUrl: sent.whatsAppUrl };
  } catch (err) {
    return { ok: false, message: friendlyError(err, 'Could not send the estimate.', 'workshop-form-handlers') };
  }
}

export async function recordPaymentFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  let refused: string | null = null;
  let stillWaiting = false;
  try {
    const r = await recordPayment(
      jobCardId,
      num(formData, 'amount') ?? NaN,
      str(formData, 'method') === 'CASH' ? 'CASH' : 'BANK_TRANSFER',
      str(formData, 'notes') || undefined,
      str(formData, 'idempotencyKey') || undefined,
      // Stage 5: the estimate total the page showed (checked only when this payment is the customer's go-ahead).
      str(formData, 'shownTotalKobo') || undefined,
      confirmedKinds(formData),
    );
    if (!r.ok) refused = r.message;
    else stillWaiting = r.stillWaiting;
  } catch (err) {
    // Row 18: more than the balance: the one-line warning with the exact extra, and one "Continue" (the same fields).
    if (err instanceof NeedsConfirmation) redirect(`/workshop/job-cards/${encodeURIComponent(jobCardId)}?oneTap=payment&draft=${draftParam(formData, err.warning, confirmedKinds(formData))}#one-tap`);
    refused = friendlyError(err, 'Could not record payment.', 'workshop-form-handlers');
  }
  if (refused) {
    await flashPaymentError(jobCardId, refused);
    redirect(`/workshop/job-cards/${encodeURIComponent(jobCardId)}?paymentError=1#payment-error`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  // Stage 5: recorded, and the job still waits for the customer: the page says so (and offers the one tap to those who may).
  if (stillWaiting) redirect(`/workshop/job-cards/${encodeURIComponent(jobCardId)}?status=payment_still_waiting#payment-still-waiting`);
}

export async function assignTechnicianFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  // "No technician" is a real choice when changing (the job has nobody for now).
  const technicianId = str(formData, 'technicianId');
  try {
    await assignTechnician(jobCardId, technicianId);
  } catch (err) {
    const message = friendlyError(err, 'Could not assign the technician.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}#technician`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  revalidatePath('/workshop/job-cards');
  redirect(`/workshop/job-cards/${jobCardId}?status=technician-saved#technician`);
}

export async function requestJobCardCancellationFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    await requestJobCardCancellation(jobCardId, str(formData, 'reason'));
  } catch (err) {
    const message = friendlyError(err, 'Could not request cancellation.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  revalidatePath('/workshop/custody');
}

export async function approveCancellationRequestFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    await approveCancellationRequest(str(formData, 'requestId'), str(formData, 'decisionNotes') || undefined);
  } catch (err) {
    const message = friendlyError(err, 'Could not approve cancellation.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  revalidatePath('/workshop/custody');
}

export async function declineCancellationRequestFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    await declineCancellationRequest(str(formData, 'requestId'), str(formData, 'decisionNotes') || undefined);
  } catch (err) {
    const message = friendlyError(err, 'Could not decline cancellation.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  revalidatePath('/workshop/custody');
}

export async function requestJobCardCloseFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    await requestJobCardClose(jobCardId);
  } catch (err) {
    const message = friendlyError(err, 'Could not request close.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  revalidatePath('/workshop/custody');
}

export async function approveCloseRequestFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    await approveCloseRequest(str(formData, 'requestId'), str(formData, 'decisionNotes') || undefined, formData.get('overCreditLimit') === 'on');
  } catch (err) {
    const message = friendlyError(err, 'Could not approve close.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  revalidatePath('/workshop/custody');
}

export async function declineCloseRequestFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    await declineCloseRequest(str(formData, 'requestId'), str(formData, 'decisionNotes') || undefined);
  } catch (err) {
    const message = friendlyError(err, 'Could not decline close.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  revalidatePath('/workshop/custody');
}

export async function sendApprovalReminderFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    throwIfRefused(await sendApprovalReminder(jobCardId));
  } catch (err) {
    const message = friendlyError(err, 'Could not send reminder.', 'workshop-form-handlers');
    redirect(`/workshop/custody?error=${encodeURIComponent(message)}`);
  }
  revalidatePath('/workshop/custody');
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
}

export async function runApprovalDeadlineChecksFormAction() {
  let remindersSent = 0;
  let overdueCount = 0;
  try {
    const result = await runApprovalDeadlineChecks();
    remindersSent = result.remindersSent;
    overdueCount = result.overdueCount;
  } catch (err) {
    const message = friendlyError(err, 'Could not run deadline checks.', 'workshop-form-handlers');
    redirect(`/workshop/custody?error=${encodeURIComponent(message)}`);
  }
  revalidatePath('/workshop/custody');
  redirect(`/workshop/custody?status=deadline_checks_run&reminders=${remindersSent}&overdue=${overdueCount}`);
}

export async function notifyOverdueCancelledVehicleFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    throwIfRefused(await notifyOverdueCancelledVehicle(jobCardId, str(formData, 'notes') || undefined));
  } catch (err) {
    const message = friendlyError(err, 'Could not send collection notice.', 'workshop-form-handlers');
    redirect(`/workshop/custody?error=${encodeURIComponent(message)}`);
  }
  revalidatePath('/workshop/custody');
}

export async function sendReadyForCollectionReminderFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    throwIfRefused(await sendReadyForCollectionReminder(jobCardId));
  } catch (err) {
    const message = friendlyError(err, 'Could not send reminder.', 'workshop-form-handlers');
    redirect(`/workshop/custody?error=${encodeURIComponent(message)}`);
  }
  revalidatePath('/workshop/custody');
}

export async function setEstimateDiscountFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    await setEstimateDiscount(jobCardId, num(formData, 'discountAmount') ?? 0, str(formData, 'discountReason'));
  } catch (err) {
    const message = friendlyError(err, 'Could not save the discount.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  redirect(`/workshop/job-cards/${jobCardId}?status=discount-saved`);
}

/**
 * The estimate entry screen's Save: the whole estimate in one call. Answers
 * with the outcome instead of redirecting, so the screen keeps what was
 * typed when something is refused and says why in plain words.
 */
export async function saveEstimateAction(jobCardId: string, entry: unknown): Promise<{ ok: true; lines: number; total: number; ids: string[] } | { ok: false; error: string }> {
  try {
    const saved = await saveEstimate(String(jobCardId), entry);
    revalidatePath(`/workshop/job-cards/${jobCardId}`);
    return { ok: true, ...saved };
  } catch (err) {
    return { ok: false, error: friendlyError(err, 'Could not save the estimate.', 'workshop-form-handlers') };
  }
}

/**
 * The estimate screen's description suggestions (lines written before at this
 * organisation's workshops), loaded once when the screen opens. Suggestions
 * only: when they cannot be loaded the screen works without them.
 */
export async function estimateLineSuggestionsAction(jobCardId: string): Promise<LineSuggestion[]> {
  try {
    return await estimateLineSuggestions(String(jobCardId));
  } catch {
    return [];
  }
}

/** The one-person workshop: approve the estimate in one step (or send it to the MD, when the setting asks). */
export async function approveEstimateAloneFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  // "Approve and send to the customer": the two steps in one tap (Phase 4). The send is the same one as the
  // Send estimate button (its own checks, exactly once); a send that fails leaves the estimate approved.
  const andSend = str(formData, 'andSend') === '1';
  let waiting = false;
  try {
    waiting = (await approveEstimateAlone(jobCardId)).waitingForMd;
  } catch (err) {
    const message = friendlyError(err, 'Could not approve the estimate.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  if (waiting || !andSend) redirect(`/workshop/job-cards/${jobCardId}?status=${waiting ? 'estimate-with-md' : 'estimate-approved-alone'}`);
  let sentStatus = 'estimate-approved-sent';
  try {
    const sent = throwIfRefused(await notifyCustomerOfApprovedEstimate(jobCardId));
    if (!sent.emailed) sentStatus = 'estimate-approved-sent-not-emailed';
  } catch (err) {
    const message = `The estimate is approved, but it could not be sent: ${friendlyError(err, 'Could not send the estimate.', 'workshop-form-handlers')}`;
    redirect(`/workshop/job-cards/${jobCardId}?status=estimate-approved-alone&error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  redirect(`/workshop/job-cards/${jobCardId}?status=${sentStatus}`);
}

/** The one-person workshop: close a finished job in one step. */
export async function closeJobAloneFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    await closeJobAlone(jobCardId, formData.get('overCreditLimit') === 'on');
  } catch (err) {
    const message = friendlyError(err, 'Could not close the Job Card.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  revalidatePath('/workshop/job-cards');
  redirect(`/workshop/job-cards/${jobCardId}?status=closed`);
}

export async function setEstimateLineDiscountFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  try {
    await setEstimateLineDiscount(str(formData, 'lineItemId'), num(formData, 'discountAmount') ?? 0, str(formData, 'discountReason'));
  } catch (err) {
    const message = friendlyError(err, 'Could not save the line discount.', 'workshop-form-handlers');
    redirect(`/workshop/job-cards/${jobCardId}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
  redirect(`/workshop/job-cards/${jobCardId}?status=discount-saved`);
}

/** Row 18: use the customer's credit from another of their jobs on this one (one tap). */
export async function applyCustomerCreditFormAction(formData: FormData) {
  const jobCardId = str(formData, 'jobCardId');
  let refused: string | null = null;
  try {
    const r = await applyCustomerCredit(jobCardId, str(formData, 'fromJobCardId'));
    if (!r.ok) refused = r.message;
  } catch (err) {
    refused = friendlyError(err, 'Could not use the customer’s credit.', 'workshop-form-handlers');
  }
  if (refused) {
    await flashPaymentError(jobCardId, refused);
    redirect(`/workshop/job-cards/${encodeURIComponent(jobCardId)}?paymentError=1#payment-error`);
  }
  revalidatePath(`/workshop/job-cards/${jobCardId}`);
}

/** Extra A: "New owner" for a sold car (the old owner's jobs and money stay theirs). */
export async function changeVehicleOwnerFormAction(formData: FormData) {
  const id = str(formData, 'vehicleId');
  let message: string | null = null;
  let openJob: string | null = null;
  try {
    const r = await changeVehicleOwner(id, str(formData, 'newCustomerId'), str(formData, 'note') || undefined);
    if (!r.ok) message = r.message;
    else openJob = r.openJobNumber;
  } catch (err) {
    message = friendlyError(err, 'Could not change the owner.', 'workshop-form-handlers');
  }
  if (message) redirect(`/workshop/vehicles/${encodeURIComponent(id)}/edit?error=${encodeURIComponent(message)}`);
  revalidatePath(`/workshop/vehicles/${id}/edit`);
  redirect(`/workshop/vehicles/${encodeURIComponent(id)}/edit?status=${openJob ? 'owner_changed_open' : 'owner_changed'}`);
}
