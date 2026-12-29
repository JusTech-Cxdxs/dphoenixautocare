'use server';

import { ownCustomerDecides } from '@/lib/private-mask';
import { wentAhead } from '@ejo/utils/go-ahead';
import { organisationOfBranchId } from '@/lib/branch-org';
import { withCompanyCreditLock, withJobCreditLock } from '@/lib/credit-lock';
import { vehicleWithPlate, customerIdsByPhone, vehicleIdsByPlate } from '@/lib/match-keys-server';
import { perRequest } from '@/lib/request-memo';
import { looksLikePhone, plateKey } from '@ejo/utils/match-keys';
import { addressee } from '@/lib/addressee';
import { customerName, typedText, visibleText } from '@ejo/utils/customer-name';
import { customerNameForStaffText } from '@ejo/utils/customer-name';
import type { CustomerNameFields } from '@ejo/utils/customer-name';
import { completionBlockedByRevision } from '@/lib/workshop/revisions';
import { NO_CUSTOMER_EMAIL } from '@/lib/customer-email';
import { cleanColour, colourSuggestions } from '@/lib/vehicle-colours';
import { parseSourceFilter, sourceWhere, type SOURCE_PARAMS } from '@/lib/source-filter';
import { importIdsFor } from '@/lib/source-filter-server';
import { highestSequence } from '@/lib/recycle-bin/numbers';
import { portalBaseUrl, websiteBaseUrl } from '@/lib/portal-url';
import { logFailure } from '@/lib/log';
import { emailColleaguesLater } from '@/lib/workflow-notify';

import { historyWithoutMoney, withoutContact, withoutEstimatePrices } from '@/lib/authz/redact';
import { allows, authorize, authorizeOnJobCard, getPrincipal, authorizeOnService, canSeeRecord, inMyOrganisation, jobReach, mayOpenJobCard, onMyJobsOnly, myOrganisationId, orgWhere, reachWhere, refuse, seeJobCard, seeVehicle, seePart, NOT_AVAILABLE, refuseDuringAssist } from '@/lib/authz/server';
import { CONTINUE_WITHOUT_APPROVAL, INVOICE_ISSUE, givesFinalEstimateWord } from '@/lib/authz/catalogue';
import { ASK_FOR_CONTINUE, USE_CONTINUE_CONTROL, skipsTheCustomersAnswer } from '@/lib/continue-without-approval-core';
import { registerCustomerCore, registerVehicleCore, checkVehicleFields, normalizePlate } from '@/lib/register-customer';
import { canFindPrivate, canRevealPrivate, isContactRefused, nextWorkshopNumber, presentPrivate, withoutPrivateCustomers, privateContactRefusal, privateContactRefusalJobCard, privateNumberMatch, privateSearchFence, type ContactRefused, type PrivateSearchFence } from '@/lib/private-customers';
import { NeedsConfirmation, type SkipKind } from '@/lib/skips-core';
import { continuedBefore, recordSkip } from '@/lib/skips';
import { inTheRelease, releaseInProgress } from '@/lib/release-context';
import { sendCustomerAccessEmail } from '@/lib/customer-access';
import { withdrawOpenSourcing } from '@/lib/sourcing-lifecycle';
import { ESCALATION_CLAIM_MS } from '@/lib/vehicle-service-cycle';
import { jobCardActive, jobCardInside, serviceInside } from '@/lib/custody';


import { bankDetailsFor } from '@/lib/workshop-core';
import { writeAuditLog, getWorkshopOrgContext, getWorkshopDepartmentForVehicleType, isEligibleSupervisor, mdSupervisorWhere, getWorkshopBranchId, branchInMyOrganisationOrSystem } from '@/lib/workshop-core';

import { cache } from 'react';
import { unstable_cache } from 'next/cache';

/**
 * Workshop server actions: customers, vehicles, Job Cards, estimates,
 * payments, cancellation/close requests and custody.
 *
 * These run as Next.js server actions against @ejo/database rather than
 * calling apps/api: the portal and the API are on different origins, so the
 * portal's httpOnly session cookie cannot be forwarded to it.
 */

import { notifyGateOfRelease } from '@/lib/security-notify';
import { qcFact, qcStanding, qcWarning, readQcAnswers } from '@/lib/workshop/qc-checklist';
import { isCustomerLine, coveredLabel, vatSettingFor, BILLING_SETTINGS_SELECT, jobCardTotals, billingOf, paidInFull, balanceDue, depositDueOn, depositFractionFor, discountNeedsManager, discountPercent, ESTIMATE_TOTALS_SELECT, JOB_CARD_BILLING_SELECT, type BillingTotals } from '@/lib/estimate-billing';
import { creditedOnJobCard, ensureInvoice, gateJobOf, invoiceBeforeLeaving, issueAfterStep, sendInvoiceEmail, setInvoiceDueDate, setInvoiceDueNow } from '@/lib/invoices';
import { INVOICE_FIRST_SWITCHED_OFF, invoiceIssuesItself } from '@/lib/invoice-gate-core';
import { STARTED_ON_PAYMENT_ACTION, STARTED_ON_PAYMENT_VIA, paymentGoesAhead, sentFigures } from '@/lib/started-on-payment-core';
import { ESTIMATE_RECEIPT_SELECT, INVOICE_RECEIPT_SELECT, receiptMoney } from '@/lib/receipt-money';
import { findReworkOriginal, mdPeopleOf, type ReworkOriginal } from '@/lib/workshop/rework';
import { creditStanding } from '@/lib/credit';
import { syncJobPartsStatusQuietly } from '@/lib/job-parts-status';
import { CLEARED_CUSTOMER_ANSWER, issueApprovalLink, revokeApprovalLinks, startWorkIfReady } from '@/lib/customer-approval';
import { approvalLinkUrl } from '@ejo/utils/approval-link';
import { estimatePrice, lineQuantity, paidNet, shownMatches, toKobo, wholeQuantity } from '@ejo/utils/billing';
import { ESTIMATE_CHANGED_STAFF } from '@/lib/approved-price-core';
import { moduleIsOn } from '@/lib/modules';
import { cleanEntry, diffLines, entryTotals, lineTotal, placementChanges, EstimateEntryError, ENTRY_TYPE_LABEL, type EntryType, type SavedLine } from '@/lib/estimate-entry';
import { estimateLineOrder, pastLineSuggestions, MAX_SUGGESTIONS, type LineSuggestion } from '@/lib/estimate-sections';
import { prisma, JobCardStatus, keepApprovedPrice, setAuditActor, setAuditActorResolver, type Prisma, vehicleAsKnownBy } from '@ejo/database';
import { clampPaging, type Paging } from '@/lib/list-paging';
import { claimed, lockExisting } from '@/lib/integrity';
import { exceedsBalance, NUMBER_CLASH_TRIES, numberClashPause, retryOnNumberClash } from '@/lib/integrity-core';
import { APPROVAL_DEADLINE_WORKING_DAYS, APPROVAL_REMINDER_WORKING_DAYS, CANCELLED_COLLECTION_GRACE_WORKING_DAYS, READY_FOR_COLLECTION_GRACE_WORKING_DAYS } from '@/lib/workshop-constants';
import { workingDaysBetween, addWorkingDays } from '@/lib/utils/working-days';
import { pluralize } from '@/lib/utils/pluralize';
import { getSelectableJobCardStatuses, isReworkTransition as isReworkMove, skipReasonProblem, skipsAStep } from '@/lib/job-card-status-rules';
import { anchorEscalatedServiceFromJobCard, serviceJobCardCycle } from '@/lib/vehicle-service-cycle';
import { custodyReminderState, notDueYetMessage, type CustodyReminderKind } from '@/lib/custody-reminders';
import { estimatePdfFor } from '@/lib/document-pdfs';
import { estimateShareUrl } from '@/lib/whatsapp/estimate-share';
import { jobEstimateTotals, nairaForPdf, vatLabel } from '@/lib/pdf/document-props';
import { activeAssistFor, signedInSession, type ActiveAssist } from '@/lib/assist/server';
import { sendEmail } from '@/lib/email';
import { whatsAppToCustomer, whatsAppToStaff } from '@/lib/whatsapp/send';
import { whatsAppPaymentReceipt } from '@/lib/whatsapp/documents';
import { depositSentence, detailsLine, jobRecord, vehicleText, waLongDate } from '@/lib/whatsapp/words';
import { renderSupervisorJobCardAssignedEmail } from '@/lib/email-templates/supervisor-job-card-assigned';
import { renderCustomerJobCardAcknowledgmentEmail } from '@/lib/email-templates/customer-job-card-acknowledgment';
import { renderJobCardDecisionEmail } from '@/lib/email-templates/job-card-decision';
import { renderTechnicianJobCardAssignedEmail } from '@/lib/email-templates/technician-job-card-assigned';
import { renderTechnicianResponseEmail } from '@/lib/email-templates/technician-response-notification';
import { renderEstimateSubmittedEmail } from '@/lib/email-templates/estimate-submitted-for-validation';
import { renderEstimateReadyForManagerEmail } from '@/lib/email-templates/estimate-ready-for-manager';
import { renderCustomerEstimateApprovedEmail } from '@/lib/email-templates/customer-estimate-approved';
import { currentTermsVersion, organisationOfJobCard, termsForVersion, termsOfPayment } from '@/lib/document-terms';
import { renderEstimateReadyForCustomerNotificationEmail } from '@/lib/email-templates/estimate-ready-for-customer-notification';
import { renderEstimateNudgeEmail } from '@/lib/email-templates/estimate-nudge';
import { renderPaymentRecordedUpdateEmail } from '@/lib/email-templates/payment-recorded-update';
import { renderPaymentRequirementMetEmail } from '@/lib/email-templates/payment-requirement-met';
import { renderPaymentCompletedInFullEmail } from '@/lib/email-templates/payment-completed-in-full';
import { renderCustomerPaymentReceivedEmail } from '@/lib/email-templates/customer-payment-received';
import { renderCancellationRequestedEmail } from '@/lib/email-templates/cancellation-requested';
import { renderCancellationDeclinedEmail } from '@/lib/email-templates/cancellation-declined';
import { renderJobCardCancelledStaffEmail } from '@/lib/email-templates/job-card-cancelled-staff';
import { renderCustomerJobCardCancelledEmail } from '@/lib/email-templates/customer-job-card-cancelled';
import { renderCustomerApprovalReminderEmail } from '@/lib/email-templates/customer-approval-reminder';
import { renderCustomerJobCardClosedEmail } from '@/lib/email-templates/customer-job-card-closed';
import { renderCloseRequestedEmail } from '@/lib/email-templates/close-requested';
import { renderCloseRequestDeclinedEmail } from '@/lib/email-templates/close-request-declined';
import { renderCustomerVehicleCheckedOutEmail } from '@/lib/email-templates/customer-vehicle-checked-out';
import { renderJobCardClosedStaffEmail } from '@/lib/email-templates/job-card-closed-staff';
import { renderVehicleCheckedOutStaffEmail } from '@/lib/email-templates/vehicle-checked-out-staff';
import { renderCustomerCollectionOverdueEmail } from '@/lib/email-templates/customer-collection-overdue';
import { renderCustomerJobWorkUpdateEmail } from '@/lib/email-templates/customer-job-work-update';
import { tellCustomerWorkStarted, tellCustomerWorkStartedLater } from '@/lib/workshop/work-started';
import { renderCustomerQualityCheckEmail } from '@/lib/email-templates/customer-quality-check';
import { renderCustomerJobCompletedEmail } from '@/lib/email-templates/customer-job-completed';
import { INTERNAL_STEP_STATUSES, customerStatusMessage } from '@/lib/workshop/customer-status-messages';
import { renderCustomerReadyForCollectionEmail } from '@/lib/email-templates/customer-ready-for-collection';
import { lagosYear } from '@/lib/utils/format-date';
import { generateJobNumber } from '@/lib/job-number';
import { DIRECT_NO_STEPS } from '@/lib/direct-invoice-core';
import { schedulePrediction, scheduleResolution } from '@/lib/enyo/predict/lines';
import { scheduleDuration } from '@/lib/enyo/ml/models';
import { customerLinks } from '@/lib/customer-links-core';
import { isVerifiedStaff } from '@/lib/staff-status';
import { technicianPickerWhere } from '@/lib/staff-roles';
import { answerLine, REASON_MAX, type AssignmentAnswer } from '@/lib/workshop/on-behalf';
import { lockedLineIds } from '@/lib/purchase-requests/server';
import { PRICE_LOCKED, priceLockRefusal } from '@/lib/purchase-requests/rules';

/** Stage 5: in the words of the rule: paid in full, or released by the MD once the set share is paid. */
const PAY_BEFORE_LEAVING = 'The balance must be paid before the vehicle leaves: record the payment under Payments first. The MD can release it with part paid once the share set for release is paid (Release), and the job closes with the release.';
/** Stage 5: with the release share at 100% nothing leaves part paid, so the refusal never offers it. */
async function payBeforeLeaving(jobCardId: string): Promise<string> {
  const jc = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { branch: { select: { businessUnit: { select: { organisation: { select: { releaseMinPaidPercent: true } } } } } } } });
  const share = jc?.branch.businessUnit.organisation.releaseMinPaidPercent ?? 80;
  return share >= 100 ? 'The balance must be paid in full before the vehicle leaves: record the payment under Payments first.' : PAY_BEFORE_LEAVING;
}

class WorkshopActionError extends Error {}

/** The signed-in session — looked up once per request, then reused. */
const sessionForRequest = perRequest('sessionForRequest', async () => {
  const session = await signedInSession();
  if (!session?.user?.id) return null;
  // A deactivated person is signed out immediately; an open session (or the
  // 5-minute cookie cache) never outlives the deactivation.
  const u = await prisma.user.findUnique({ where: { id: session.user.id }, select: { isActive: true } });
  return u?.isActive ? session : null;
});

// The audit journal resolves the actor from this request's cached session:
// an actor set inside requireUser() does not flow back to its caller (E2E-09).
// Outside a request (scheduled jobs, after()) there is no actor.
setAuditActorResolver(async () => {
  try {
    const acting = await actingForRequest();
    if (!acting) return null;
    const actor = { userId: acting.id, source: 'portal', organisationId: acting.organisationId, assistedBy: acting.assist ? { id: acting.assist.assistant.id, name: acting.assist.assistant.name } : null, assistSessionId: acting.assist?.sessionId ?? null };
    return actor;
  } catch {
    return null;
  }
});

/**
 * Who the business rules run as in this request. Normally the signed-in
 * person. During an assisted session (lib/assist) it is the colleague being
 * helped, so "only the assigned technician" checks see the technician; the
 * assistant is carried alongside and named in every audit entry.
 */
const actingForRequest = perRequest('actingForRequest', async (): Promise<{ id: string; organisationId: string | null; assist: ActiveAssist | null } | null> => {
  const session = await sessionForRequest();
  if (!session?.user?.id) return null;
  const organisationId = (session.user as { organisationId?: string | null }).organisationId ?? null;
  const assist = await activeAssistFor(session.user.id, session.session.id);
  if (assist) return { id: assist.subject.id, organisationId: assist.subject.organisationId, assist };
  return { id: session.user.id, organisationId, assist: null };
});

export async function requireUser(): Promise<{ id: string }> {
  const acting = await actingForRequest();
  if (!acting) {
    throw new WorkshopActionError('Not authenticated.');
  }
  // Every write for the rest of this request is attributed to this user in
  // the audit journal (@ejo/database audit-journal).
  setAuditActor(acting.id, 'portal', acting.organisationId, acting.assist ? { assistedBy: { id: acting.assist.assistant.id, name: acting.assist.assistant.name }, assistSessionId: acting.assist.sessionId } : null);
  return { id: acting.id };
}

export async function currentUserId(): Promise<string> {
  const user = await requireUser();
  return user.id;
}

async function currentUserIsMasterAdminUncached(): Promise<boolean> {
  const user = await requireUser();
  const match = await prisma.userRole.findFirst({
    where: { userId: user.id, role: { isSuperAdmin: true } },
  });
  return Boolean(match);
}


/**
 * May this person do any step of a job themselves? The platform's Master
 * Administrator, and a person who runs jobs alone ('workshop.job.run_alone':
 * the Owner / MD and the Front Desk (Admin) of a one-person workshop). The
 * steps a supervisor, a technician or a manager would take are theirs to
 * take; the tenant fence, the money rules and the audit trail are not eased.
 */
async function actsForAnyRoleUncached(branchId: string | null): Promise<boolean> {
  if (await currentUserIsMasterAdmin()) return true;
  // A person who runs jobs alone does so on the jobs of their own
  // organisation only: the job's branch is checked (the tenant fence), and
  // with no job named nothing is eased.
  if (!branchId || !(await allows('workshop.job.run_alone', { branchId }))) return false;
  // Front Desk acts as the supervisor only while the MD leaves that setting on
  // (Settings → Organisation profile → How the workshop runs); the MD always does.
  const p = await getPrincipal();
  if (p.roleSlugs.includes('owner') || !p.roleSlugs.includes('front-desk-admin')) return true;
  const org = await prisma.branch.findUnique({ where: { id: branchId }, select: { businessUnit: { select: { organisation: { select: { frontDeskActsAsSupervisor: true } } } } } });
  return org?.businessUnit.organisation.frontDeskActsAsSupervisor !== false;
}
const actsForAnyRoleCached = perRequest('actsForAnyRole', actsForAnyRoleUncached);
/**
 * Row 28 (flexible steps): the MD (the owner role, on this job's organisation) closes and cancels a job alone, and
 * decides a request he made himself; recorded in the job's history. Everyone else, the Front Desk included, still
 * needs a second person. (The platform support account keeps its own bypass.)
 */
async function isTheMd(branchId: string | null | undefined): Promise<boolean> {
  if (await currentUserIsMasterAdmin()) return true;
  if (!branchId || !(await allows('workshop.job.run_alone', { branchId }))) return false;
  return (await getPrincipal()).roleSlugs.includes('owner');
}

export async function actsForAnyRole(branchId?: string | null): Promise<boolean> {
  return actsForAnyRoleCached(branchId ?? null);
}

/** Only the Job Card's assigned supervisor, or a Master Administrator, may approve or reject it. */
export async function requireJobCardApprover(jobCard: { supervisorId: string | null; branchId: string }): Promise<{ id: string }> {
  const user = await requireUser();
  if (jobCard.supervisorId === user.id) {
    return user;
  }
  if (await actsForAnyRole(jobCard.branchId)) {
    return user;
  }
  return refuse('workshop.job.supervise', 'requireJobCardApprover', 'Only the assigned supervisor can approve or reject this Job Card.');
}

/** Runs an estimate line change in one transaction that first re-claims the
 * estimate in the status the editor saw (a no-op write that takes the row
 * lock). A concurrent approval is then either fully before the edit, which
 * is refused, or fully after it: an approved estimate never changes underneath. */
async function withEstimateUnchanged<T>(estimateId: string, seenStatus: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'MANAGER_APPROVED', work: (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    claimed(
      await tx.estimate.updateMany({ where: { id: estimateId, status: seenStatus }, data: { status: seenStatus } }),
      'This estimate was just submitted or approved by someone else — refresh the page to see it.',
    );
    return work(tx);
  });
}

/** Emails the Job Card's creator when it is approved or rejected. Fail-soft:
 * an email failure never undoes the decision. */
async function notifyJobCardCreatorOfDecision(params: {
  jobCardId: string;
  jobNumber: string;
  decision: 'APPROVED' | 'REJECTED';
  approverId: string;
  rejectionReason?: string;
  notes?: string;
}): Promise<void> {
  try {
    const jobCard = await prisma.jobCard.findUnique({
      where: { id: params.jobCardId },
      select: {
        customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } },
        createdBy: { select: { id: true, fullName: true, email: true } },
        department: { select: { name: true } },
      },
    });
    if (!jobCard) return;
    const approver = await prisma.user.findUnique({
      where: { id: params.approverId },
      select: { fullName: true },
    });
    const orgContext = await getWorkshopOrgContext(jobCard.department?.name);
    const portalUrl = portalBaseUrl();
    await whatsAppToStaff({
      to: [jobCard.createdBy], key: 'staff_update', related: { type: 'JobCard', id: params.jobCardId },
      values: {
        what: params.decision === 'APPROVED' ? `Job Card ${params.jobNumber} approved` : `Job Card ${params.jobNumber} returned for correction`,
        details: detailsLine([['Customer', customerNameForStaffText(jobCard.customer)], ['By', approver?.fullName ?? 'Supervisor'], ['Reason', params.rejectionReason]]),
        link: `${portalUrl}/workshop/job-cards/${params.jobCardId}`,
      },
    });

    await sendEmail(
      jobCard.createdBy.email,
      params.decision === 'APPROVED'
        ? `Job Card ${params.jobNumber} approved`
        : `Job Card ${params.jobNumber} returned for correction`,
      renderJobCardDecisionEmail({
        decision: params.decision,
        recipientName: jobCard.createdBy.fullName,
        jobNumber: params.jobNumber,
        customerName: customerNameForStaffText(jobCard.customer),
        approverName: approver?.fullName ?? 'Supervisor',
        rejectionReason: params.rejectionReason,
        notes: params.notes,
        jobCardUrl: `${portalUrl}/workshop/job-cards/${params.jobCardId}`,
        logoUrl: `${portalUrl}/images/logo/email-logo.png`,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
        departmentName: orgContext.departmentName,
      }),
    );
  } catch (err) {
    logFailure('Failed to send Job Card decision email to creator', params.jobNumber, err);
  }
}

/** Found via the Workshop department, not a hard-coded id or name. */



export type EligibleSupervisor = { id: string; fullName: string; email: string; employeeId?: string | null; jobTitle?: string | null };
export type EligibleSupervisorResult = {
  supervisors: EligibleSupervisor[];
  // True when nobody holds the Workshop Supervisor role in this department yet
  // and the list is Master Administrators standing in. The UI must say so.
  usingFallback: boolean;
};

/** Users eligible to supervise a Job Card for the given vehicle type: members
 * of that type's Workshop department holding the "Workshop Supervisor" role,
 * so a Passenger job can never be given a Commercial supervisor.
 * Falls back to Master Administrators when the department has nobody yet,
 * flagged with `usingFallback: true`. */
/** The eligibility query shared by the creation picker (by vehicle type) and
 * the reassignment picker (by Job Card), so the rule and its fallback live
 * in one place. */
/** What a supervisor picker shows of each person: name, job title and staff ID (lib/staff-label.ts). */
const SUPERVISOR_PICK_SELECT = { id: true, fullName: true, email: true, employeeId: true, employeeProfile: { select: { jobTitle: true } } } as const;
function pickRow(u: { id: string; fullName: string; email: string; employeeId: string | null; employeeProfile: { jobTitle: string | null } | null }): EligibleSupervisor {
  return { id: u.id, fullName: u.fullName, email: u.email, employeeId: u.employeeId, jobTitle: u.employeeProfile?.jobTitle ?? null };
}

async function listEligibleSupervisorsForDepartmentId(departmentId: string): Promise<EligibleSupervisorResult> {
  const departmentSupervisors = await prisma.user.findMany({
    where: {
      departmentId,
      isActive: true,
      roles: { some: { role: { slug: 'workshop-supervisor' } } },
    },
    orderBy: { fullName: 'asc' },
    select: SUPERVISOR_PICK_SELECT,
  });
  if (departmentSupervisors.length > 0) {
    return { supervisors: departmentSupervisors.map(pickRow), usingFallback: false };
  }
  // No Workshop Supervisor: the MD always can, so the MD is offered. The
  // platform's stand-in only when the organisation has no MD either.
  const mdWhere = await mdSupervisorWhere(departmentId);
  const mds = mdWhere ? await prisma.user.findMany({ where: mdWhere, orderBy: { fullName: 'asc' }, select: SUPERVISOR_PICK_SELECT }) : [];
  if (mds.length > 0) return { supervisors: mds.map(pickRow), usingFallback: false };
  const masterAdmins = await prisma.user.findMany({
    where: {
      isActive: true,
      roles: { some: { role: { isSuperAdmin: true } } },
    },
    orderBy: { fullName: 'asc' },
    select: SUPERVISOR_PICK_SELECT,
  });
  return { supervisors: masterAdmins.map(pickRow), usingFallback: true };
}

export async function listEligibleSupervisorsForVehicleType(
  vehicleType: 'PASSENGER' | 'COMMERCIAL',
): Promise<EligibleSupervisorResult> {
  await requireUser();
  const department = await getWorkshopDepartmentForVehicleType(vehicleType);
  return listEligibleSupervisorsForDepartmentId(department.id);
}

/** Reassignment picker: the Job Card's department is already known. */
export async function listEligibleSupervisorsForJobCard(jobCardId: string): Promise<EligibleSupervisorResult> {
  await requireUser();
  await seeJobCard(jobCardId, 'listEligibleSupervisorsForJobCard');
  const jobCard = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: { departmentId: true },
  });
  if (!jobCard?.departmentId) {
    return { supervisors: [], usingFallback: false };
  }
  return listEligibleSupervisorsForDepartmentId(jobCard.departmentId);
}


// ---------------------------------------------------------------------------
// CUSTOMERS
// ---------------------------------------------------------------------------

/** Customer names, contact details and vehicle ownership are CRM data. A job assignment alone does not grant CRM access. */
async function authorizeCustomerLookup(where: string): Promise<void> {
  if (await allows('crm.view') || await allows('crm.manage') || await allows('workshop.customer.manage')) return;
  await authorize('crm.view', undefined, where, 'Customer records are not part of your role.');
}

export async function listCustomers(search?: string, pageAsked?: Paging) {
  await requireUser();
  await authorizeCustomerLookup('listCustomers');
  // A technician lists only customers and related counts for their assigned work.
  const mine = await onMyJobsOnly();
  const assignedJobs = mine ? await jobReach({ lens: false }) : null;
  const where: Prisma.CustomerWhereInput = search
    ? {
        ...(await orgWhere()),
        ...(mine ?? {}),
        // A private customer is found by name, email or phone only by someone who may find them; anyone else finds them by their P-number.
        OR: [
          { AND: [await withoutPrivateCustomers(), { OR: [
            { fullName: { contains: search, mode: 'insensitive' } },
            { email: { contains: search, mode: 'insensitive' } },
            { phone: { contains: search, mode: 'insensitive' } },
          ] }] },
          ...privateNumberMatch(search),
        ],
      }
    : { ...(await orgWhere()), ...(mine ?? {}) };
  // One page from the database, with the real total (Phase 4, round 2).
  const total = await prisma.customer.count({ where });
  const paging = clampPaging(pageAsked ?? { page: 1, size: 100, skip: 0, take: 100 }, total);
  const rows = await prisma.customer.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    skip: paging.skip,
    take: paging.take,
    include: {
      _count: {
        select: {
          vehicles: mine ? { where: mine } : true,
          jobCards: assignedJobs ? { where: assignedJobs } : true,
        },
      },
      createdBy: { select: { fullName: true } },
    },
  });
  return { rows: await presentPrivate(rows), total, paging };
}

export type CustomerSearchResult = {
  id: string;
  title: string | null;
  fullName: string;
  isPrivate: boolean;
  privateNumber: number | null;
  email: string | null; // null: no email on file
  phone: string | null;
};

const PICKER_RESULT_LIMIT = 20;
const PICKER_SELECT = { id: true, title: true, fullName: true, isPrivate: true, privateNumber: true, email: true, phone: true } as const;

/**
 * Conditions that find a customer by what a phone says rather than how it was typed ("08037911001" for "0803 791 1001"),
 * by a vehicle's plate however it is spaced, its system (workshop) number, the company name and a job number, and, for
 * the MD alone, a private customer by their number ("P-0006"). Private customers are still left out of the query itself
 * for everyone who may not find them (withoutPrivateCustomers), and a private customer's vehicle is never matched for them.
 */
async function customerKeyMatches(q: string, organisationId: string | null): Promise<Prisma.CustomerWhereInput[]> {
  const mayFind = await canFindPrivate();
  const phoneIds = looksLikePhone(q) ? await customerIdsByPhone(q, organisationId, mayFind) : [];
  const plateIds = q.trim().length >= 3 ? await vehicleIdsByPlate(q, organisationId, mayFind, 20) : [];
  const privateNo = mayFind ? /^p-?(\d{1,6})$/i.exec(q.trim()) : null;
  const vehicleFence = mayFind ? {} : { isPrivate: false };
  return [
    ...(phoneIds.length ? [{ id: { in: phoneIds } }] : []),
    ...(plateIds.length ? [{ vehicles: { some: { id: { in: plateIds } } } }] : []),
    ...(q.trim().length >= 2 ? [
      { vehicles: { some: { ...vehicleFence, workshopNumber: { contains: q.trim(), mode: 'insensitive' as const } } } },
      { customerCompany: { is: { companyName: { contains: q.trim(), mode: 'insensitive' as const } } } },
      { jobCards: { some: { jobNumber: { equals: q.trim(), mode: 'insensitive' as const } } } },
    ] : []),
    ...(privateNo ? [{ isPrivate: true, privateNumber: Number(privateNo[1]) }] : []),
  ];
}

/**
 * Typeahead search for SearchableSelect. Separate from listCustomers(),
 * which serves the full table page. Queries the customers of the person's
 * own organisation and returns the top 20 matches; a blank query returns
 * nothing. A private customer is offered only to someone who may FIND them
 * (the MD): they are kept out of search for everyone else, the Administrator included.
 */
export async function searchCustomers(query: string): Promise<CustomerSearchResult[]> {
  await requireUser();
  await authorizeCustomerLookup('searchCustomers');
  const q = query.trim();
  if (!q) return [];
  const fence = await orgWhere();
  const mine = (await onMyJobsOnly()) ?? {};
  const keyed = await customerKeyMatches(q, fence.organisationId ?? null);
  return prisma.customer.findMany({
    where: {
      ...fence,
      ...(await withoutPrivateCustomers()),
      ...mine,
      OR: [
        { fullName: { contains: q, mode: 'insensitive' } },
        { email: { contains: q, mode: 'insensitive' } },
        { phone: { contains: q, mode: 'insensitive' } },
        ...keyed,
      ],
    },
    orderBy: { fullName: 'asc' },
    take: PICKER_RESULT_LIMIT,
    select: PICKER_SELECT,
  });
}

/** Default picker suggestions before anything is typed: most recently registered customers. */
export async function listRecentCustomers(): Promise<CustomerSearchResult[]> {
  await requireUser();
  await authorizeCustomerLookup('listRecentCustomers');
  const mine = (await onMyJobsOnly()) ?? {};
  return prisma.customer.findMany({
    where: { ...(await orgWhere()), ...mine, ...(await withoutPrivateCustomers()) },
    orderBy: { createdAt: 'desc' },
    take: 8,
    select: PICKER_SELECT,
  });
}

export type CreateCustomerInput = {
  customerType: 'INDIVIDUAL' | 'ORGANIZATION';
  title?: string;
  /** The person's name, or the company's name for a fleet. */
  fullName: string;
  /** Optional from Phase 2 (one short line, max 80 characters). */
  address?: string;
  /** Optional: with none there is no Client Portal account and no welcome email. */
  email?: string;
  /** Primary phone: optional (only the name is compulsory); missing shows as "details missing". */
  phone?: string;
  altPhone?: string;
  tags?: string[];
  /** The customer agrees to receive updates on WhatsApp (the registration tick box; recorded with who and when). */
  whatsappOptIn?: boolean;
  /** Private (VIP) customer: only the MD and the Administrator may tick it. */
  isPrivate?: boolean;
  /** A fleet's contact person (title, name, phone). */
  contact?: { title?: string; name?: string; phone?: string };
  /** The warnings already continued past with one tap (lib/skips-core.ts), e.g. 'same-name'. */
  confirmed?: SkipKind[];
};

/** Returns the existing customer with this email (or, with no email, this name and phone), or
 * creates one, so a returning customer never gets a duplicate record. Only the name is
 * compulsory; someone else with the same name is a one-tap warning ('same-name'). A new customer WITH an email receives a welcome email with a one-time set-password
 * link (never a password); one without an email, and a private customer, get no portal and no
 * welcome. Front desk registers customers; CRM managers and administrators may too. */
export async function findOrCreateCustomer(input: CreateCustomerInput) {
  if (!(await allows('workshop.customer.manage'))) await authorize('crm.manage', undefined, 'findOrCreateCustomer', 'Only front desk, managers and administrators can register customers.');
  const currentUser = await requireUser();
  if (input.isPrivate && !(await canRevealPrivate())) throw new WorkshopActionError('Only the MD and the Administrator can mark a customer as private.');
  const organisationId = (await myOrganisationId()) ?? (await organisationOfBranchId(await getWorkshopBranchId()));
  if (!organisationId) throw new WorkshopActionError('The workshop could not be found.');
  const { customer, wasExisting, portal } = await registerCustomerCore(currentUser.id, { ...input, organisationId, canFindPrivate: await canFindPrivate() });
  if (wasExisting && !(await inMyOrganisation(customer.organisationId))) throw new WorkshopActionError('That email address is already registered on the platform — use a different email for this customer.');
  // The welcome email only when there is an address of the customer's own and the customer is not private.
  const welcome = !wasExisting && portal === 'welcome' ? await sendCustomerAccessEmail(customer.id, 'welcome', currentUser.id) : null;
  return { customer, wasExisting, portal, welcomeEmailSent: Boolean(welcome?.sent) };
}

// ---------------------------------------------------------------------------
// VEHICLES
// ---------------------------------------------------------------------------

export type VehicleSearchResult = {
  id: string;
  plateNumber: string | null;
  workshopNumber: string | null;
  isPrivate: boolean;
  chassisNumber: string | null;
  make: string | null;
  model: string | null;
  year: number | null;
  vehicleType: 'PASSENGER' | 'COMMERCIAL' | null;
};

/**
 * A customer's vehicles for the Job Card picker. Scoped to one customer, so
 * no search is needed; `take: 50` is only a safety cap. Includes
 * vehicleType so the picker can load the right supervisors straight away.
 */
export async function listVehiclesForCustomer(customerId: string): Promise<VehicleSearchResult[]> {
  await requireUser();
  await authorizeCustomerLookup('listVehiclesForCustomer');
  if (!customerId) return [];
  const mine = (await onMyJobsOnly()) ?? {};
  const rows = await prisma.customerVehicle.findMany({
    where: { customerId, customer: await orgWhere(), ...mine },
    orderBy: { createdAt: 'desc' },
    take: 50,
    select: { id: true, plateNumber: true, workshopNumber: true, isPrivate: true, chassisNumber: true, make: true, model: true, year: true, vehicleType: true },
  });
  return presentPrivate(rows);
}

async function vehicleListWhere(fence: Awaited<ReturnType<typeof orgWhere>>, search: string | undefined, vehicleType: 'PASSENGER' | 'COMMERCIAL' | undefined, origin: Partial<Record<(typeof SOURCE_PARAMS)[number], string>>): Promise<Prisma.CustomerVehicleWhereInput> {
  const q = search?.trim();
  // Where each vehicle came from (created here or imported, which import) and when it entered EJO.
  const sf = parseSourceFilter(origin);
  const byOrigin = sourceWhere(sf, await importIdsFor(fence.organisationId ?? (await myOrganisationId()), sf)) as Prisma.CustomerVehicleWhereInput;
  // A plate typed in another spacing still finds the vehicle ("LAG456KJ" for "LAG 456 KJ").
  const plateIds = q && /^[A-Za-z0-9 -]+$/.test(q) && plateKey(q).length >= 3 ? await vehicleIdsByPlate(q, fence.organisationId ?? null, await canFindPrivate()) : [];
  // A technician lists only the vehicles on the jobs assigned to them.
  const mine = (await onMyJobsOnly()) ?? {};
  const vehicleFence = (await privateSearchFence()).vehicle;
  return {
    customer: fence,
    ...mine,
    ...byOrigin,
    ...(vehicleType ? { vehicleType } : {}),
    ...(q
      ? {
          // A private customer's vehicle is found by its plate, VIN or make only by someone who may find them;
          // anyone else finds it by its workshop number alone (privateSearchFence).
          OR: [
            { AND: [vehicleFence, { OR: [
              { plateNumber: { contains: q, mode: 'insensitive' } },
              ...(plateIds.length ? [{ id: { in: plateIds } }] : []),
              { chassisNumber: { contains: q, mode: 'insensitive' } },
              { make: { contains: q, mode: 'insensitive' } },
              { model: { contains: q, mode: 'insensitive' } },
              // The SAP equipment number (EQUNR), with or without its leading zeros.
              { externalId: { in: [q, q.replace(/^0+(?=\w)/, '')] } },
            ] }] },
            { workshopNumber: { contains: q, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
}

const VEHICLE_LIST_INCLUDE = {
  customer: { select: { customerType: true, title: true, fullName: true, email: true, isPrivate: true, privateNumber: true } },
  createdBy: { select: { fullName: true } },
} as const;

export async function listAllVehicles(search?: string, vehicleType?: 'PASSENGER' | 'COMMERCIAL', origin: Partial<Record<(typeof SOURCE_PARAMS)[number], string>> = {}) {
  await requireUser();
  await authorizeCustomerLookup('listAllVehicles');
  const rows = await prisma.customerVehicle.findMany({
    // The organisation fence (orgWhere) and a technician's own jobs (inside vehicleListWhere).
    where: await vehicleListWhere(await orgWhere(), search, vehicleType, origin),
    orderBy: { createdAt: 'desc' },
    take: 100,
    include: VEHICLE_LIST_INCLUDE,
  });
  return presentPrivate(rows);
}

/** One page of the Vehicles list (25 or 50 rows), newest first, with how many vehicles match. */
export async function listVehiclePage(search: string | undefined, vehicleType: 'PASSENGER' | 'COMMERCIAL' | undefined, origin: Partial<Record<(typeof SOURCE_PARAMS)[number], string>>, paging: { page: number; size: number }) {
  await requireUser();
  await authorizeCustomerLookup('listAllVehicles');
  const where = await vehicleListWhere(await orgWhere(), search, vehicleType, origin);
  const size = paging.size === 50 ? 50 : 25;
  const total = await prisma.customerVehicle.count({ where });
  const page = Math.min(Math.max(1, Math.floor(paging.page) || 1), Math.max(1, Math.ceil(total / size)));
  const rows = await prisma.customerVehicle.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * size, take: size, include: VEHICLE_LIST_INCLUDE });
  return { rows: await presentPrivate(rows), total, page, size };
}

export async function getVehicle(id: string) {
  await requireUser();
  await authorizeCustomerLookup('getVehicle');
  // Another organisation's or another technician's vehicle behaves as "not found".
  const mine = (await onMyJobsOnly()) ?? {};
  const vehicle = await prisma.customerVehicle.findFirst({
    where: { id, customer: await orgWhere(), ...mine },
    include: {
      customer: { select: { customerType: true, title: true, fullName: true, organisationId: true, isPrivate: true, privateNumber: true } },
      createdBy: { select: { fullName: true } },
    },
  });
  // A private customer's vehicle page is for the MD and the Administrator: anyone else gets "not found".
  if (vehicle?.isPrivate && !(await canRevealPrivate())) return null;
  return vehicle;
}

/** Colour suggestions for the vehicle forms: the colours already recorded in this organisation (most used first), then the common ones. */
export async function getVehicleColourSuggestions(): Promise<string[]> {
  await authorizeCustomerLookup('getVehicleColourSuggestions');
  const mine = (await onMyJobsOnly()) ?? {};
  const rows = await prisma.customerVehicle.groupBy({
    by: ['colour'],
    where: { colour: { not: null }, customer: await orgWhere(), ...mine },
    _count: { _all: true },
    orderBy: { _count: { colour: 'desc' } },
    take: 30,
  });
  return colourSuggestions(rows.map((r: { colour: string | null }) => r.colour ?? ''));
}

export type CreateVehicleInput = {
  customerId: string;
  make?: string;
  model?: string;
  vehicleType?: 'PASSENGER' | 'COMMERCIAL';
  year?: number;
  plateNumber?: string;
  chassisNumber?: string;
  engineNumber?: string;
  engineType?: string;
  colour?: string;
  mileage?: number;
};

export async function createVehicle(input: CreateVehicleInput) {
  await authorize('workshop.customer.manage', undefined, 'createVehicle');
  const currentUser = await requireUser();
  if (!input.customerId) {
    throw new WorkshopActionError('A vehicle must belong to a customer.');
  }
  const owner = await prisma.customer.findFirst({ where: { id: input.customerId, ...(await orgWhere()) }, select: { id: true, isPrivate: true } });
  if (!owner) throw new WorkshopActionError('That customer could not be found.');
  // A private customer's vehicles are registered only by someone who may see that customer.
  if (owner.isPrivate && !(await canRevealPrivate())) throw new WorkshopActionError('That customer could not be found.');
  // Make and model are enough to start; the plate, the chassis number (VIN) and the year are optional.
  // With no plate (and for every private customer) the vehicle gets the workshop's own number.
  return registerVehicleCore(currentUser.id, input, cleanColour(input.colour));
}

export type UpdateVehicleInput = {
  id: string;
  make?: string;
  model?: string;
  vehicleType?: 'PASSENGER' | 'COMMERCIAL';
  year?: number;
  plateNumber?: string;
  chassisNumber?: string;
  engineNumber?: string;
  engineType?: string;
  colour?: string;
  mileage?: number;
  serviceIntervalKm?: number;
  serviceIntervalDays?: number;
};

/** Same validation as createVehicle(); duplicate checks exclude this vehicle's own row. A plate added
 * now never removes the workshop number the vehicle already has; a vehicle that still has neither is given one. */
export async function updateVehicle(input: UpdateVehicleInput): Promise<void> {
  await authorize('workshop.customer.manage', undefined, 'updateVehicle');
  const currentUser = await requireUser();
  const existing = await prisma.customerVehicle.findFirst({ where: { id: input.id, customer: await orgWhere() }, include: { customer: { select: { organisationId: true, isPrivate: true } } } });
  if (!existing || (existing.customer.isPrivate && !(await canRevealPrivate()))) {
    throw new WorkshopActionError('Vehicle not found.');
  }

  const { make, model, chassisNumber, year } = checkVehicleFields(input);
  const plateRaw = input.plateNumber?.trim();
  const plateNumber = plateRaw ? normalizePlate(plateRaw) : null;

  if (plateNumber) {
    // The same plate whatever its spacing or case ("LAG456KJ" is "LAG 456 KJ").
    const existingByPlate = await vehicleWithPlate(plateNumber, input.id);
    if (existingByPlate) {
      throw new WorkshopActionError(`A vehicle with plate number "${plateNumber}" is already registered.`);
    }
  }
  if (chassisNumber) {
    const existingByChassis = await prisma.customerVehicle.findUnique({ where: { chassisNumber } });
    if (existingByChassis && existingByChassis.id !== input.id) {
      throw new WorkshopActionError(`A vehicle with chassis/VIN "${chassisNumber}" is already registered.`);
    }
  }

  await prisma.$transaction(async (tx) => {
    const number = !plateNumber && !existing.workshopNumber ? await nextWorkshopNumber(tx, existing.customer.organisationId) : null;
    await tx.customerVehicle.update({
      where: { id: input.id },
      data: {
        make,
        model,
        vehicleType: input.vehicleType ?? existing.vehicleType,
        year,
        plateNumber,
        chassisNumber,
        engineNumber: input.engineNumber?.trim() || null,
        engineType: input.engineType?.trim() || null,
        colour: cleanColour(input.colour),
        mileage: input.mileage ?? null,
        serviceIntervalKm: input.serviceIntervalKm ?? null,
        serviceIntervalDays: input.serviceIntervalDays ?? null,
        ...(number ?? {}),
      },
    });
  });

  await writeAuditLog({
    userId: currentUser.id,
    action: 'vehicle.updated',
    entityType: 'CustomerVehicle',
    entityId: input.id,
    metadata: existing.customer.isPrivate ? { workshopNumber: existing.workshopNumber, make, model, private: true } : { plateNumber, workshopNumber: existing.workshopNumber, make, model },
  });
}

/** Who last performed `action` on the entity and when, read from AuditLog
 * rather than a separate updatedBy column. Null if there is no such entry. */
export async function getLastEditInfo(entityType: string, entityId: string, action: string): Promise<{ userName: string; at: Date } | null> {
  await requireUser();
  // Only for records the person can see (today: vehicles and parts).
  if (entityType === 'CustomerVehicle') await seeVehicle(entityId, 'getLastEditInfo');
  else if (entityType === 'Part') await seePart(entityId, 'getLastEditInfo');
  else throw new Error(NOT_AVAILABLE);
  const entry = await prisma.auditLog.findFirst({
    where: { entityType, entityId, action },
    orderBy: { createdAt: 'desc' },
    select: { userId: true, createdAt: true },
  });
  if (!entry) return null;
  if (!entry.userId) return { userName: 'Unknown', at: entry.createdAt };
  const user = await prisma.user.findUnique({ where: { id: entry.userId }, select: { fullName: true } });
  return { userName: user?.fullName ?? 'Unknown', at: entry.createdAt };
}

export type VehicleAuditEntry = {
  id: string;
  action: string;
  createdAt: Date;
  metadata: unknown;
  user: { fullName: string } | null;
};

/** The vehicle's full audit history. Not capped. */
export async function getVehicleAuditTrail(vehicleId: string): Promise<VehicleAuditEntry[]> {
  await requireUser();
  await seeVehicle(vehicleId, 'getVehicleAuditTrail');
  const entries = await prisma.auditLog.findMany({
    where: { entityType: 'CustomerVehicle', entityId: vehicleId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const userIds = [
    ...new Set(entries.map((e: (typeof entries)[number]) => e.userId).filter((id: string | null): id is string => Boolean(id))),
  ];
  const users = userIds.length
    ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } })
    : [];
  const userById = new Map(users.map((u: (typeof users)[number]) => [u.id, u]));
  return entries.map((e: (typeof entries)[number]) => ({
    id: e.id,
    action: e.action,
    createdAt: e.createdAt,
    metadata: e.metadata,
    user: e.userId ? (userById.get(e.userId) ?? null) : null,
  }));
}

// ---------------------------------------------------------------------------
// JOB CARDS
// ---------------------------------------------------------------------------

// The Job Card number: lib/job-number.ts (generateJobNumber), shared with the direct invoice.
/** What the customer owes on a Job Card right now: its estimate through the
 * one shared calculation (lib/estimate-billing → @ejo/utils/billing). */
async function jobCardTotalsNow(jobCardId: string): Promise<BillingTotals> {
  const jc = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { estimate: { select: ESTIMATE_TOTALS_SELECT }, ...JOB_CARD_BILLING_SELECT } });
  return jobCardTotals(jc?.estimate, jc ? billingOf(jc) : null);
}


/**
 * The search of a job list (Job Cards, Custody): its number, the customer's name, the plate or VIN, the
 * workshop number, the private-client number, the technician. A private customer's name, plate and VIN are
 * matched only for someone who may find private customers (privateSearchFence).
 */
function jobSearchOr(q: string, f: PrivateSearchFence, numberField: 'jobNumber' | 'serviceNumber' = 'jobNumber', withTechnician = true): Record<string, unknown>[] {
  return [
    { [numberField]: { contains: q, mode: 'insensitive' } },
    { customer: { fullName: { contains: q, mode: 'insensitive' }, ...f.customer } },
    ...privateNumberMatch(q).map((c) => ({ customer: c })),
    { vehicle: { plateNumber: { contains: q, mode: 'insensitive' }, ...f.vehicle } },
    { vehicle: { chassisNumber: { contains: q, mode: 'insensitive' }, ...f.vehicle } },
    { vehicle: { workshopNumber: { contains: q, mode: 'insensitive' } } },
    ...(withTechnician ? [{ assignedTechnician: { fullName: { contains: q, mode: 'insensitive' } } }] : []),
  ];
}

function jobCardListWhere(reach: Prisma.JobCardWhereInput, f: PrivateSearchFence, status?: JobCardStatus, search?: string, vehicleType?: 'PASSENGER' | 'COMMERCIAL', statuses?: readonly JobCardStatus[]): Prisma.JobCardWhereInput {
  const q = search?.trim();
  return {
    ...reach,
    ...(status ? { status } : statuses ? { status: { in: [...statuses] } } : {}),
    // A figure's list (statuses: the vehicles in the workshop) never holds a direct invoice (Phase 5): it has no vehicle here.
    ...(statuses ? { directInvoice: false } : {}),
    ...(vehicleType ? { vehicle: { vehicleType } } : {}),
    ...(q ? { OR: jobSearchOr(q, f) as Prisma.JobCardWhereInput[] } : {}),
  };
}

const JOB_CARD_LIST_INCLUDE = {
  customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, phone: true } },
  vehicle: { select: { workshopNumber: true, isPrivate: true, id: true, make: true, model: true, plateNumber: true, vehicleType: true, chassisNumber: true } },
  assignedTechnician: { select: { fullName: true } },
  escalatedFromVehicleService: { select: { id: true, serviceNumber: true } },
  // Stage 5: the MD's "No customer approval" tag (no figures).
  estimate: { select: { customerApprovedAt: true, customerApprovedVia: true } },
} as const;

export async function listJobCards(status?: JobCardStatus, search?: string, vehicleType?: 'PASSENGER' | 'COMMERCIAL', statuses?: readonly JobCardStatus[]) {
  await requireUser();
  const [reach, mayContact, fence] = await Promise.all([jobReach(), allows('workshop.customer.contact'), privateSearchFence()]);

  const rows = await prisma.jobCard.findMany({
    where: jobCardListWhere(reach, fence, status, search, vehicleType, statuses),
    orderBy: { createdAt: 'desc' },
    // A list behind a figure (statuses) shows every job it counts.
    take: statuses ? 2000 : 100,
    include: JOB_CARD_LIST_INCLUDE,
  });
  return mayContact ? rows : rows.map((r) => ({ ...r, customer: { ...r.customer, phone: null } }));
}

/**
 * One page of the Job Cards list (25 or 50 rows), newest first, with the
 * number of Job Cards the search and filters match. With an outcome filter
 * ("Cancelled — refunded"…) only finished Job Cards can match: their ids are
 * worked out first (at most 2,000), then the page is read.
 */
export async function listJobCardPage(o: { search?: string; vehicleType?: 'PASSENGER' | 'COMMERCIAL'; statuses?: readonly JobCardStatus[]; onlyIds?: string[]; page: number; size: number }) {
  await requireUser();
  const [reach, mayContact, fence] = await Promise.all([jobReach(), allows('workshop.customer.contact'), privateSearchFence()]);
  const size = o.size === 50 ? 50 : 25;
  const where: Prisma.JobCardWhereInput = { ...jobCardListWhere(reach, fence, undefined, o.search, o.vehicleType, o.statuses), ...(o.onlyIds ? { id: { in: o.onlyIds.slice(0, 2000) } } : {}) };
  const total = await prisma.jobCard.count({ where });
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, Math.floor(o.page) || 1), pages);
  const rows = await prisma.jobCard.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * size, take: size, include: JOB_CARD_LIST_INCLUDE });
  return { rows: mayContact ? rows : rows.map((r) => ({ ...r, customer: { ...r.customer, phone: null } })), total, page, size };
}

/** The finished Job Cards (checked out, cancelled, or with an approved cancellation) the list's search and filters match: ids only, newest first, at most 2,000. */
export async function listFinishedJobCardIds(o: { search?: string; vehicleType?: 'PASSENGER' | 'COMMERCIAL'; statuses?: readonly JobCardStatus[] }): Promise<string[]> {
  await requireUser();
  const [reach, fence] = await Promise.all([jobReach(), privateSearchFence()]);
  const rows = await prisma.jobCard.findMany({
    where: { AND: [jobCardListWhere(reach, fence, undefined, o.search, o.vehicleType, o.statuses), { OR: [{ status: { in: [JobCardStatus.CHECKED_OUT, JobCardStatus.CANCELLED] } }, { cancellationRequests: { some: { status: 'APPROVED' } } }] }] },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 2000,
    select: { id: true },
  });
  return rows.map((r: { id: string }) => r.id);
}

async function getJobCardUnscoped(id: string) {
  await requireUser();
  return prisma.jobCard.findUnique({
    where: { id },
    include: {
      customer: true,
      vehicle: true,
      assignedTechnician: { select: { id: true, fullName: true, email: true, hasLogin: true, emailVerified: true } },
      supervisor: { select: { id: true, fullName: true } },
      approvedBy: { select: { id: true, fullName: true } },
      department: { select: { id: true, name: true } },
      createdBy: { select: { id: true, fullName: true } },
      // The organisation's billing switches travel with the branch (lib/estimate-billing billingOf).
      branch: { select: { name: true, address: true, hotlines: true, email: true, businessUnit: { select: { organisation: { select: { ...BILLING_SETTINGS_SELECT, customerHearsInternalSteps: true } } } } } },
      complaints: { orderBy: { sequenceNumber: 'asc' } },
      // Estimate lines and payments, for the Vehicle Collection Receipt.
      estimate: { include: { lineItems: { orderBy: estimateLineOrder(), include: { coveringWarranty: { select: { id: true, warrantyNumber: true } } } } } },
      payments: { orderBy: { recordedAt: 'asc' }, include: { recordedBy: { select: { fullName: true } } } },
      refunds: { orderBy: { recordedAt: 'asc' }, include: { recordedBy: { select: { fullName: true } } } },
      escalatedFromVehicleService: { select: { id: true, serviceNumber: true, escalatedAt: true } },
      // Used only to tell whether the Job Card was ever cancelled (for the
      // receipt's cancelled variant). After checkout its status is CHECKED_OUT
      // either way, so this is the only place that fact survives.
      cancellationRequests: {
        where: { status: 'APPROVED' },
        orderBy: { decidedAt: 'desc' },
        take: 1,
        select: {
          reason: true,
          decidedAt: true,
          requestedBy: { select: { fullName: true } },
          decidedBy: { select: { fullName: true } },
        },
      },
      // Store Parts Request / External Procurement numbers, listed on the
      // receipt's organisation copy.
      partRequestSlips: { select: { referenceNumber: true } },
      externalProcurementRequests: { select: { referenceNumber: true } },
    },
  });
}

export type JobCardAuditEntry = {
  id: string;
  action: string;
  createdAt: Date;
  metadata: unknown;
  user: { fullName: string } | null;
};

/** The Job Card's audit trail (AuditLog rows for this entity), newest first. */
export async function getJobCardAuditTrail(jobCardId: string): Promise<JobCardAuditEntry[]> {
  await requireUser();
  await seeJobCard(jobCardId, 'getJobCardAuditTrail');
  // Not capped: a 50-row cap once hid a busy Job Card's earliest entries,
  // including its creation. The UI decides how many to show.
  const entries = await prisma.auditLog.findMany({
    where: { entityType: 'JobCard', entityId: jobCardId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const userIds = [
    ...new Set(
      entries.map((e: (typeof entries)[number]) => e.userId).filter((id: string | null): id is string => Boolean(id)),
    ),
  ];
  const users = userIds.length
    ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } })
    : [];
  const userById = new Map(users.map((u: (typeof users)[number]) => [u.id, u]));
  const trail = entries.map((e: (typeof entries)[number]) => ({
    id: e.id,
    action: e.action,
    createdAt: e.createdAt,
    metadata: e.metadata,
    user: e.userId ? (userById.get(e.userId) ?? null) : null,
  }));
  return (await allows('workshop.job_card.money')) ? trail : historyWithoutMoney(trail);
}

export type CreateJobCardInput = {
  customerId: string;
  vehicleId: string;
  complaints: string[];
  /** Left out by a person who runs the job alone: they supervise it themselves. */
  supervisorId: string;
  mileageAtCheckIn?: number;
  /** Who will do the work: a staff record picked from the list (a login is not needed). Never typed. */
  technicianId?: string;
  /** Set when this Job Card continues an escalated Vehicle Service; the
   * customer's acknowledgment email then explains the escalation. */
  escalatedFromServiceNumber?: string;
  /** A routine service rather than a repair: once checked out, this Job Card
   * starts the vehicle's next-service count (Service Tracker, reminders, the
   * customer's "next service"). Never set on an escalated Job Card — its
   * Vehicle Service carries the count. */
  isService?: boolean;
  /** Stage 5: a rework (comeback) of this earlier, finished Job Card on the same vehicle. */
  reworkOfJobNumber?: string;
  /** The warnings already continued past with one tap, e.g. 'second-open-job' (lib/skips-core.ts). */
  confirmed?: SkipKind[];
};


export async function createJobCard(input: CreateJobCardInput) {
  let escalatedServiceId: string | null = null;
  if (input.escalatedFromServiceNumber) {
    // Escalating a Vehicle Service is done by its supervisor or technician,
    // checked against the service record itself: same customer, same vehicle,
    // not already escalated.
    const sv = await prisma.vehicleService.findFirst({
      // Only a service that escalateVehicleService has just claimed for hand-over
      // (status, payments and cancellation already checked); never a direct call
      // that skips those checks.
      where: { serviceNumber: input.escalatedFromServiceNumber, customerId: input.customerId, vehicleId: input.vehicleId, escalatedToJobCardId: null, escalatedAt: { gte: new Date(Date.now() - ESCALATION_CLAIM_MS) } },
      select: { id: true },
    });
    if (!sv) throw new WorkshopActionError('That Vehicle Service cannot be escalated — refresh the page.');
    await authorizeOnService('workshop.job.work', sv.id, 'createJobCard.escalation');
    escalatedServiceId = sv.id;
  } else {
    await authorize('workshop.job_card.create', undefined, 'createJobCard');
  }
  const user = await requireUser();
  // Flexible but documented: a complaint is not compulsory (the job card shows "No complaint written" until one is).
  const complaints = input.complaints.map((c) => c.trim()).filter((c) => c.length > 0);
  if (!input.customerId || !input.vehicleId) {
    throw new WorkshopActionError('Choose the customer and the vehicle to open a Job Card.');
  }
  if (input.mileageAtCheckIn !== undefined && input.mileageAtCheckIn !== null && (!Number.isInteger(input.mileageAtCheckIn) || input.mileageAtCheckIn < 0 || input.mileageAtCheckIn > 5_000_000)) {
    throw new WorkshopActionError('Enter the mileage as a whole number of kilometres.');
  }
  if (complaints.some((c) => c.length > 500)) {
    throw new WorkshopActionError('Keep each complaint under 500 characters.');
  }
  // A service visit starts the next-service clock from this reading; without one only the next-service mileage is
  // unknown (the date still counts), so it is not compulsory.

  // The department is derived from the vehicle's recorded type, never from
  // client input. The vehicle must belong to this organisation.
  const vehicle = await prisma.customerVehicle.findFirst({
    where: { id: input.vehicleId, customer: await orgWhere() },
    select: { vehicleType: true, make: true, model: true, plateNumber: true, workshopNumber: true, customerId: true },
  });
  if (!vehicle) {
    throw new WorkshopActionError('That vehicle could not be found.');
  }
  // The Job Card is always filed under the vehicle's owner.
  if (vehicle.customerId !== input.customerId) {
    throw new WorkshopActionError('That vehicle belongs to a different customer — choose the customer again.');
  }
  // A vehicle brought in with no Passenger or Commercial on file is taken as Passenger and saved so (one tap to change
  // it on the vehicle), as new vehicles already are.
  if (!vehicle.vehicleType) {
    await prisma.customerVehicle.updateMany({ where: { id: input.vehicleId, vehicleType: null }, data: { vehicleType: 'PASSENGER' } });
    await writeAuditLog({ userId: user.id, action: 'vehicle.updated', entityType: 'CustomerVehicle', entityId: input.vehicleId, metadata: { changes: { vehicleType: { from: null, to: 'PASSENGER' } }, why: 'Taken as Passenger when the job card was opened; change it on the vehicle if it is commercial.' } });
    vehicle.vehicleType = 'PASSENGER';
  }
  const department = await getWorkshopDepartmentForVehicleType(vehicle.vehicleType);
  const branchId = await getWorkshopBranchId();

  // Stage 5: a rework is linked to its original job (same vehicle, finished and collected).
  let reworkOf: ReworkOriginal | null = null;
  if (input.reworkOfJobNumber && input.reworkOfJobNumber.trim()) {
    if (escalatedServiceId) throw new WorkshopActionError('An escalated service cannot also be a rework.');
    const found = await findReworkOriginal(input.reworkOfJobNumber, input.vehicleId);
    if (!found.ok) throw new WorkshopActionError(found.error);
    reworkOf = found.original;
  }

  // The one-person workshop: whoever opens the Job Card runs it. They are
  // its supervisor and its technician from the start, so nothing waits for
  // an approval or an acceptance nobody else is there to give. The job's
  // history says so.
  const alone = !escalatedServiceId && (!input.supervisorId || input.supervisorId === user.id) && (await actsForAnyRole(branchId));
  const supervisorId = alone ? user.id : input.supervisorId;
  if (!supervisorId) {
    throw new WorkshopActionError('A supervisor must be assigned to open a Job Card.');
  }
  if (!alone && !(await isEligibleSupervisor(supervisorId, department.id))) {
    throw new WorkshopActionError('The selected supervisor is not eligible for this vehicle\'s Workshop department.');
  }

  // The technician, picked from the staff records when the Job Card is
  // opened: assigned once, waiting for their answer (they, Front Desk or the
  // MD accept it on the job card).
  let tech: Awaited<ReturnType<typeof assignableStaff>> = null;
  if (input.technicianId) {
    // The new job's own record: a supervisor (on their own jobs only) may choose it too.
    if (!(await allows('workshop.technician.assign', { branchId, assigneeIds: [supervisorId], ownerIds: [user.id] }))) {
      return refuse('workshop.technician.assign', 'createJobCard', 'Only the supervisor, Front Desk or the MD can choose the technician.');
    }
    tech = await assignableStaff(branchId, input.technicianId);
    if (!tech) throw new WorkshopActionError('Choose the technician from the staff list.');
  }

  // An escalated Job Card continues a Vehicle Service, whose row keeps the clock.
  const isService = input.isService === true && !escalatedServiceId;

  // Retries only on a jobNumber collision (two creates reading the same
  // latest number). Any other error is re-thrown immediately.
  // On success we break out with `created` so the notification emails below
  // run once, outside the retry loop.
  async function attemptCreate(jobNumber: string) {
    return prisma.$transaction(async (tx) => {
    // A second open Job Card on one vehicle is a one-tap warning naming the open one (flexible but documented). The
    // vehicle row is locked while this is decided, so a double click (or two desks at once) opens exactly one.
    await lockExisting(tx, 'customerVehicle', [input.vehicleId], 'That vehicle could not be found.');
    const open = await tx.jobCard.findFirst({ where: { vehicleId: input.vehicleId, directInvoice: false, status: { notIn: [JobCardStatus.CANCELLED, JobCardStatus.CLOSED, JobCardStatus.CHECKED_OUT] } }, orderBy: { createdAt: 'desc' }, select: { id: true, jobNumber: true, createdAt: true, createdById: true } });
    if (open && Date.now() - open.createdAt.getTime() < 20_000 && open.createdById === user.id) {
      // The same press arriving twice: one Job Card.
      throw new WorkshopActionError(`This vehicle's Job Card ${open.jobNumber} was opened just now — open it from Job Cards.`);
    }
    if (open && !(input.confirmed ?? []).includes('second-open-job')) {
      throw new NeedsConfirmation({ kind: 'second-open-job', fact: open.jobNumber, message: `This vehicle already has an open Job Card, ${open.jobNumber}. Continue to open a second one, or carry on with ${open.jobNumber}.` });
    }
    const made = await tx.jobCard.create({
      data: {
        jobNumber,
        branchId,
        departmentId: department.id,
        customerId: input.customerId,
        vehicleId: input.vehicleId,
        supervisorId,
        mileageAtCheckIn: input.mileageAtCheckIn ?? null,
        isService,
        createdById: user.id,
        status: JobCardStatus.CHECKED_IN,
        ...(alone ? { approvalStatus: 'APPROVED' as const, approvedById: user.id, approvedAt: new Date() } : {}),
        ...(tech ? { assignedTechnicianId: tech.id, technicianStaffId: tech.id, technicianName: tech.fullName, technicianAcceptanceStatus: 'PENDING' as const } : {}),
        // Escalation: linked to its Vehicle Service in the same write.
        ...(escalatedServiceId ? { escalatedFromVehicleService: { connect: { id: escalatedServiceId } } } : {}),
        ...(reworkOf ? { reworkOfId: reworkOf.id } : {}),
        complaints: {
          create: complaints.map((description, i) => ({
            sequenceNumber: i + 1,
            description,
          })),
        },
      },
      include: {
        customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, email: true } },
        supervisor: { select: { fullName: true, email: true } },
        complaints: { orderBy: { sequenceNumber: 'asc' } },
      },
    });
    if (open) await recordSkip(tx, { kind: 'second-open-job', userId: user.id, organisationId: await organisationOfBranchId(branchId), jobCardId: made.id, customerId: input.customerId, vehicleId: input.vehicleId, fact: open.jobNumber, detail: { openJobNumber: open.jobNumber } });
    return made;
    });
  }

  const MAX_ATTEMPTS = NUMBER_CLASH_TRIES;
  let created: Awaited<ReturnType<typeof attemptCreate>> | undefined;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const jobNumber = await generateJobNumber();
    try {
      created = await attemptCreate(jobNumber);
      break;
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      const target = (err as { meta?: { target?: unknown } } | null)?.meta?.target;
      // `meta.target` is usually an array of column names on Postgres, but can
      // be a string; accept both.
      const isJobNumberCollision =
        code === 'P2002' &&
        ((Array.isArray(target) && target.includes('jobNumber')) ||
          (typeof target === 'string' && target.includes('jobNumber')));
      if (isJobNumberCollision && attempt < MAX_ATTEMPTS) {
        await numberClashPause(attempt);
        continue;
      }
      throw err;
    }
  }

  if (!created) {
    throw new WorkshopActionError('Could not generate a unique Job Card number after several attempts — please try again.');
  }

  // Notify the assigned supervisor (nobody to tell when the person opening it runs it alone).
  // Fail-soft: an email failure never undoes the creation.
  if (!alone) try {
    const orgContext = await getWorkshopOrgContext(department.name);
    const portalUrl = portalBaseUrl();
    await whatsAppToStaff({
      to: [created.supervisor], key: 'staff_assigned', related: { type: 'JobCard', id: created.id },
      values: { what: `Job Card ${created.jobNumber}, to supervise`, details: detailsLine([['Customer', customerNameForStaffText(created.customer)], ['Vehicle', vehicleText(vehicle)]]), link: `${portalUrl}/workshop/job-cards/${created.id}` },
    });
    await sendEmail(
      created.supervisor!.email,
      `New Job Card ${created.jobNumber} assigned to you`,
      renderSupervisorJobCardAssignedEmail({
        supervisorName: created.supervisor!.fullName,
        jobNumber: created.jobNumber,
        customerName: customerNameForStaffText(created.customer),
        vehicleDescription: [vehicle.make, vehicle.model].filter(Boolean).join(' ') || 'Vehicle',
        complaints: created.complaints.map((c: (typeof created.complaints)[number]) => c.description),
        jobCardUrl: `${portalUrl}/workshop/job-cards/${created.id}`,
        logoUrl: `${portalUrl}/images/logo/email-logo.png`,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
        departmentName: orgContext.departmentName,
      }),
    );
  } catch (err) {
    logFailure('Failed to send supervisor notification email for Job Card', created.jobNumber, err);
  }

  // Customer email in its own try/catch so one failure doesn't stop the other.
  // Links go to the website, where the customer's dashboard lives.
  try {
    const orgContext = await getWorkshopOrgContext(department.name);
    const websiteUrl = websiteBaseUrl();
    await whatsAppToCustomer({
      customerId: input.customerId, key: 'job_checked_in', related: { type: 'JobCard', id: created.id },
      values: { vehicle: vehicleText(vehicle), record: jobRecord(created.jobNumber), link: customerLinks(websiteUrl).jobCard(created.id) },
    });
    await sendEmail(
      created.customer.email,
      input.escalatedFromServiceNumber
        ? `Your service continues as job card ${created.jobNumber}`
        : `Your vehicle is checked in: job card ${created.jobNumber}`,
      renderCustomerJobCardAcknowledgmentEmail({
        ...(await addressee(created.customer)),
        jobNumber: created.jobNumber,
        vehicleDescription: [vehicle.make, vehicle.model].filter(Boolean).join(' ') || 'Vehicle',
        complaints: created.complaints.map((c: (typeof created.complaints)[number]) => c.description),
        dashboardUrl: `${customerLinks(websiteUrl).jobCard(created.id)}`,
        logoUrl: `${websiteUrl}/images/logo/email-logo.png`,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
        departmentName: orgContext.departmentName,
        escalatedFromServiceNumber: input.escalatedFromServiceNumber,
      }),
    );
  } catch (err) {
    logFailure('Failed to send customer acknowledgment email for Job Card', created.jobNumber, err);
  }

  await writeAuditLog({
    userId: user.id,
    action: 'job_card.created',
    entityType: 'JobCard',
    entityId: created.id,
    metadata: { jobNumber: created.jobNumber, departmentId: department.id, supervisorId, isService, ...(tech ? { technician: tech.fullName, technicianId: tech.id } : {}), ...(reworkOf ? { reworkOf: reworkOf.jobNumber } : {}) },
  });
  if (reworkOf) {
    // On both jobs' history; the MD is told, and told plainly when the original is not fully paid.
    const meta = { jobNumber: created.jobNumber, reworkOf: reworkOf.jobNumber, originalOwed: reworkOf.owed };
    await writeAuditLog({ userId: user.id, action: 'job_card.rework_opened', entityType: 'JobCard', entityId: created.id, metadata: meta });
    await writeAuditLog({ userId: user.id, action: 'job_card.rework_opened', entityType: 'JobCard', entityId: reworkOf.id, metadata: meta });
    const org = await prisma.branch.findUnique({ where: { id: branchId }, select: { businessUnit: { select: { organisationId: true } } } });
    if (org) {
      emailColleaguesLater({
        branchId, userIds: await mdPeopleOf(org.businessUnit.organisationId), exceptUserId: user.id,
        path: `/workshop/job-cards/${created.id}`, where: 'job_card.rework_opened',
        notice: {
          subject: reworkOf.owed > 0 ? `Rework opened, original not fully paid: job card ${created.jobNumber}` : `Rework opened: job card ${created.jobNumber}`,
          heading: reworkOf.owed > 0 ? 'A rework was opened on a job that is not fully paid' : 'A rework (comeback) was opened',
          intro: `Job card ${created.jobNumber} is a rework of job card ${reworkOf.jobNumber} (${vehicle.plateNumber ?? vehicle.workshopNumber ?? 'no plate'}). Decide whether it is free or charged.`,
          facts: [['Rework', created.jobNumber], ['Original job', reworkOf.jobNumber], ...(reworkOf.owed > 0 ? [['Still owed on the original', nairaText(reworkOf.owed)] as [string, string]] : [])],
          next: 'Open the job card and choose Free (our workmanship) or Charged.',
          status: { label: reworkOf.owed > 0 ? 'Original unpaid' : 'Decision needed', tone: 'warning' },
          ctaLabel: 'Open the job card',
        },
      });
    }
  }
  if (alone) {
    await writeAuditLog({
      userId: user.id,
      action: 'job_card.run_alone',
      entityType: 'JobCard',
      entityId: created.id,
      metadata: { steps: ['Supervisor approval'], reason: 'Front Desk or the MD supervises this job' },
    });
  }
  if (tech) {
    await writeAuditLog({
      userId: user.id,
      action: 'job_card.technician_assigned',
      entityType: 'JobCard',
      entityId: created.id,
      metadata: { jobNumber: created.jobNumber, technicianId: tech.id, technicianName: tech.fullName },
    });
    await tellTechnicianOfAssignment({ ...created, department: { name: department.name }, vehicle: { make: vehicle.make, model: vehicle.model } }, tech);
  }

  // Enyo: what similar past jobs needed, stored after the creation has
  // committed (Shadow / Suggest mode). Never in the way: errors are only logged.
  schedulePrediction({ kind: 'JOB_CARD', id: created.id });

  return created;
}

/** Has this job passed QC, with nothing Not OK now (Stage 3)? */
async function qcPassedNow(jobCardId: string): Promise<boolean> {
  const q = await prisma.jobCardQualityCheck.findUnique({ where: { jobCardId }, select: { passedAt: true, answers: true } });
  if (!q?.passedAt) return false;
  return !Object.values(readQcAnswers(q.answers)).some((a) => a.answer === 'NOT_OK');
}

/**
 * `releasing`: called from the MD's release (lib/actions/release.ts), which
 * keeps the release record. A plain move to CHECKED_OUT is refused.
 */
/**
 * Stage 5: a check-out may leave the vehicle on credit, so it holds the company's credit lock (lib/credit-lock:
 * the company first, then the Job Card) from before what is owed is read until the check-out is saved.
 */
export async function updateJobCardStatus(id: string, status: JobCardStatus, collectedByName?: string, reworkReason?: string, skipReason?: string, releasing = false, confirmed: readonly SkipKind[] = []) {
  const go = () => updateJobCardStatusNow(id, status, collectedByName, reworkReason, skipReason, releasing, confirmed);
  return status === JobCardStatus.CHECKED_OUT ? withJobCreditLock(id, go) : go();
}

async function updateJobCardStatusNow(id: string, status: JobCardStatus, collectedByName?: string, reworkReason?: string, skipReason?: string, releasing = false, confirmed: readonly SkipKind[] = []) {
  const user = await requireUser();
  const jobCard = await prisma.jobCard.findUnique({
    where: { id },
    select: {
      status: true,
      directInvoice: true,
      jobNumber: true,
      departmentId: true,
      branchId: true,
      workStartedAt: true,
      completedAt: true,
      checkedOutAt: true,
      isService: true,
      createdById: true,
      supervisorId: true,
      assignedTechnicianId: true,
      customerId: true,
      department: { select: { name: true } },
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, email: true } },
      vehicle: { select: { workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true } },
      estimate: { select: ESTIMATE_TOTALS_SELECT },
      ...JOB_CARD_BILLING_SELECT,
      payments: { select: { amount: true } },
      refunds: { select: { amount: true } },
    },
  });
  if (!jobCard) {
    throw new WorkshopActionError('Job Card not found.');
  }
  // Only someone who may see this Job Card (its branch, their organisation)
  // can move it. A refusal is audited and reads as "not available".
  await authorizeOnJobCard('workshop.job_card.view', id, 'workshop.updateJobCardStatus');
  // Phase 5: a direct invoice has no workshop steps (no vehicle here): its status never moves. A mistake is a credit note.
  if (jobCard.directInvoice) throw new WorkshopActionError(DIRECT_NO_STEPS);
  // Re-saving the current status is a no-op: no reset of the collection
  // clock, no overwritten collector, no audit entry.
  if (jobCard.status === status) {
    return (await prisma.jobCard.findUnique({ where: { id } }))!;
  }
  // Stage 4: the work is not complete while extra work waits for the MD or the customer.
  if (status === JobCardStatus.QUALITY_CHECK || status === JobCardStatus.COMPLETED || status === JobCardStatus.READY_FOR_COLLECTION) {
    const waiting = await prisma.estimateRevision.findMany({ where: { estimate: { jobCardId: id }, status: { in: ['SUBMITTED', 'MD_APPROVED'] } }, select: { status: true } });
    const blocked = completionBlockedByRevision(waiting.map((r) => r.status));
    if (blocked) throw new WorkshopActionError(blocked);
  }
  // CLOSED and CANCELLED are only set by the Manager approval flows
  // (approveCloseRequest, approveCancellationRequest), never here.
  if (status === JobCardStatus.CLOSED) {
    throw new WorkshopActionError('A Job Card is closed by approving a close request, not directly — see Request Close.');
  }
  if (status === JobCardStatus.CANCELLED) {
    throw new WorkshopActionError('A Job Card is cancelled by approving a cancellation request, not directly — see Request Cancellation.');
  }
  // Stage 5 (the owner's decision): past the customer's answer before they gave it only through "Continue without
  // the customer" (the choice and who made it are recorded there); running the job alone is no longer enough.
  if (jobCard.status !== status) {
    const answer = await prisma.estimate.findUnique({ where: { jobCardId: id }, select: { customerApprovedAt: true, customerApprovedVia: true } });
    if (skipsTheCustomersAnswer(String(jobCard.status), String(status), wentAhead(answer))) {
      throw new WorkshopActionError((await allows(CONTINUE_WITHOUT_APPROVAL, { branchId: jobCard.branchId })) ? USE_CONTINUE_CONTROL : ASK_FOR_CONTINUE);
    }
  }
  // A cancelled Job Card is terminal; the only remaining step is handing the
  // vehicle back (CHECKED_OUT).
  if (jobCard.status === JobCardStatus.CANCELLED && status !== JobCardStatus.CHECKED_OUT) {
    throw new WorkshopActionError('This Job Card is cancelled — the only status change available is checking the vehicle out.');
  }
  // A cancelled Job Card that took money can't hand the vehicle back until
  // Finance has refunded all of it, so a refund is never forgotten.
  if (jobCard.status === JobCardStatus.CANCELLED && status === JobCardStatus.CHECKED_OUT) {
    // Handing a cancelled vehicle back is the front desk's step for that
    // branch (same rule as a cancelled Vehicle Service).
    await authorizeOnJobCard('workshop.job_card.create', id, 'workshop.handBackCancelledJobCard');
    const paid = jobCard.payments.reduce((sum: number, p: { amount: unknown }) => sum + Number(p.amount), 0);
    const refunded = jobCard.refunds.reduce((sum: number, r: { amount: unknown }) => sum + Number(r.amount), 0);
    const owed = Math.round((paid - refunded) * 100) / 100;
    if (owed > 0) {
      throw new WorkshopActionError(`₦${owed.toLocaleString('en-NG', { minimumFractionDigits: 2 })} paid on this Job Card must be refunded (recorded under Refunds) before the vehicle can be handed back.`);
    }
  }
  // Releasing the vehicle is the MD's alone: anyone else is refused before any money rule is read, so a forged status
  // change tells a technician nothing about what is paid or owed.
  if (status === JobCardStatus.CHECKED_OUT && jobCard.status !== JobCardStatus.CANCELLED) {
    // Row 27: the check-out made inside the release being saved (lib/release-context) is the release's own.
    if (!(releasing && inTheRelease(id)) && !(await allows('workshop.vehicle.release', { branchId: jobCard.branchId, assigneeIds: [jobCard.supervisorId, jobCard.assignedTechnicianId], ownerIds: [jobCard.createdById] }))) {
      return refuse('workshop.vehicle.release', 'workshop.updateJobCardStatus', 'Releasing the vehicle is the MD’s.');
    }
  }
  // No checkout while money is owed. Cancelled Job Cards are exempt: nothing
  // is being paid for, the vehicle is only waiting to be collected. An
  // organisation on credit may leave with a balance once invoiced, within
  // its credit limit, or over it only when the MD ticked it at release.
  if (
    status === JobCardStatus.CHECKED_OUT
    && jobCard.status !== JobCardStatus.CANCELLED
  ) {
    // Stage 5: never out without its invoice (lib/invoice-gate-core); issued here only where it issues itself.
    const noInvoice = await invoiceBeforeLeaving(id, user.id);
    if (noInvoice) throw new WorkshopActionError(noInvoice);
    // Stage 4: approved credit notes lower what is owed.
    const totalEstimate = Math.max(0, Math.round((jobCardTotals(jobCard.estimate, billingOf(jobCard)).total - (await creditedOnJobCard(id))) * 100) / 100);
    const totalPaid = paidNet(jobCard.payments, jobCard.refunds);
    if (!paidInFull(totalPaid, totalEstimate)) {
      await leaveOnCredit(id, balanceDue(totalEstimate, totalPaid), user.id, {
        // Always checked (Stage 5): over the limit only after the MD's own tick at release (CREDIT_OVER_LIMIT), never because a Manager closed it.
        checkLimit: true,
        refusal: await payBeforeLeaving(id),
      });
    }
  }
  const priorStatus = jobCard.status;
  // Stage 3: the work is checked before it is finished. Completing the job or
  // making it ready for collection needs QC passed, with every Not OK fixed and
  // rechecked OK (a job already completed before QC existed keeps going).
  // Row 16 (flexible but documented): the MD and the Front Desk may go on with the check not finished or an item Not
  // OK, in one tap, recorded; the car is then released by the MD alone, with a reason (lib/actions/release.ts).
  // Once continued, the same exceptions are not asked about again on this job; another item Not OK is a new warning.
  const reworking = isReworkMove(priorStatus, status);
  let qcSkip: { kind: SkipKind; fact: string; standing: ReturnType<typeof qcStanding> } | null = null;
  if (!reworking && priorStatus !== JobCardStatus.CANCELLED && (status === JobCardStatus.COMPLETED || (status === JobCardStatus.READY_FOR_COLLECTION && !jobCard.completedAt))) {
    if (!(await qcPassedNow(id))) {
      const standing = qcStanding(await prisma.jobCardQualityCheck.findUnique({ where: { jobCardId: id }, select: { passedAt: true, answers: true, finalAnswers: true, mileageOut: true, roadTestKm: true } }));
      if (!(await actsForAnyRole(jobCard.branchId))) {
        throw new WorkshopActionError('QC has not passed yet: the vehicle goes through the QC checklist first, and any Not OK is fixed and rechecked. The MD or the Front Desk can go on without it.');
      }
      const kind: SkipKind = standing.notOk.length ? 'qc-not-ok' : 'qc-unfinished';
      const fact = qcFact(standing);
      if (!(await continuedBefore(prisma, id, kind, fact))) {
        if (!confirmed.includes(kind)) throw new NeedsConfirmation({ kind, fact, message: qcWarning(standing) });
        qcSkip = { kind, fact, standing };
      }
    }
  }
  // Releasing the vehicle is the MD's alone, from the release page (it keeps
  // who and when). Handing back a cancelled job is not a release.
  if (status === JobCardStatus.CHECKED_OUT && priorStatus !== JobCardStatus.CANCELLED) {
    const released = releasing ? await prisma.jobCardRelease.findUnique({ where: { jobCardId: id }, select: { id: true, qcOverrideReason: true } }) : null;
    // Stage 5: the release record must exist (releaseVehicle writes it after its payment rule), so a direct
    // status change, even one claiming to be the release, never skips the 80% rule.
    if (!released) throw new WorkshopActionError('Release the vehicle from its Release page: it checks QC and payment and keeps the Authority to Release.');
    // Row 16: with the check not passed, only the MD's release with a reason (kept on the release) lets it go.
    if (!released.qcOverrideReason && !(await qcPassedNow(id))) throw new WorkshopActionError('QC has not passed yet: fix and recheck every Not OK first.');
  }
  // The collector's name is required on checkout, as on a parts release.
  if (status === JobCardStatus.CHECKED_OUT && priorStatus !== JobCardStatus.CHECKED_OUT && !collectedByName?.trim()) {
    throw new WorkshopActionError('The name of whoever is collecting the vehicle is required to check it out.');
  }
  // Enforce the standard forward progression server-side. Master Admin
  // bypasses it. CHECKED_OUT and cancellation moves are covered by the guards
  // above; this only handles plain single-step moves.
  // A person who runs the job alone may move it past a step that normally
  // waits for someone else (the customer's answer, the quality check), with a
  // short reason that is kept in the job's history.
  let skippedStep = false;
  if (priorStatus !== status && priorStatus !== JobCardStatus.CANCELLED) {
    const isMasterAdmin = await actsForAnyRole(jobCard.branchId);
    if (isMasterAdmin && !(await currentUserIsMasterAdmin())) {
      skippedStep = skipsAStep(priorStatus, status);
      const problem = skipReasonProblem(priorStatus, status, skipReason);
      if (problem) throw new WorkshopActionError(problem);
    }
    // Row 27: the check-out made by the release being saved (its record already written) is the release's own.
    if (!isMasterAdmin && !(releasing && status === JobCardStatus.CHECKED_OUT && inTheRelease(id))) {
      const managers = await listEligibleManagersForBranch(jobCard.branchId);
      const roleContext = {
        isMasterAdmin: false,
        isSupervisor: jobCard.supervisorId === user.id,
        isAssignedTechnician: jobCard.assignedTechnicianId === user.id,
        isEligibleManager: managers.supervisors.some((m) => m.id === user.id),
      };
      const allowed = getSelectableJobCardStatuses(priorStatus, roleContext);
      if (!allowed.includes(status)) {
        throw new WorkshopActionError(`This Job Card can't move from ${priorStatus} to ${status} directly — choose one of the next steps offered on the page.`);
      }
    }
  }
  // Rework is the one allowed backward move (see job-card-status-rules.ts), logged as its own action. The reason is
  // optional (flexible but documented): who and when are always kept, and "No reason given" stands in for none.
  const isReworkTransition = isReworkMove(priorStatus, status);
  if (isReworkTransition && !visibleText(reworkReason)) reworkReason = 'No reason given';
  // Reworking a vehicle whose close is already being decided would leave
  // a Manager approving a close for unfinished work.
  if (isReworkTransition) {
    const pendingClose = await prisma.closeRequest.findFirst({ where: { jobCardId: id, status: 'PENDING' }, select: { id: true } });
    if (pendingClose) {
      throw new WorkshopActionError('A close request is pending for this Job Card — decline it first, then send the vehicle back for rework.');
    }
  }
  // Compare-and-set: the move only happens if the Job Card is still in the
  // status this person saw. Two concurrent moves can't both win, and a
  // cancellation approved meanwhile can't be overwritten.
  await prisma.$transaction(async (tx) => {
  claimed(await tx.jobCard.updateMany({
    where: { id, status: priorStatus },
    data: {
      status,
      readyForCollectionAt: isReworkTransition && priorStatus === JobCardStatus.READY_FOR_COLLECTION ? null : status === JobCardStatus.READY_FOR_COLLECTION ? new Date() : undefined,
      // Set only on first arrival at each status, never overwritten by a later
      // return (e.g. IN_PROGRESS again after AWAITING_PARTS).
      workStartedAt: status === JobCardStatus.IN_PROGRESS && !jobCard.workStartedAt ? new Date() : undefined,
      // Rework after sign-off reopens the work: completion and
      // ready-for-collection are cleared so they record the final finish
      // (the audit trail keeps each pass).
      completedAt: isReworkTransition && priorStatus !== JobCardStatus.QUALITY_CHECK ? null : status === JobCardStatus.COMPLETED && !jobCard.completedAt ? new Date() : undefined,
      checkedOutAt: status === JobCardStatus.CHECKED_OUT && !jobCard.checkedOutAt ? new Date() : undefined,
      collectedByName: status === JobCardStatus.CHECKED_OUT ? collectedByName?.trim() : undefined,
    },
  }));
  // Row 16: who went on with the check not passed, and exactly what was not checked or Not OK, with the move.
  if (qcSkip) {
    await recordSkip(tx, {
      kind: qcSkip.kind, userId: user.id, organisationId: await organisationOfBranchId(jobCard.branchId), jobCardId: id, fact: qcSkip.fact,
      detail: { notChecked: qcSkip.standing.notChecked, notOk: qcSkip.standing.notOk, to: status },
    });
  }
  });
  const result = (await prisma.jobCard.findUnique({ where: { id } }))!;
  // Rework: the vehicle goes through QC again.
  if (isReworkTransition) await prisma.jobCardQualityCheck.updateMany({ where: { jobCardId: id }, data: { passedAt: null } });

  // Completing the work issues the customer's invoice in the same step
  // (once: a second completion, e.g. after rework, finds the one already
  // issued). A failure never undoes the completion; "Issue invoice" on the
  // Job Card page catches up.
  // Stage 5: only where the price is settled (the customer approved, or a free rework). Work that went ahead
  // without the customer's approval is invoiced from "Prepare the invoice", after the real work and price.
  // Stage 5 (N3): by the MD's invoice switch: issued by this person, issued automatically (the switch is not for
  // their role), or waiting for someone who issues invoices (switched off for their role: nothing is emailed).
  const issuesItself = status === JobCardStatus.COMPLETED && priorStatus !== JobCardStatus.COMPLETED ? await gateJobOf(id).then((g) => Boolean(g && invoiceIssuesItself(g))) : false;
  if (issuesItself) {
    try {
      await issueAfterStep(id, user.id, 'JOB_COMPLETED');
    } catch (err) {
      logFailure('Failed to issue the invoice on completion', id, err);
    }
  }

  // Security expects the vehicle at the gate: checkout or hand-back.
  if (status === JobCardStatus.CHECKED_OUT && priorStatus !== JobCardStatus.CHECKED_OUT) {
    await notifyGateOfRelease('JOB_CARD', id, user.id);
  }

  // For a Job Card that came from a Vehicle Service, a real checkout (not a
  // cancelled hand-back) completes that service; the next-service count
  // starts here.
  if (status === JobCardStatus.CHECKED_OUT && priorStatus !== JobCardStatus.CANCELLED && priorStatus !== JobCardStatus.CHECKED_OUT) {
    try {
      await anchorEscalatedServiceFromJobCard(id);
    } catch (err) {
      logFailure('Failed to start the next-service count from this Job Card checkout', id, err);
    }
  }

  // Customer emails on an actual transition into these statuses only.
  // Stage 4: the customer hears only about the steps that matter to them:
  // work started (the first time only) and ready for collection. Internal
  // steps (quality checks and road tests, passing them, rework after a failed
  // check, parts arriving) go to the customer only when the organisation
  // switches on "Tell customers about internal steps"
  // (Organisation.customerHearsInternalSteps, off in this edition). When the
  // work is complete the invoice email (issued above) tells them.
  // The first start only: no work start recorded before (an approval or a
  // deposit that started the work has told the customer already).
  const firstStart = status === JobCardStatus.IN_PROGRESS && !isReworkTransition && priorStatus !== JobCardStatus.AWAITING_PARTS && !jobCard.workStartedAt
    && !(await prisma.auditLog.count({ where: { entityType: 'JobCard', entityId: id, action: { in: ['job_card.status_updated', 'job_card.step_skipped'] }, metadata: { path: ['to'], equals: 'IN_PROGRESS' } } }).catch(() => 0));
  const internalSteps = priorStatus !== status && INTERNAL_STEP_STATUSES.includes(status)
    ? (await prisma.branch.findUnique({ where: { id: jobCard.branchId }, select: { businessUnit: { select: { organisation: { select: { customerHearsInternalSteps: true } } } } } }).catch(() => null))?.businessUnit.organisation.customerHearsInternalSteps === true
    : false;
  // Has this Job Card been sent back for rework before? (This move isn't
  // counted; its audit entry is written after these emails.) Asked only when
  // the internal steps are told.
  const reworkedBefore = internalSteps && (isReworkTransition
    || (await prisma.auditLog.count({ where: { entityType: 'JobCard', entityId: id, action: 'job_card.rework_requested' } })) > 0);
  const message = customerStatusMessage({ status, priorStatus, rework: isReworkTransition, firstStart, reworkedBefore, internalSteps });
  if (message) {
    try {
      const orgContext = await getWorkshopOrgContext(jobCard.department?.name);
      const websiteUrl = websiteBaseUrl();
      const vehicleDescription = [jobCard.vehicle.make, jobCard.vehicle.model].filter(Boolean).join(' ') || 'Vehicle';
      const dashboardUrl = `${customerLinks(websiteUrl).jobCard(id)}`;
      const logoUrl = `${websiteUrl}/images/logo/email-logo.png`;
      const shared = {
        ...(await addressee(jobCard.customer)),
        jobNumber: jobCard.jobNumber,
        vehicleDescription,
        dashboardUrl,
        logoUrl,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
      };

      // The same moment on WhatsApp (when the customer agreed to it): one message per email below.
      const wa = { customerId: jobCard.customerId, related: { type: 'JobCard', id }, vehicle: vehicleText(jobCard.vehicle), record: jobRecord(jobCard.jobNumber), link: dashboardUrl };
      const waBase = { customerId: wa.customerId, related: wa.related };

      if (message === 'work_started') {
        // The one sender for this message, whichever step starts the work.
        await tellCustomerWorkStarted(id);
      } else if (message === 'rework') {
        // Only with Organisation.customerHearsInternalSteps on (off in this edition).
        await whatsAppToCustomer({ ...waBase, key: 'job_work_update', values: { vehicle: wa.vehicle, record: wa.record, link: wa.link, update: 'during our final checks we found something we want to put right before we hand the vehicle back, so it has gone back into the workshop for that work.' } });
        await sendEmail(
          jobCard.customer.email,
          `An update on your vehicle: job card ${jobCard.jobNumber}`,
          renderCustomerJobWorkUpdateEmail({ ...shared, kind: 'REWORK' }),
        );
      } else if (message === 'work_resumed') {
        // Only with Organisation.customerHearsInternalSteps on (off in this edition).
        await whatsAppToCustomer({ ...waBase, key: 'job_work_update', values: { vehicle: wa.vehicle, record: wa.record, link: wa.link, update: 'the parts we were waiting for have arrived, and work has started again.' } });
        await sendEmail(
          jobCard.customer.email,
          `Work on your vehicle has resumed: job card ${jobCard.jobNumber}`,
          renderCustomerJobWorkUpdateEmail({ ...shared, kind: 'RESUMED' }),
        );
      } else if (message === 'quality_check') {
        // Only with Organisation.customerHearsInternalSteps on (off in this edition).
        await whatsAppToCustomer({ ...waBase, key: 'job_quality_check', values: { vehicle: wa.vehicle, record: wa.record, link: wa.link } });
        await sendEmail(
          jobCard.customer.email,
          `Your vehicle is in final quality checks: job card ${jobCard.jobNumber}`,
          renderCustomerQualityCheckEmail(shared),
        );
      } else if (message === 'work_completed') {
        // Only with Organisation.customerHearsInternalSteps on (off in this edition).
        await whatsAppToCustomer({ ...waBase, key: 'job_completed', values: { vehicle: wa.vehicle, record: wa.record, link: wa.link } });
        await sendEmail(
          jobCard.customer.email,
          `Your vehicle passed its quality inspection: job card ${jobCard.jobNumber}`,
          renderCustomerJobCompletedEmail({ ...shared, afterRework: reworkedBefore }),
        );
      } else {
        const dueDate = addWorkingDays(new Date(), READY_FOR_COLLECTION_GRACE_WORKING_DAYS);
        await whatsAppToCustomer({ ...waBase, key: 'ready_for_collection', values: { vehicle: wa.vehicle, record: wa.record, branch: orgContext.branchName || 'the branch', collectBy: waLongDate(dueDate) } });
        await sendEmail(
          jobCard.customer.email,
          `Your vehicle is ready for collection: job card ${jobCard.jobNumber}`,
          renderCustomerReadyForCollectionEmail({
            ...shared,
            dueDate: dueDate.toLocaleDateString('en-NG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Africa/Lagos' }),
            afterRework: internalSteps && reworkedBefore,
          }),
        );
      }
    } catch (err) {
      logFailure('Failed to send status-lifecycle email', id, status, err);
    }
  }

  // Colleagues whose step it now is. Quality check: the supervisor passes it
  // or sends it back (with no supervisor, the branch Managers). Rework: the
  // technician redoes the work. Never the person who made the move.
  if (priorStatus !== status && status === JobCardStatus.QUALITY_CHECK) {
    const managers = jobCard.supervisorId ? [] : (await listEligibleManagersForBranch(jobCard.branchId).catch(() => ({ supervisors: [] as { id: string }[] }))).supervisors.map((m: { id: string }) => m.id);
    emailColleaguesLater({
      branchId: jobCard.branchId,
      userIds: [jobCard.supervisorId, ...managers],
      exceptUserId: user.id,
      path: `/workshop/job-cards/${id}`,
      where: 'job_card.quality_check',
      notice: {
        subject: `Ready for quality check — Job Card ${jobCard.jobNumber}`,
        heading: 'A vehicle is ready for quality check',
        intro: `The work on Job Card ${jobCard.jobNumber} is done and waiting for its quality check.`,
        facts: [['Job Card', jobCard.jobNumber], ['Customer', customerNameForStaffText(jobCard.customer)], ['Vehicle', [jobCard.vehicle.make, jobCard.vehicle.model].filter(Boolean).join(' ') || 'Vehicle']],
        next: 'Inspect the work, then mark it Completed — or send it back for rework with the reason.',
        status: { label: 'Quality check', tone: 'info' },
        ctaLabel: 'Open the Job Card',
      },
    });
  }
  if (priorStatus !== status && isReworkTransition) {
    emailColleaguesLater({
      branchId: jobCard.branchId,
      userIds: [jobCard.assignedTechnicianId],
      exceptUserId: user.id,
      path: `/workshop/job-cards/${id}`,
      where: 'job_card.rework',
      notice: {
        subject: `Rework needed — Job Card ${jobCard.jobNumber}`,
        heading: 'A job was sent back for rework',
        intro: `Job Card ${jobCard.jobNumber} did not pass its quality check and is back with you.`,
        facts: [['Job Card', jobCard.jobNumber], ['Vehicle', [jobCard.vehicle.make, jobCard.vehicle.model].filter(Boolean).join(' ') || 'Vehicle'], ...(reworkReason?.trim() ? [['What to fix', reworkReason.trim().slice(0, 300)] as [string, string]] : [])],
        next: 'Fix what was found, then move the Job Card back to Quality check.',
        status: { label: 'Rework', tone: 'warning' },
        ctaLabel: 'Open the Job Card',
      },
    });
  }

  // CHECKED_OUT emails the customer and every staff party on the Job Card
  // (creator, supervisor, technician, branch Managers), once per transition.
  // CLOSED never reaches here; its emails are sent from approveCloseRequest.
  if (priorStatus !== status && status === JobCardStatus.CHECKED_OUT) {
    try {
      const orgContext = await getWorkshopOrgContext(jobCard.department?.name);
      const websiteUrl = websiteBaseUrl();
      const portalUrl = portalBaseUrl();
      const vehicleDescription = [jobCard.vehicle.make, jobCard.vehicle.model].filter(Boolean).join(' ') || 'Vehicle';
      const dashboardUrl = `${websiteUrl}/customer-portal/dashboard`;
      const jobCardUrl = `${portalUrl}/workshop/job-cards/${id}`;
      const websiteLogoUrl = `${websiteUrl}/images/logo/email-logo.png`;
      const portalLogoUrl = `${portalUrl}/images/logo/email-logo.png`;
      const realCollectedByName = result.collectedByName ?? collectedByName?.trim() ?? 'the customer';
      // A Job Card opened as a service (not a cancelled hand-back): tell the customer when the next service is due.
      // The next service the MD gave at release (Stage 3) comes first.
      const given = priorStatus !== JobCardStatus.CANCELLED ? await prisma.jobCardRelease.findUnique({ where: { jobCardId: id }, select: { nextServiceDate: true, nextServiceKm: true } }) : null;
      const nextService = given && (given.nextServiceDate || given.nextServiceKm != null)
        ? { nextServiceDueDate: given.nextServiceDate, nextServiceDueOdometer: given.nextServiceKm }
        : jobCard.isService && priorStatus !== JobCardStatus.CANCELLED ? await serviceJobCardCycle(id).catch(() => null) : null;
      const longDate = (d: Date) => d.toLocaleDateString('en-NG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Africa/Lagos' });

      const dueKm = nextService?.nextServiceDueOdometer != null ? `${nextService.nextServiceDueOdometer.toLocaleString('en-NG')} km` : null;
      const dueOn = nextService?.nextServiceDueDate ? longDate(nextService.nextServiceDueDate) : null;
      await whatsAppToCustomer({
        customerId: jobCard.customerId, key: 'vehicle_collected', related: { type: 'JobCard', id },
        values: {
          vehicle: vehicleText(jobCard.vehicle), record: jobRecord(jobCard.jobNumber), collectedBy: realCollectedByName,
          nextService: dueKm || dueOn ? `due ${[dueKm ? `at ${dueKm}` : null, dueOn ? `by ${dueOn}` : null].filter(Boolean).join(' or ')}${dueKm && dueOn ? ', whichever comes first' : ''}. We will remind you as it gets close.` : 'we will remind you when it is due.',
        },
      });
      await sendEmail(
        jobCard.customer.email,
        `Your vehicle has been collected: job card ${jobCard.jobNumber}`,
        renderCustomerVehicleCheckedOutEmail({
          ...(await addressee(jobCard.customer)),
          jobNumber: jobCard.jobNumber,
          vehicleDescription,
          collectedByName: realCollectedByName,
          dashboardUrl,
          logoUrl: websiteLogoUrl,
          companyName: orgContext.companyName,
          branchName: orgContext.branchName,
          nextServiceDueMileage: nextService?.nextServiceDueOdometer != null ? `${nextService.nextServiceDueOdometer.toLocaleString('en-NG')} km` : null,
          nextServiceDueDate: nextService?.nextServiceDueDate ? longDate(nextService.nextServiceDueDate) : null,
        }),
      );

      const recipientIds = new Set<string>();
      if (jobCard.createdById) recipientIds.add(jobCard.createdById);
      if (jobCard.supervisorId) recipientIds.add(jobCard.supervisorId);
      if (jobCard.assignedTechnicianId) recipientIds.add(jobCard.assignedTechnicianId);
      const managers = await listEligibleManagersForBranch(jobCard.branchId);
      for (const m of managers.supervisors) recipientIds.add(m.id);

      const staffRecipients = await prisma.user.findMany({
        where: { id: { in: Array.from(recipientIds) } },
        select: { id: true, fullName: true, email: true },
      });

      for (const recipient of staffRecipients) {
        await sendEmail(
          recipient.email,
          `Vehicle checked out — Job Card ${jobCard.jobNumber}`,
          renderVehicleCheckedOutStaffEmail({
            recipientName: recipient.fullName,
            jobNumber: jobCard.jobNumber,
            customerName: customerNameForStaffText(jobCard.customer),
            collectedByName: realCollectedByName,
            jobCardUrl,
            logoUrl: portalLogoUrl,
            companyName: orgContext.companyName,
            branchName: orgContext.branchName,
            departmentName: orgContext.departmentName,
          }),
        );
      }
    } catch (err) {
      logFailure('Failed to send checkout email chain', id, status, err);
    }
  }

  await writeAuditLog({
    userId: user.id,
    action: isReworkTransition ? 'job_card.rework_requested' : skippedStep ? 'job_card.step_skipped' : 'job_card.status_updated',
    entityType: 'JobCard',
    entityId: id,
    metadata: isReworkTransition
      ? { from: priorStatus, to: status, reason: reworkReason?.trim() }
      : skippedStep ? { from: priorStatus, to: status, reason: typedText(skipReason, 300) } : { from: priorStatus, to: status },
  });

  return result;
}

/** The supervisor (or Master Admin) confirms the Job Card is correctly
 * opened. Separate from `status`. */
export async function approveJobCard(jobCardId: string, notes?: string): Promise<void> {
  // Decisions are never taken during an assisted session (the assistant approves nothing).
  await refuseDuringAssist('approveJobCard');
  const jobCard = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: { branchId: true, supervisorId: true, jobNumber: true, approvalStatus: true },
  });
  if (!jobCard) {
    throw new WorkshopActionError('Job Card not found.');
  }
  const approver = await requireJobCardApprover(jobCard);

  // Compare-and-set on the decision this person saw (and on the supervisor):
  // a racing approve/reject or reassignment can't both land.
  claimed(await prisma.jobCard.updateMany({
    where: { id: jobCardId, approvalStatus: jobCard.approvalStatus, supervisorId: jobCard.supervisorId },
    data: {
      approvalStatus: 'APPROVED',
      approvedById: approver.id,
      approvedAt: new Date(),
      rejectionReason: null,
      approvalNotes: notes?.trim() || null,
    },
  }));

  await writeAuditLog({
    userId: approver.id,
    action: 'job_card.approved',
    entityType: 'JobCard',
    entityId: jobCardId,
    metadata: notes?.trim() ? { notes: notes.trim() } : undefined,
  });

  await notifyJobCardCreatorOfDecision({
    jobCardId,
    jobNumber: jobCard.jobNumber,
    decision: 'APPROVED',
    approverId: approver.id,
    notes,
  });
}

/** Returns the Job Card to its creator. `reason` is the short text shown on
 * the status badge; `notes` is optional detail. */
export async function rejectJobCard(jobCardId: string, reason: string, notes?: string): Promise<void> {
  // Decisions are never taken during an assisted session (the assistant approves nothing).
  await refuseDuringAssist('rejectJobCard');
  const trimmedReason = reason.trim();
  if (!trimmedReason) {
    throw new WorkshopActionError('A reason is required to reject a Job Card.');
  }
  const jobCard = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: { branchId: true, supervisorId: true, jobNumber: true, approvalStatus: true },
  });
  if (!jobCard) {
    throw new WorkshopActionError('Job Card not found.');
  }
  const approver = await requireJobCardApprover(jobCard);

  claimed(await prisma.jobCard.updateMany({
    where: { id: jobCardId, approvalStatus: jobCard.approvalStatus, supervisorId: jobCard.supervisorId },
    data: {
      approvalStatus: 'REJECTED',
      approvedById: approver.id,
      approvedAt: new Date(),
      rejectionReason: trimmedReason,
      approvalNotes: notes?.trim() || null,
      // Cleared so the creator can route the Job Card to another supervisor.
      // Who rejected it and why stays in the fields above and the audit log.
      supervisorId: null,
    },
  }));

  await writeAuditLog({
    userId: approver.id,
    action: 'job_card.rejected',
    entityType: 'JobCard',
    entityId: jobCardId,
    metadata: { reason: trimmedReason, notes: notes?.trim() || undefined },
  });

  await notifyJobCardCreatorOfDecision({
    jobCardId,
    jobNumber: jobCard.jobNumber,
    decision: 'REJECTED',
    approverId: approver.id,
    rejectionReason: trimmedReason,
    notes,
  });
}

/** Routes a Job Card to a different supervisor, typically after a
 * rejection. Only the creator or a Master Administrator may do this.
 * Resets approval to PENDING and clears the previous decision, as
 * assignTechnician() does for acceptance. */
export async function reassignSupervisor(jobCardId: string, newSupervisorId: string): Promise<void> {
  const user = await requireUser();
  const jobCard = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      createdById: true,
      branchId: true,
      departmentId: true,
      jobNumber: true,
      supervisorId: true,
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } },
      vehicle: { select: { make: true, model: true } },
      complaints: { orderBy: { sequenceNumber: 'asc' } },
    },
  });
  if (!jobCard) {
    throw new WorkshopActionError('Job Card not found.');
  }
  if (jobCard.createdById !== user.id && !(await actsForAnyRole(jobCard.branchId))) {
    return refuse('workshop.job_card.create', 'reassignSupervisor', 'Only this Job Card\'s creator can reassign the supervisor.');
  }
  if (!jobCard.departmentId) {
    throw new WorkshopActionError('This Job Card has no Workshop department set — cannot validate supervisor eligibility.');
  }
  if (!(await isEligibleSupervisor(newSupervisorId, jobCard.departmentId))) {
    throw new WorkshopActionError('The selected supervisor is not eligible for this Job Card\'s Workshop department.');
  }

  // Only if the supervisor is still the one this person saw; a decision or
  // another reassignment in the meantime wins.
  claimed(await prisma.jobCard.updateMany({
    where: { id: jobCardId, supervisorId: jobCard.supervisorId },
    data: {
      supervisorId: newSupervisorId,
      approvalStatus: 'PENDING',
      approvedById: null,
      approvedAt: null,
      rejectionReason: null,
      approvalNotes: null,
    },
  }));

  await writeAuditLog({
    userId: user.id,
    action: 'job_card.supervisor_reassigned',
    entityType: 'JobCard',
    entityId: jobCardId,
    metadata: { newSupervisorId },
  });
  // The supervisor it was taken from hears that it is no longer theirs.
  if (jobCard.supervisorId && jobCard.supervisorId !== newSupervisorId) {
    emailColleaguesLater({
      branchId: jobCard.branchId,
      userIds: [jobCard.supervisorId],
      exceptUserId: user.id,
      path: `/workshop/job-cards/${jobCardId}`,
      where: 'job_card.supervisor_reassigned',
      notice: {
        subject: `Job Card ${jobCard.jobNumber} has a new supervisor`,
        heading: 'A Job Card was given to another supervisor',
        intro: `Job Card ${jobCard.jobNumber} (${customerNameForStaffText(jobCard.customer)}) now has another supervisor. You no longer need to approve or supervise it.`,
        status: { label: 'Reassigned', tone: 'neutral' },
        ctaLabel: 'Open the Job Card',
      },
    });
  }

  try {
    const supervisor = await prisma.user.findUnique({
      where: { id: newSupervisorId },
      select: { fullName: true, email: true },
    });
    if (!supervisor) return;
    const department = await prisma.department.findUnique({
      where: { id: jobCard.departmentId },
      select: { name: true },
    });
    const orgContext = await getWorkshopOrgContext(department?.name);
    const portalUrl = portalBaseUrl();
    await whatsAppToStaff({
      to: [{ id: newSupervisorId }], key: 'staff_assigned', related: { type: 'JobCard', id: jobCardId },
      values: { what: `Job Card ${jobCard.jobNumber}, to supervise`, details: detailsLine([['Customer', customerNameForStaffText(jobCard.customer)], ['Vehicle', vehicleText(jobCard.vehicle)]]), link: `${portalUrl}/workshop/job-cards/${jobCardId}` },
    });
    await sendEmail(
      supervisor.email,
      `New Job Card ${jobCard.jobNumber} assigned to you`,
      renderSupervisorJobCardAssignedEmail({
        supervisorName: supervisor.fullName,
        jobNumber: jobCard.jobNumber,
        customerName: customerNameForStaffText(jobCard.customer),
        vehicleDescription: [jobCard.vehicle.make, jobCard.vehicle.model].filter(Boolean).join(' ') || 'Vehicle',
        complaints: jobCard.complaints.map((c: (typeof jobCard.complaints)[number]) => c.description),
        jobCardUrl: `${portalUrl}/workshop/job-cards/${jobCardId}`,
        logoUrl: `${portalUrl}/images/logo/email-logo.png`,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
        departmentName: orgContext.departmentName,
      }),
    );
  } catch (err) {
    logFailure('Failed to send supervisor reassignment email for Job Card', jobCard.jobNumber, err);
  }
}

/** Assigns a technician and resets acceptance to PENDING; a previous
 * technician's response doesn't carry over. Emails the technician (fail-soft). */
/**
 * Who runs a job's assignment (assigns the technician, answers for them):
 * the job's supervisor, the MD, and Front Desk while it acts as supervisor
 * (Settings → Organisation profile → How the workshop runs).
 */
async function mayRunAssignment(job: { supervisorId: string | null; branchId: string }, userId: string): Promise<boolean> {
  return job.supervisorId === userId || (await actsForAnyRole(job.branchId));
}

/** Any active staff record of the job's organisation: a login is not needed. */
async function assignableStaff(branchId: string, staffId: string) {
  const organisationId = await organisationOfBranchId(branchId);
  return prisma.user.findFirst({
    // The staff record's role decides: a Technician or Workshop Supervisor (or an older record whose role is not set yet).
    where: { id: staffId, organisationId: organisationId ?? '__none__', accountType: 'EMPLOYEE', isActive: true, erasedAt: null, binnedAt: null, ...technicianPickerWhere() },
    select: { id: true, fullName: true, email: true, hasLogin: true, emailVerified: true },
  });
}

/**
 * Assign the job's technician, once: any staff record (with or without a
 * login), picked from the staff list. Changing it later is the "Change"
 * link; the new technician starts at "waiting to accept". Only a Verified
 * technician is emailed. An empty technicianId takes the technician off.
 */
export async function assignTechnician(jobCardId: string, technicianId: string) {
  const actor = await requireUser();
  await authorizeOnJobCard('workshop.technician.assign', jobCardId, 'assignTechnician');
  const current = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { status: true, supervisorId: true, branchId: true, assignedTechnicianId: true } });
  if (!current) throw new WorkshopActionError('Job Card not found.');
  if (!(await mayRunAssignment(current, actor.id))) {
    return refuse('workshop.technician.assign', 'assignTechnician', 'Only the supervisor, Front Desk or the MD can assign the technician on this Job Card.');
  }
  if (['CLOSED', 'CHECKED_OUT', 'CANCELLED'].includes(current.status)) throw new WorkshopActionError('This Job Card is finished — the technician can no longer change.');
  const tech = technicianId ? await assignableStaff(current.branchId, technicianId) : null;
  if (technicianId && !tech) throw new WorkshopActionError('Choose the technician from the staff list.');
  const jobCard = await prisma.jobCard.findUniqueOrThrow({
    where: { id: jobCardId },
    select: {
      id: true,
      jobNumber: true,
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } },
      supervisor: { select: { fullName: true } },
      department: { select: { name: true } },
      vehicle: { select: { make: true, model: true } },
      complaints: { orderBy: { sequenceNumber: 'asc' } },
    },
  });
  if ((tech?.id ?? null) === current.assignedTechnicianId) return jobCard;
  // Compare-and-set: nobody changed the technician (or finished the job) meanwhile.
  claimed(await prisma.jobCard.updateMany({
    where: { id: jobCardId, status: current.status, assignedTechnicianId: current.assignedTechnicianId },
    data: {
      assignedTechnicianId: tech?.id ?? null,
      technicianStaffId: tech?.id ?? null,
      technicianName: tech?.fullName ?? null,
      technicianAcceptanceStatus: tech ? 'PENDING' : null,
      technicianRespondedAt: null,
      technicianRejectionReason: null,
    },
  }), 'This assignment changed just now — refresh the page to see who it is assigned to.');

  await writeAuditLog({
    userId: actor.id,
    action: tech ? 'job_card.technician_assigned' : 'job_card.technician_removed',
    entityType: 'JobCard',
    entityId: jobCardId,
    metadata: { jobNumber: jobCard.jobNumber, technicianId: tech?.id ?? null, technicianName: tech?.fullName ?? null },
  });
  if (tech) await tellTechnicianOfAssignment(jobCard, tech);
  return jobCard;
}

/**
 * Tells a newly assigned technician about the job: email and WhatsApp, to a
 * Verified technician only (lib/staff-status.ts). A staff record without a
 * login hears it at the desk. Fail-soft: never undoes the assignment.
 */
async function tellTechnicianOfAssignment(
  jobCard: { id: string; jobNumber: string; customer: CustomerNameFields; supervisor: { fullName: string } | null; department: { name: string } | null; vehicle: { make: string | null; model: string | null }; complaints: { description: string }[] },
  tech: { id: string; fullName: string; email: string; hasLogin: boolean; emailVerified: boolean },
) {
  if (!isVerifiedStaff(tech)) return;
  try {
    const orgContext = await getWorkshopOrgContext(jobCard.department?.name);
    const portalUrl = portalBaseUrl();
    await whatsAppToStaff({
      to: [{ id: tech.id }], key: 'staff_assigned', related: { type: 'JobCard', id: jobCard.id },
      values: { what: `Job Card ${jobCard.jobNumber}, to work on`, details: detailsLine([['Customer', customerNameForStaffText(jobCard.customer)], ['Vehicle', vehicleText(jobCard.vehicle)], ['Supervisor', jobCard.supervisor?.fullName]]), link: `${portalUrl}/workshop/job-cards/${jobCard.id}` },
    });
    await sendEmail(
      tech.email,
      `You are assigned to Job Card ${jobCard.jobNumber}`,
      renderTechnicianJobCardAssignedEmail({
        technicianName: tech.fullName,
        jobNumber: jobCard.jobNumber,
        customerName: customerNameForStaffText(jobCard.customer),
        vehicleDescription: [jobCard.vehicle.make, jobCard.vehicle.model].filter(Boolean).join(' ') || 'Vehicle',
        complaints: jobCard.complaints.map((c) => c.description),
        supervisorName: jobCard.supervisor?.fullName ?? 'Supervisor',
        jobCardUrl: `${portalUrl}/workshop/job-cards/${jobCard.id}`,
        logoUrl: `${portalUrl}/images/logo/email-logo.png`,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
        departmentName: orgContext.departmentName,
      }),
    );
  } catch (err) {
    logFailure('Failed to send technician assignment email for Job Card', jobCard.jobNumber, err);
  }
}

/** Emails the supervisor when the technician accepts or rejects. */
async function notifySupervisorOfTechnicianResponse(params: {
  jobCardId: string;
  jobNumber: string;
  response: 'ACCEPTED' | 'REJECTED';
  technicianId: string;
  rejectionReason?: string;
  actorId: string;
}): Promise<void> {
  try {
    const jobCard = await prisma.jobCard.findUnique({
      where: { id: params.jobCardId },
      select: {
        customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } },
        supervisor: { select: { id: true, fullName: true, email: true, hasLogin: true, emailVerified: true } },
        department: { select: { name: true } },
      },
    });
    // Not when the supervisor answered themselves, and only to a Verified supervisor.
    if (!jobCard?.supervisor || jobCard.supervisor.id === params.actorId || !isVerifiedStaff(jobCard.supervisor)) return;
    const technician = await prisma.user.findUnique({
      where: { id: params.technicianId },
      select: { fullName: true },
    });
    const orgContext = await getWorkshopOrgContext(jobCard.department?.name);
    const portalUrl = portalBaseUrl();

    await whatsAppToStaff({
      to: [jobCard.supervisor], key: 'staff_update', related: { type: 'JobCard', id: params.jobCardId },
      values: {
        what: params.response === 'ACCEPTED' ? `Assignment accepted on Job Card ${params.jobNumber}` : `Assignment declined on Job Card ${params.jobNumber}`,
        details: detailsLine([['Technician', technician?.fullName ?? 'Technician'], ['Customer', customerNameForStaffText(jobCard.customer)], ['Reason', params.rejectionReason]]),
        link: `${portalUrl}/workshop/job-cards/${params.jobCardId}`,
      },
    });
    await sendEmail(
      jobCard.supervisor.email,
      params.response === 'ACCEPTED'
        ? `Assignment accepted on Job Card ${params.jobNumber}`
        : `Assignment declined on Job Card ${params.jobNumber}`,
      renderTechnicianResponseEmail({
        response: params.response,
        supervisorName: jobCard.supervisor.fullName,
        jobNumber: params.jobNumber,
        customerName: customerNameForStaffText(jobCard.customer),
        technicianName: technician?.fullName ?? 'Technician',
        rejectionReason: params.rejectionReason,
        jobCardUrl: `${portalUrl}/workshop/job-cards/${params.jobCardId}`,
        logoUrl: `${portalUrl}/images/logo/email-logo.png`,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
        departmentName: orgContext.departmentName,
      }),
    );
  } catch (err) {
    logFailure('Failed to send technician response email to supervisor', params.jobNumber, err);
  }
}

/**
 * The technician's answer to an assignment: Accept, or Decline. The
 * technician answers for themselves; Front Desk (acting supervisor) or the MD
 * answers for any technician in one tap, most of whom have no login. The
 * job's history says who did it for whom ("Accepted by Mary for Musa").
 *
 * The compare-and-set looks for the job's technician, never the person
 * answering: answering for Musa must find Musa still assigned and still
 * waiting (this was the "assignment changed just now" error when the desk
 * answered for someone).
 */
export async function answerTechnicianAssignment(jobCardId: string, answer: AssignmentAnswer, reasonRaw?: string | null): Promise<{ line: string }> {
  const user = await requireUser();
  // The job must be one this person can see (its branch, as its technician, supervisor or cover).
  await authorizeOnJobCard('workshop.job_card.view', jobCardId, 'answerTechnicianAssignment');
  const job = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: { id: true, branchId: true, supervisorId: true, status: true, jobNumber: true, assignedTechnicianId: true, technicianAcceptanceStatus: true, assignedTechnician: { select: { id: true, fullName: true, email: true, hasLogin: true, emailVerified: true } } },
  });
  if (!job) throw new WorkshopActionError('Job Card not found.');
  const tech = job.assignedTechnician;
  if (!tech) throw new WorkshopActionError('No technician is assigned to this job.');
  if (['CLOSED', 'CHECKED_OUT', 'CANCELLED'].includes(job.status)) throw new WorkshopActionError('This Job Card is finished.');
  if (job.technicianAcceptanceStatus === 'ACCEPTED') throw new WorkshopActionError(`${tech.fullName} has already accepted this job.`);
  const own = tech.id === user.id;
  if (!own && !(await mayRunAssignment(job, user.id))) {
    return refuse('workshop.job.work', 'answerTechnicianAssignment', 'Only the technician, Front Desk or the MD can answer this assignment.');
  }
  const reason = (reasonRaw ?? '').replace(/\s+/g, ' ').trim().slice(0, REASON_MAX) || null;
  const actorName = (await prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true } }))?.fullName ?? 'Front Desk';
  const line = answerLine({ answer, byName: actorName, forName: own ? null : tech.fullName, reason });
  claimed(await prisma.jobCard.updateMany({
    where: { id: job.id, assignedTechnicianId: tech.id, technicianAcceptanceStatus: job.technicianAcceptanceStatus },
    data: answer === 'ACCEPTED'
      ? { technicianAcceptanceStatus: 'ACCEPTED', technicianRespondedAt: new Date(), technicianRejectionReason: null }
      // Declined: back to no technician, so someone else can be assigned; who declined and why stays on the job and in its history.
      : { assignedTechnicianId: null, technicianStaffId: null, technicianName: null, technicianAcceptanceStatus: null, technicianRespondedAt: new Date(), technicianRejectionReason: `${tech.fullName} declined${reason ? `: ${reason}` : ''}`.slice(0, 300) },
  }), 'This assignment changed just now — refresh the page to see who it is assigned to.');

  await writeAuditLog({
    userId: user.id,
    action: answer === 'ACCEPTED' ? 'assignment.accepted' : 'assignment.rejected',
    entityType: 'JobCard',
    entityId: job.id,
    metadata: { line, technician: tech.fullName, technicianId: tech.id, onBehalf: !own, ...(reason ? { reason } : {}) },
  });

  // Answered for them: a Verified technician is told by email; a staff record without a login hears it at the desk.
  if (!own) {
    emailColleaguesLater({
      branchId: job.branchId,
      userIds: [tech.id],
      exceptUserId: user.id,
      path: `/workshop/job-cards/${job.id}`,
      where: 'job_card.assignment_answered',
      notice: {
        subject: `${answer === 'ACCEPTED' ? 'Accepted' : 'Declined'} for you: Job Card ${job.jobNumber}`,
        heading: answer === 'ACCEPTED' ? 'A job was accepted for you' : 'A job was declined for you',
        intro: `${line} on Job Card ${job.jobNumber}.`,
        facts: [['Job Card', job.jobNumber]],
        status: { label: answer === 'ACCEPTED' ? 'Accepted' : 'Declined', tone: answer === 'ACCEPTED' ? 'success' : 'warning' },
        ctaLabel: 'Open the Job Card',
      },
    });
  }
  await notifySupervisorOfTechnicianResponse({ jobCardId: job.id, jobNumber: job.jobNumber, response: answer, technicianId: tech.id, rejectionReason: reason ?? undefined, actorId: user.id });
  return { line };
}

/** The technician (or Front Desk / the MD for them) accepts. */
export async function acceptTechnicianAssignment(jobCardId: string): Promise<void> {
  await answerTechnicianAssignment(jobCardId, 'ACCEPTED');
}

/** The technician (or Front Desk / the MD for them) declines, with a short reason if there is one. */
export async function rejectTechnicianAssignment(jobCardId: string, reason?: string | null): Promise<void> {
  await answerTechnicianAssignment(jobCardId, 'REJECTED', reason);
}

/** The staff records a technician can be picked from: active, with the Technician or Workshop Supervisor role (or no role set yet); a login is not needed. */
export async function listAssignableStaff(jobCardId: string): Promise<{ id: string; fullName: string; department: string | null; jobTitle: string | null; verified: boolean; employeeId: string | null }[]> {
  const job = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { branchId: true, supervisorId: true, assignedTechnicianId: true, createdById: true } });
  if (!job) return [];
  const user = await requireUser();
  // Fenced to the job's own branch (and so its organisation); a supervisor's reach is the jobs they supervise.
  if (!(await allows('workshop.technician.assign', { branchId: job.branchId, assigneeIds: [job.supervisorId, job.assignedTechnicianId], ownerIds: [job.createdById] }))) return [];
  if (!(await mayRunAssignment(job, user.id))) return [];
  const rows = await prisma.user.findMany({
    // The platform team is invisible to organisations; the role decides who is offered (lib/staff-roles.ts).
    where: { organisationId: (await organisationOfBranchId(job.branchId)) ?? '__none__', accountType: 'EMPLOYEE', isActive: true, erasedAt: null, binnedAt: null, NOT: { roles: { some: { role: { isSuperAdmin: true } } } }, ...technicianPickerWhere() },
    orderBy: { fullName: 'asc' },
    select: { id: true, fullName: true, email: true, employeeId: true, hasLogin: true, emailVerified: true, department: { select: { name: true } }, employeeProfile: { select: { jobTitle: true } } },
    take: 500,
  });
  return rows.map((r) => ({ id: r.id, fullName: r.fullName, department: r.department?.name ?? null, jobTitle: r.employeeProfile?.jobTitle ?? null, verified: isVerifiedStaff(r), employeeId: r.employeeId }));
}

/** The staff list for choosing the technician when a Job Card is opened (empty for someone who may not assign). */
export async function listStaffForNewJobCard(): Promise<{ id: string; fullName: string; department: string | null; jobTitle: string | null; verified: boolean; employeeId: string | null }[]> {
  await requireUser();
  const branchId = await getWorkshopBranchId().catch(() => null);
  // A supervisor opening a job supervises it, so their own reach counts here too.
  if (!branchId || !(await allows('workshop.technician.assign', { branchId, ownerIds: [(await getPrincipal()).userId] }))) return [];
  const org = (await getPrincipal()).organisationId;
  if (!org) return [];
  const rows = await prisma.user.findMany({
    // The platform team is invisible to organisations; the role decides who is offered (lib/staff-roles.ts).
    where: { organisationId: org, accountType: 'EMPLOYEE', isActive: true, erasedAt: null, binnedAt: null, NOT: { roles: { some: { role: { isSuperAdmin: true } } } }, ...technicianPickerWhere() },
    orderBy: { fullName: 'asc' },
    select: { id: true, fullName: true, email: true, employeeId: true, hasLogin: true, emailVerified: true, department: { select: { name: true } }, employeeProfile: { select: { jobTitle: true } } },
    take: 500,
  });
  return rows.map((r) => ({ id: r.id, fullName: r.fullName, department: r.department?.name ?? null, jobTitle: r.employeeProfile?.jobTitle ?? null, verified: isVerifiedStaff(r), employeeId: r.employeeId }));
}

/** People who can be assigned to a Job Card, with their role names shown. */
const WORKSHOP_HANDS = ['technician', 'workshop-supervisor'] as const;

export async function listTechnicianCandidates() {
  await requireUser();
  const select = { id: true, fullName: true, roles: { select: { role: { select: { name: true } } } } } as const;
  const hands = await prisma.user.findMany({
    // Technicians and supervisors (a supervisor can do anything a technician can).
    where: { isActive: true, ...(await orgWhere()), roles: { some: { role: { slug: { in: [...WORKSHOP_HANDS] } } } } },
    orderBy: { fullName: 'asc' },
    select,
  });
  if (hands.length) return hands;
  // Nobody holds the technician or supervisor role yet: the master administrator can take the job (lib/master-fallback.ts).
  const org = (await getPrincipal()).organisationId;
  return prisma.user.findMany({
    where: { isActive: true, roles: { some: { role: { isSuperAdmin: true } } }, ...(org ? { OR: [{ organisationId: org }, { organisationId: null }] } : {}) },
    orderBy: { fullName: 'asc' },
    select,
  });
}

// ---------------------------------------------------------------------------
// DASHBOARD
// ---------------------------------------------------------------------------

export async function getWorkshopDashboardCounts() {
  const [canViewJobs, canSeeCustomerRecords] = await Promise.all([
    allows('workshop.job_card.view'),
    Promise.all([allows('crm.view'), allows('crm.manage'), allows('workshop.customer.manage')]).then((xs) => xs.some(Boolean)),
  ]);
  if (!canViewJobs && !canSeeCustomerRecords) {
    await authorize('workshop.job_card.view', undefined, 'getWorkshopDashboardCounts');
  }

  const jobStats = canViewJobs
    ? await (async () => {
        const reach = await jobReach();
        const [activeJobCards, inWorkshop, servicesInWorkshop] = await Promise.all([
          prisma.jobCard.count({ where: { ...reach, ...jobCardActive() } }),
          prisma.jobCard.count({ where: { ...reach, ...jobCardInside() } }),
          prisma.vehicleService.count({ where: { ...reach, ...serviceInside() } }),
        ]);
        return { activeJobCards, inWorkshop, servicesInWorkshop };
      })()
    : { activeJobCards: null, inWorkshop: null, servicesInWorkshop: null };

  if (!canSeeCustomerRecords) {
    return { ...jobStats, totalCustomers: null, totalVehicles: null };
  }
  const customerFence = await orgWhere();
  const mine = (await onMyJobsOnly()) ?? {};
  const [totalCustomers, totalVehicles] = await Promise.all([
    prisma.customer.count({ where: { ...customerFence, ...mine } }),
    prisma.customerVehicle.count({ where: { customer: { ...customerFence, ...mine } } }),
  ]);
  return { ...jobStats, totalCustomers, totalVehicles };
}

// ---------------------------------------------------------------------------
// ESTIMATES: one per Job Card, with line items of type Store Part, External
// Part, External Job, Internal Job, Labour or Sundry.
//
// DRAFT: technician and supervisor build it; prices may be blank.
// SUBMITTED: every line must be priced (checked on submit).
// APPROVED: supervisor sign-off. MANAGER_APPROVED: the Manager's sign-off,
// after which the creator sends it to the customer.
// ---------------------------------------------------------------------------

export type EstimateLineItemType = 'STORE_PART' | 'EXTERNAL_PART' | 'EXTERNAL_JOB' | 'INTERNAL_JOB' | 'LABOUR' | 'SUNDRY';

/** Line type names for server-side error messages. The UI labels live in
 * the page component and can't be imported into a 'use server' file. */
const ESTIMATE_LINE_TYPE_DISPLAY: Record<EstimateLineItemType, string> = {
  STORE_PART: 'Store Part',
  EXTERNAL_PART: 'External Part',
  EXTERNAL_JOB: 'External Job',
  INTERNAL_JOB: 'Internal Job',
  LABOUR: 'Labour',
  SUNDRY: 'Sundry',
};

export type EstimateLineItemInput = {
  type: EstimateLineItemType;
  description: string;
  quantity: number;
  /** Optional while DRAFT; required by submitEstimateForValidation(). */
  unitPrice?: number;
  /** STORE_PART only: the generic part type requested (e.g. "Fuel Filter"),
   * which Store later matches to a catalogue Part. `description` is filled
   * from the type's name. */
  partTypeId?: string;
  /** Non-STORE_PART lines only. A Store Part's unit is set when Store matches it. */
  unitOfMeasure?: string;
};

/** Who may add to or edit an estimate: the assigned supervisor, the assigned
 * technician, or a Master Administrator. Every line records who entered or
 * last changed it. */
async function requireEstimateContributor(jobCard: {
  supervisorId: string | null;
  assignedTechnicianId: string | null;
  branchId: string;
}): Promise<{ id: string }> {
  const user = await requireUser();
  if (jobCard.supervisorId === user.id || jobCard.assignedTechnicianId === user.id) {
    return user;
  }
  if (await actsForAnyRole(jobCard.branchId)) {
    return user;
  }
  return refuse('workshop.estimate.edit', 'requireEstimateContributor', 
    'Only the assigned supervisor or the assigned technician can work on this estimate.',
  );
}

/** Who may set the price on a line type. Nobody who may not see money
 * (workshop.job_card.money): no money for technicians, so the supervisor
 * prices their lines. With money, an assigned technician may price what they
 * sourced outside (EXTERNAL_PART, EXTERNAL_JOB); Store parts, labour and
 * sundry are priced by the supervisor. Checked only when a price is being set. */
async function requirePricingAuthority(
  type: EstimateLineItemType,
  jobCard: { supervisorId: string | null; assignedTechnicianId: string | null; branchId: string },
  userId: string,
): Promise<void> {
  if (!(await allows('workshop.job_card.money'))) {
    return refuse('workshop.job_card.money', 'requirePricingAuthority', 'Prices are set by the supervisor: give the description and the quantity, and they price the line.');
  }
  if (await actsForAnyRole(jobCard.branchId)) return;
  if (userId === jobCard.supervisorId) return;
  const technicianPriceableTypes: EstimateLineItemType[] = ['EXTERNAL_PART', 'EXTERNAL_JOB'];
  if (userId === jobCard.assignedTechnicianId && technicianPriceableTypes.includes(type)) return;
  return refuse('workshop.estimate.edit', 'requirePricingAuthority', 
    type === 'EXTERNAL_PART' || type === 'EXTERNAL_JOB'
      ? 'Only the assigned technician or supervisor can set a price for an external part or job.'
      : 'Only the assigned supervisor can set a price for this line — the technician can add the description and quantity, but not the price.',
  );
}

export async function getJobCardEstimate(jobCardId: string) {
  await requireUser();
  await seeJobCard(jobCardId, 'getJobCardEstimate');
  const estimate = await prisma.estimate.findUnique({
    where: { jobCardId },
    include: {
      lineItems: {
        orderBy: estimateLineOrder(),
        include: {
          enteredBy: { select: { fullName: true } },
          partType: { select: { name: true, category: { select: { name: true } } } },
          matchedPart: { select: { name: true, sellingPrice: true, baseUnitOfMeasure: true } },
        },
      },
      approvedBy: { select: { fullName: true } },
      managerApprovedBy: { select: { fullName: true } },
      matchingRequestedBy: { select: { fullName: true } },
      customerApprovedByStaff: { select: { fullName: true } },
      // Stage 4: the revisions (extra work found), newest first, for the Job Card's estimate box.
      revisions: { select: { id: true, number: true, status: true, reason: true }, orderBy: { number: 'desc' } },
    },
  });
  return (await allows('workshop.job_card.money')) ? estimate : withoutEstimatePrices(estimate);
}

/** The estimate written before the supervisor approved the Job Card: recorded once per job (who and when). */
async function noteEstimateBeforeApproval(jobCardId: string, userId: string): Promise<void> {
  const organisationId = await organisationOfJobCard(jobCardId);
  await prisma.$transaction(async (tx) => {
    await lockExisting(tx, 'jobCard', [jobCardId], 'Job Card not found.');
    if (await continuedBefore(tx, jobCardId, 'no-supervisor-approval')) return;
    await recordSkip(tx, { kind: 'no-supervisor-approval', userId, organisationId, jobCardId });
  });
}

/** Adds a line, creating the estimate on first use. Only on a Job Card its
 * supervisor has approved. `amount` is always computed here from
 * quantity × unitPrice (null while the price is blank), never taken from
 * the client. */
export async function addEstimateLineItem(jobCardId: string, input: EstimateLineItemInput): Promise<void> {
  // A Store Part line's description comes from its PartType below, not from
  // the client. Other line types need a non-empty description.
  let description = input.description.trim();
  // Store Part lines need the Store; with the Store switched off (the D'Phoenix
  // Autocare edition) parts are added as External Part lines and priced here.
  if (input.type === 'STORE_PART' && !moduleIsOn('inventory')) {
    throw new WorkshopActionError('Store Part lines are not used here. Add the part as an External Part line with its price.');
  }
  if (input.type !== 'STORE_PART' && !description) {
    throw new WorkshopActionError('A description is required for this line item.');
  }
  if (!Number.isFinite(input.quantity) || input.quantity <= 0) {
    throw new WorkshopActionError('Quantity must be a positive number.');
  }
  if (input.unitPrice !== undefined && (!Number.isFinite(input.unitPrice) || input.unitPrice < 0)) {
    throw new WorkshopActionError('Unit price must be zero or a positive number.');
  }

  const jobCard = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: { branchId: true, supervisorId: true, assignedTechnicianId: true, jobNumber: true, approvalStatus: true },
  });
  if (!jobCard) {
    throw new WorkshopActionError('Job Card not found.');
  }
  const contributor = await requireEstimateContributor(jobCard);
  // Flexible but documented: the estimate can be written before the supervisor approves the Job Card; the job shows
  // "Supervisor has not approved", and the first time it is recorded for the MD's page. The approver is still never the preparer.
  if (jobCard.approvalStatus !== 'APPROVED') await noteEstimateBeforeApproval(jobCardId, contributor.id);

  const estimate = await prisma.estimate.upsert({
    where: { jobCardId },
    update: {},
    create: { jobCardId, createdById: contributor.id },
    select: { id: true, status: true, lineItems: { select: { type: true } } },
  });
  if (estimate.status !== 'DRAFT') {
    throw new WorkshopActionError('This estimate has already been submitted and can no longer have lines added — edit an existing line instead.');
  }
  // Only Sundry is limited to one line; Labour can have several (e.g.
  // "Labour for Service" and "Labour for Brake").
  const cappedTypes: EstimateLineItemType[] = ['SUNDRY'];
  if (cappedTypes.includes(input.type) && estimate.lineItems.some((li: { type: string }) => li.type === input.type)) {
    throw new WorkshopActionError(
      `A ${ESTIMATE_LINE_TYPE_DISPLAY[input.type]} line already exists on this estimate — edit it instead of adding another.`,
    );
  }
  if (input.unitPrice !== undefined) {
    // A Store Part price only comes from Store matching
    // (matchEstimateStorePartLine), never typed here, even by a supervisor.
    if (input.type === 'STORE_PART') {
      throw new WorkshopActionError('A Store Part line is priced when Store matches it to a catalogue part, not typed in.');
    }
    await requirePricingAuthority(input.type, jobCard, contributor.id);
  }
  // The part type can't be filled in later the way a price can, so it is
  // required when the line is added.
  if (input.type === 'STORE_PART' && !input.partTypeId) {
    throw new WorkshopActionError('A Store Part line must specify which Part Type is needed.');
  }
  if (input.type === 'STORE_PART' && input.partTypeId) {
    // Description from the PartType, not from the client.
    const partType = await prisma.partType.findUnique({ where: { id: input.partTypeId }, select: { name: true } });
    if (!partType) {
      throw new WorkshopActionError('That Part Type no longer exists.');
    }
    description = partType.name;
  }
  if (input.type === 'STORE_PART' && input.unitOfMeasure) {
    // A Store Part's unit comes from the matched part, never from here.
    throw new WorkshopActionError('A Store Part line\'s unit is set automatically once Store matches it, not entered directly.');
  }

  const amount = input.unitPrice !== undefined ? Math.round(input.quantity * input.unitPrice * 100) / 100 : null;

  await withEstimateUnchanged(estimate.id, 'DRAFT', (tx) => tx.estimateLineItem.create({
    data: {
      estimateId: estimate.id,
      type: input.type,
      description,
      quantity: input.quantity,
      unitPrice: input.unitPrice ?? null,
      amount,
      enteredById: contributor.id,
      partTypeId: input.type === 'STORE_PART' ? input.partTypeId : null,
      unitOfMeasure: input.type === 'STORE_PART' ? null : input.unitOfMeasure?.trim() || null,
    },
  }));

  await writeAuditLog({
    userId: contributor.id,
    action: 'estimate.line_item_added',
    entityType: 'JobCard',
    entityId: jobCardId,
    metadata: { type: input.type, description, quantity: input.quantity, unitPrice: input.unitPrice, amount },
  });
}

export type EstimateLineItemUpdateInput = {
  description: string;
  quantity: number;
  unitPrice?: number;
  /** Non-STORE_PART lines only (as in EstimateLineItemInput). */
  unitOfMeasure?: string;
};

/** Edits a line's description, quantity and/or price. Allowed while DRAFT or
 * SUBMITTED (the supervisor may correct a submitted estimate); locked once
 * approved. */
export async function updateEstimateLineItem(lineItemId: string, input: EstimateLineItemUpdateInput): Promise<void> {
  const description = input.description.trim();
  if (!description) {
    throw new WorkshopActionError('A description is required for this line item.');
  }
  if (!Number.isFinite(input.quantity) || input.quantity <= 0) {
    throw new WorkshopActionError('Quantity must be a positive number.');
  }
  if (input.unitPrice !== undefined && (!Number.isFinite(input.unitPrice) || input.unitPrice < 0)) {
    throw new WorkshopActionError('Unit price must be zero or a positive number.');
  }

  const lineItem = await prisma.estimateLineItem.findUnique({
    where: { id: lineItemId },
    select: {
      type: true,
      estimateId: true,
      matchedPartId: true,
      discountAmount: true,
      quantity: true,
      exactQuantity: true,
      unitPrice: true,
      matchedPart: { select: { sellingPrice: true, name: true } },
      estimate: {
        select: {
          jobCardId: true,
          status: true,
          jobCard: { select: { branchId: true, supervisorId: true, assignedTechnicianId: true } },
        },
      },
    },
  });
  if (!lineItem) {
    throw new WorkshopActionError('Estimate line item not found.');
  }
  // Once the supervisor has approved it, the Manager decides on exactly what
  // the supervisor saw; no edits in between (same rule as Vehicle Service).
  if (lineItem.estimate.status === 'MANAGER_APPROVED' || lineItem.estimate.status === 'APPROVED') {
    throw new WorkshopActionError(lineItem.estimate.status === 'APPROVED'
      ? 'This estimate has been approved by the supervisor and is waiting for the Manager — it can no longer be edited. Ask the Manager to send it back if it needs changing.'
      : 'This estimate has already been approved by the manager and can no longer be edited.');
  }
  // Stage 6: a line with a Purchase Request keeps its selling price.
  if ((input.quantity !== lineQuantity(lineItem) || (input.unitPrice !== undefined && input.unitPrice !== (lineItem.unitPrice === null ? null : Number(lineItem.unitPrice)))) && (await lockedLineIds([lineItemId])).size) {
    throw new WorkshopActionError(PRICE_LOCKED);
  }
  const editor = await requireEstimateContributor(lineItem.estimate.jobCard);
  if (input.unitPrice !== undefined) {
    if (lineItem.type === 'STORE_PART') {
      throw new WorkshopActionError('A Store Part line is priced when Store matches it to a catalogue part, not typed in.');
    }
    await requirePricingAuthority(lineItem.type, lineItem.estimate.jobCard, editor.id);
  }
  if (input.unitOfMeasure !== undefined && lineItem.type === 'STORE_PART') {
    throw new WorkshopActionError('A Store Part line\'s unit is set automatically once Store matches it, not entered directly.');
  }

  // While the estimate is open, a matched Store Part line follows the part's
  // current selling price; changing the quantity reprices without re-matching.
  let unitPrice = input.unitPrice;
  let amount: number | null = input.unitPrice !== undefined ? Math.round(input.quantity * input.unitPrice * 100) / 100 : null;
  if (lineItem.type === 'STORE_PART' && lineItem.matchedPartId) {
    if (lineItem.matchedPart?.sellingPrice === null || lineItem.matchedPart?.sellingPrice === undefined) {
      throw new WorkshopActionError(`${lineItem.matchedPart?.name ?? 'This Part'} no longer has a selling price set — set one before this line can be updated.`);
    }
    unitPrice = Number(lineItem.matchedPart.sellingPrice);
    amount = Math.round(input.quantity * unitPrice * 100) / 100;
  }

  await withEstimateUnchanged(lineItem.estimateId, lineItem.estimate.status, (tx) => tx.estimateLineItem.update({
    where: { id: lineItemId },
    data: {
      description,
      quantity: input.quantity,
      // The whole quantity typed here is the line's quantity now.
      exactQuantity: null,
      unitPrice: unitPrice ?? null,
      amount,
      // A line made cheaper keeps its discount no larger than itself.
      ...(lineItem.discountAmount !== null && amount !== null && Number(lineItem.discountAmount) > amount ? { discountAmount: amount > 0 ? amount : null } : {}),
      ...(lineItem.type !== 'STORE_PART' ? { unitOfMeasure: input.unitOfMeasure?.trim() || null } : {}),
    },
  }));

  await writeAuditLog({
    userId: editor.id,
    action: 'estimate.line_item_updated',
    entityType: 'JobCard',
    entityId: lineItem.estimate.jobCardId,
    metadata: { type: lineItem.type, description, quantity: input.quantity, unitPrice, amount },
  });
}

/** Whoever entered a line, the assigned supervisor, or a Master
 * Administrator may remove it. Locked once approved. */
export async function deleteEstimateLineItem(lineItemId: string): Promise<void> {
  const lineItem = await prisma.estimateLineItem.findUnique({
    where: { id: lineItemId },
    select: {
      enteredById: true,
      description: true,
      estimateId: true,
      estimate: {
        select: {
          jobCardId: true,
          status: true,
          jobCard: { select: { branchId: true, supervisorId: true } },
        },
      },
    },
  });
  if (!lineItem) {
    throw new WorkshopActionError('Estimate line item not found.');
  }
  // Once the supervisor has approved it, the Manager decides on exactly what
  // the supervisor saw; no edits in between (same rule as Vehicle Service).
  if (lineItem.estimate.status === 'MANAGER_APPROVED' || lineItem.estimate.status === 'APPROVED') {
    throw new WorkshopActionError(lineItem.estimate.status === 'APPROVED'
      ? 'This estimate has been approved by the supervisor and is waiting for the Manager — it can no longer be edited. Ask the Manager to send it back if it needs changing.'
      : 'This estimate has already been approved by the manager and can no longer be edited.');
  }
  if ((await lockedLineIds([lineItemId])).size) throw new WorkshopActionError(PRICE_LOCKED);
  const user = await requireUser();
  const isOwnEntry = lineItem.enteredById === user.id;
  const isSupervisor = lineItem.estimate.jobCard.supervisorId === user.id;
  const isMasterAdmin = await actsForAnyRole(lineItem.estimate.jobCard.branchId);
  if (!isOwnEntry && !isSupervisor && !isMasterAdmin) {
    return refuse('workshop.estimate.edit', 'deleteEstimateLineItem', 'Only whoever entered this line or the assigned supervisor can remove it.');
  }

  await withEstimateUnchanged(lineItem.estimateId, lineItem.estimate.status, (tx) => tx.estimateLineItem.delete({ where: { id: lineItemId } }));

  await writeAuditLog({
    userId: user.id,
    action: 'estimate.line_item_removed',
    entityType: 'JobCard',
    entityId: lineItem.estimate.jobCardId,
    metadata: { description: lineItem.description },
  });
}

const DISCOUNT_EDITABLE = ['DRAFT', 'SUBMITTED'] as const;
const discountLockedMessage = (status: string) => status === 'APPROVED'
  ? 'This estimate is waiting for the Manager — discounts can no longer change. Ask the Manager to send it back if it needs changing.'
  : 'This estimate has already been approved by the manager — discounts can no longer change.';
const nairaText = (value: number) => `₦${value.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** A discount amount as typed: two decimals, never negative. */
function cleanDiscount(amount: number): number {
  if (!Number.isFinite(amount) || amount < 0) throw new WorkshopActionError('Enter a discount of zero or more.');
  return Math.round(amount * 100) / 100;
}

/**
 * A discount on one estimate line, with the reason. Only lines the customer
 * pays (a goodwill or internal line is already free to them), by whoever may
 * price that line, while the estimate is a draft or with its supervisor.
 * Never more than the line's amount; 0 removes it. Audited.
 */
export async function setEstimateLineDiscount(lineItemId: string, amount: number, reason: string): Promise<void> {
  const discount = cleanDiscount(amount);
  const why = reason.trim().slice(0, 300);
  const line = await prisma.estimateLineItem.findUnique({
    where: { id: lineItemId },
    select: { type: true, description: true, amount: true, billTo: true, discountAmount: true, estimateId: true, estimate: { select: { jobCardId: true, status: true, jobCard: { select: { branchId: true, supervisorId: true, assignedTechnicianId: true } } } } },
  });
  if (!line) throw new WorkshopActionError('Estimate line item not found.');
  if (!(DISCOUNT_EDITABLE as readonly string[]).includes(line.estimate.status)) throw new WorkshopActionError(discountLockedMessage(line.estimate.status));
  if ((await lockedLineIds([lineItemId])).size) throw new WorkshopActionError(PRICE_LOCKED);
  const editor = await requireEstimateContributor(line.estimate.jobCard);
  await requirePricingAuthority(line.type, line.estimate.jobCard, editor.id);
  if (!isCustomerLine(line)) throw new WorkshopActionError('This line is not charged to the customer, so there is nothing to discount.');
  if (line.amount === null) throw new WorkshopActionError('Price this line before giving a discount on it.');
  if (discount > Number(line.amount)) throw new WorkshopActionError(`A discount can't be more than the line itself (${nairaText(Number(line.amount))}).`);
  if (discount > 0 && !why) throw new WorkshopActionError('Give the reason for this discount.');
  await withEstimateUnchanged(line.estimateId, line.estimate.status as 'DRAFT' | 'SUBMITTED', (tx) => tx.estimateLineItem.update({ where: { id: lineItemId }, data: { discountAmount: discount > 0 ? discount : null } }));
  await writeAuditLog({
    userId: editor.id,
    action: discount > 0 ? 'estimate.line_discount_set' : 'estimate.line_discount_removed',
    entityType: 'JobCard',
    entityId: line.estimate.jobCardId,
    metadata: { description: line.description, from: line.discountAmount === null ? null : Number(line.discountAmount), to: discount > 0 ? discount : null, reason: why || undefined },
  });
}

/**
 * A discount on the whole estimate (taken off the customer's subtotal), with
 * the reason. Whoever works on the estimate may set it while it is a draft
 * or with its supervisor; never more than the subtotal. Above the
 * organisation's limit (Billing & tax) — or any discount, with no limit set —
 * the Manager approves it in the same step as the estimate's final approval.
 * Every change clears an earlier approval. 0 removes it. Audited.
 */
export async function setEstimateDiscount(jobCardId: string, amount: number, reason: string): Promise<void> {
  const discount = cleanDiscount(amount);
  const why = reason.trim().slice(0, 300);
  const jobCard = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: { branchId: true, supervisorId: true, assignedTechnicianId: true, estimate: { select: { id: true, status: true, discountAmount: true, discountReason: true, lineItems: ESTIMATE_TOTALS_SELECT.lineItems } }, ...JOB_CARD_BILLING_SELECT },
  });
  if (!jobCard?.estimate) throw new WorkshopActionError('This Job Card has no estimate yet.');
  const estimate = jobCard.estimate;
  if (!(DISCOUNT_EDITABLE as readonly string[]).includes(estimate.status)) throw new WorkshopActionError(discountLockedMessage(estimate.status));
  const editor = await requireEstimateContributor(jobCard);
  if (discount > 0 && !why) throw new WorkshopActionError('Give the reason for this discount.');
  const t = jobCardTotals({ lineItems: estimate.lineItems }, billingOf(jobCard));
  if (discount > t.subtotal) throw new WorkshopActionError(`A discount can't be more than the customer's subtotal (${nairaText(t.subtotal)}).`);
  const needsManager = discountNeedsManager({ subtotal: t.subtotal, discountAmount: discount }, billingOf(jobCard).discountApprovalPercent);
  await withEstimateUnchanged(estimate.id, estimate.status as 'DRAFT' | 'SUBMITTED', (tx) => tx.estimate.update({
    where: { id: estimate.id },
    data: { discountAmount: discount > 0 ? discount : null, discountReason: discount > 0 ? why : null, discountApprovedById: null, discountApprovedAt: null },
  }));
  await writeAuditLog({
    userId: editor.id,
    action: discount > 0 ? 'estimate.discount_set' : 'estimate.discount_removed',
    entityType: 'JobCard',
    entityId: jobCardId,
    metadata: {
      from: estimate.discountAmount === null ? null : Number(estimate.discountAmount),
      to: discount > 0 ? discount : null,
      reason: why || undefined,
      percentOfSubtotal: discountPercent({ subtotal: t.subtotal, discountAmount: discount }),
      needsManager,
    },
  });
}

/**
 * The estimate screen's description suggestions: the lines written before
 * at this organisation's workshops (the newest few thousand), one per
 * description, the most used first, each with the type, unit and unit price
 * it was last saved with. For the people who may work on this estimate (the
 * same check as saveEstimate), and only ever their own organisation's lines.
 */
export async function estimateLineSuggestions(jobCardId: string): Promise<LineSuggestion[]> {
  const jobCard = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: { branchId: true, supervisorId: true, assignedTechnicianId: true },
  });
  if (!jobCard) throw new WorkshopActionError('Job Card not found.');
  await requireEstimateContributor(jobCard);
  const organisationId = await organisationOfBranchId(jobCard.branchId);
  if (!organisationId || !(await inMyOrganisation(organisationId))) return [];
  const rows = await prisma.estimateLineItem.findMany({
    where: { type: { not: 'STORE_PART' }, estimate: { jobCard: { branch: { businessUnit: { organisationId } } } } },
    orderBy: { createdAt: 'desc' },
    take: 3000,
    select: { description: true, type: true, unitOfMeasure: true, unitPrice: true },
  });
  // Someone who may not see money is offered what was written before, never what it cost.
  const money = await allows('workshop.job_card.money');
  return pastLineSuggestions(rows.map((r) => ({ ...r, unitPrice: !money || r.unitPrice === null ? null : Number(r.unitPrice) })), MAX_SUGGESTIONS);
}

/**
 * Saves the whole estimate as it stands on the entry screen, in one step:
 * the lines (added, changed and removed), the discount with its reason, VAT
 * on or off for this estimate, and the vehicle's mileage at check-in. Only
 * what changed is written, checked and recorded.
 *
 * The workshop's rules are the same as for one line at a time: a Job Card
 * its supervisor has approved; the people working on the estimate; a price
 * only from someone who may price that kind of line; new lines only while
 * the estimate is a draft; nothing once it is approved. Every amount is
 * worked out here from quantity × unit price, never taken from the screen.
 * Store Part lines are the Store's and are left as they are.
 */
export async function saveEstimate(jobCardId: string, raw: unknown): Promise<{ lines: number; total: number; ids: string[] }> {
  let entry;
  try {
    entry = cleanEntry(raw);
  } catch (err) {
    if (err instanceof EstimateEntryError) throw new WorkshopActionError(err.message);
    throw err;
  }
  const jobCard = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      branchId: true, supervisorId: true, assignedTechnicianId: true, approvalStatus: true, mileageAtCheckIn: true, status: true,
      estimate: { select: { id: true, status: true, discountAmount: true, discountReason: true, vatExempt: true, lineItems: { select: { id: true, type: true, description: true, quantity: true, exactQuantity: true, unitPrice: true, amount: true, unitOfMeasure: true, discountAmount: true, billTo: true, enteredById: true, section: true, position: true } } } },
      ...JOB_CARD_BILLING_SELECT,
    },
  });
  if (!jobCard) throw new WorkshopActionError('Job Card not found.');
  const editor = await requireEstimateContributor(jobCard);
  if (jobCard.approvalStatus !== 'APPROVED') await noteEstimateBeforeApproval(jobCardId, editor.id);
  const status = jobCard.estimate?.status ?? 'DRAFT';
  if (status === 'APPROVED' || status === 'MANAGER_APPROVED') {
    throw new WorkshopActionError(status === 'APPROVED'
      ? 'This estimate has been approved by the supervisor and is waiting for the Manager — it can no longer be edited. Ask the Manager to send it back if it needs changing.'
      : 'This estimate has already been approved by the manager and can no longer be edited.');
  }
  const settings = billingOf(jobCard);
  const existing = jobCard.estimate?.lineItems ?? [];
  // Someone who may not see money is never shown a saved price, so their screen sends none back for it: a blank
  // price, the discount and the VAT choice on their form mean "leave as it is", not "clear it".
  if (!(await allows('workshop.job_card.money'))) {
    const saved = new Map(existing.map((l) => [l.id, l.unitPrice === null ? null : Number(l.unitPrice)]));
    entry = {
      ...entry,
      lines: entry.lines.map((l) => (l.id && l.unitPrice === null && saved.get(l.id) != null ? { ...l, unitPrice: saved.get(l.id) ?? null } : l)),
      discountAmount: jobCard.estimate?.discountAmount == null ? 0 : Number(jobCard.estimate.discountAmount),
      discountReason: jobCard.estimate?.discountReason ?? '',
      vatOn: !(jobCard.estimate?.vatExempt ?? false),
    };
  }
  const mine: SavedLine[] = existing.filter((l) => l.type !== 'STORE_PART').map((l) => ({ id: l.id, type: l.type, description: l.description, quantity: lineQuantity(l), unitPrice: l.unitPrice === null ? null : Number(l.unitPrice), unitOfMeasure: l.unitOfMeasure }));
  const diff = diffLines(mine, entry.lines);
  // Each line's heading and place on the estimate, as shown on the screen (nothing to do with what is charged).
  const placement = placementChanges(existing.filter((l) => l.type !== 'STORE_PART'), entry.lines);
  const savedSection = new Map(existing.map((l) => [l.id, l.section ?? null]));
  const regrouped = placement.filter((p) => savedSection.get(p.id) !== p.section).length;
  if (diff.unknownIds.length > 0) throw new WorkshopActionError('This estimate was changed by someone else — refresh the page and enter your changes again.');
  // Stage 6: a line with a Purchase Request keeps its selling price (no new quantity, price or kind; not removed).
  const lockBreak = priceLockRefusal(diff.changed, diff.removed, await lockedLineIds([...diff.changed.map((c) => c.before.id), ...diff.removed.map((l) => l.id)]));
  if (lockBreak) throw new WorkshopActionError(lockBreak);
  if (diff.added.length > 0 && status !== 'DRAFT') {
    throw new WorkshopActionError('This estimate has already been submitted and can no longer have lines added — edit an existing line instead.');
  }
  // Who may price what (a technician prices only what they sourced outside).
  for (const l of diff.added) if (l.unitPrice !== null) await requirePricingAuthority(l.type, jobCard, editor.id);
  for (const c of diff.changed) if (c.after.unitPrice !== null && (c.priceChanged || c.before.type !== c.after.type)) await requirePricingAuthority(c.after.type, jobCard, editor.id);
  // Removing a line: whoever entered it, the supervisor, or a person who may act for any role.
  if (diff.removed.length > 0 && jobCard.supervisorId !== editor.id && !(await actsForAnyRole(jobCard.branchId))) {
    const enteredBy = new Map(existing.map((l) => [l.id, l.enteredById]));
    if (diff.removed.some((l) => enteredBy.get(l.id) !== editor.id)) {
      return refuse('workshop.estimate.edit', 'saveEstimate', 'Only whoever entered a line or the assigned supervisor can remove it.');
    }
  }
  const currentDiscount = jobCard.estimate?.discountAmount == null ? 0 : Number(jobCard.estimate.discountAmount);
  const discountChanged = currentDiscount !== entry.discountAmount || (entry.discountAmount > 0 && (jobCard.estimate?.discountReason ?? '') !== entry.discountReason);
  // The discount is checked against what the customer pays after this save
  // (lines not charged to the customer never count).
  const freeIds = new Set(existing.filter((l) => !isCustomerLine(l)).map((l) => l.id));
  const charged = entry.lines.filter((l) => !l.id || !freeIds.has(l.id));
  const totals = entryTotals({ lines: charged, discountAmount: entry.discountAmount, vatOn: entry.vatOn }, settings);
  if (entry.discountAmount > totals.subtotal) throw new WorkshopActionError(`A discount can't be more than the customer's subtotal (${nairaText(totals.subtotal)}).`);
  const vatExempt = settings.vatEnabled ? !entry.vatOn : (jobCard.estimate?.vatExempt ?? false);
  const vatChanged = vatExempt !== (jobCard.estimate?.vatExempt ?? false);
  const mileageChanged = entry.mileage !== null && entry.mileage !== jobCard.mileageAtCheckIn;
  const nothingElse = diff.added.length + diff.changed.length + diff.removed.length === 0 && !discountChanged && !vatChanged && !mileageChanged;
  if (nothingElse && placement.length === 0) {
    return { lines: entry.lines.length, total: totals.total, ids: entry.lines.map((l) => l.id ?? '') };
  }

  const estimate = jobCard.estimate ?? await prisma.estimate.upsert({ where: { jobCardId }, update: {}, create: { jobCardId, createdById: editor.id }, select: { id: true } });
  const savedDiscount = new Map(existing.map((l) => [l.id, l.discountAmount === null ? null : Number(l.discountAmount)]));
  const newIds = new Map<object, string>();
  await withEstimateUnchanged(estimate.id, status, async (tx) => {
    for (const l of diff.removed) await tx.estimateLineItem.delete({ where: { id: l.id } });
    const placed = new Map(placement.map((p) => [p.id, { section: p.section, position: p.position }]));
    for (const c of diff.changed) {
      const amount = lineTotal(c.after);
      const lineDiscount = savedDiscount.get(c.before.id) ?? null;
      await tx.estimateLineItem.update({
        where: { id: c.before.id },
        data: {
          type: c.after.type, description: c.after.description, quantity: wholeQuantity(c.after.quantity), exactQuantity: c.after.quantity, unitPrice: c.after.unitPrice, amount,
          unitOfMeasure: c.after.unitOfMeasure ?? null,
          ...(placed.get(c.before.id) ?? {}),
          // A line discount never stays above the line.
          ...(lineDiscount !== null && (amount === null || lineDiscount > amount) ? { discountAmount: amount !== null && amount > 0 ? amount : null } : {}),
        },
      });
      placed.delete(c.before.id);
    }
    // Moved, or under another heading, and nothing else changed.
    for (const [id, data] of placed) await tx.estimateLineItem.update({ where: { id }, data });
    for (const l of diff.added) {
      const made = await tx.estimateLineItem.create({
        data: { estimateId: estimate.id, type: l.type, description: l.description, quantity: wholeQuantity(l.quantity), exactQuantity: l.quantity, unitPrice: l.unitPrice, amount: lineTotal(l), unitOfMeasure: l.unitOfMeasure ?? null, section: l.section ?? null, position: entry.lines.indexOf(l), enteredById: editor.id },
        select: { id: true },
      });
      newIds.set(l, made.id);
    }
    if (discountChanged || vatChanged) {
      await tx.estimate.update({
        where: { id: estimate.id },
        data: {
          // A changed discount is a new discount: an earlier approval of it no longer stands.
          ...(discountChanged ? { discountAmount: entry.discountAmount > 0 ? entry.discountAmount : null, discountReason: entry.discountAmount > 0 ? entry.discountReason : null, discountApprovedById: null, discountApprovedAt: null } : {}),
          // "No VAT on this estimate" holds the rate at 0 from now on; switching it back leaves the organisation's setting to apply.
          ...(vatChanged ? { vatExempt, vatRate: vatExempt ? 0 : null } : {}),
        },
      });
    }
    if (mileageChanged) await tx.jobCard.update({ where: { id: jobCardId }, data: { mileageAtCheckIn: entry.mileage } });
  });

  // Lines given their places for the first time (saved before places existed) are not worth a history entry on their own.
  if (nothingElse && regrouped === 0) return { lines: entry.lines.length, total: totals.total, ids: entry.lines.map((l) => l.id ?? newIds.get(l) ?? '') };
  const brief = (l: { type: string; description: string; quantity: number; unitPrice: number | null }) => ({ type: ENTRY_TYPE_LABEL[l.type as EntryType] ?? l.type, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice });
  await writeAuditLog({
    userId: editor.id,
    action: 'estimate.saved',
    entityType: 'JobCard',
    entityId: jobCardId,
    metadata: {
      ...(diff.added.length ? { added: diff.added.map(brief) } : {}),
      ...(diff.changed.length ? { changed: diff.changed.map((c) => ({ from: brief(c.before), to: brief(c.after) })) } : {}),
      ...(diff.removed.length ? { removed: diff.removed.map(brief) } : {}),
      ...(discountChanged ? { discount: { from: currentDiscount || null, to: entry.discountAmount || null, reason: entry.discountReason || undefined, needsManager: discountNeedsManager({ subtotal: totals.subtotal, discountAmount: entry.discountAmount }, settings.discountApprovalPercent) } } : {}),
      ...(vatChanged ? { vat: vatExempt ? 'No VAT on this estimate' : 'VAT charged' } : {}),
      ...(mileageChanged ? { mileage: { from: jobCard.mileageAtCheckIn, to: entry.mileage } } : {}),
      ...(regrouped > 0 ? { sections: [...new Set(entry.lines.map((l) => l.section).filter((t): t is string => Boolean(t)))] } : {}),
      lines: entry.lines.length,
      total: totals.total,
    },
  });
  return { lines: entry.lines.length, total: totals.total, ids: entry.lines.map((l) => l.id ?? newIds.get(l) ?? '') };
}

/**
 * The one-person workshop: the person running the job finishes the
 * estimate's checks in one step — what the technician submits, the
 * supervisor validates and the manager finally approves. Every line must be
 * priced; the VAT is fixed now; a discount is theirs to approve.
 *
 * With "The MD approves estimates" switched on (Organisation → How the
 * workshop runs), anyone but the Owner / MD stops one step short: the
 * estimate waits for the MD, who is told.
 */
export async function approveEstimateAlone(jobCardId: string): Promise<{ waitingForMd: boolean }> {
  await refuseDuringAssist('approveEstimateAlone');
  const estimate = await prisma.estimate.findUnique({
    where: { jobCardId },
    select: {
      id: true, status: true, discountAmount: true, discountApprovedAt: true, vatExempt: true, vatRate: true,
      lineItems: { select: { amount: true, billTo: true, discountAmount: true, unitPrice: true, description: true } },
      jobCard: { select: { branchId: true, jobNumber: true, supervisorId: true, assignedTechnicianId: true, branch: { select: { businessUnit: { select: { organisation: { select: BILLING_SETTINGS_SELECT } } } } } } },
    },
  });
  if (!estimate) throw new WorkshopActionError('This Job Card has no estimate yet. Add its lines and save first.');
  const user = await requireUser();
  await authorize('workshop.job.run_alone', { branchId: estimate.jobCard.branchId }, 'approveEstimateAlone');
  if (estimate.status === 'MANAGER_APPROVED') throw new WorkshopActionError('This estimate is already approved.');
  if (estimate.lineItems.length === 0) throw new WorkshopActionError('Add at least one line before approving the estimate.');
  const unpriced = estimate.lineItems.filter((l) => l.unitPrice === null);
  if (unpriced.length > 0) throw new WorkshopActionError(`Every line needs a price before the estimate is approved. No price yet: ${unpriced.slice(0, 3).map((l) => l.description).join('; ')}${unpriced.length > 3 ? '…' : ''}.`);
  const settings = estimate.jobCard.branch.businessUnit.organisation;
  const p = await getPrincipal();

  if (!givesFinalEstimateWord(p, settings.estimateNeedsMdApproval)) {
    // The usual steps, up to the Manager's: the MD gives the final word.
    if (estimate.status === 'DRAFT') await submitEstimateForValidation(jobCardId);
    if (estimate.status !== 'APPROVED') await approveEstimate(jobCardId);
    return { waitingForMd: true };
  }

  const totals = jobCardTotals(estimate, settings);
  const now = new Date();
  const discountNow = !estimate.discountApprovedAt && discountNeedsManager(totals, settings.discountApprovalPercent);
  claimed(await prisma.estimate.updateMany({
    // Only from the state this person saw, with the discount they saw.
    where: { id: estimate.id, status: estimate.status, discountAmount: estimate.discountAmount },
    data: {
      status: 'MANAGER_APPROVED',
      ...(estimate.status === 'DRAFT' ? { submittedAt: now } : {}),
      ...(estimate.status !== 'APPROVED' ? { approvedAt: now, approvedById: user.id } : {}),
      managerApprovedAt: now, managerApprovedById: user.id,
      vatRate: estimate.vatExempt ? 0 : settings.vatEnabled ? Number(settings.vatRate) : 0,
      ...(discountNow ? { discountApprovedById: user.id, discountApprovedAt: now } : {}),
    },
  }), 'This estimate was just changed by someone else — refresh the page.');
  await writeAuditLog({
    userId: user.id,
    action: 'estimate.approved_alone',
    entityType: 'JobCard',
    entityId: jobCardId,
    metadata: { steps: ['Submitted', 'Checked', 'Final approval'], reason: 'One person runs this job', total: totals.total, ...(discountNow ? { discountApproved: totals.discountAmount } : {}) },
  });
  return { waitingForMd: false };
}

/**
 * The one-person workshop: closes a Job Card that is Ready for Collection in
 * one step — the request and its approval, which two people would give. The
 * money rules are the same: paid in full, or an organisation on credit with
 * its invoice (over its credit limit only with overCreditLimit).
 */
export async function closeJobAlone(jobCardId: string, overCreditLimit = false, opts?: { byRelease?: boolean }): Promise<void> {
  // Stage 5: the request and the decision under one hold of the company's credit lock (lib/credit-lock).
  return withJobCreditLock(jobCardId, () => closeJobAloneNow(jobCardId, overCreditLimit, opts));
}

async function closeJobAloneNow(jobCardId: string, overCreditLimit = false, opts?: { byRelease?: boolean }): Promise<void> {
  await refuseDuringAssist('closeJobAlone');
  const jobCard = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { branchId: true } });
  if (!jobCard) throw new WorkshopActionError('Job Card not found.');
  // At the release, the person releasing (the MD, or a Manager where that role is used) closes the job as part of it.
  // Row 27: inside the release being saved, the close is the release's (the MD, or the person given the right).
  if (!(opts?.byRelease && inTheRelease(jobCardId))) await authorize(opts?.byRelease ? 'workshop.vehicle.release' : 'workshop.job.run_alone', { branchId: jobCard.branchId }, 'closeJobAlone');
  // Row 28: closing alone (outside the release) is the MD's; everyone else asks, and a second person decides.
  if (!opts?.byRelease && !(await isTheMd(jobCard.branchId))) throw new WorkshopActionError('Closing a job alone is the MD’s: ask for the close, and another person decides it.');
  const pending = await prisma.closeRequest.findFirst({ where: { jobCardId, status: 'PENDING' }, select: { id: true } });
  if (!pending) await requestJobCardClose(jobCardId, { alone: true, byRelease: opts?.byRelease });
  const request = pending ?? (await prisma.closeRequest.findFirst({ where: { jobCardId, status: 'PENDING' }, orderBy: { requestedAt: 'desc' }, select: { id: true } }));
  if (!request) throw new WorkshopActionError('The close could not be started — refresh the page.');
  await approveCloseRequest(request.id, opts?.byRelease ? 'Closed at the release of the vehicle.' : 'Closed by the person running the job (one-person workshop).', overCreditLimit, { byRelease: opts?.byRelease });
}

/** An informal "please take a look" email while the estimate is being
 * built. Unlike submitEstimateForValidation() it never changes status.
 * Audited even if the email fails. */
async function sendEstimateNudge(params: {
  jobCardId: string;
  fromRole: 'supervisor' | 'technician';
  fromUserId: string;
  toUserId: string;
  note?: string;
}): Promise<void> {
  const jobCard = await prisma.jobCard.findUnique({
    where: { id: params.jobCardId },
    select: {
      jobNumber: true,
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } },
      department: { select: { name: true } },
    },
  });
  if (!jobCard) {
    throw new WorkshopActionError('Job Card not found.');
  }

  await writeAuditLog({
    userId: params.fromUserId,
    action: params.fromRole === 'supervisor' ? 'estimate.nudge_to_technician' : 'estimate.nudge_to_supervisor',
    entityType: 'JobCard',
    entityId: params.jobCardId,
    metadata: params.note?.trim() ? { notes: params.note.trim() } : undefined,
  });

  try {
    const [fromUser, toUser] = await Promise.all([
      prisma.user.findUnique({ where: { id: params.fromUserId }, select: { fullName: true } }),
      prisma.user.findUnique({ where: { id: params.toUserId }, select: { fullName: true, email: true } }),
    ]);
    if (!toUser) return;
    const orgContext = await getWorkshopOrgContext(jobCard.department?.name);
    const portalUrl = portalBaseUrl();
    await whatsAppToStaff({
      to: [{ id: params.toUserId }], key: 'staff_update', related: { type: 'JobCard', id: params.jobCardId },
      values: { what: `Please look at the estimate on Job Card ${jobCard.jobNumber}`, details: detailsLine([['From', fromUser?.fullName ?? 'A team member'], ['Customer', customerNameForStaffText(jobCard.customer)], ['Note', params.note]]), link: `${portalUrl}/workshop/job-cards/${params.jobCardId}` },
    });
    await sendEmail(
      toUser.email,
      `Please look at the estimate — Job Card ${jobCard.jobNumber}`,
      renderEstimateNudgeEmail({
        recipientName: toUser.fullName,
        fromName: fromUser?.fullName ?? 'A team member',
        fromRole: params.fromRole,
        jobNumber: jobCard.jobNumber,
        customerName: customerNameForStaffText(jobCard.customer),
        note: params.note,
        jobCardUrl: `${portalUrl}/workshop/job-cards/${params.jobCardId}`,
        logoUrl: `${portalUrl}/images/logo/email-logo.png`,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
        departmentName: orgContext.departmentName,
      }),
    );
  } catch (err) {
    logFailure('Failed to send estimate nudge email', params.jobCardId, err);
  }
}

/** The technician nudges the supervisor to check the estimate. */
export async function notifySupervisorAboutEstimate(jobCardId: string, note?: string): Promise<void> {
  const jobCard = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: { branchId: true, supervisorId: true, assignedTechnicianId: true },
  });
  if (!jobCard) {
    throw new WorkshopActionError('Job Card not found.');
  }
  const user = await requireUser();
  const isMasterAdmin = await actsForAnyRole(jobCard.branchId);
  if (user.id !== jobCard.assignedTechnicianId && !isMasterAdmin) {
    return refuse('workshop.estimate.edit', 'notifySupervisorAboutEstimate', 'Only the assigned technician can notify the supervisor about this estimate.');
  }
  if (!jobCard.supervisorId) {
    throw new WorkshopActionError('This Job Card has no supervisor assigned yet.');
  }
  await sendEstimateNudge({
    jobCardId,
    fromRole: 'technician',
    fromUserId: user.id,
    toUserId: jobCard.supervisorId,
    note,
  });
}

/** The supervisor nudges the technician to review or price the estimate. */
export async function notifyTechnicianAboutEstimate(jobCardId: string, note?: string): Promise<void> {
  const jobCard = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: { branchId: true, supervisorId: true, assignedTechnicianId: true },
  });
  if (!jobCard) {
    throw new WorkshopActionError('Job Card not found.');
  }
  const user = await requireJobCardApprover(jobCard);
  if (!jobCard.assignedTechnicianId) {
    throw new WorkshopActionError('This Job Card has no technician assigned yet.');
  }
  await sendEstimateNudge({
    jobCardId,
    fromRole: 'supervisor',
    fromUserId: user.id,
    toUserId: jobCard.assignedTechnicianId,
    note,
  });
}

/** Sends the estimate to the supervisor for validation. Every line must be
 * priced from this point. */
export async function submitEstimateForValidation(jobCardId: string): Promise<void> {
  const estimate = await prisma.estimate.findUnique({
    where: { jobCardId },
    select: {
      id: true,
      status: true,
      jobCard: {
        select: {
          jobNumber: true,
          supervisorId: true,
          branchId: true, assignedTechnicianId: true,
          department: { select: { name: true } },
          customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } },
          supervisor: { select: { fullName: true, email: true } },
        },
      },
      lineItems: { select: { id: true, type: true, matchedPartId: true, quantity: true, unitPrice: true, amount: true, billTo: true, description: true, matchedPart: { select: { sellingPrice: true } } } },
    },
  });
  if (!estimate) {
    throw new WorkshopActionError('This Job Card has no estimate yet.');
  }
  if (estimate.status !== 'DRAFT') {
    throw new WorkshopActionError('This estimate has already been submitted.');
  }
  if (estimate.lineItems.length === 0) {
    throw new WorkshopActionError('Add at least one line item before submitting the estimate.');
  }
  // Who may submit is checked before anything is written.
  const user = await requireEstimateContributor(estimate.jobCard);

  // Read, reprice, check and submit as one step with the estimate locked: a
  // line added or changed at the same moment either lands before (and is
  // checked here) or is refused because the estimate is no longer a draft.
  await withEstimateUnchanged(estimate.id, 'DRAFT', async (tx) => {
    const lines = await tx.estimateLineItem.findMany({
      where: { estimateId: estimate.id },
      select: { id: true, type: true, matchedPartId: true, quantity: true, unitPrice: true, amount: true, description: true, matchedPart: { select: { sellingPrice: true } } },
    });
    if (lines.length === 0) {
      throw new WorkshopActionError('Add at least one line item before submitting the estimate.');
    }
    // A matched Store Part line has tracked the current selling price while
    // in draft; submission fixes that price on the estimate.
    for (const li of lines as (typeof lines)[number][]) {
      if (li.type === 'STORE_PART' && li.matchedPartId && li.matchedPart?.sellingPrice !== null && li.matchedPart?.sellingPrice !== undefined) {
        const liveUnitPrice = Number(li.matchedPart.sellingPrice);
        const liveAmount = Math.round(li.quantity * liveUnitPrice * 100) / 100;
        if (Number(li.unitPrice ?? -1) !== liveUnitPrice || Number(li.amount ?? -1) !== liveAmount) {
          await tx.estimateLineItem.update({ where: { id: li.id }, data: { unitPrice: liveUnitPrice, amount: liveAmount } });
        }
        // Also corrected in memory for the "missing prices" check below.
        (li as { unitPrice: unknown }).unitPrice = liveUnitPrice;
      }
    }
    const missingPricesOn = lines.filter((li: { unitPrice: unknown }) => li.unitPrice === null);
    if (missingPricesOn.length > 0) {
      throw new WorkshopActionError(
        `Every line needs a price before submitting — missing on: ${missingPricesOn.map((li: { description: string }) => li.description).join(', ')}.`,
      );
    }
    claimed(await tx.estimate.updateMany({
      where: { id: estimate.id, status: 'DRAFT' },
      data: { status: 'SUBMITTED', submittedAt: new Date() },
    }), 'This estimate was just submitted by someone else — refresh the page.');
  });

  await writeAuditLog({
    userId: user.id,
    action: 'estimate.submitted',
    entityType: 'JobCard',
    entityId: jobCardId,
  });

  // Notify the supervisor (fail-soft).
  try {
    if (!estimate.jobCard.supervisor) return;
    // Independent lookups for the email — run together.
    const [submitter, orgContext] = await Promise.all([prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true } }), getWorkshopOrgContext(estimate.jobCard.department?.name)]);
    const portalUrl = portalBaseUrl();
    const total = (await jobCardTotalsNow(jobCardId)).total;
    await whatsAppToStaff({
      to: [estimate.jobCard.supervisor], key: 'staff_approval', related: { type: 'JobCard', id: jobCardId },
      values: { what: `the estimate on Job Card ${estimate.jobCard.jobNumber}, to validate`, details: detailsLine([['Customer', customerNameForStaffText(estimate.jobCard.customer)], ['Total', nairaText(total)], ['Submitted by', submitter?.fullName]]), link: `${portalUrl}/workshop/job-cards/${jobCardId}` },
    });
    await sendEmail(
      estimate.jobCard.supervisor.email,
      `Estimate for Job Card ${estimate.jobCard.jobNumber} needs your validation`,
      renderEstimateSubmittedEmail({
        supervisorName: estimate.jobCard.supervisor.fullName,
        jobNumber: estimate.jobCard.jobNumber,
        customerName: customerNameForStaffText(estimate.jobCard.customer),
        submittedByName: submitter?.fullName ?? 'A team member',
        totalAmount: `₦${total.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        jobCardUrl: `${portalUrl}/workshop/job-cards/${jobCardId}`,
        logoUrl: `${portalUrl}/images/logo/email-logo.png`,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
        departmentName: orgContext.departmentName,
      }),
    );
  } catch (err) {
    logFailure('Failed to send estimate-submitted email to supervisor', jobCardId, err);
  }
}

/** Managers for the branch (a Manager covers both Passenger and
 * Commercial departments, so eligibility is by branch). Falls back to
 * Master Admins like the supervisor list. */
async function listEligibleManagersForBranchUncached(branchId: string): Promise<EligibleSupervisorResult> {
  await requireUser();
  return managersForBranchShared(branchId);
}

/** Branch managers rarely change, so the list is cached across requests for
 * up to 60 seconds. Only ids, names and emails, which staff already see on
 * the approval screens. */
const managersForBranchShared = unstable_cache(async (branchId: string): Promise<EligibleSupervisorResult> => {
  const branchManagers = await prisma.user.findMany({
    where: {
      branchId,
      isActive: true,
      roles: { some: { role: { slug: 'workshop-manager' } } },
    },
    orderBy: { fullName: 'asc' },
    select: { id: true, fullName: true, email: true },
  });
  if (branchManagers.length > 0) {
    return { supervisors: branchManagers, usingFallback: false };
  }
  const masterAdmins = await prisma.user.findMany({
    where: { isActive: true, roles: { some: { role: { isSuperAdmin: true } } } },
    orderBy: { fullName: 'asc' },
    select: { id: true, fullName: true, email: true },
  });
  return { supervisors: masterAdmins, usingFallback: true };
}, ['branch-managers-v1'], { revalidate: 60, tags: ['org-structure'] });

/** There is no single assigned manager: any eligible manager for the branch
 * (or a Master Admin) may act, and the first to act completes the step. */
type ManagerPermission = 'workshop.close.approve' | 'workshop.estimate.final_approve' | 'store.prs.approve_hod' | 'procurement.epr.approve';

export async function requireEligibleManager(branchId: string, key: ManagerPermission = 'workshop.close.approve'): Promise<{ id: string }> {
  const user = await requireUser();
  // Authorization Catalogue (Manager by default, plus Roles-page
  // grants; Master Admin always), checked against the record's branch.
  await authorize(key, { branchId, homeBranch: true }, `manager:${key}`, 'Only a Manager for this branch can approve this.');
  return user;
}

/** The assigned supervisor (or a Master Admin) approves a submitted
 * estimate; it then goes to the branch's Managers. */
export async function approveEstimate(jobCardId: string): Promise<void> {
  // Decisions are never taken during an assisted session (the assistant approves nothing).
  await refuseDuringAssist('approveEstimate');
  const estimate = await prisma.estimate.findUnique({
    where: { jobCardId },
    select: {
      id: true,
      status: true,
      lineItems: { select: { type: true, matchedPartId: true, description: true } },
      jobCard: {
        select: {
          supervisorId: true,
          branchId: true,
          jobNumber: true,
          customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } },
          branch: { select: { name: true, businessUnit: { select: { organisation: { select: { name: true } } } } } },
        },
      },
    },
  });
  if (!estimate) {
    throw new WorkshopActionError('This Job Card has no estimate yet.');
  }
  if (estimate.status !== 'SUBMITTED') {
    throw new WorkshopActionError('This estimate has not been submitted for validation yet.');
  }
  // Every Store Part line must be matched (and so priced by Store) before
  // supervisor sign-off. With the Store switched off nothing waits on it.
  const unmatchedStoreParts = estimate.lineItems.filter(
    (li: (typeof estimate.lineItems)[number]) => moduleIsOn('inventory') && li.type === 'STORE_PART' && !li.matchedPartId,
  );
  if (unmatchedStoreParts.length > 0) {
    throw new WorkshopActionError(
      `${pluralize(unmatchedStoreParts.length, 'Store Part line')} still ${unmatchedStoreParts.length === 1 ? 'needs' : 'need'} to be matched by Store before this estimate can be approved.`,
    );
  }
  const user = await requireJobCardApprover(estimate.jobCard);
  await authorize('workshop.estimate.approve', { branchId: estimate.jobCard.branchId, assigneeIds: [estimate.jobCard.supervisorId] }, 'approveEstimate');

  claimed(await prisma.estimate.updateMany({
    where: { id: estimate.id, status: 'SUBMITTED' },
    data: { status: 'APPROVED', approvedAt: new Date(), approvedById: user.id },
  }), 'This estimate was just approved or changed by someone else — refresh the page.');

  await writeAuditLog({
    userId: user.id,
    action: 'estimate.approved',
    entityType: 'JobCard',
    entityId: jobCardId,
  });

  // Notify the branch managers after the approval is committed (fail-soft).
  try {
    const managers = await listEligibleManagersForBranch(estimate.jobCard.branchId);
    if (managers.supervisors.length === 0) return;
    const approver = await prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true } });
    const total = (await jobCardTotalsNow(jobCardId)).total;
    const portalUrl = portalBaseUrl();
    const companyName = estimate.jobCard.branch.businessUnit.organisation.name;
    const branchName = estimate.jobCard.branch.name;
    await whatsAppToStaff({
      to: managers.supervisors, key: 'staff_approval', related: { type: 'JobCard', id: jobCardId },
      values: { what: `the estimate on Job Card ${estimate.jobCard.jobNumber}, for final approval`, details: detailsLine([['Customer', customerNameForStaffText(estimate.jobCard.customer)], ['Total', nairaText(total)], ['Validated by', approver?.fullName]]), link: `${portalUrl}/workshop/job-cards/${jobCardId}` },
    });
    for (const manager of managers.supervisors) {
      await sendEmail(
        manager.email,
        `Estimate for Job Card ${estimate.jobCard.jobNumber} needs your approval`,
        renderEstimateReadyForManagerEmail({
          managerName: manager.fullName,
          jobNumber: estimate.jobCard.jobNumber,
          customerName: customerNameForStaffText(estimate.jobCard.customer),
          approvedByName: approver?.fullName ?? 'The supervisor',
          totalAmount: `₦${total.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
          jobCardUrl: `${portalUrl}/workshop/job-cards/${jobCardId}`,
          logoUrl: `${portalUrl}/images/logo/email-logo.png`,
          companyName,
          branchName,
        }),
      );
    }
  } catch (err) {
    logFailure('Failed to send estimate-ready-for-manager email', jobCardId, err);
  }
}

/** The Manager's sign-off. The Job Card's creator is then told the
 * estimate is ready; sending it to the customer is a separate, explicit
 * step (notifyCustomerOfApprovedEstimate).
 *
 * A whole-estimate discount above the organisation's limit (or any, with no
 * limit set) is approved here too, but only when the Manager ticks to
 * approve it (`approveDiscount`): never silently. Without the tick the
 * estimate is refused; the Manager can send it back instead. */
export async function approveEstimateAsManager(jobCardId: string, approveDiscount = false): Promise<void> {
  // Decisions are never taken during an assisted session (the assistant approves nothing).
  await refuseDuringAssist('approveEstimateAsManager');
  const estimate = await prisma.estimate.findUnique({
    where: { jobCardId },
    select: {
      id: true,
      status: true,
      approvedById: true,
      discountAmount: true,
      discountReason: true,
      discountApprovedAt: true,
      vatExempt: true,
      vatRate: true,
      lineItems: ESTIMATE_TOTALS_SELECT.lineItems,
      jobCard: {
        select: {
          branchId: true,
          jobNumber: true,
          createdBy: { select: { fullName: true, email: true } },
          customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } },
          branch: { select: { name: true, businessUnit: { select: { organisation: { select: { name: true, ...BILLING_SETTINGS_SELECT } } } } } },
        },
      },
    },
  });
  if (!estimate) {
    throw new WorkshopActionError('This Job Card has no estimate yet.');
  }
  if (estimate.status !== 'APPROVED') {
    throw new WorkshopActionError('This estimate has not been approved by its supervisor yet.');
  }
  const user = await requireEligibleManager(estimate.jobCard.branchId, 'workshop.estimate.final_approve');
  await authorize('workshop.estimate.final_approve', { branchId: estimate.jobCard.branchId }, 'approveEstimateAsManager');
  // Segregation of duties: the Manager's approval must come from someone other
  // than the supervisor who approved it.
  if (estimate.approvedById === user.id && !(await actsForAnyRole(estimate.jobCard.branchId))) {
    throw new WorkshopActionError('You approved this estimate as its supervisor — another Manager gives the final approval.');
  }
  // The discount rule (Billing & tax): above the limit, the Manager approves it explicitly.
  const settings = estimate.jobCard.branch.businessUnit.organisation;
  // "The MD approves every estimate": the final word is then the Owner / MD's, never the Front Desk's own.
  if (!givesFinalEstimateWord(await getPrincipal(), settings.estimateNeedsMdApproval)) {
    throw new WorkshopActionError('The MD approves every estimate (Organisation → How the workshop runs). This one is waiting for the MD.');
  }
  const totals = jobCardTotals(estimate, settings);
  const discountToApprove = !estimate.discountApprovedAt && discountNeedsManager(totals, settings.discountApprovalPercent);
  if (discountToApprove && !approveDiscount) {
    throw new WorkshopActionError(`This estimate carries a discount of ${nairaText(totals.discountAmount)} (${discountPercent(totals)}% of the customer's subtotal), which needs your approval. Tick "Approve the discount" to approve both, or send the estimate back.`);
  }
  const approvedAt = new Date();

  claimed(await prisma.estimate.updateMany({
    // The discount must still be the one the Manager saw.
    where: { id: estimate.id, status: 'APPROVED', discountAmount: estimate.discountAmount },
    data: {
      status: 'MANAGER_APPROVED', managerApprovedAt: approvedAt, managerApprovedById: user.id,
      // The VAT is fixed now: the price the customer is sent never changes with the settings.
      // "No VAT on this estimate" was chosen when it was written, and stays.
      vatRate: estimate.vatExempt ? 0 : settings.vatEnabled ? Number(settings.vatRate) : 0,
      ...(discountToApprove ? { discountApprovedById: user.id, discountApprovedAt: approvedAt } : {}),
    },
  }), 'This estimate was just approved or changed by someone else — refresh the page.');

  await writeAuditLog({
    userId: user.id,
    action: 'estimate.manager_approved',
    entityType: 'JobCard',
    entityId: jobCardId,
  });
  if (discountToApprove) {
    await writeAuditLog({
      userId: user.id,
      action: 'estimate.discount_approved',
      entityType: 'JobCard',
      entityId: jobCardId,
      metadata: { amount: totals.discountAmount, percentOfSubtotal: discountPercent(totals), reason: estimate.discountReason ?? undefined, limitPercent: settings.discountApprovalPercent },
    });
  }
  // Enyo: score its prediction against the approved lines (once; errors only logged).
  scheduleResolution({ kind: 'JOB_CARD', id: jobCardId });
  // Enyo: how long the job is likely to take, now its lines are known (when switched on; errors only logged).
  scheduleDuration({ kind: 'JOB_CARD', id: jobCardId });

  // Tell the Job Card's creator; they decide when the customer is notified
  // (notifyCustomerOfApprovedEstimate). Fail-soft.
  try {
    const manager = await prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true } });
    const total = (await jobCardTotalsNow(jobCardId)).total;
    const portalUrl = portalBaseUrl();
    await whatsAppToStaff({
      to: [estimate.jobCard.createdBy], key: 'staff_update', related: { type: 'JobCard', id: jobCardId },
      values: { what: `The estimate on Job Card ${estimate.jobCard.jobNumber} is approved and ready to send to the customer`, details: detailsLine([['Customer', customerNameForStaffText(estimate.jobCard.customer)], ['Total', nairaText(total)], ['Approved by', manager?.fullName ?? 'The manager']]), link: `${portalUrl}/workshop/job-cards/${jobCardId}` },
    });
    await sendEmail(
      estimate.jobCard.createdBy.email,
      `Estimate for Job Card ${estimate.jobCard.jobNumber} approved by manager — ready to send`,
      renderEstimateReadyForCustomerNotificationEmail({
        recipientName: estimate.jobCard.createdBy.fullName,
        jobNumber: estimate.jobCard.jobNumber,
        customerName: customerNameForStaffText(estimate.jobCard.customer),
        approvedByManagerName: manager?.fullName ?? 'The manager',
        totalAmount: `₦${total.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        jobCardUrl: `${portalUrl}/workshop/job-cards/${jobCardId}`,
        logoUrl: `${portalUrl}/images/logo/email-logo.png`,
        companyName: estimate.jobCard.branch.businessUnit.organisation.name,
        branchName: estimate.jobCard.branch.name,
      }),
    );
  } catch (err) {
    logFailure('Failed to send estimate-ready-for-customer-notification email', jobCardId, err);
  }
}

/**
 * The Manager sends a supervisor-approved estimate back with a reason. It
 * returns to SUBMITTED for edits and needs supervisor approval again, so the
 * Manager always decides on what the supervisor last approved.
 */
export async function returnEstimateForChanges(jobCardId: string, reason: string): Promise<void> {
  // Decisions are never taken during an assisted session (the assistant approves nothing).
  await refuseDuringAssist('returnEstimateForChanges');
  const why = reason.trim().slice(0, 500);
  if (why.length < 3) throw new WorkshopActionError('Say what needs to change.');
  const estimate = await prisma.estimate.findUnique({ where: { jobCardId }, select: { id: true, status: true, jobCard: { select: { branchId: true, jobNumber: true, supervisorId: true, assignedTechnicianId: true } } } });
  if (!estimate) throw new WorkshopActionError('This Job Card has no estimate yet.');
  if (estimate.status !== 'APPROVED') throw new WorkshopActionError('Only an estimate waiting for the Manager can be sent back.');
  const user = await requireEligibleManager(estimate.jobCard.branchId, 'workshop.estimate.final_approve');
  await authorize('workshop.estimate.final_approve', { branchId: estimate.jobCard.branchId }, 'returnEstimateForChanges');
  claimed(await prisma.estimate.updateMany({
    where: { id: estimate.id, status: 'APPROVED' },
    // Open for editing again: the VAT follows the settings until the Manager approves it once more, and the customer answers the changed estimate afresh.
    data: { status: 'SUBMITTED', approvedAt: null, approvedById: null, vatRate: null, ...CLEARED_CUSTOMER_ANSWER },
  }), 'This estimate was just approved or changed by someone else — refresh the page.');
  // "No VAT on this estimate" was the writer's choice, not the settings': it stays at 0.
  await prisma.estimate.updateMany({ where: { id: estimate.id, vatExempt: true }, data: { vatRate: 0 } });
  await prisma.estimateApprovalLink.updateMany({ where: { estimateId: estimate.id, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
  // The estimate PDF links sent on WhatsApp stop opening too: the estimate will change.
  await prisma.documentLink.updateMany({ where: { kind: 'ESTIMATE', recordId: jobCardId, revokedAt: null }, data: { revokedAt: new Date() } });
  await writeAuditLog({ userId: user.id, action: 'estimate.returned_for_changes', entityType: 'JobCard', entityId: jobCardId, metadata: { reason: why } });
  // The supervisor (who approves it again) and the technician (who edits it) hear at once.
  emailColleaguesLater({
    branchId: estimate.jobCard.branchId,
    userIds: [estimate.jobCard.supervisorId, estimate.jobCard.assignedTechnicianId],
    exceptUserId: user.id,
    path: `/workshop/job-cards/${jobCardId}`,
    where: 'estimate.returned_for_changes',
    notice: {
      subject: `Estimate sent back — Job Card ${estimate.jobCard.jobNumber}`,
      heading: 'The manager sent an estimate back',
      intro: `The manager sent the estimate on Job Card ${estimate.jobCard.jobNumber} back for changes before approving it.`,
      facts: [['Job Card', estimate.jobCard.jobNumber], ['What to change', why]],
      next: 'Change the estimate, then the supervisor approves it again and it goes back to the manager.',
      status: { label: 'Sent back', tone: 'warning' },
      ctaLabel: 'Open the Job Card',
    },
  });
}

/** What "Send estimate" did: whether the email went, and the WhatsApp message to send next (null: no usable mobile number). */
export type EstimateSent = { emailed: boolean; whatsAppUrl: string | null };

/** Sends the Manager-approved estimate to the customer. Only the Job Card's
 * creator or a Master Admin, and only after Manager approval. Not automatic:
 * approval means the numbers are right, not that the customer should be told yet. */
export async function notifyCustomerOfApprovedEstimate(jobCardId: string): Promise<EstimateSent | ContactRefused> {
  const estimate = await prisma.estimate.findUnique({
    where: { jobCardId },
    select: {
      id: true,
      status: true,
      customerNotifiedAt: true,
      discountAmount: true,
      vatRate: true,
      jobCard: {
        select: {
          createdById: true,
          branchId: true,
          customerId: true,
          jobNumber: true,
          vehicle: { select: { workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true, chassisNumber: true } },
          customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, fullName: true, email: true, phone: true, altPhone: true, address: true, customerType: true } },
          branch: { select: { id: true, name: true, address: true, hotlines: true, email: true, businessUnit: { select: { organisationId: true, organisation: { select: { name: true, ...BILLING_SETTINGS_SELECT } } } } } },
        },
      },
      lineItems: { orderBy: estimateLineOrder(), select: { type: true, description: true, quantity: true, exactQuantity: true, amount: true, unitOfMeasure: true, billTo: true, discountAmount: true, coveringWarranty: { select: { warrantyNumber: true } } } },
    },
  });
  if (!estimate) {
    throw new WorkshopActionError('This Job Card has no estimate yet.');
  }
  if (estimate.status !== 'MANAGER_APPROVED') {
    throw new WorkshopActionError('This estimate has not been approved by the manager yet.');
  }
  const user = await requireUser();
  const isMasterAdmin = await actsForAnyRole(estimate.jobCard.branchId);
  if (user.id !== estimate.jobCard.createdById && !isMasterAdmin) {
    return refuse('workshop.customer.notify', 'notifyCustomerOfApprovedEstimate', 'Only whoever created this Job Card can notify the customer.');
  }
  const refused = await privateContactRefusal(estimate.jobCard.customer);
  if (refused) return refused;
  if (estimate.customerNotifiedAt) {
    throw new WorkshopActionError('The customer has already been notified about this estimate.');
  }

  // Phase 3: the estimate is issued to the customer with the Terms in force now (a reprint shows this version).
  const termsVersion = await currentTermsVersion(estimate.jobCard.branch.businessUnit.organisationId);
  await prisma.$transaction(async (tx) => {
    // Exactly once: a second click (or a second person) finds it already
    // notified and stops, so the customer never gets the estimate twice.
    claimed(await tx.estimate.updateMany({
      where: { id: estimate.id, status: 'MANAGER_APPROVED', customerNotifiedAt: null },
      data: { customerNotifiedAt: new Date(), customerNotifiedById: user.id, termsVersion },
    }), 'The customer was just notified about this estimate by someone else — refresh the page.');
    // Notifying the customer moves the Job Card to awaiting approval, unless it
    // was cancelled or finished meanwhile.
    claimed(await tx.jobCard.updateMany({
      where: { id: jobCardId, status: { notIn: [JobCardStatus.CANCELLED, JobCardStatus.CLOSED, JobCardStatus.CHECKED_OUT] } },
      data: { status: JobCardStatus.AWAITING_CUSTOMER_APPROVAL },
    }), 'This Job Card was just cancelled or closed — refresh the page.');
  });

  // The customer sees three figures: Parts & Services (all parts and work
  // types combined), Labour and Sundry, then any discount and VAT. Never
  // the internal line types. The same figures as the attached PDF.
  // The deposit, when one applies to this customer (the one rule; never for an organisation).
  const billing = { discountAmount: estimate.discountAmount, vat: vatSettingFor(estimate, estimate.jobCard.branch.businessUnit.organisation), depositFraction: depositFractionFor(estimate.jobCard.branch.businessUnit.organisation, String(estimate.jobCard.customer.customerType)) };
  const t = jobEstimateTotals(estimate.lineItems, billing);

  // The total and deposit as sent are kept with the entry, so the client portal's timeline shows what the customer was sent
  // (never today's total after extra work).
  await writeAuditLog({
    userId: user.id,
    action: 'estimate.customer_notified',
    entityType: 'JobCard',
    entityId: jobCardId,
    metadata: { total: t.total, deposit: t.minimumDeposit },
  });

  const sent: EstimateSent = { emailed: false, whatsAppUrl: null };
  try {
    const formatNaira = nairaForPdf;
    // The secure link to approve or decline online: the token is only in this email.
    const approval = await issueApprovalLink(estimate.id, user.id)
      .then((l) => ({ url: approvalLinkUrl(websiteBaseUrl(), l.token), expiresAt: l.expiresAt }))
      .catch((err) => { logFailure('Failed to make the estimate approval link', jobCardId, err); return null; });
    const approvalUrl = approval?.url ?? null;
    // The same step offers WhatsApp: a message the colleague sends from
    // their own phone, with this same approval link (a second link would
    // stop the emailed one working) and the estimate PDF as a secure link.
    sent.whatsAppUrl = await estimateShareUrl(
      { id: jobCardId, branchId: estimate.jobCard.branchId, jobNumber: estimate.jobCard.jobNumber, organisationId: estimate.jobCard.branch.businessUnit.organisationId, customer: estimate.jobCard.customer, vehicle: estimate.jobCard.vehicle },
      user.id,
      { url: approvalUrl, expiresAt: approval?.expiresAt ?? null, total: t.total, deposit: t.minimumDeposit },
    ).catch((err) => { logFailure('Failed to prepare the estimate WhatsApp message', jobCardId, err); return null; });

    const websiteUrl = websiteBaseUrl();
    const vehicleDescription = [estimate.jobCard.vehicle.make, estimate.jobCard.vehicle.model].filter(Boolean).join(' ') || 'Vehicle';
    const paymentRemarkSuggestion = [estimate.jobCard.jobNumber, vehicleDescription, estimate.jobCard.vehicle.plateNumber ?? estimate.jobCard.vehicle.workshopNumber]
      .filter(Boolean)
      .join(' ');

    const rawLineItems = estimate.lineItems as { description: string; quantity: number; exactQuantity?: unknown; unitOfMeasure: string | null; amount: unknown; billTo?: string | null; coveringWarranty?: { warrantyNumber: string } | null }[];

    // On WhatsApp too (when the customer agreed): the same figures, the same approval link, and the estimate PDF.
    await whatsAppToCustomer({
      customerId: estimate.jobCard.customerId, key: 'estimate_ready', related: { type: 'JobCard', id: jobCardId },
      values: { vehicle: vehicleText(estimate.jobCard.vehicle), record: jobRecord(estimate.jobCard.jobNumber), total: nairaText(t.total), deposit: depositSentence(t.minimumDeposit), link: approvalUrl ?? customerLinks(websiteUrl).jobCard(jobCardId) },
      document: { kind: 'ESTIMATE', recordId: jobCardId, number: estimate.jobCard.jobNumber, createdById: user.id },
    });
    await sendEmail(
      estimate.jobCard.customer.email,
      `Your estimate is ready: job card ${estimate.jobCard.jobNumber}, ${[vehicleDescription, (estimate.jobCard.vehicle.plateNumber ?? estimate.jobCard.vehicle.workshopNumber) ? `(${estimate.jobCard.vehicle.plateNumber ?? estimate.jobCard.vehicle.workshopNumber})` : ''].filter(Boolean).join(' ')}`,
      renderCustomerEstimateApprovedEmail({
        ...(await addressee(estimate.jobCard.customer)),
        jobNumber: estimate.jobCard.jobNumber,
        vehicleDescription,
        plateNumber: estimate.jobCard.vehicle.plateNumber ?? estimate.jobCard.vehicle.workshopNumber,
        lineItems: rawLineItems.map((li) => ({
          description: li.description,
          quantity: lineQuantity(li),
          unitOfMeasure: li.unitOfMeasure,
          amount: isCustomerLine(li) ? formatNaira(Number(li.amount ?? 0)) : coveredLabel(li.billTo, li.coveringWarranty?.warrantyNumber),
        })),
        servicesSubtotal: t.services > 0 ? formatNaira(t.services) : undefined,
        labourSubtotal: t.labour > 0 ? formatNaira(t.labour) : undefined,
        sundrySubtotal: t.sundry > 0 ? formatNaira(t.sundry) : undefined,
        discountAmount: t.discounts > 0 ? `−${formatNaira(t.discounts)}` : undefined,
        vatLabel: t.vatRate > 0 ? vatLabel(t.vatRate) : undefined,
        vatAmount: t.vatRate > 0 ? formatNaira(t.vatAmount) : undefined,
        totalAmount: formatNaira(t.total),
        minimumDepositAmount: t.minimumDeposit > 0 ? formatNaira(t.minimumDeposit) : null,
        depositPercent: t.depositPercent,
        approvalUrl,
        ...(await bankDetailsFor(estimate.jobCard.branch.id)),
        paymentRemarkSuggestion,
        dashboardUrl: `${customerLinks(websiteUrl).jobCard(jobCardId)}`,
        logoUrl: `${websiteUrl}/images/logo/email-logo.png`,
        companyName: estimate.jobCard.branch.businessUnit.organisation.name,
        branchName: estimate.jobCard.branch.name,
        terms: await termsForVersion(estimate.jobCard.branch.businessUnit.organisationId, termsVersion),
      }),
      await (async () => {
        // PDF attachment: lib/document-pdfs estimatePdfFor, the one drawing of
        // this estimate from the same billing rules as the figures above; the
        // secure WhatsApp link (/d/<token>) opens this same PDF.
        try {
          const made = await estimatePdfFor(jobCardId);
          if (!made) return undefined;
          return [{ filename: made.fileName, content: made.pdf, contentType: 'application/pdf' }];
        } catch (pdfErr) {
          // A failed PDF never blocks the email.
          logFailure('Failed to generate estimate PDF attachment', jobCardId, pdfErr);
          return undefined;
        }
      })(),
    );
    sent.emailed = true;
  } catch (err) {
    logFailure('Failed to send customer estimate-approved email', jobCardId, err);
  }
  return sent;
}


// ---------------------------------------------------------------------------
// PAYMENTS: recorded by Finance from proof of a bank transfer or cash at the
// cashier (who, how much, which method). A Job Card can take several
// payments (deposit, then balance).
// ---------------------------------------------------------------------------

export type PaymentMethod = 'BANK_TRANSFER' | 'CASH';

/** Finance Officers for the branch (with the Master Admin fallback), who may
 * record payments. Branch-scoped like Managers. */
export async function listEligibleFinanceOfficersForBranch(branchId: string): Promise<EligibleSupervisorResult> {
  await requireUser();
  // Never another organisation's staff list (names and emails).
  if (!(await branchInMyOrganisationOrSystem(branchId))) return { supervisors: [], usingFallback: false };
  const branchFinance = await prisma.user.findMany({
    where: {
      branchId,
      isActive: true,
      roles: { some: { role: { slug: 'finance-officer' } } },
    },
    orderBy: { fullName: 'asc' },
    select: { id: true, fullName: true, email: true },
  });
  if (branchFinance.length > 0) {
    return { supervisors: branchFinance, usingFallback: false };
  }
  const masterAdmins = await prisma.user.findMany({
    where: { isActive: true, roles: { some: { role: { isSuperAdmin: true } } } },
    orderBy: { fullName: 'asc' },
    select: { id: true, fullName: true, email: true },
  });
  return { supervisors: masterAdmins, usingFallback: true };
}

export async function requireEligibleFinanceOfficer(branchId: string, key: 'workshop.payment.record' | 'workshop.refund.record' = 'workshop.payment.record'): Promise<{ id: string }> {
  const user = await requireUser();
  await authorize(key, { branchId, homeBranch: true }, `finance:${key}`, key === 'workshop.refund.record' ? 'You are not allowed to record refunds. Accounts, the Administrator or the MD can.' : 'You are not allowed to record payments. Accounts, the Administrator or the MD can.');
  return user;
}

export async function getJobCardPayments(jobCardId: string) {
  await requireUser();
  await seeJobCard(jobCardId, 'getJobCardPayments');
  if (!(await allows('workshop.job_card.money'))) return [];
  return prisma.payment.findMany({
    where: { jobCardId },
    orderBy: { recordedAt: 'asc' },
    include: { recordedBy: { select: { fullName: true } } },
  });
}

/** RCT-2026-000001: the customer's receipt for one Job Card payment, given
 * inside recordPayment's locked step. Payments recorded before receipts
 * existed have none. */
async function generateReceiptNumber(db: Pick<typeof prisma, 'payment'>): Promise<string> {
  const prefix = `RCT-${lagosYear()}-`;
  const latest = await db.payment.findFirst({ where: { receiptNumber: { startsWith: prefix } }, orderBy: { receiptNumber: 'desc' }, select: { receiptNumber: true } });
  return `${prefix}${String(highestSequence(prefix, [latest?.receiptNumber]) + 1).padStart(6, '0')}`;
}

/** Records one payment toward a Job Card.
 *
 * `amount` is exactly what is recorded; the UI's suggestions (the deposit,
 * full, remaining balance) only prefill the field. Amounts that would take
 * the total past the estimate are refused. There is no per-payment minimum:
 * what matters is the cumulative total.
 *
 * A payment while the estimate awaits the customer is never their approval.
 * Where a deposit is required and the payments now cover it in full (and the
 * estimate is as it was sent), the job starts by itself, kept as "Started on a
 * payment" (DEPOSIT). Otherwise it is recorded only: the job keeps waiting
 * (lib/started-on-payment-core). Work starts (the Job Card moves to
 * IN_PROGRESS) once the customer has approved — by link, portal or phone —
 * and any deposit is paid. A Job Card that left on credit takes payments
 * until it is paid. */
export async function recordPayment(
  jobCardId: string,
  amount: number,
  method: PaymentMethod,
  notes?: string,
  idempotencyKey?: string,
  /** Stage 5: the estimate total the page showed (whole kobo as digits). Needed only when this payment is the customer's go-ahead. */
  shownTotalKobo?: string,
  /** Flexible steps: the warnings already continued past ("overpayment": more than the balance, kept as credit). */
  confirmed: readonly SkipKind[] = [],
): Promise<{ ok: true; stillWaiting: boolean } | { ok: false; message: string }> {
  // A refusal (an overpayment, a replayed form, the wrong moment) is a plain message for whoever called, never an
  // error page: the form shows it beside the payment form, and a direct caller reads it.
  // Stage 5: `stillWaiting`: recorded, and the job still waits for the customer (no deposit in full).
  try {
    return { ok: true, stillWaiting: await recordPaymentNow(jobCardId, amount, method, notes, idempotencyKey, shownTotalKobo, confirmed) };
  } catch (err) {
    if (err instanceof WorkshopActionError) return { ok: false, message: err.message };
    throw err;
  }
}

async function recordPaymentNow(
  jobCardId: string,
  amount: number,
  method: PaymentMethod,
  notes?: string,
  idempotencyKey?: string,
  shownTotalKobo?: string,
  confirmed: readonly SkipKind[] = [],
): Promise<boolean> {
  // Catalogue check first (who may attempt this); branch eligibility and
  // workflow state are checked below.
  await authorize('workshop.payment.record', undefined, 'recordPayment');
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new WorkshopActionError('Enter a valid payment amount.');
  }
  const jobCard = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      branchId: true,
      status: true,
      jobNumber: true,
      createdById: true,
      supervisorId: true,
      assignedTechnicianId: true,
      workStartedAt: true,
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, email: true } },
      department: { select: { name: true } },
      estimate: { select: { ...ESTIMATE_TOTALS_SELECT, customerNotifiedAt: true } },
      ...JOB_CARD_BILLING_SELECT,
      payments: { select: { amount: true } },
      refunds: { select: { amount: true } },
      invoice: { select: { id: true } },
    },
  });
  if (!jobCard) {
    throw new WorkshopActionError('Job Card not found.');
  }
  // Payments are accepted up to the full amount after the deposit has moved
  // the Job Card to IN_PROGRESS: the balance is often settled while parts are
  // awaited, after quality check, or at collection, and close/checkout require
  // full payment. Overpayment is still refused, and the automatic move to
  // IN_PROGRESS only happens from AWAITING_CUSTOMER_APPROVAL. A Job Card that
  // was closed or checked out on credit (its invoice issued, a balance left)
  // still takes payments until it is paid.
  // Row 17 (flexible steps): from check-in on. Money received before the estimate is sent (or while nothing is
  // priced) is an advance: recorded, counted towards the total and the deposit, and it never starts the job by itself.
  const PAYABLE_STATUSES: JobCardStatus[] = [
    JobCardStatus.CHECKED_IN,
    JobCardStatus.AWAITING_CUSTOMER_APPROVAL,
    JobCardStatus.IN_PROGRESS,
    JobCardStatus.AWAITING_PARTS,
    JobCardStatus.QUALITY_CHECK,
    JobCardStatus.COMPLETED,
    JobCardStatus.READY_FOR_COLLECTION,
  ];
  const ON_ACCOUNT_STATUSES: JobCardStatus[] = [JobCardStatus.CLOSED, JobCardStatus.CHECKED_OUT];
  const payable = (status: JobCardStatus, invoiced: boolean) => PAYABLE_STATUSES.includes(status) || (invoiced && ON_ACCOUNT_STATUSES.includes(status));
  if (!payable(jobCard.status, Boolean(jobCard.invoice))) {
    throw new WorkshopActionError('Payments can be recorded from check-in until the vehicle is ready for collection (or, on credit, until its invoice is paid).');
  }
  const user = await requireEligibleFinanceOfficer(jobCard.branchId, 'workshop.payment.record');
  // Same form submitted again (e.g. after a dropped connection): if it is the
  // same payment, it is already done; if the key was reused for something
  // different, refuse.
  if (idempotencyKey) {
    const done = await prisma.payment.findUnique({ where: { idempotencyKey }, select: { jobCardId: true, amount: true, method: true } });
    if (done) {
      if (done.jobCardId === jobCardId && Number(done.amount) === amount && done.method === method) return false;
      throw new WorkshopActionError('This form was already used for a different payment — refresh the page and enter it again.');
    }
  }
  // Duplicate guard: same amount, method and recorder within 20 seconds is a
  // double click or a resend after a dropped connection.
  if (await prisma.payment.findFirst({ where: { jobCardId, amount, method, recordedById: user.id, recordedAt: { gte: new Date(Date.now() - 20000) } }, select: { id: true } })) {
    throw new WorkshopActionError('This payment was just recorded — check the payments list before recording it again.');
  }

  // The total after discounts and VAT: the one shared calculation, as on every screen and document.
  // Stage 4: approved credit notes lower what is owed on the invoice.
  const credited = await creditedOnJobCard(jobCardId);
  const total = Math.max(0, Math.round((jobCardTotals(jobCard.estimate, billingOf(jobCard)).total - credited) * 100) / 100);
  // Payments less refunds (paidNet): a refund is money the customer owes again.
  const alreadyPaid = paidNet(jobCard.payments, jobCard.refunds);
  const formatNaira = (value: number) => `₦${value.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const roundedAmount = Math.round(amount * 100) / 100;
  const roundedTotal = Math.round(total * 100) / 100;
  // Row 17: an advance (the estimate not sent yet, or nothing priced): no balance to go over yet.
  const advance = !jobCard.estimate?.customerNotifiedAt || roundedTotal <= 0;
  // Row 18: more than the balance is a one-tap warning naming the exact extra; the extra is the customer's credit.
  const overBy = (paid: number, of: number) => Math.round((paid + roundedAmount - of) * 100) / 100;
  const overpaymentWarning = (paid: number, of: number) => new NeedsConfirmation({
    kind: 'overpayment', fact: `${toKobo(overBy(paid, of))}`,
    message: `${formatNaira(overBy(paid, of))} more than the balance (${formatNaira(balanceDue(of, paid))}). Continue, and ${formatNaira(overBy(paid, of))} is kept as the customer’s credit, never as sales.`,
  });
  if (!advance && exceedsBalance(alreadyPaid, roundedAmount, roundedTotal) && !confirmed.includes('overpayment')) throw overpaymentWarning(alreadyPaid, roundedTotal);

  // Two cashiers at once: the checks above are only a fast answer. The
  // decision is made again here with the Job Card row locked, against the
  // payments as they are now, so two payments can never both fit into the
  // same remaining balance. The receipt number is given in the same step
  // (two cashiers at the same instant: the second simply gets the next one).
  // Phase 3: the receipt is issued with the Terms in force now.
  const termsVersion = await currentTermsVersion(await organisationOfJobCard(jobCardId));
  const settled = await retryOnNumberClash('receiptNumber', () => prisma.$transaction(async (tx) => {
    await lockExisting(tx, 'jobCard', [jobCardId], 'This Job Card no longer exists — refresh the page.');
    // The same form, resent while the first was still saving: already recorded.
    if (idempotencyKey && (await tx.payment.findUnique({ where: { idempotencyKey }, select: { id: true } }))) return null;
    const now = await tx.jobCard.findUnique({
      where: { id: jobCardId },
      select: { status: true, workStartedAt: true, customer: { select: { customerType: true } }, estimate: { select: { ...ESTIMATE_TOTALS_SELECT, id: true, customerApprovedAt: true, customerNotifiedAt: true } }, ...JOB_CARD_BILLING_SELECT, payments: { select: { amount: true } }, refunds: { select: { amount: true } }, invoice: { select: { id: true } } },
    });
    if (!now || !payable(now.status, Boolean(now.invoice))) {
      throw new WorkshopActionError('This Job Card changed while you were recording the payment — refresh the page.');
    }
    const totalNow = Math.max(0, Math.round((jobCardTotals(now.estimate, billingOf(now)).total - credited) * 100) / 100);
    const paidNow = paidNet(now.payments, now.refunds);
    // Decided again under the lock, against the payments as they are now: a payment recorded a moment ago that makes
    // this one go over is a new warning (with the new extra), never a silent overpayment.
    const advanceNow = !now.estimate?.customerNotifiedAt || totalNow <= 0;
    const overNow = !advanceNow && exceedsBalance(paidNow, roundedAmount, totalNow);
    if (overNow && (!confirmed.includes('overpayment') || overBy(paidNow, totalNow) !== overBy(alreadyPaid, roundedTotal))) throw overpaymentWarning(paidNow, totalNow);
    // The deposit for this customer (the one rule; 0 when none applies).
    const depositNow = depositDueOn(totalNow, billingOf(now), String(now.customer.customerType)).amount;
    const afterNow = Math.round((paidNow + roundedAmount) * 100) / 100;
    const metDeposit = depositNow > 0 && !paidInFull(paidNow, depositNow) && paidInFull(afterNow, depositNow);
    const metTotal = !paidInFull(paidNow, totalNow) && paidInFull(afterNow, totalNow);
    // A payment while the estimate awaits the customer (the owner's rule, lib/started-on-payment-core): the job starts
    // by itself only when a deposit is required, the payments (net of refunds, all of them, read under this lock) now
    // cover it in full, and the estimate and its deposit are as they were sent. Otherwise the payment is recorded and
    // nothing else. Never worded as the customer's approval: "Started on a payment".
    const waiting = now.status === JobCardStatus.AWAITING_CUSTOMER_APPROVAL && Boolean(now.estimate) && !now.estimate!.customerApprovedAt;
    const estimateTotalNow = jobCardTotals(now.estimate, billingOf(now)).total;
    const sent = waiting ? await tx.auditLog.findFirst({ where: { entityType: 'JobCard', entityId: jobCardId, action: 'estimate.customer_notified' }, orderBy: { createdAt: 'desc' }, select: { metadata: true } }) : null;
    const ahead = paymentGoesAhead({
      waiting,
      depositKobo: toKobo(depositDueOn(estimateTotalNow, billingOf(now), String(now.customer.customerType)).amount),
      paidAfterKobo: toKobo(afterNow),
      totalKobo: toKobo(estimateTotalNow),
      sent: sentFigures(sent?.metadata),
    });
    const approvesNow = ahead.goesAhead;
    // Stage 5: a payment that is the customer's go-ahead counts only for the total on the colleague's screen, to the
    // kobo (the estimate changed since the page opened, or a page from before this check: refused, nothing recorded).
    if (approvesNow && !shownMatches(shownTotalKobo, jobCardTotals(now.estimate, billingOf(now)).total)) throw new WorkshopActionError(ESTIMATE_CHANGED_STAFF);
    const receiptNumber = await generateReceiptNumber(tx);
    const payment = await tx.payment.create({
      data: {
        idempotencyKey: idempotencyKey || null,
        jobCardId,
        amount: roundedAmount,
        method,
        notes: notes?.trim() || null,
        recordedById: user.id,
        receiptNumber,
        termsVersion,
      },
      select: { id: true, receiptNumber: true },
    });
    // Row 18: the extra, kept as the customer's credit, recorded with the payment (the MD's page of steps gone past).
    if (overNow) {
      await recordSkip(tx, {
        kind: 'overpayment', userId: user.id, organisationId: await organisationOfBranchId(jobCard.branchId), jobCardId, customerId: jobCard.customer.id,
        fact: `${toKobo(overBy(paidNow, totalNow))}`, detail: { extra: overBy(paidNow, totalNow), balance: balanceDue(totalNow, paidNow), amount: roundedAmount, paymentId: payment.id },
      });
    }
    if (approvesNow) {
      // The approval notes the Terms version the customer agreed to (the estimate's, else the one in force).
      const agreed = (await tx.estimate.findUnique({ where: { id: now.estimate!.id }, select: { termsVersion: true } }))?.termsVersion ?? termsVersion;
      claimed(await tx.estimate.updateMany({
        where: { id: now.estimate!.id, customerApprovedAt: null },
        data: { customerApprovedAt: new Date(), customerApprovedVia: STARTED_ON_PAYMENT_VIA, customerApprovedByStaffId: user.id, customerDeclinedAt: null, customerDeclineNote: null, customerApprovedTermsVersion: agreed },
      }));
      // Stage 5: the price the customer was sent stays the limit (they paid the deposit asked on that estimate).
      if (ahead.holdsPrice) await keepApprovedPrice(tx, now.estimate!.id, estimatePrice);
      await revokeApprovalLinks(tx, now.estimate!.id);
    }
    // Approved (now or earlier) and any deposit paid: work starts — the same
    // compare-and-set move as an approval by link, portal or phone.
    const autoApprove = await startWorkIfReady(tx, jobCardId);
    return {
      // No work start recorded before: the customer hears "work has started" (once per job).
      firstStart: autoApprove && !now.workStartedAt,
      approvedByPayment: approvesNow,
      stillWaiting: waiting && !approvesNow,
      newTotal: afterNow,
      totalNow,
      autoApprove,
      justMetDeposit: metDeposit,
      justCompletedFull: metTotal,
      paymentId: payment.id,
      receiptNumber: payment.receiptNumber!,
      advance: advanceNow,
      extra: overNow ? overBy(paidNow, totalNow) : 0,
    };
  }));
  if (!settled) return false;
  const newTotal = settled.newTotal;
  const shouldAutoApprove = settled.autoApprove;
  const { justMetDeposit, justCompletedFull } = settled;

  await writeAuditLog({
    userId: user.id,
    action: 'payment.recorded',
    entityType: 'JobCard',
    entityId: jobCardId,
    metadata: { amount: roundedAmount, method, notes: notes?.trim() || undefined, receiptNumber: settled.receiptNumber, ...(settled.advance ? { advance: true } : {}), ...(settled.extra > 0 ? { keptAsCredit: settled.extra } : {}) },
  });
  await writeAuditLog({
    userId: user.id,
    action: 'receipt.issued',
    entityType: 'Payment',
    entityId: settled.paymentId,
    metadata: { receiptNumber: settled.receiptNumber, jobCardId, jobNumber: jobCard.jobNumber, amount: roundedAmount },
  });
  if (settled.approvedByPayment) {
    await writeAuditLog({ userId: user.id, action: STARTED_ON_PAYMENT_ACTION, entityType: 'JobCard', entityId: jobCardId, metadata: { via: STARTED_ON_PAYMENT_VIA, amount: roundedAmount, receiptNumber: settled.receiptNumber, workStarted: shouldAutoApprove } });
  }
  if (shouldAutoApprove) {
    await writeAuditLog({
      userId: user.id,
      action: 'payment.approved',
      entityType: 'JobCard',
      entityId: jobCardId,
      metadata: { totalPaid: newTotal },
    });
  }
  // The deposit started the work: the customer hears it, as when a colleague starts it.
  if (settled.firstStart) tellCustomerWorkStartedLater(jobCardId);
  // Work started: a part already being bought (raised before the approval) means it waits for that part.
  if (shouldAutoApprove) await syncJobPartsStatusQuietly(jobCardId, 'payment.recorded.parts_status');

  // "Payment recorded" goes to Finance and the Manager only. Other parties
  // only hear about the milestones below.
  try {
    const orgContext = await getWorkshopOrgContext(jobCard.department?.name);
    const portalUrl = portalBaseUrl();
    const balance = balanceDue(settled.totalNow, newTotal);

    const recipientIds = new Set<string>();
    const managers = await listEligibleManagersForBranch(jobCard.branchId);
    for (const m of managers.supervisors) recipientIds.add(m.id);
    const financeOfficers = await listEligibleFinanceOfficersForBranch(jobCard.branchId);
    for (const f of financeOfficers.supervisors) recipientIds.add(f.id);

    const recipients = await prisma.user.findMany({
      where: { id: { in: Array.from(recipientIds) } },
      select: { id: true, fullName: true, email: true },
    });

    for (const recipient of recipients) {
      await sendEmail(
        recipient.email,
        `Payment recorded on Job Card ${jobCard.jobNumber}`,
        renderPaymentRecordedUpdateEmail({
          recipientName: recipient.fullName,
          jobNumber: jobCard.jobNumber,
          customerName: customerNameForStaffText(jobCard.customer),
          amountReceived: formatNaira(roundedAmount),
          totalPaidSoFar: formatNaira(newTotal),
          totalEstimate: formatNaira(settled.totalNow),
          balanceRemaining: balance > 0 ? formatNaira(balance) : undefined,
          jobCardUrl: `${portalUrl}/workshop/job-cards/${jobCardId}`,
          logoUrl: `${portalUrl}/images/logo/email-logo.png`,
          companyName: orgContext.companyName,
          branchName: orgContext.branchName,
          departmentName: orgContext.departmentName,
        }),
      );
    }
  } catch (err) {
    logFailure('Failed to send payment-recorded update emails', jobCardId, err);
  }

  // Milestone emails to every party on the Job Card, sent only by the
  // payment that crosses the line. If one payment crosses both thresholds,
  // only "paid in full" is sent.
  if (justMetDeposit || justCompletedFull) {
    try {
      const orgContext = await getWorkshopOrgContext(jobCard.department?.name);
      const portalUrl = portalBaseUrl();

      const recipientIds = new Set<string>();
      if (jobCard.createdById) recipientIds.add(jobCard.createdById);
      if (jobCard.supervisorId) recipientIds.add(jobCard.supervisorId);
      if (jobCard.assignedTechnicianId) recipientIds.add(jobCard.assignedTechnicianId);
      const managers = await listEligibleManagersForBranch(jobCard.branchId);
      for (const m of managers.supervisors) recipientIds.add(m.id);
      const financeOfficers = await listEligibleFinanceOfficersForBranch(jobCard.branchId);
      for (const f of financeOfficers.supervisors) recipientIds.add(f.id);

      const recipients = await prisma.user.findMany({
        where: { id: { in: Array.from(recipientIds) } },
        select: { id: true, fullName: true, email: true },
      });

      // "Deposit paid, work can start" matters on a phone; "paid in full" is a record (email only).
      if (!justCompletedFull) {
        await whatsAppToStaff({
          to: recipients, key: 'staff_update', related: { type: 'JobCard', id: jobCardId },
          values: { what: `Deposit paid, work can start on Job Card ${jobCard.jobNumber}`, details: detailsLine([['Customer', customerNameForStaffText(jobCard.customer)], ['Paid so far', formatNaira(newTotal)], ['Estimate', formatNaira(settled.totalNow)]]), link: `${portalUrl}/workshop/job-cards/${jobCardId}` },
        });
      }
      for (const recipient of recipients) {
        if (justCompletedFull) {
          await sendEmail(
            recipient.email,
            `Job Card ${jobCard.jobNumber} paid in full`,
            renderPaymentCompletedInFullEmail({
              recipientName: recipient.fullName,
              jobNumber: jobCard.jobNumber,
              customerName: customerNameForStaffText(jobCard.customer),
              totalPaid: formatNaira(newTotal),
              jobCardUrl: `${portalUrl}/workshop/job-cards/${jobCardId}`,
              logoUrl: `${portalUrl}/images/logo/email-logo.png`,
              companyName: orgContext.companyName,
              branchName: orgContext.branchName,
              departmentName: orgContext.departmentName,
            }),
          );
        } else {
          await sendEmail(
            recipient.email,
            `Deposit paid, work can start — Job Card ${jobCard.jobNumber}`,
            renderPaymentRequirementMetEmail({
              recipientName: recipient.fullName,
              jobNumber: jobCard.jobNumber,
              customerName: customerNameForStaffText(jobCard.customer),
              totalPaidSoFar: formatNaira(newTotal),
              totalEstimate: formatNaira(settled.totalNow),
              jobCardUrl: `${portalUrl}/workshop/job-cards/${jobCardId}`,
              logoUrl: `${portalUrl}/images/logo/email-logo.png`,
              companyName: orgContext.companyName,
              branchName: orgContext.branchName,
              departmentName: orgContext.departmentName,
            }),
          );
        }
      }
    } catch (err) {
      logFailure('Failed to send payment milestone emails', jobCardId, err);
    }
  }

  try {
    const orgContext = await getWorkshopOrgContext(jobCard.department?.name);
    const websiteUrl = websiteBaseUrl();
    // The receipt's own reading (lib/receipt-money), as its PDF, the printed receipt, WhatsApp and the
    // client portal show it: the total, each credit note approved by then, paid so far, the balance then.
    const paid = await prisma.payment.findUnique({
      where: { id: settled.paymentId },
      select: { recordedAt: true, jobCard: { select: { estimate: { select: ESTIMATE_RECEIPT_SELECT }, invoice: { select: INVOICE_RECEIPT_SELECT }, payments: { select: { amount: true, recordedAt: true } }, refunds: { select: { amount: true, recordedAt: true } }, ...JOB_CARD_BILLING_SELECT } } },
    });
    const m = paid?.jobCard ? receiptMoney({ ...paid.jobCard, vat: billingOf(paid.jobCard) }, paid.recordedAt) : null;
    const balance = m ? m.balance : balanceDue(settled.totalNow, newTotal);
    // On WhatsApp too (when the customer agreed), with the receipt PDF.
    await whatsAppPaymentReceipt(settled.paymentId, user.id);
    await sendEmail(
      jobCard.customer.email,
      `Payment received: job card ${jobCard.jobNumber}`,
      renderCustomerPaymentReceivedEmail({
        ...(await addressee(jobCard.customer)),
        jobNumber: jobCard.jobNumber,
        receiptNumber: settled.receiptNumber,
        amountReceived: formatNaira(roundedAmount),
        totalPaidSoFar: formatNaira(m ? m.paidToDate : newTotal),
        totalEstimate: formatNaira(m ? m.total : settled.totalNow),
        totalLabel: m?.totalLabel,
        credits: m?.credits.map((c) => ({ label: `Credit note ${c.number}`, amount: `−${formatNaira(c.amount)}` })),
        balanceRemaining: balance > 0 ? formatNaira(balance) : undefined,
        dashboardUrl: `${customerLinks(websiteUrl).jobCard(jobCardId)}`,
        logoUrl: `${websiteUrl}/images/logo/email-logo.png`,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
        terms: await termsOfPayment(settled.paymentId),
      }),
    );
  } catch (err) {
    logFailure('Failed to send customer payment-received email', jobCardId, err);
  }
  return settled.stillWaiting;
}

// ---------------------------------------------------------------------------
// CANCELLATION: the creator, the assigned supervisor or a Master Admin
// raises a request with a reason (however the customer asked), and a
// Manager approves or declines it. JobCard.status only changes on
// approval, so a decline has nothing to revert.
// ---------------------------------------------------------------------------

/** Does this branch's organisation tell customers about internal steps (off in this edition)? */
async function customerHearsInternalSteps(branchId: string): Promise<boolean> {
  const b = await prisma.branch.findUnique({ where: { id: branchId }, select: { businessUnit: { select: { organisation: { select: { customerHearsInternalSteps: true } } } } } }).catch(() => null);
  return b?.businessUnit.organisation.customerHearsInternalSteps === true;
}

async function requireJobCardCreatorOrSupervisor(jobCard: {
  createdById: string;
  supervisorId: string | null;
  branchId: string;
}): Promise<{ id: string }> {
  const user = await requireUser();
  if (user.id === jobCard.createdById || user.id === jobCard.supervisorId) {
    return user;
  }
  if (await actsForAnyRole(jobCard.branchId)) {
    return user;
  }
  return refuse('workshop.close.request', 'requireJobCardCreatorOrSupervisor', 
    "Only this Job Card's creator or its assigned supervisor can request cancellation.",
  );
}

/**
 * A Job Card leaving with a balance (checkout, close): only for an
 * organisation customer on credit. Its invoice is issued if it is not yet
 * (as on completion), with the due date of the payment terms, and — when
 * `checkLimit` — the organisation's unpaid invoices, this one included, must
 * stay within its credit limit. Anyone else must pay in full (`refusal`).
 */
async function leaveOnCredit(jobCardId: string, balance: number, userId: string, o: { checkLimit: boolean; refusal: string }): Promise<{ balance: number; owedIncludingThis: number; limit: number | null; withinLimit: boolean }> {
  // Stage 5: the company's credit lock (lib/credit-lock) is held from before what it owes is read until this job's
  // invoice exists. Its callers (release, close, check-out) already hold it for the whole step; here it is found held.
  return withJobCreditLock(jobCardId, () => leaveOnCreditNow(jobCardId, balance, userId, o));
}

async function leaveOnCreditNow(jobCardId: string, balance: number, userId: string, o: { checkLimit: boolean; refusal: string }): Promise<{ balance: number; owedIncludingThis: number; limit: number | null; withinLimit: boolean }> {
  const standing = await creditStanding(jobCardId, balance);
  // Stage 5: the MD has already released the vehicle with this balance (an
  // individual with the set share paid, or the MD's override with a reason).
  const release = await prisma.jobCardRelease.findUnique({ where: { jobCardId }, select: { paymentRule: true } });
  // CREDIT_OVER_LIMIT: the MD ticked it over the credit limit at release.
  const releasedOwing = release?.paymentRule === 'MIN_PAID' || release?.paymentRule === 'MD_OVERRIDE' || release?.paymentRule === 'CREDIT_OVER_LIMIT';
  if (!standing.onCredit && !releasedOwing) throw new WorkshopActionError(o.refusal);
  if (o.checkLimit && !standing.withinLimit && !releasedOwing) {
    const naira = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    throw new WorkshopActionError(`This would take ${standing.companyName ?? 'the organisation'} to ${naira(standing.owedIncludingThis)} unpaid, over its credit limit of ${naira(standing.limit ?? 0)}. Record a payment first; only the MD can let it go over the limit, at the release.`);
  }
  // Stage 5: the gate issues it only where it issues itself; otherwise "Issue the invoice first".
  const noInvoice = await invoiceBeforeLeaving(jobCardId, userId);
  if (noInvoice) throw new WorkshopActionError(noInvoice);
  // Stage 5: an invoice issued here is issued by this person: only with invoices switched on for them (the MD always).
  if (!(await prisma.invoice.findUnique({ where: { jobCardId }, select: { id: true } })) && !(await allows(INVOICE_ISSUE))) throw new WorkshopActionError(INVOICE_FIRST_SWITCHED_OFF);
  const issued = await ensureInvoice(jobCardId, userId);
  if (!issued) throw new WorkshopActionError('The invoice could not be issued for this Job Card, so it cannot leave on credit — check that its estimate is approved and the work is finished.');
  if (standing.onCredit) await setInvoiceDueDate(issued.invoice.id, standing.paymentTermsDays ?? 0);
  else await setInvoiceDueNow(issued.invoice.id);
  if (issued.created) await sendInvoiceEmail(issued.invoice.id);
  return { balance, owedIncludingThis: standing.owedIncludingThis, limit: standing.limit, withinLimit: standing.withinLimit };
}

export async function getCancellationRequests(jobCardId: string) {
  await requireUser();
  await seeJobCard(jobCardId, 'getCancellationRequests');
  return prisma.cancellationRequest.findMany({
    where: { jobCardId },
    orderBy: { requestedAt: 'desc' },
    include: {
      requestedBy: { select: { fullName: true } },
      decidedBy: { select: { fullName: true } },
    },
  });
}

/** Logs the request and notifies the branch's Managers. Status is unchanged. */
export async function requestJobCardCancellation(jobCardId: string, reason: string): Promise<void> {
  const trimmedReason = reason.trim();
  if (!trimmedReason) {
    throw new WorkshopActionError('A reason is required to request cancellation.');
  }
  const jobCard = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      status: true,
      branchId: true,
      jobNumber: true,
      createdById: true,
      supervisorId: true,
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } },
      department: { select: { name: true } },
    },
  });
  if (!jobCard) {
    throw new WorkshopActionError('Job Card not found.');
  }
  if (jobCard.status === JobCardStatus.CANCELLED || jobCard.status === JobCardStatus.CLOSED || jobCard.status === JobCardStatus.CHECKED_OUT) {
    throw new WorkshopActionError('This Job Card is already cancelled, closed or checked out.');
  }
  const user = await requireJobCardCreatorOrSupervisor(jobCard);

  // Checked and created with the Job Card locked, so two people asking at
  // the same moment can't open two pending requests.
  await prisma.$transaction(async (tx) => {
    await lockExisting(tx, 'jobCard', [jobCardId]);
    const existingPending = await tx.cancellationRequest.findFirst({
      where: { jobCardId, status: 'PENDING' },
      select: { id: true },
    });
    if (existingPending) {
      throw new WorkshopActionError('A cancellation request is already pending for this Job Card.');
    }
    await tx.cancellationRequest.create({
      data: { jobCardId, reason: trimmedReason, requestedById: user.id },
    });
  });

  await writeAuditLog({
    userId: user.id,
    action: 'cancellation.requested',
    entityType: 'JobCard',
    entityId: jobCardId,
    metadata: { reason: trimmedReason },
  });

  // Row 28: the MD cancels alone, in the same step (a cancelled job is still refunded before the car goes back).
  if (await isTheMd(jobCard.branchId)) {
    const mine = await prisma.cancellationRequest.findFirst({ where: { jobCardId, status: 'PENDING', requestedById: user.id }, orderBy: { requestedAt: 'desc' }, select: { id: true } });
    if (mine) {
      await approveCancellationRequest(mine.id, 'Cancelled by the MD alone.');
      await writeAuditLog({ userId: user.id, action: 'job_card.md_alone', entityType: 'JobCard', entityId: jobCardId, metadata: { what: 'cancel', reason: trimmedReason } });
      return;
    }
  }

  try {
    // Independent lookups for the email, run in parallel.
    const [requester, orgContext] = await Promise.all([prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true } }), getWorkshopOrgContext(jobCard.department?.name)]);
    const portalUrl = portalBaseUrl();
    const managers = await listEligibleManagersForBranch(jobCard.branchId);
    await whatsAppToStaff({
      to: managers.supervisors, key: 'staff_approval', related: { type: 'JobCard', id: jobCardId },
      values: { what: `a request to cancel Job Card ${jobCard.jobNumber}`, details: detailsLine([['Customer', customerNameForStaffText(jobCard.customer)], ['Requested by', requester?.fullName], ['Reason', trimmedReason]]), link: `${portalUrl}/workshop/job-cards/${jobCardId}` },
    });
    for (const manager of managers.supervisors) {
      await sendEmail(
        manager.email,
        `Cancellation request needs your decision — Job Card ${jobCard.jobNumber}`,
        renderCancellationRequestedEmail({
          managerName: manager.fullName,
          jobNumber: jobCard.jobNumber,
          customerName: customerNameForStaffText(jobCard.customer),
          requestedByName: requester?.fullName ?? 'A team member',
          reason: trimmedReason,
          jobCardUrl: `${portalUrl}/workshop/job-cards/${jobCardId}`,
          logoUrl: `${portalUrl}/images/logo/email-logo.png`,
          companyName: orgContext.companyName,
          branchName: orgContext.branchName,
        }),
      );
    }
  } catch (err) {
    logFailure('Failed to send cancellation-requested emails', jobCardId, err);
  }
}

/** The Manager approves: the Job Card becomes CANCELLED and staff and the
 * customer are emailed. */
export async function approveCancellationRequest(requestId: string, decisionNotes?: string): Promise<void> {
  // Decisions are never taken during an assisted session (the assistant approves nothing).
  await refuseDuringAssist('approveCancellationRequest');
  const request = await prisma.cancellationRequest.findUnique({
    where: { id: requestId },
    select: {
      id: true,
      requestedById: true,
      status: true,
      reason: true,
      jobCardId: true,
      jobCard: {
        select: {
          branchId: true,
          jobNumber: true,
          createdById: true,
          supervisorId: true,
          assignedTechnicianId: true,
          customerId: true,
          customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, email: true } },
          vehicle: { select: { workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true } },
          department: { select: { name: true } },
        },
      },
    },
  });
  if (!request) {
    throw new WorkshopActionError('Cancellation request not found.');
  }
  if (request.status !== 'PENDING') {
    throw new WorkshopActionError('This cancellation request has already been decided.');
  }
  // Re-checked at decision time: a Job Card closed or checked out since the
  // request was raised can't be cancelled.
  const current = await prisma.jobCard.findUnique({ where: { id: request.jobCardId }, select: { status: true } });
  if (current?.status === JobCardStatus.CLOSED || current?.status === JobCardStatus.CHECKED_OUT) {
    throw new WorkshopActionError('This Job Card has since been closed or checked out, so it can no longer be cancelled — decline this request.');
  }
  const user = await requireEligibleManager(request.jobCard.branchId, 'workshop.close.approve');
  // Segregation of duties: whoever asked for this cannot also approve it.
  if (request.requestedById === user.id && !(await isTheMd(request.jobCard.branchId))) {
    throw new WorkshopActionError('You asked for this — another Manager decides it.');
  }

  // All-or-nothing, and each step only from the state it was decided on: a
  // close approved at the same moment, or a second click, stops this with
  // nothing changed. A Job Card can never end up both closed and cancelled.
  let withdrawn: Awaited<ReturnType<typeof withdrawOpenSourcing>> | undefined;
  await prisma.$transaction(async (tx) => {
    // Lock the Job Card first so a concurrent close and cancellation queue on
    // it instead of deadlocking on each other's request rows.
    await lockExisting(tx, 'jobCard', [request.jobCardId]);
    claimed(await tx.cancellationRequest.updateMany({
      where: { id: requestId, status: 'PENDING' },
      data: {
        status: 'APPROVED',
        decidedById: user.id,
        decidedAt: new Date(),
        decisionNotes: decisionNotes?.trim() || null,
      },
    }), 'This cancellation request was just decided by someone else — refresh the page.');
    claimed(await tx.jobCard.updateMany({
      where: { id: request.jobCardId, status: { notIn: [JobCardStatus.CANCELLED, JobCardStatus.CLOSED, JobCardStatus.CHECKED_OUT] } },
      data: { status: JobCardStatus.CANCELLED },
    }), 'This Job Card was just closed or checked out, so it can no longer be cancelled — refresh the page.');
    // A pending close request can no longer happen; resolve it so it doesn't
    // stay in Managers' notifications.
    await tx.closeRequest.updateMany({
      where: { jobCardId: request.jobCardId, status: 'PENDING' },
      data: { status: 'DECLINED', decidedById: user.id, decidedAt: new Date(), decisionNotes: 'Superseded — the Job Card was cancelled.' },
    });
    // Withdraw parts requests and outside purchases still open for it, and
    // return reserved stock to the shelf.
    withdrawn = await withdrawOpenSourcing(tx, { jobCardId: request.jobCardId }, user.id, 'Withdrawn automatically — the Job Card was cancelled.');
  });

  await writeAuditLog({
    userId: user.id,
    action: 'cancellation.approved',
    entityType: 'JobCard',
    entityId: request.jobCardId,
    metadata: { withdrawn: withdrawn && (withdrawn.slips.length || withdrawn.procurements.length) ? withdrawn : undefined,  reason: request.reason, notes: decisionNotes?.trim() || undefined },
  });

  try {
    // Independent lookups for the email, run in parallel.
    const [approver, orgContext] = await Promise.all([prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true } }), getWorkshopOrgContext(request.jobCard.department?.name)]);
    const portalUrl = portalBaseUrl();

    const recipientIds = new Set<string>();
    if (request.jobCard.createdById) recipientIds.add(request.jobCard.createdById);
    if (request.jobCard.supervisorId) recipientIds.add(request.jobCard.supervisorId);
    if (request.jobCard.assignedTechnicianId) recipientIds.add(request.jobCard.assignedTechnicianId);
    const managers = await listEligibleManagersForBranch(request.jobCard.branchId);
    for (const m of managers.supervisors) recipientIds.add(m.id);

    const recipients = await prisma.user.findMany({
      where: { id: { in: Array.from(recipientIds) } },
      select: { id: true, fullName: true, email: true },
    });

    for (const recipient of recipients) {
      await sendEmail(
        recipient.email,
        `Job Card ${request.jobCard.jobNumber} cancelled`,
        renderJobCardCancelledStaffEmail({
          recipientName: recipient.fullName,
          jobNumber: request.jobCard.jobNumber,
          customerName: customerNameForStaffText(request.jobCard.customer),
          approvedByName: approver?.fullName ?? 'The manager',
          reason: request.reason,
          jobCardUrl: `${portalUrl}/workshop/job-cards/${request.jobCardId}`,
          logoUrl: `${portalUrl}/images/logo/email-logo.png`,
          companyName: orgContext.companyName,
          branchName: orgContext.branchName,
          departmentName: orgContext.departmentName,
        }),
      );
    }
  } catch (err) {
    logFailure('Failed to send staff cancellation-broadcast emails', request.jobCardId, err);
  }

  try {
    const orgContext = await getWorkshopOrgContext(request.jobCard.department?.name);
    const websiteUrl = websiteBaseUrl();
    await whatsAppToCustomer({ customerId: request.jobCard.customerId, key: 'job_cancelled', related: { type: 'JobCard', id: request.jobCardId }, values: { record: jobRecord(request.jobCard.jobNumber), vehicle: vehicleText(request.jobCard.vehicle) } });
    await sendEmail(
      request.jobCard.customer.email,
      `Your job card ${request.jobCard.jobNumber} has been cancelled`,
      renderCustomerJobCardCancelledEmail({
        ...(await addressee(request.jobCard.customer)),
        jobNumber: request.jobCard.jobNumber,
        vehicleDescription: [request.jobCard.vehicle.make, request.jobCard.vehicle.model].filter(Boolean).join(' ') || 'Vehicle',
        dashboardUrl: `${customerLinks(websiteUrl).jobCard(request.jobCardId)}`,
        logoUrl: `${websiteUrl}/images/logo/email-logo.png`,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
      }),
    );
  } catch (err) {
    logFailure('Failed to send customer cancellation email', request.jobCardId, err);
  }
}

/** The Manager declines. Status is untouched; only the requester is notified. */
export async function declineCancellationRequest(requestId: string, decisionNotes?: string): Promise<void> {
  // Decisions are never taken during an assisted session (the assistant approves nothing).
  await refuseDuringAssist('declineCancellationRequest');
  const request = await prisma.cancellationRequest.findUnique({
    where: { id: requestId },
    select: {
      id: true,
      status: true,
      requestedById: true,
      jobCardId: true,
      jobCard: {
        select: {
          branchId: true,
          jobNumber: true,
          customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } },
          department: { select: { name: true } },
        },
      },
    },
  });
  if (!request) {
    throw new WorkshopActionError('Cancellation request not found.');
  }
  if (request.status !== 'PENDING') {
    throw new WorkshopActionError('This cancellation request has already been decided.');
  }
  const user = await requireEligibleManager(request.jobCard.branchId, 'workshop.close.approve');

  claimed(await prisma.cancellationRequest.updateMany({
    where: { id: requestId, status: 'PENDING' },
    data: {
      status: 'DECLINED',
      decidedById: user.id,
      decidedAt: new Date(),
      decisionNotes: decisionNotes?.trim() || null,
    },
  }), 'This cancellation request was just decided by someone else — refresh the page.');

  await writeAuditLog({
    userId: user.id,
    action: 'cancellation.declined',
    entityType: 'JobCard',
    entityId: request.jobCardId,
    metadata: { notes: decisionNotes?.trim() || undefined },
  });

  try {
    const [decliner, requester] = await Promise.all([
      prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true } }),
      prisma.user.findUnique({ where: { id: request.requestedById }, select: { fullName: true, email: true } }),
    ]);
    if (!requester) return;
    const orgContext = await getWorkshopOrgContext(request.jobCard.department?.name);
    const portalUrl = portalBaseUrl();
    await whatsAppToStaff({
      to: [{ id: request.requestedById }], key: 'staff_update', related: { type: 'JobCard', id: request.jobCardId },
      values: { what: `Your request to cancel Job Card ${request.jobCard.jobNumber} was declined`, details: detailsLine([['Customer', customerNameForStaffText(request.jobCard.customer)], ['By', decliner?.fullName ?? 'The manager'], ['Note', decisionNotes?.trim()]]), link: `${portalUrl}/workshop/job-cards/${request.jobCardId}` },
    });
    await sendEmail(
      requester.email,
      `Cancellation request declined — Job Card ${request.jobCard.jobNumber}`,
      renderCancellationDeclinedEmail({
        recipientName: requester.fullName,
        jobNumber: request.jobCard.jobNumber,
        customerName: customerNameForStaffText(request.jobCard.customer),
        declinedByName: decliner?.fullName ?? 'The manager',
        decisionNotes,
        jobCardUrl: `${portalUrl}/workshop/job-cards/${request.jobCardId}`,
        logoUrl: `${portalUrl}/images/logo/email-logo.png`,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
      }),
    );
  } catch (err) {
    logFailure('Failed to send cancellation-declined email', request.jobCardId, err);
  }
}

export async function getCloseRequests(jobCardId: string) {
  await requireUser();
  await seeJobCard(jobCardId, 'getCloseRequests');
  return prisma.closeRequest.findMany({
    where: { jobCardId },
    orderBy: { requestedAt: 'desc' },
    include: {
      requestedBy: { select: { fullName: true } },
      decidedBy: { select: { fullName: true } },
    },
  });
}

/** Logs a close request and notifies the branch's Managers. Status is
 * unchanged until a Manager approves. */
export async function requestJobCardClose(jobCardId: string, opts?: { alone?: boolean; byRelease?: boolean }): Promise<void> {
  // Stage 5: may issue the invoice to leave on credit, so under the company's credit lock (lib/credit-lock).
  return withJobCreditLock(jobCardId, () => requestJobCardCloseNow(jobCardId, opts));
}

async function requestJobCardCloseNow(jobCardId: string, opts?: { alone?: boolean; byRelease?: boolean }): Promise<void> {
  const jobCard = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      status: true,
      branchId: true,
      jobNumber: true,
      createdById: true,
      supervisorId: true,
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } },
      department: { select: { name: true } },
      estimate: { select: ESTIMATE_TOTALS_SELECT },
      ...JOB_CARD_BILLING_SELECT,
      payments: { select: { amount: true } },
      refunds: { select: { amount: true } },
    },
  });
  if (!jobCard) {
    throw new WorkshopActionError('Job Card not found.');
  }
  if (jobCard.status === JobCardStatus.CANCELLED || jobCard.status === JobCardStatus.CLOSED || jobCard.status === JobCardStatus.CHECKED_OUT) {
    throw new WorkshopActionError('This Job Card is already cancelled, closed, or checked out.');
  }
  // Close means the work is finished and handed over, so only from Ready for
  // Collection. A Job Card abandoned earlier is cancelled, not closed.
  if (jobCard.status !== JobCardStatus.READY_FOR_COLLECTION) {
    throw new WorkshopActionError('A close can only be requested once this Job Card is Ready for Collection. To stop a Job Card before then, request a cancellation instead.');
  }
  // The person releasing the vehicle closes it as part of the release, whoever opened or supervised the job.
  const user = opts?.byRelease && (inTheRelease(jobCardId) || (await allows('workshop.vehicle.release', { branchId: jobCard.branchId }))) ? await requireUser() : await requireJobCardCreatorOrSupervisor(jobCard);
  // Stage 5: never closed without its invoice (lib/invoice-gate-core).
  const noInvoice = await invoiceBeforeLeaving(jobCardId, user.id);
  if (noInvoice) throw new WorkshopActionError(noInvoice);
  // Same full-payment rule as checkout, checked now so a request that could
  // never be approved isn't sent to a Manager. An organisation on credit:
  // its invoice is issued now, and the Manager deciding sees whether it fits
  // the credit limit (over it, only the MD decides, at the release).
  // Stage 4: approved credit notes lower what is owed.
  const totalEstimate = Math.max(0, Math.round((jobCardTotals(jobCard.estimate, billingOf(jobCard)).total - (await creditedOnJobCard(jobCardId))) * 100) / 100);
  const totalPaid = paidNet(jobCard.payments, jobCard.refunds);
  if (!paidInFull(totalPaid, totalEstimate)) {
    await leaveOnCredit(jobCardId, balanceDue(totalEstimate, totalPaid), user.id, {
      checkLimit: false,
      refusal: await payBeforeLeaving(jobCardId),
    });
  }

  // Checked and created with the Job Card locked: never two pending closes.
  await prisma.$transaction(async (tx) => {
    await lockExisting(tx, 'jobCard', [jobCardId]);
    const existingPending = await tx.closeRequest.findFirst({
      where: { jobCardId, status: 'PENDING' },
      select: { id: true },
    });
    if (existingPending) {
      throw new WorkshopActionError('A close request is already pending for this Job Card.');
    }
    await tx.closeRequest.create({
      data: { jobCardId, requestedById: user.id },
    });
  });

  await writeAuditLog({
    userId: user.id,
    action: 'close.requested',
    entityType: 'JobCard',
    entityId: jobCardId,
  });

  // One person asking and deciding in the same step (closeJobAlone): nobody is waiting to be told.
  if (opts?.alone && (opts.byRelease || (await actsForAnyRole(jobCard.branchId)))) return;
  try {
    // Independent lookups for the email, run in parallel.
    const [requester, orgContext] = await Promise.all([prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true } }), getWorkshopOrgContext(jobCard.department?.name)]);
    const portalUrl = portalBaseUrl();
    const managers = await listEligibleManagersForBranch(jobCard.branchId);
    await whatsAppToStaff({
      to: managers.supervisors, key: 'staff_approval', related: { type: 'JobCard', id: jobCardId },
      values: { what: `a request to close Job Card ${jobCard.jobNumber}`, details: detailsLine([['Customer', customerNameForStaffText(jobCard.customer)], ['Requested by', requester?.fullName]]), link: `${portalUrl}/workshop/job-cards/${jobCardId}` },
    });
    for (const manager of managers.supervisors) {
      await sendEmail(
        manager.email,
        `Close request needs your decision — Job Card ${jobCard.jobNumber}`,
        renderCloseRequestedEmail({
          managerName: manager.fullName,
          jobNumber: jobCard.jobNumber,
          customerName: customerNameForStaffText(jobCard.customer),
          requestedByName: requester?.fullName ?? 'A team member',
          jobCardUrl: `${portalUrl}/workshop/job-cards/${jobCardId}`,
          logoUrl: `${portalUrl}/images/logo/email-logo.png`,
          companyName: orgContext.companyName,
          branchName: orgContext.branchName,
        }),
      );
    }
  } catch (err) {
    logFailure('Failed to send close-requested emails', jobCardId, err);
  }
}

/** The Manager approves: the Job Card becomes CLOSED (set here, since
 * updateJobCardStatus refuses CLOSED) and staff and the customer are emailed. */
export async function approveCloseRequest(requestId: string, decisionNotes?: string, overCreditLimit = false, opts?: { byRelease?: boolean }): Promise<void> {
  await refuseDuringAssist('approveCloseRequest');
  // Stage 5: the credit limit is checked and the invoice issued under the company's credit lock (lib/credit-lock),
  // held until the close is saved, so a second release of the same company reads this one's invoice.
  const r = await prisma.closeRequest.findUnique({ where: { id: requestId }, select: { jobCard: { select: { customerId: true } } } });
  return withCompanyCreditLock(r?.jobCard.customerId, () => approveCloseRequestNow(requestId, decisionNotes, overCreditLimit, opts));
}

async function approveCloseRequestNow(requestId: string, decisionNotes?: string, overCreditLimit = false, opts?: { byRelease?: boolean }): Promise<void> {
  // Decisions are never taken during an assisted session (the assistant approves nothing).
  await refuseDuringAssist('approveCloseRequest');
  // Catalogue check first (who may attempt this); branch eligibility and
  // workflow state are checked below.
  const inRelease = Boolean(opts?.byRelease) && Boolean(releaseInProgress());
  if (!inRelease) await authorize('workshop.close.approve', undefined, 'approveCloseRequest');
  const request = await prisma.closeRequest.findUnique({
    where: { id: requestId },
    select: {
      id: true,
      requestedById: true,
      status: true,
      jobCardId: true,
      jobCard: {
        select: {
          status: true,
          branchId: true,
          jobNumber: true,
          createdById: true,
          supervisorId: true,
          assignedTechnicianId: true,
          customerId: true,
          customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, email: true } },
          vehicle: { select: { workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true } },
          department: { select: { name: true } },
        },
      },
    },
  });
  if (!request) {
    throw new WorkshopActionError('Close request not found.');
  }
  if (request.status !== 'PENDING') {
    throw new WorkshopActionError('This close request has already been decided.');
  }
  // Re-checked at decision time: the Job Card may have gone back for rework.
  if (request.jobCard.status !== JobCardStatus.READY_FOR_COLLECTION) {
    throw new WorkshopActionError('This Job Card is no longer Ready for Collection, so it cannot be closed — decline this request.');
  }
  // Row 27: inside the release being saved (of this very job), the person releasing closes it in the one act.
  if (inRelease && !inTheRelease(request.jobCardId)) await authorize('workshop.close.approve', undefined, 'approveCloseRequest');
  const releaseOwn = inRelease && inTheRelease(request.jobCardId);
  const user = releaseOwn ? await requireUser() : await requireEligibleManager(request.jobCard.branchId, 'workshop.close.approve');
  // Segregation of duties: whoever asked for this cannot also approve it, except
  // at the release, where the person releasing closes the job in the one act.
  const releasing = Boolean(opts?.byRelease) && (releaseOwn || (await allows('workshop.vehicle.release', { branchId: request.jobCard.branchId })));
  if (request.requestedById === user.id && !releasing && !(await isTheMd(request.jobCard.branchId))) {
    throw new WorkshopActionError('You asked for this — another Manager decides it.');
  }
  // Money is checked again at the decision: paid in full, or an organisation
  // on credit (invoiced) within its limit. Over the limit only the MD's own
  // tick (finance.credit_terms.set, at the release), and that is recorded.
  if (overCreditLimit && !(await allows('finance.credit_terms.set'))) {
    throw new WorkshopActionError('Only the MD can let a job go over the credit limit.');
  }
  // Stage 5: never closed without its invoice (lib/invoice-gate-core), checked again at the decision.
  const noInvoice = await invoiceBeforeLeaving(request.jobCardId, user.id);
  if (noInvoice) throw new WorkshopActionError(noInvoice);
  const money = await prisma.jobCard.findUnique({ where: { id: request.jobCardId }, select: { estimate: { select: ESTIMATE_TOTALS_SELECT }, ...JOB_CARD_BILLING_SELECT, payments: { select: { amount: true } }, refunds: { select: { amount: true } } } });
  // Stage 4: approved credit notes lower what is owed.
  const owedTotal = money ? Math.max(0, Math.round((jobCardTotals(money.estimate, billingOf(money)).total - (await creditedOnJobCard(request.jobCardId))) * 100) / 100) : 0;
  const owedPaid = paidNet(money?.payments ?? [], money?.refunds ?? []);
  const credit = paidInFull(owedPaid, owedTotal)
    ? null
    : await leaveOnCredit(request.jobCardId, balanceDue(owedTotal, owedPaid), user.id, {
        checkLimit: !overCreditLimit,
        refusal: 'Payment must be completed in full before this Job Card can be closed — decline this request until the balance is paid.',
      });

  // Same all-or-nothing, compare-and-set shape as approving a cancellation.
  let withdrawn: Awaited<ReturnType<typeof withdrawOpenSourcing>> | undefined;
  await prisma.$transaction(async (tx) => {
    // Lock the Job Card first so a concurrent close and cancellation queue on
    // it instead of deadlocking on each other's request rows.
    await lockExisting(tx, 'jobCard', [request.jobCardId]);
    claimed(await tx.closeRequest.updateMany({
      where: { id: requestId, status: 'PENDING' },
      data: {
        status: 'APPROVED',
        decidedById: user.id,
        decidedAt: new Date(),
        decisionNotes: decisionNotes?.trim() || null,
      },
    }), 'This close request was just decided by someone else — refresh the page.');
    claimed(await tx.jobCard.updateMany({
      where: { id: request.jobCardId, status: JobCardStatus.READY_FOR_COLLECTION },
      data: { status: JobCardStatus.CLOSED, closedAt: new Date() },
    }), 'This Job Card is no longer Ready for Collection (it was just changed) — refresh the page.');
    // A pending cancellation can no longer happen; resolve it.
    await tx.cancellationRequest.updateMany({
      where: { jobCardId: request.jobCardId, status: 'PENDING' },
      data: { status: 'DECLINED', decidedById: user.id, decidedAt: new Date(), decisionNotes: 'Superseded — the Job Card was closed.' },
    });
    // Withdraw parts requests and outside purchases still open for it, and
    // return reserved stock to the shelf.
    withdrawn = await withdrawOpenSourcing(tx, { jobCardId: request.jobCardId }, user.id, 'Withdrawn automatically — the Job Card was closed.');
  });

  await writeAuditLog({
    userId: user.id,
    action: 'job_card.status_updated',
    entityType: 'JobCard',
    entityId: request.jobCardId,
    metadata: { withdrawn: withdrawn && (withdrawn.slips.length || withdrawn.procurements.length) ? withdrawn : undefined,  from: 'READY_FOR_COLLECTION', to: 'CLOSED', notes: decisionNotes?.trim() || undefined, ...(credit ? { onCredit: { balance: credit.balance, owedIncludingThis: credit.owedIncludingThis, limit: credit.limit } } : {}) },
  });
  if (credit && !credit.withinLimit) {
    await writeAuditLog({ userId: user.id, action: 'credit.closed_over_limit', entityType: 'JobCard', entityId: request.jobCardId, metadata: { owedIncludingThis: credit.owedIncludingThis, limit: credit.limit, notes: decisionNotes?.trim() || undefined } });
  }

  try {
    // Independent lookups for the email, run in parallel.
    const [approver, orgContext] = await Promise.all([prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true } }), getWorkshopOrgContext(request.jobCard.department?.name)]);
    const websiteUrl = websiteBaseUrl();
    const portalUrl = portalBaseUrl();
    const vehicleDescription = [request.jobCard.vehicle.make, request.jobCard.vehicle.model].filter(Boolean).join(' ') || 'Vehicle';

    // Closing the Job Card is the workshop's own step (Stage 4, item 19): the customer hears "ready for
    // collection", the invoice and receipts, and "collected" at check-out. "Closed" reaches them only
    // when the organisation tells customers about internal steps (Organisation.customerHearsInternalSteps,
    // off in this edition).
    if (await customerHearsInternalSteps(request.jobCard.branchId)) {
      await whatsAppToCustomer({ customerId: request.jobCard.customerId, key: 'job_closed', related: { type: 'JobCard', id: request.jobCardId }, values: { record: jobRecord(request.jobCard.jobNumber), vehicle: vehicleText(request.jobCard.vehicle), link: `${websiteUrl}/customer-portal/dashboard` } });
      await sendEmail(
        request.jobCard.customer.email,
        `Your job card ${request.jobCard.jobNumber} is closed`,
        renderCustomerJobCardClosedEmail({
          ...(await addressee(request.jobCard.customer)),
          jobNumber: request.jobCard.jobNumber,
          vehicleDescription,
          dashboardUrl: `${websiteUrl}/customer-portal/dashboard`,
          logoUrl: `${websiteUrl}/images/logo/email-logo.png`,
          companyName: orgContext.companyName,
          branchName: orgContext.branchName,
        }),
      );
    }

    const recipientIds = new Set<string>();
    if (request.jobCard.createdById) recipientIds.add(request.jobCard.createdById);
    if (request.jobCard.supervisorId) recipientIds.add(request.jobCard.supervisorId);
    if (request.jobCard.assignedTechnicianId) recipientIds.add(request.jobCard.assignedTechnicianId);
    const managers = await listEligibleManagersForBranch(request.jobCard.branchId);
    for (const m of managers.supervisors) recipientIds.add(m.id);

    const staffRecipients = await prisma.user.findMany({
      where: { id: { in: Array.from(recipientIds) } },
      select: { id: true, fullName: true, email: true },
    });

    for (const recipient of staffRecipients) {
      await sendEmail(
        recipient.email,
        `Job Card ${request.jobCard.jobNumber} closed`,
        renderJobCardClosedStaffEmail({
          recipientName: recipient.fullName,
          jobNumber: request.jobCard.jobNumber,
          customerName: customerNameForStaffText(request.jobCard.customer),
          closedByName: approver?.fullName ?? 'The manager',
          jobCardUrl: `${portalUrl}/workshop/job-cards/${request.jobCardId}`,
          logoUrl: `${portalUrl}/images/logo/email-logo.png`,
          companyName: orgContext.companyName,
          branchName: orgContext.branchName,
          departmentName: orgContext.departmentName,
        }),
      );
    }
  } catch (err) {
    logFailure('Failed to send close-approval emails', request.jobCardId, err);
  }
}

/** The Manager declines. Status is untouched; only the requester is notified. */
export async function declineCloseRequest(requestId: string, decisionNotes?: string): Promise<void> {
  // Decisions are never taken during an assisted session (the assistant approves nothing).
  await refuseDuringAssist('declineCloseRequest');
  const request = await prisma.closeRequest.findUnique({
    where: { id: requestId },
    select: {
      id: true,
      status: true,
      requestedById: true,
      jobCardId: true,
      jobCard: {
        select: {
          branchId: true,
          jobNumber: true,
          customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } },
          department: { select: { name: true } },
        },
      },
    },
  });
  if (!request) {
    throw new WorkshopActionError('Close request not found.');
  }
  if (request.status !== 'PENDING') {
    throw new WorkshopActionError('This close request has already been decided.');
  }
  const user = await requireEligibleManager(request.jobCard.branchId, 'workshop.close.approve');

  claimed(await prisma.closeRequest.updateMany({
    where: { id: requestId, status: 'PENDING' },
    data: {
      status: 'DECLINED',
      decidedById: user.id,
      decidedAt: new Date(),
      decisionNotes: decisionNotes?.trim() || null,
    },
  }), 'This close request was just decided by someone else — refresh the page.');

  await writeAuditLog({
    userId: user.id,
    action: 'close.declined',
    entityType: 'JobCard',
    entityId: request.jobCardId,
    metadata: { notes: decisionNotes?.trim() || undefined },
  });

  try {
    const [decliner, requester] = await Promise.all([
      prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true } }),
      prisma.user.findUnique({ where: { id: request.requestedById }, select: { fullName: true, email: true } }),
    ]);
    if (!requester) return;
    const orgContext = await getWorkshopOrgContext(request.jobCard.department?.name);
    const portalUrl = portalBaseUrl();
    await whatsAppToStaff({
      to: [{ id: request.requestedById }], key: 'staff_update', related: { type: 'JobCard', id: request.jobCardId },
      values: { what: `Your request to close Job Card ${request.jobCard.jobNumber} was declined`, details: detailsLine([['Customer', customerNameForStaffText(request.jobCard.customer)], ['By', decliner?.fullName ?? 'The manager'], ['Note', decisionNotes?.trim()]]), link: `${portalUrl}/workshop/job-cards/${request.jobCardId}` },
    });
    await sendEmail(
      requester.email,
      `Close request declined — Job Card ${request.jobCard.jobNumber}`,
      renderCloseRequestDeclinedEmail({
        recipientName: requester.fullName,
        jobNumber: request.jobCard.jobNumber,
        customerName: customerNameForStaffText(request.jobCard.customer),
        declinedByName: decliner?.fullName ?? 'The manager',
        decisionNotes,
        jobCardUrl: `${portalUrl}/workshop/job-cards/${request.jobCardId}`,
        logoUrl: `${portalUrl}/images/logo/email-logo.png`,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
      }),
    );
  } catch (err) {
    logFailure('Failed to send close-declined email', request.jobCardId, err);
  }
}

// ---------------------------------------------------------------------------
// WORKSHOP CUSTODY: vehicles on site and not checked out, grouped for the
// "Vehicles In Custody" dashboard, plus the approval-deadline and
// collection reminders.
// ---------------------------------------------------------------------------

export type WorkshopCustodyEntry = {
  id: string;
  vehicleId: string;
  vehicleType: string | null;
  jobNumber: string;
  /** Opened as a routine service (shown with a Service badge). */
  isService?: boolean;
  customerId?: string;
  customerName: string;
  vehicleDescription: string;
  status: string;
  /** Working days since the category's anchor: customer notified (awaiting
   * approval), cancellation approved (cancelled), or moved to Ready for
   * Collection. Always 0 for In Service. */
  daysElapsed: number;
  /** Grace period in working days; set for the three action-required categories only. */
  totalGraceWorkingDays?: number;
  /** max(0, totalGraceWorkingDays - daysElapsed). */
  daysRemaining?: number;
  /** Reminders sent so far, counted from the audit trail. */
  remindersSent?: number;
  /** Staged reminder state (lib/custody-reminders): next number, whether it
   * can be sent now or from when, and who sent the last one. */
  reminder?: { sent: number; nextNumber: number; dueNow: boolean; dueFrom: string; lastSentByName: string | null; lastSentAt: string | null };
  /** ISO date the category's clock started (notified / cancelled / ready). */
  anchorAt?: string;
  /** ISO date the deadline falls on (all three action-required categories). */
  dueDate?: string;
  isOverdue: boolean;
  /** Set on an awaiting-approval entry with a cancellation request pending,
   * so a Manager can approve or decline it from the dashboard. */
  pendingCancellationRequest?: { id: string; reason: string; requestedByName: string };
  /** The customer's phones and the vehicle, for the WhatsApp message beside each emailed reminder. */
  whatsApp?: { phone: string | null; altPhone: string | null; organisation: boolean; plateNumber: string | null; make: string | null; model: string | null };
};

const CUSTODY_REMINDER_ACTIONS = ['approval.reminder_sent', 'collection.overdue_notice_sent', 'collection.ready_reminder_sent'] as const;

/** Data for the "Vehicles In Custody" dashboard: awaiting customer
 * approval, cancelled but not collected, and ready but not collected (each
 * with a deadline, days remaining and reminder count), plus In Service for
 * everything else still being worked on. */
export async function getWorkshopCustodySummary(search?: string): Promise<{
  total: number;
  awaitingApproval: WorkshopCustodyEntry[];
  cancelledPendingCollection: WorkshopCustodyEntry[];
  readyForCollection: WorkshopCustodyEntry[];
  inService: WorkshopCustodyEntry[];
}> {
  const reveal = await canRevealPrivate();
  await requireUser();
  const trimmedSearch = search?.trim();
  const jobCards = await prisma.jobCard.findMany({
    where: {
      // Only CHECKED_OUT means the vehicle has left. CLOSED is an administrative
      // sign-off and the vehicle may still be in the yard.
      status: { not: JobCardStatus.CHECKED_OUT },
      ...(await jobReach()),
      ...(trimmedSearch
        ? {
            OR: jobSearchOr(trimmedSearch, await privateSearchFence(), 'jobNumber', false) as Prisma.JobCardWhereInput[],
          }
        : {}),
    },
    select: {
      id: true,
      jobNumber: true,
      isService: true,
      status: true,
      readyForCollectionAt: true,
      customer: { select: { title: true, isPrivate: true, privateNumber: true, id: true, fullName: true, phone: true, altPhone: true, customerType: true } },
      vehicle: { select: { workshopNumber: true, isPrivate: true, id: true, make: true, model: true, plateNumber: true, vehicleType: true } },
      estimate: { select: { customerNotifiedAt: true } },
      // All requests: gives both the latest approval (cancelled entries) and any
      // pending request (awaiting-approval entries) from one query.
      cancellationRequests: {
        orderBy: { requestedAt: 'desc' },
        select: {
          id: true,
          status: true,
          reason: true,
          decidedAt: true,
          requestedBy: { select: { fullName: true } },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  const now = new Date();
  const awaitingApproval: WorkshopCustodyEntry[] = [];
  const cancelledPendingCollection: WorkshopCustodyEntry[] = [];
  const readyForCollection: WorkshopCustodyEntry[] = [];
  const inService: WorkshopCustodyEntry[] = [];

  for (const jc of jobCards as Array<{
    id: string;
    jobNumber: string;
    isService: boolean;
    status: string;
    readyForCollectionAt: Date | null;
    customer: { id: string; fullName: string; title: string | null; isPrivate: boolean; privateNumber: number | null; phone: string | null; altPhone: string | null; customerType: string };
    vehicle: { id: string; make: string | null; model: string | null; plateNumber: string | null; workshopNumber?: string | null; vehicleType: string | null };
    estimate: { customerNotifiedAt: Date | null } | null;
    cancellationRequests: { id: string; status: string; reason: string; decidedAt: Date | null; requestedBy: { fullName: string } }[];
  }>) {
    const vehicleDescription = [jc.vehicle.make, jc.vehicle.model].filter(Boolean).join(' ') || 'Vehicle';
    const base = {
      id: jc.id,
      vehicleId: jc.vehicle.id,
      vehicleType: jc.vehicle.vehicleType ?? null,
      jobNumber: jc.jobNumber,
      isService: jc.isService,
      customerId: jc.customer.id,
      customerName: customerName(jc.customer, reveal),
      vehicleDescription,
      status: jc.status,
      // For "Send on WhatsApp" beside the emailed reminders (no usable phone, no button).
      whatsApp: jc.customer.isPrivate && !reveal ? undefined : { phone: jc.customer.phone, altPhone: jc.customer.altPhone, organisation: String(jc.customer.customerType) === 'ORGANIZATION', plateNumber: jc.vehicle.plateNumber ?? jc.vehicle.workshopNumber ?? null, make: jc.vehicle.make, model: jc.vehicle.model },
    };

    if (jc.status === JobCardStatus.AWAITING_CUSTOMER_APPROVAL && jc.estimate?.customerNotifiedAt) {
      const anchor = jc.estimate.customerNotifiedAt;
      const daysElapsed = workingDaysBetween(anchor, now);
      const dueDate = addWorkingDays(anchor, APPROVAL_DEADLINE_WORKING_DAYS);
      const pending = jc.cancellationRequests.find((r) => r.status === 'PENDING');
      awaitingApproval.push({
        anchorAt: anchor ? new Date(anchor).toISOString() : undefined,
        ...base,
        daysElapsed,
        totalGraceWorkingDays: APPROVAL_DEADLINE_WORKING_DAYS,
        daysRemaining: Math.max(0, APPROVAL_DEADLINE_WORKING_DAYS - daysElapsed),
        dueDate: dueDate.toISOString(),
        isOverdue: daysElapsed >= APPROVAL_DEADLINE_WORKING_DAYS,
        pendingCancellationRequest: pending ? { id: pending.id, reason: pending.reason, requestedByName: pending.requestedBy.fullName } : undefined,
      });
    } else if (jc.status === JobCardStatus.CANCELLED) {
      const approved = jc.cancellationRequests.find((r) => r.status === 'APPROVED');
      const anchor = approved?.decidedAt;
      const daysElapsed = anchor ? workingDaysBetween(anchor, now) : 0;
      const dueDate = anchor ? addWorkingDays(anchor, CANCELLED_COLLECTION_GRACE_WORKING_DAYS) : undefined;
      cancelledPendingCollection.push({
        anchorAt: anchor ? new Date(anchor).toISOString() : undefined,
        ...base,
        daysElapsed,
        totalGraceWorkingDays: CANCELLED_COLLECTION_GRACE_WORKING_DAYS,
        daysRemaining: Math.max(0, CANCELLED_COLLECTION_GRACE_WORKING_DAYS - daysElapsed),
        dueDate: dueDate?.toISOString(),
        isOverdue: daysElapsed >= CANCELLED_COLLECTION_GRACE_WORKING_DAYS,
      });
    } else if (jc.status === JobCardStatus.READY_FOR_COLLECTION && jc.readyForCollectionAt) {
      const anchor = jc.readyForCollectionAt;
      const daysElapsed = workingDaysBetween(anchor, now);
      const dueDate = addWorkingDays(anchor, READY_FOR_COLLECTION_GRACE_WORKING_DAYS);
      readyForCollection.push({
        anchorAt: anchor ? new Date(anchor).toISOString() : undefined,
        ...base,
        daysElapsed,
        totalGraceWorkingDays: READY_FOR_COLLECTION_GRACE_WORKING_DAYS,
        daysRemaining: Math.max(0, READY_FOR_COLLECTION_GRACE_WORKING_DAYS - daysElapsed),
        dueDate: dueDate.toISOString(),
        isOverdue: daysElapsed >= READY_FOR_COLLECTION_GRACE_WORKING_DAYS,
      });
    } else {
      inService.push({ ...base, daysElapsed: 0, isOverdue: false });
    }
  }

  // One batched query for every action-required entry's reminder history.
  const actionRequiredIds = [...awaitingApproval, ...cancelledPendingCollection, ...readyForCollection].map((e) => e.id);
  if (actionRequiredIds.length > 0) {
    // Every reminder sent (with who and when); the audit trail is the source of
    // truth for the reminder state.
    const sentLog = await prisma.auditLog.findMany({
      where: { entityId: { in: actionRequiredIds }, action: { in: [...CUSTODY_REMINDER_ACTIONS] } },
      orderBy: { createdAt: 'asc' },
      select: { entityId: true, action: true, createdAt: true, userId: true },
    });
    const senderIds = [...new Set(sentLog.map((l: { userId: string | null }) => l.userId).filter((id: string | null): id is string => Boolean(id)))];
    const senders = senderIds.length ? await prisma.user.findMany({ where: { id: { in: senderIds } }, select: { id: true, fullName: true } }) : [];
    const senderName = new Map(senders.map((u: { id: string; fullName: string }) => [u.id, u.fullName]));
    const stage = (entries: WorkshopCustodyEntry[], kind: CustodyReminderKind, action: string) => {
      for (const entry of entries) {
        if (!entry.anchorAt) continue;
        const mine = sentLog.filter((l: { entityId: string | null; action: string }) => l.entityId === entry.id && l.action === action);
        const state = custodyReminderState(kind, new Date(entry.anchorAt), mine.map((l: { createdAt: Date }) => l.createdAt), now);
        const last = mine[mine.length - 1];
        entry.reminder = {
          sent: state.sent,
          nextNumber: state.nextNumber,
          dueNow: state.dueNow,
          dueFrom: state.dueFrom.toISOString(),
          lastSentByName: last?.userId ? senderName.get(last.userId) ?? null : null,
          lastSentAt: last ? new Date(last.createdAt).toISOString() : null,
        };
      }
    };
    stage(awaitingApproval, 'APPROVAL', 'approval.reminder_sent');
    stage(cancelledPendingCollection, 'CANCELLED_COLLECTION', 'collection.overdue_notice_sent');
    stage(readyForCollection, 'COLLECTION', 'collection.ready_reminder_sent');
    const counts = await prisma.auditLog.groupBy({
      by: ['entityId'],
      where: { entityId: { in: actionRequiredIds }, action: { in: [...CUSTODY_REMINDER_ACTIONS] } },
      _count: { _all: true },
    });
    // AuditLog.entityId is nullable in the schema, though the where clause
    // above guarantees it here.
    const countByEntityId = new Map<string, number>(
      counts
        .filter((c: { entityId: string | null; _count: { _all: number } }): c is { entityId: string; _count: { _all: number } } => c.entityId !== null)
        .map((c: { entityId: string; _count: { _all: number } }) => [c.entityId, c._count._all]),
    );
    for (const entry of [...awaitingApproval, ...cancelledPendingCollection, ...readyForCollection]) {
      entry.remindersSent = countByEntityId.get(entry.id) ?? 0;
    }
  }

  awaitingApproval.sort((a, b) => b.daysElapsed - a.daysElapsed);
  cancelledPendingCollection.sort((a, b) => b.daysElapsed - a.daysElapsed);
  readyForCollection.sort((a, b) => b.daysElapsed - a.daysElapsed);

  return { total: jobCards.length, awaitingApproval, cancelledPendingCollection, readyForCollection, inService };
}

/** Reminds a customer whose estimate is awaiting approval. Repeatable; each
 * send is audited (`approval.reminder_sent`), which is where the dashboard
 * count comes from. `reminderSentAt` holds the latest send. Used by the
 * front desk (workshop.customer.notify) and by runApprovalDeadlineChecks(). */
export async function sendApprovalReminder(jobCardId: string): Promise<void | ContactRefused> {
  await authorizeOnJobCard('workshop.customer.notify', jobCardId, 'sendApprovalReminder');
  const user = await requireUser();
  const refused = await privateContactRefusalJobCard(jobCardId);
  if (refused) return refused;
  const jobCard = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      status: true,
      jobNumber: true,
      customerId: true,
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, fullName: true, email: true, customerType: true } },
      vehicle: { select: { workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true } },
      estimate: {
        select: {
          id: true,
          customerNotifiedAt: true,
          customerApprovedAt: true,
          customerApprovedVia: true,
          ...ESTIMATE_TOTALS_SELECT,
        },
      },
      ...JOB_CARD_BILLING_SELECT,
    },
  });
  if (!jobCard || jobCard.status !== JobCardStatus.AWAITING_CUSTOMER_APPROVAL || !jobCard.estimate?.customerNotifiedAt) {
    throw new WorkshopActionError('This Job Card is not currently awaiting customer approval.');
  }

  const total = jobCardTotals(jobCard.estimate, billingOf(jobCard)).total;
  // The deposit for this customer (the one rule; none for an organisation or when switched off).
  const deposit = depositDueOn(total, billingOf(jobCard), String(jobCard.customer.customerType));
  const dueDate = addWorkingDays(jobCard.estimate.customerNotifiedAt, APPROVAL_DEADLINE_WORKING_DAYS);
  const formatNaira = (value: number) => `₦${value.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const websiteUrl = websiteBaseUrl();
  const orgContext = await getWorkshopOrgContext();

  // No email on file (an imported customer): stop before anything is recorded as sent.
  if (!jobCard.customer.email) throw new WorkshopActionError(NO_CUSTOMER_EMAIL);

  await prisma.estimate.update({ where: { id: jobCard.estimate.id }, data: { reminderSentAt: new Date() } });

  // Staged reminders (lib/custody-reminders): refused until due.
  const priorSends = await prisma.auditLog.findMany({ where: { entityId: jobCardId, action: 'approval.reminder_sent' }, select: { createdAt: true } });
  const reminderState = custodyReminderState('APPROVAL', jobCard.estimate.customerNotifiedAt, priorSends.map((r: { createdAt: Date }) => r.createdAt));
  if (!reminderState.dueNow) {
    throw new WorkshopActionError(notDueYetMessage('APPROVAL', reminderState));
  }

  await writeAuditLog({
    userId: user.id,
    action: 'approval.reminder_sent',
    entityType: 'JobCard',
    entityId: jobCardId,
  });

  // Counted after the audit entry above, so this send is included.
  const reminderNumber = await prisma.auditLog.count({
    where: { entityId: jobCardId, action: 'approval.reminder_sent' },
  });
  // Not answered yet: a fresh approval link (the older one stops working).
  const approvalUrl = wentAhead(jobCard.estimate)
    ? null
    : await issueApprovalLink(jobCard.estimate.id, user.id).then((l) => approvalLinkUrl(websiteUrl, l.token)).catch((err) => { logFailure('Failed to make the estimate approval link', jobCardId, err); return null; });

  await whatsAppToCustomer({
    customerId: jobCard.customerId, key: 'estimate_reminder', related: { type: 'JobCard', id: jobCardId },
    values: { vehicle: vehicleText(jobCard.vehicle), record: jobRecord(jobCard.jobNumber), start: deposit.amount > 0 ? `Work starts once you approve it and the deposit of ${formatNaira(deposit.amount)} is received.` : 'Work starts as soon as you approve it.', answerBy: waLongDate(dueDate), link: approvalUrl ?? customerLinks(websiteUrl).jobCard(jobCardId) },
  });
  await sendEmail(
    jobCard.customer.email,
    `Reminder: your estimate is waiting: job card ${jobCard.jobNumber}`,
    renderCustomerApprovalReminderEmail({
      ...(await addressee(jobCard.customer)),
      jobNumber: jobCard.jobNumber,
      vehicleDescription: [jobCard.vehicle.make, jobCard.vehicle.model].filter(Boolean).join(' ') || 'Vehicle',
      totalEstimate: formatNaira(total),
      minimumDepositAmount: deposit.amount > 0 ? formatNaira(deposit.amount) : null,
      depositPercent: Math.round(deposit.fraction * 100),
      approvalUrl,
      dueDate: dueDate.toLocaleDateString('en-NG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Africa/Lagos' }),
      reminderNumber,
      dashboardUrl: `${customerLinks(websiteUrl).jobCard(jobCardId)}`,
      logoUrl: `${websiteUrl}/images/logo/email-logo.png`,
      companyName: orgContext.companyName,
      branchName: orgContext.branchName,
    }),
  );
}

/** Master Admin's manual "run today's checks": sends due approval reminders
 * and counts Job Cards past the deadline. Never cancels anything; that
 * stays a Manager-approved cancellation request, so staff can still extend
 * grace when a customer asks. */
export async function runApprovalDeadlineChecks(): Promise<{ remindersSent: number; overdueCount: number }> {
  if (!(await currentUserIsMasterAdmin())) {
    throw new WorkshopActionError('You do not have permission to run this check.');
  }

  const candidates = await prisma.jobCard.findMany({
    where: { status: JobCardStatus.AWAITING_CUSTOMER_APPROVAL },
    select: {
      id: true,
      estimate: { select: { customerNotifiedAt: true, reminderSentAt: true } },
    },
  });

  const now = new Date();
  let remindersSent = 0;
  let overdueCount = 0;

  for (const jc of candidates as Array<{ id: string; estimate: { customerNotifiedAt: Date | null; reminderSentAt: Date | null } | null }>) {
    if (!jc.estimate?.customerNotifiedAt) continue;
    const daysElapsed = workingDaysBetween(jc.estimate.customerNotifiedAt, now);

    // Past the deadline: count it for review, never auto-cancel.
    if (daysElapsed >= APPROVAL_DEADLINE_WORKING_DAYS) {
      overdueCount += 1;
    } else if (daysElapsed >= APPROVAL_REMINDER_WORKING_DAYS && !jc.estimate.reminderSentAt) {
      try {
        // A private client's reminder is sent by the MD or the Administrator, not by the scheduled run.
        if (!isContactRefused(await sendApprovalReminder(jc.id))) remindersSent += 1;
      } catch (err) {
        logFailure('Failed to send approval reminder', jc.id, err);
      }
    }
  }

  return { remindersSent, overdueCount };
}

/** Manually notifies the customer of a cancelled Job Card's uncollected
 * vehicle. Only an eligible Manager (or Master Admin). Never automatic. */
export async function notifyOverdueCancelledVehicle(jobCardId: string, notes?: string): Promise<void | ContactRefused> {
  const jobCard = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      status: true,
      branchId: true,
      jobNumber: true,
      customerId: true,
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, email: true } },
      vehicle: { select: { workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true } },
      cancellationRequests: {
        where: { status: 'APPROVED' },
        orderBy: { decidedAt: 'desc' },
        take: 1,
        select: { decidedAt: true },
      },
    },
  });
  if (!jobCard || jobCard.status !== JobCardStatus.CANCELLED) {
    throw new WorkshopActionError('This Job Card is not currently cancelled.');
  }
  const anchor = jobCard.cancellationRequests[0]?.decidedAt;
  if (!anchor) {
    throw new WorkshopActionError('No cancellation record found for this Job Card.');
  }
  const user = await requireEligibleManager(jobCard.branchId, 'workshop.close.approve');
  const refused = await privateContactRefusal(jobCard.customer);
  if (refused) return refused;
  // Staged reminders (lib/custody-reminders): refused until due.
  const priorSends = await prisma.auditLog.findMany({ where: { entityId: jobCardId, action: 'collection.overdue_notice_sent' }, select: { createdAt: true } });
  const reminderState = custodyReminderState('CANCELLED_COLLECTION', anchor, priorSends.map((r: { createdAt: Date }) => r.createdAt));
  if (!reminderState.dueNow) {
    throw new WorkshopActionError(notDueYetMessage('CANCELLED_COLLECTION', reminderState));
  }
  const daysElapsed = workingDaysBetween(anchor, new Date());

  // No email on file (an imported customer): stop before anything is recorded as sent.
  if (!jobCard.customer.email) throw new WorkshopActionError(NO_CUSTOMER_EMAIL);

  await writeAuditLog({
    userId: user.id,
    action: 'collection.overdue_notice_sent',
    entityType: 'JobCard',
    entityId: jobCardId,
    metadata: { daysElapsed, notes: notes?.trim() || undefined },
  });

  // Counted after the audit entry above, so this send is included.
  const reminderNumber = await prisma.auditLog.count({
    where: { entityId: jobCardId, action: 'collection.overdue_notice_sent' },
  });

  const websiteUrl = websiteBaseUrl();
  const orgContext = await getWorkshopOrgContext();
  await whatsAppToCustomer({ customerId: jobCard.customerId, key: 'cancelled_vehicle_waiting', related: { type: 'JobCard', id: jobCardId }, values: { vehicle: vehicleText(jobCard.vehicle), branch: orgContext.branchName || 'the branch', record: jobRecord(jobCard.jobNumber) } });
  await sendEmail(
    jobCard.customer.email,
    `Please collect your vehicle: job card ${jobCard.jobNumber}`,
    renderCustomerCollectionOverdueEmail({
      ...(await addressee(jobCard.customer)),
      jobNumber: jobCard.jobNumber,
      vehicleDescription: [jobCard.vehicle.make, jobCard.vehicle.model].filter(Boolean).join(' ') || 'Vehicle',
      daysSinceCancellationLabel: pluralize(daysElapsed, 'working day'),
      reminderNumber,
      dashboardUrl: `${customerLinks(websiteUrl).jobCard(jobCardId)}`,
      logoUrl: `${websiteUrl}/images/logo/email-logo.png`,
      companyName: orgContext.companyName,
      branchName: orgContext.branchName,
    }),
  );
}

/** Reminds a customer whose vehicle is ready for collection. Repeatable and
 * audited (`collection.ready_reminder_sent`); front desk
 * (workshop.customer.notify). Reuses the original "ready for collection" email. */
export async function sendReadyForCollectionReminder(jobCardId: string): Promise<void | ContactRefused> {
  const user = await requireUser();
  // Telling the customer is front-desk work, on a Job Card within reach.
  await authorizeOnJobCard('workshop.customer.notify', jobCardId, 'sendReadyForCollectionReminder');
  const refused = await privateContactRefusalJobCard(jobCardId);
  if (refused) return refused;
  const jobCard = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      status: true,
      jobNumber: true,
      readyForCollectionAt: true,
      customerId: true,
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, email: true } },
      vehicle: { select: { workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true } },
    },
  });
  if (!jobCard || jobCard.status !== JobCardStatus.READY_FOR_COLLECTION || !jobCard.readyForCollectionAt) {
    throw new WorkshopActionError('This Job Card is not currently ready for collection.');
  }

  const dueDate = addWorkingDays(jobCard.readyForCollectionAt, READY_FOR_COLLECTION_GRACE_WORKING_DAYS);
  const websiteUrl = websiteBaseUrl();
  const orgContext = await getWorkshopOrgContext();

  // Staged reminders (lib/custody-reminders): refused until due.
  const priorSends = await prisma.auditLog.findMany({ where: { entityId: jobCardId, action: 'collection.ready_reminder_sent' }, select: { createdAt: true } });
  const reminderState = custodyReminderState('COLLECTION', jobCard.readyForCollectionAt, priorSends.map((r: { createdAt: Date }) => r.createdAt));
  if (!reminderState.dueNow) {
    throw new WorkshopActionError(notDueYetMessage('COLLECTION', reminderState));
  }

  // No email on file (an imported customer): stop before anything is recorded as sent.
  if (!jobCard.customer.email) throw new WorkshopActionError(NO_CUSTOMER_EMAIL);

  await writeAuditLog({
    userId: user.id,
    action: 'collection.ready_reminder_sent',
    entityType: 'JobCard',
    entityId: jobCardId,
  });

  // Counted after the audit entry above, so this send is included.
  const reminderNumber = await prisma.auditLog.count({
    where: { entityId: jobCardId, action: 'collection.ready_reminder_sent' },
  });

  await whatsAppToCustomer({ customerId: jobCard.customerId, key: 'ready_for_collection', related: { type: 'JobCard', id: jobCardId }, values: { vehicle: vehicleText(jobCard.vehicle), branch: orgContext.branchName || 'the branch', record: jobRecord(jobCard.jobNumber), collectBy: waLongDate(dueDate) } });
  await sendEmail(
    jobCard.customer.email,
    `Reminder: your vehicle is ready for collection: job card ${jobCard.jobNumber}`,
    renderCustomerReadyForCollectionEmail({
      ...(await addressee(jobCard.customer)),
      jobNumber: jobCard.jobNumber,
      vehicleDescription: [jobCard.vehicle.make, jobCard.vehicle.model].filter(Boolean).join(' ') || 'Vehicle',
      dueDate: dueDate.toLocaleDateString('en-NG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Africa/Lagos' }),
      reminderNumber,
      dashboardUrl: `${customerLinks(websiteUrl).jobCard(jobCardId)}`,
      logoUrl: `${websiteUrl}/images/logo/email-logo.png`,
      companyName: orgContext.companyName,
      branchName: orgContext.branchName,
    }),
  );
}


// Cached per request.
const currentUserIsMasterAdminCached = perRequest('currentUserIsMasterAdmin', currentUserIsMasterAdminUncached);
export async function currentUserIsMasterAdmin(): Promise<boolean> {
  return currentUserIsMasterAdminCached();
}


// Cached per request.
const listEligibleManagersForBranchCached = cache(listEligibleManagersForBranchUncached);
export async function listEligibleManagersForBranch(branchId: string): Promise<EligibleSupervisorResult> {
  if (!(await branchInMyOrganisationOrSystem(branchId))) return { supervisors: [], usingFallback: false };
  return listEligibleManagersForBranchCached(branchId);
}

/** Only within the person's scope (branch); out of scope behaves as "not found". */
export async function getJobCard(id: string) {
  const rec = await getJobCardUnscoped(id);
  if (!rec) return rec;
  // The people on the job count: a technician opens only the jobs assigned to them.
  const allowed = await mayOpenJobCard(id, `JobCard:${id}`);
  if (!allowed) return null;
  // Cut where it is read: no prices, payments or refunds without the money permission, no phone, email or address without the contact one.
  const [money, contact] = await Promise.all([allows('workshop.job_card.money'), allows('workshop.customer.contact')]);
  // Extra A: a job of a customer who has since sold the car shows it as it was then (never its new owner's plate),
  // and on the customer's own job the car is private exactly when they are (lib/private-mask ownCustomerDecides).
  return presentPrivate({
    ...rec,
    vehicle: ownCustomerDecides({ customer: rec.customer, vehicle: await vehicleAsKnownBy(prisma, rec.customerId, rec.vehicle) }).vehicle,
    customer: contact ? rec.customer : withoutContact(rec.customer),
    estimate: money ? rec.estimate : withoutEstimatePrices(rec.estimate),
    payments: money ? rec.payments : [],
    refunds: money ? rec.refunds : [],
  });
}
