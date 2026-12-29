import { paymentMethodLabel } from '@ejo/utils/billing';
import { addressee } from '@/lib/addressee';
import { INVOICE_WAITING, INVOICE_WAITING_NOTE } from '@/lib/invoice-gate-core';
import { goAheadHow, wentAhead } from '@ejo/utils/go-ahead';
import { PaymentMethodChoice } from '@/components/PaymentMethodChoice';
import { VehicleRecordLink } from '@/components/VehicleRecordLink';
import { layoutGuardRoute } from '@/lib/authz/layout-guard';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { canRevealPrivate } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { actorLabel } from '@/lib/assist/rules';
import { readPaymentError } from '@/lib/payment-flash';
import { getReworkView } from '@/lib/actions/rework';
import { ReworkPanel } from '@/components/workshop/ReworkPanel';
import { balanceDue, lineQuantity, paidNet, shownKobo, shownTermsVersion, shownToCustomer, type KeptOriginal } from '@ejo/utils/billing';
import { KEPT_ORIGINAL_SELECT } from '@/lib/receipt-money';
import { agreedTermsVersion } from '@/lib/document-terms';
import { canRequestRoadTestOn } from '@/lib/actions/security';
import { jobCardVisible, can, allows, getPrincipal } from '@/lib/authz/server';
import { organisationOfBranch, priceWarnings, shownDuration } from '@/lib/enyo/ml/models';
import { getEnyoSettings } from '@/lib/enyo/settings';
import { ReadyEstimate, UnusualPrice } from '@/components/enyo/EnyoInsights';
import { RoadTestsPanel } from '@/components/RoadTestsPanel';
import { listRoadTestsFor } from '@/lib/actions/security';
import { securityActionDetail } from '@/lib/security-labels';
import { LoadingLink } from '@/components/LoadingLink';
import { depositDueOn, vatIsFixed, discountNeedsManager, discountPercent, isCustomerLine, jobCardTotals, paidInFull } from '@/lib/estimate-billing';
import { creditStanding } from '@/lib/credit';
import { APPROVED_VIA_LABEL } from '@/lib/customer-approval';
import { PAYMENT_RECORDED_CONTINUE, PAYMENT_RECORDED_STILL_WAITING, depositThatStarts, historyActionOf, sentFigures, startedOnPaymentWords } from '@/lib/started-on-payment-core';
import { ApprovalLinkPanel } from '@/components/ApprovalLinkPanel';
import { recordCustomerApprovalByPhoneFormAction } from '@/lib/actions/customer-approval-form-handlers';
import { canIssueInvoices, getJobCardInvoice } from '@/lib/actions/invoices';
import { creditedOnJobCard } from '@/lib/invoices';
import { emailInvoiceFormAction, issueInvoiceFormAction } from '@/lib/actions/invoices-form-handlers';
import { listCreditNotes } from '@/lib/actions/credit-notes';
import { CreditNotesPanel } from '@/components/CreditNotesPanel';
import { getJobCardBilling } from '@/lib/actions/estimate-billing';
import { JobCardBillingPanel } from '@/components/JobCardBillingPanel';
import { humanizeAction } from '@/lib/humanize-action';
import { listWarrantiesFor, getPartWarrantyBadges } from '@/lib/actions/warranty';
import { WarrantyList } from '@/components/WarrantyList';
import { JobCardStatusForm } from '@/components/JobCardStatusForm';
import { ContinueWithoutCustomer } from '@/components/ContinueWithoutCustomer';
import { DIRECT_LABEL } from '@/lib/direct-invoice-core';
import { CONTINUE_CHOICE_WORDS, IN_PERSON_VIA, mayContinue, noCustomerApproval, prepareRefusal, skipsTheCustomersAnswer } from '@/lib/continue-without-approval-core';
import { issuePreparedInvoiceFormAction } from '@/lib/actions/prepare-invoice-form-handlers';
import { loadPrepareJob } from '@/lib/prepare-original';
import { prisma } from '@ejo/database';
import { preparedStateOf, preparedVersion } from '@/lib/prepare-invoice-core';
import { CONTINUE_WITHOUT_APPROVAL } from '@/lib/authz/catalogue';
import { AuditTrail } from '@/components/AuditTrail';
import { getSelectableJobCardStatuses, isReworkTransition } from '@/lib/job-card-status-rules';
import { visitDurations } from '@/lib/visit-durations';
import { listRefunds } from '@/lib/actions/refunds';
import { RefundsPanel } from '@/components/RefundsPanel';
import { PrintMenu } from '@/components/print/PrintMenu';
import { notFound } from 'next/navigation';
import { actsForAnyRole, getJobCard, getJobCardAuditTrail, getJobCardEstimate, getJobCardPayments, getCancellationRequests, getCloseRequests, listAssignableStaff, listEligibleSupervisorsForJobCard, listEligibleManagersForBranch, listEligibleFinanceOfficersForBranch, currentUserIsMasterAdmin, currentUserId } from '@/lib/actions/workshop';
import { getJobCardSourcingNeeds } from '@/lib/actions/sourcing';
import { listPartCategories, listPartTypes } from '@/lib/actions/store';
import { EstimateLineItemForm } from '@/components/EstimateLineItemForm';
import { LikelyLinesCard } from '@/components/enyo/LikelyLinesCard';
import { Suspense } from 'react';
import { EstimateLinesTable, EstimateLineEditLink, EstimateLineRemoveButton, EstimateLineEditor, type EstimateLineView } from '@/components/EstimateLinesTable';
import { requestStoreMatchingFormAction } from '@/lib/actions/store-form-handlers';
import { COMMON_ESTIMATE_LINE_DESCRIPTIONS } from '@/lib/workshop-constants';
import { EstimateEditor } from '@/components/estimate/EstimateEditor';
import { ENTRY_TYPES, isEntryType, type EntryType } from '@/lib/estimate-entry';
import { groupBySection, hasSections } from '@/lib/estimate-sections';
import { OneTapResend } from '@/components/OneTapWarning';
import { SKIP_KINDS, isSkipKind, readDraft } from '@/lib/skips-core';
import { holdsReleaseRight } from '@/lib/release-delegation';
import { qcNotPassedLine } from '@/lib/qc-papers';
import { markReadyFormAction } from '@/lib/actions/job-flow-form-handlers';
import { approveEstimateAloneFormAction, approveJobCardFormAction, rejectJobCardFormAction, reassignSupervisorFormAction, updateEstimateLineItemFormAction, deleteEstimateLineItemFormAction, notifySupervisorAboutEstimateFormAction, notifyTechnicianAboutEstimateFormAction, submitEstimateForValidationFormAction, approveEstimateFormAction, approveEstimateAsManagerFormAction, setEstimateDiscountFormAction, setEstimateLineDiscountFormAction, returnEstimateForChangesFormAction, recordPaymentFormAction, applyCustomerCreditFormAction, requestJobCardCancellationFormAction, approveCancellationRequestFormAction, declineCancellationRequestFormAction, requestJobCardCloseFormAction, approveCloseRequestFormAction, declineCloseRequestFormAction, updateJobCardStatusFormAction } from '@/lib/actions/workshop-form-handlers';
import { formatDateOnly, formatDateTime } from '@/lib/utils/format-date';
import { SubmitButton } from '@/components/SubmitButton';
import { customerCredit } from '@/lib/customer-credit';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { getImportOrigin } from '@/lib/actions/data-exchange';
import { RecycleBinPanel } from '@/components/RecycleBinPanel';
import { getRecycleBinOffer } from '@/lib/actions/recycle-bin';
import { PaymentAmountField } from '@/components/PaymentAmountField';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';
import { pluralize, pluralizeWord } from '@/lib/utils/pluralize';
import { IdempotencyKey } from '@/components/IdempotencyKey';
import { PageTitle, StatusChip } from '@/components/ui';
import { CustomerLink } from '@/components/CustomerLink';
import { RefineTextButton } from '@/components/enyo/RefineTextButton';
import { SapTrail } from '@/components/data-exchange/SapTrail';
import { featureOn, moduleIsOn, oldSystemName } from '@/lib/modules';
import { serviceJobCardCycle } from '@/lib/vehicle-service-cycle';
import { ServiceJobCardBadge } from '@/components/ServiceJobCardBadge';
import { JobFlowPanel, FLOW_STATUS_MESSAGE } from '@/components/JobFlowPanel';
import { JobCardPhotos } from '@/components/JobCardPhotos';
import { listJobCardPhotos } from '@/lib/actions/job-card-photos';
import { checkInStatus } from '@/lib/actions/check-in';
import { TechnicianBox, technicianLine } from '@/components/TechnicianBox';
import { isVerifiedStaff } from '@/lib/staff-status';
import { jobFlowSteps } from '@/lib/job-flow';
import { listJobStaff } from '@/lib/actions/job-flow';
import { getExamination } from '@/lib/actions/examination';
import { listRepairs } from '@/lib/actions/repairs';
import { getQualityCheck } from '@/lib/actions/quality-check';
import { JobWorkCards } from '@/components/JobWorkCards';
import { revisionName, revisionStatusLabel } from '@/lib/workshop/revisions';
import { WhatsAppLink } from '@/components/WhatsAppLink';
import { WhatsAppSendButton } from '@/components/WhatsAppSendButton';
import { SendEstimatePanel } from '@/components/SendEstimatePanel';
import { whatsAppConfigured } from '@/lib/whatsapp/send';
import { jobCardNoticesFor, customerCanWhatsApp, customerWhatsAppUrl, jobCardNoticeMessage, readyForCollectionMessage, refundMessage, type JobCardNotice } from '@/lib/whatsapp-messages';
import { workshopContactFor } from '@/lib/workshop-core';
import { websiteBaseUrl } from '@/lib/portal-url';
import { customerLinks } from '@/lib/customer-links-core';
import { SaveForm } from '@/components/SaveForm';

// Switched per edition (the D'Phoenix Autocare edition has no Store, Warranty
// or outside-purchase approvals): their parts of this page are hidden, the
// code is kept, and switching a module back on brings them back.
const STORE_ON = moduleIsOn('inventory');
const WARRANTY_ON = moduleIsOn('warranty');
// Road tests are requested through Security; with the module off (this edition) the panel is not shown.
const SECURITY_ON = moduleIsOn('security');
const EPR_ON = featureOn('externalProcurement');


const STATUS_LABEL: Record<string, string> = {
  CHECKED_IN: 'Checked In',
  IN_PROGRESS: 'In Progress',
  AWAITING_PARTS: 'Awaiting Parts',
  QUALITY_CHECK: 'Quality Check',
  AWAITING_CUSTOMER_APPROVAL: 'Awaiting Customer Approval',
  COMPLETED: 'Completed',
  READY_FOR_COLLECTION: 'Ready for Collection',
  CLOSED: 'Closed',
  CHECKED_OUT: 'Checked Out',
  CANCELLED: 'Cancelled',
};

// Unlisted actions fall back to humanizeAction(), so a new audit action
// only needs an entry here for a nicer label.
const AUDIT_ACTION_LABEL: Record<string, string> = {
  'job_card.moved_to_recycle_bin': 'Moved to the Recycle bin',
  'job_card.restored_from_recycle_bin': 'Restored from the Recycle bin',
  'road_test.requested': 'Road test requested',
  'road_test.approved': 'Road test approved by the Manager',
  'road_test.declined': 'Road test declined',
  'road_test.cancelled': 'Road test cancelled',
  'road_test.gate_out': 'Out on road test',
  'road_test.gate_in': 'Back from road test',
  'vehicle.gate_exit': 'Left through the gate',
  'job_card.line_bill_to_set': 'Who pays changed',
  'warranty.issued': 'Warranties issued',
  'job_card.created': 'Job Card created',
  'job_card.created_from_vehicle_service': 'Created from Vehicle Service',
  'job_card.approved': 'Job Card approved',
  'job_card.rejected': 'Job Card rejected',
  'job_card.supervisor_reassigned': 'Supervisor reassigned',
  'job_card.status_updated': 'Status updated',
  'assignment.accepted': 'Technician accepted',
  'assignment.rejected': 'Technician declined',
  'estimate.saved': 'Estimate saved',
  'estimate.approved_alone': 'Estimate approved (one person runs this job)',
  'job_card.run_alone': 'Run by one person: no supervisor or technician steps',
  'job_card.step_skipped': 'A step was skipped',
  // Flexible steps: a warning gone past in one tap (recorded), and a close or cancel by the MD alone (row 28).
  'step.skipped': 'Went on past a warning',
  'job_card.md_alone': 'Done by the MD alone',
  'job_card.inspection_recorded': 'Inspection done',
  'job_card.inspection_skipped': 'Inspection skipped',
  'job_card.people_set': 'Supervisor and technician chosen',
  'job_card.supervisor_signed_on_behalf': "Supervisor's approval recorded on their behalf",
  'job_card.technician_signed_on_behalf': "Technician's \"work done\" recorded on their behalf",
  'estimate.line_item_added': 'Estimate line added',
  'estimate.line_item_updated': 'Estimate line updated',
  'estimate.line_item_removed': 'Estimate line removed',
  'estimate.submitted': 'Estimate submitted for validation',
  'estimate.approved': 'Estimate approved',
  'estimate.manager_approved': 'Estimate approved by manager',
  'estimate.customer_notified': 'Customer notified of approved estimate',
  'estimate.nudge_to_technician': 'Supervisor notified technician about estimate',
  'estimate.nudge_to_supervisor': 'Technician notified supervisor about estimate',
  'payment.recorded': 'Payment recorded',
  'payment.approved': 'Work can proceed: the go-ahead and any deposit are in',
  'estimate.customer_approved': 'The customer approved the estimate',
  'estimate.started_on_payment': 'Started on a payment (not the customer’s approval)',
  'job_card.continued_without_customer': 'Continued without waiting for the customer',
  'invoice.prepared': 'Invoice prepared from the work done',
  'estimate.original_kept': 'Original estimate kept',
  'estimate.approved_at_invoice': 'Estimate approved when the invoice was issued',
  'invoice.issued_prepared': 'Prepared invoice issued',
  'estimate.customer_declined': 'The customer declined the estimate',
  'estimate.approval_link_sent': 'Approval link sent to the customer',
  'credit.closed_over_limit': 'Closed on credit over the credit limit (the MD)',
  'job_card.released': 'Vehicle released',
  'job_card.release_payment_override': 'Released with less paid than the rule asks (the MD)',
  'job_card.release_over_credit_limit': 'Released over the company’s credit limit (the MD)',
  'estimate.discount_set': 'Discount given on the estimate',
  'estimate.discount_removed': 'Discount on the estimate removed',
  'estimate.line_discount_set': 'Discount given on a line',
  'estimate.line_discount_removed': 'Discount on a line removed',
  'estimate.discount_approved': 'Discount approved by the Manager',
  'invoice.issued': 'Invoice issued',
  'invoice.waiting': 'Invoice waiting (invoices switched off for this role)',
  'invoice.emailed': 'Invoice emailed to the customer',
  'whatsapp.prepared': 'Message prepared for WhatsApp (sent from staff phone)',
  'cancellation.requested': 'Cancellation requested',
  'cancellation.approved': 'Cancellation approved',
  'cancellation.declined': 'Cancellation declined',
  'close.requested': 'Close requested',
  'close.declined': 'Close declined',
  'job_card.rework_requested': 'Sent back for rework',
  'job_card.technician_assigned': 'Technician assigned',
  'job_card.technician_removed': 'Technician removed',
  'refund.recorded': 'Refund recorded',
  'refund.completed': 'Refund completed — all money returned',
  'approval.reminder_sent': 'Approval reminder sent',
  'collection.overdue_notice_sent': 'Collection overdue notice sent',
  'collection.ready_reminder_sent': 'Ready-for-collection reminder sent',
  'part_request_slip.requested': 'Parts request raised',
  'part_request_slip.hod_approved': 'Parts request approved by HOD',
  'part_request_slip.store_approved': 'Parts request approved by Store',
  'part_request_slip.released': 'Parts request released',
  'part_request_slip.rejected': 'Parts request rejected',
  'external_procurement.requested': 'External procurement requested',
  'external_procurement.sent_to_manager': 'External procurement sent to Manager',
  'external_procurement.approved': 'External procurement approved',
  'external_procurement.disbursed': 'External procurement disbursed',
  'external_procurement.rejected': 'External procurement rejected',
  'estimate.store_matching_requested': 'Store matching requested',
  'estimate.store_matching_completed': 'Store matching completed',
  'estimate_line.store_matched': 'Store Part line matched',
};

const PART_REQUEST_STATUS_LABEL: Record<string, string> = {
  PENDING_HOD_APPROVAL: 'Awaiting HOD approval',
  PENDING_STORE_APPROVAL: 'Awaiting Store approval',
  APPROVED: 'Approved — awaiting release',
  RELEASED: 'Released',
  REJECTED: 'Rejected',
};

const EXTERNAL_PROCUREMENT_STATUS_LABEL: Record<string, string> = {
  PENDING_FINANCE_REVIEW: 'Awaiting Finance review',
  PENDING_MANAGER_APPROVAL: 'Awaiting Manager approval',
  APPROVED: 'Approved — awaiting disbursement',
  DISBURSED: 'Disbursed',
  REJECTED: 'Rejected',
};

const PART_REQUEST_STATUS_BADGE_CLASS: Record<string, string> = {
  PENDING_HOD_APPROVAL: 'bg-[var(--ejo-warning)]/15 text-[var(--ejo-warning)]',
  PENDING_STORE_APPROVAL: 'bg-[var(--ejo-warning)]/15 text-[var(--ejo-warning)]',
  APPROVED: 'bg-[var(--ejo-info)]/15 text-[var(--ejo-info)]',
  RELEASED: 'bg-[var(--ejo-success)]/15 text-[var(--ejo-success)]',
  REJECTED: 'bg-[var(--ejo-error)]/15 text-[var(--ejo-error)]',
};

const EXTERNAL_PROCUREMENT_STATUS_BADGE_CLASS: Record<string, string> = {
  PENDING_FINANCE_REVIEW: 'bg-[var(--ejo-warning)]/15 text-[var(--ejo-warning)]',
  PENDING_MANAGER_APPROVAL: 'bg-[var(--ejo-warning)]/15 text-[var(--ejo-warning)]',
  APPROVED: 'bg-[var(--ejo-info)]/15 text-[var(--ejo-info)]',
  DISBURSED: 'bg-[var(--ejo-success)]/15 text-[var(--ejo-success)]',
  REJECTED: 'bg-[var(--ejo-error)]/15 text-[var(--ejo-error)]',
};

/** How the payment rule was met at release, in words. */
const RELEASE_RULE_LABEL: Record<string, string> = {
  FULL: 'Paid in full', CREDIT: 'On the company’s credit', MIN_PAID: 'The set share paid', MD_OVERRIDE: 'Released by the MD with less paid', CREDIT_OVER_LIMIT: 'Released by the MD over the credit limit',
};

/** Builds a one-line detail ("priced at X", "Reason: …") from the metadata
 * writeAuditLog() stored. Returns null when there is nothing to add. */
function formatAuditDetail(entry: { action: string; metadata: unknown }): string | null {
  const meta = entry.metadata as Record<string, unknown> | null;
  if (!meta) return null;
  if (entry.action.startsWith('road_test.')) return securityActionDetail(entry.action, meta);
  switch (entry.action) {
    case 'vehicle.gate_exit':
      return [typeof meta.exitNumber === 'string' ? meta.exitNumber : null, typeof (meta.collectedBy ?? meta.driver) === 'string' ? `collected by ${String(meta.collectedBy ?? meta.driver)}` : null].filter(Boolean).join(' · ') || null;
    case 'job_card.line_bill_to_set':
      return `${typeof meta.line === 'string' ? meta.line : 'Line'}${typeof meta.amount === 'number' ? ` (${formatNaira(meta.amount)})` : ''}: ${String(meta.from ?? 'Customer')} → ${String(meta.to ?? '')}${typeof meta.note === 'string' ? ` — ${meta.note}` : ''}`;
    case 'warranty.issued':
      return Array.isArray(meta.warrantyNumbers) ? `${(meta.warrantyNumbers as string[]).join(', ')}${typeof meta.referenceNumber === 'string' ? ` — with ${meta.referenceNumber}` : ''}` : null;
    case 'estimate.discount_set':
    case 'estimate.line_discount_set':
      return [typeof meta.description === 'string' ? `"${meta.description}"` : null, typeof meta.to === 'number' ? formatNaira(meta.to) : null, typeof meta.reason === 'string' ? `Reason: ${meta.reason}` : null].filter(Boolean).join(' — ') || null;
    case 'estimate.customer_notified':
      return typeof meta.total === 'number' ? `total ${formatNaira(meta.total)}` : null;
    case 'estimate.started_on_payment':
    case 'estimate.customer_approved':
      if (entry.action === 'estimate.customer_approved' && meta.via !== 'DEPOSIT') return null;
      return [typeof meta.amount === 'number' ? `${formatNaira(meta.amount)} received` : null, typeof meta.receiptNumber === 'string' ? meta.receiptNumber : null].filter(Boolean).join(', ') || null;
    case 'estimate.discount_approved':
      return typeof meta.amount === 'number' ? `${formatNaira(meta.amount)}${typeof meta.percentOfSubtotal === 'number' ? ` (${meta.percentOfSubtotal}%)` : ''}` : null;
    case 'invoice.issued':
      // Stage 5: issued by the step itself (no person): said so, with the number.
      return typeof meta.invoiceNumber === 'string' ? `${meta.invoiceNumber}${typeof meta.automatic === 'string' ? ` · ${meta.automatic}` : ''}` : null;
    case 'invoice.emailed':
      return typeof meta.invoiceNumber === 'string' ? meta.invoiceNumber : null;
    case 'invoice.waiting':
      return typeof meta.reason === 'string' ? meta.reason : null;
    case 'job_card.created_from_vehicle_service':
      return typeof meta.serviceNumber === 'string' ? `From Vehicle Service ${meta.serviceNumber}` : null;
    case 'step.skipped': {
      const kind = typeof meta.kind === 'string' && isSkipKind(meta.kind) ? SKIP_KINDS[meta.kind] : 'A warning';
      const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
      const detail = [list(meta.notChecked).length ? `Not checked: ${list(meta.notChecked).join(', ')}` : '', list(meta.notOk).length ? `Not OK: ${list(meta.notOk).join(', ')}` : '', typeof meta.reason === 'string' && meta.reason ? `Reason: ${meta.reason}` : ''].filter(Boolean).join('. ');
      return detail ? `${kind}. ${detail}` : kind;
    }
    case 'job_card.md_alone':
      return meta.what === 'cancel' ? `Cancelled by the MD alone${typeof meta.reason === 'string' ? ` — Reason: ${meta.reason}` : ''}` : 'Closed by the MD alone';
    case 'job_card.step_skipped':
      return `${STATUS_LABEL[String(meta.from)] ?? String(meta.from)} → ${STATUS_LABEL[String(meta.to)] ?? String(meta.to)}${typeof meta.reason === 'string' ? ` — Reason: ${meta.reason}` : ''}`;
    case 'job_card.inspection_recorded':
      return [typeof meta.by === 'string' ? `By ${meta.by}` : null, typeof meta.notes === 'string' ? meta.notes : null].filter(Boolean).join(' — ') || null;
    case 'job_card.inspection_skipped':
      return typeof meta.reason === 'string' ? `Reason: ${meta.reason}` : null;
    case 'job_card.people_set':
      return [typeof meta.supervisor === 'string' ? `Supervisor: ${meta.supervisor}` : null, typeof meta.technician === 'string' ? `Technician: ${meta.technician}` : null, meta.needsSignOff ? 'their approval steps are needed' : null].filter(Boolean).join(' · ') || null;
    case 'job_card.supervisor_signed_on_behalf':
    case 'job_card.technician_signed_on_behalf':
      return `For ${String(meta.for ?? '')}${typeof meta.reason === 'string' ? ` — Reason: ${meta.reason}` : ''}`;
    case 'job_card.run_alone':
    case 'estimate.approved_alone':
      return Array.isArray(meta.steps) ? `${(meta.steps as string[]).join(', ')}${typeof meta.total === 'number' ? ` · total ${formatNaira(meta.total)}` : ''}` : null;
    case 'job_card.continued_without_customer':
      return [typeof meta.words === 'string' ? meta.words : null, typeof meta.note === 'string' ? meta.note : null].filter(Boolean).join(' — ') || null;
    case 'invoice.issued_prepared':
      return typeof meta.invoiceNumber === 'string' ? meta.invoiceNumber : null;
    case 'invoice.prepared':
    case 'estimate.saved': {
      // In words: what this save added, changed and removed, and the new total.
      const count = (v: unknown) => (Array.isArray(v) ? v.length : 0);
      const parts: string[] = [];
      if (count(meta.added)) parts.push(`${count(meta.added)} added`);
      if (count(meta.changed)) parts.push(`${count(meta.changed)} changed`);
      if (count(meta.removed)) parts.push(`${count(meta.removed)} removed`);
      const discount = meta.discount as { to?: unknown; reason?: unknown } | undefined;
      if (discount) parts.push(typeof discount.to === 'number' ? `discount ${formatNaira(discount.to)}${typeof discount.reason === 'string' ? ` (${discount.reason})` : ''}` : 'discount removed');
      if (typeof meta.vat === 'string') parts.push(meta.vat);
      if (Array.isArray(meta.sections)) parts.push(meta.sections.length ? `sections: ${(meta.sections as unknown[]).filter((t) => typeof t === 'string').join(', ')}` : 'sections removed');
      const mileage = meta.mileage as { to?: unknown } | undefined;
      if (mileage && typeof mileage.to === 'number') parts.push(`mileage ${mileage.to.toLocaleString('en-NG')} km`);
      if (typeof meta.total === 'number') parts.push(`total ${formatNaira(meta.total)}`);
      return parts.join(' · ') || null;
    }
    case 'estimate.line_item_added':
    case 'estimate.line_item_updated': {
      const parts: string[] = [];
      if (typeof meta.type === 'string') parts.push(ESTIMATE_TYPE_LABEL[meta.type] ?? meta.type);
      if (typeof meta.description === 'string') parts.push(`"${meta.description}"`);
      if (typeof meta.quantity === 'number') parts.push(`qty ${meta.quantity}`);
      if (typeof meta.unitPrice === 'number') parts.push(`priced at ${formatNaira(meta.unitPrice)}`);
      else parts.push('no price set');
      return parts.join(' — ');
    }
    case 'estimate.line_item_removed':
      return typeof meta.description === 'string' ? `"${meta.description}"` : null;
    case 'estimate_line.store_matched': {
      const parts: string[] = [];
      if (typeof meta.partName === 'string') parts.push(`matched to "${meta.partName}"`);
      if (typeof meta.unitPrice === 'number') parts.push(`priced at ${formatNaira(meta.unitPrice)}`);
      return parts.length > 0 ? parts.join(' — ') : null;
    }
    case 'job_card.status_updated': {
      const from = typeof meta.from === 'string' ? (STATUS_LABEL[meta.from] ?? meta.from) : null;
      const to = typeof meta.to === 'string' ? (STATUS_LABEL[meta.to] ?? meta.to) : null;
      if (!from || !to) return null;
      // Automatic moves (parts outstanding / all parts received) say so.
      return meta.automatic ? `${from} → ${to} (automatic${typeof meta.reason === 'string' ? ` — ${meta.reason}` : ''})` : `${from} → ${to}`;
    }
    case 'job_card.rework_requested':
      return typeof meta.reason === 'string' ? `Reason: ${meta.reason}` : null;
    // Stage 5: the MD's release with less paid, and over a credit limit. Money-only entries: someone who may not
    // see money never gets them (lib/authz/redact historyWithoutMoney), so the figures are shown as they are.
    case 'job_card.release_payment_override':
      return [
        typeof meta.paid === 'number' ? `Paid ${formatNaira(meta.paid)}` : null,
        typeof meta.owed === 'number' ? `owed ${formatNaira(meta.owed)}` : null,
        typeof meta.percentPaid === 'number' && typeof meta.minPercent === 'number' ? `${meta.percentPaid}% paid, the rule asks ${meta.minPercent}%` : null,
      ].filter(Boolean).join(' · ') + (typeof meta.reason === 'string' ? ` — Reason: ${meta.reason}` : '');
    case 'job_card.release_over_credit_limit':
    case 'credit.closed_over_limit':
      return [
        typeof meta.owed === 'number' ? `Owed on this job ${formatNaira(meta.owed)}` : null,
        typeof meta.owedIncludingThis === 'number' ? `${typeof meta.company === 'string' ? meta.company : 'the company'} owes ${formatNaira(meta.owedIncludingThis)} in all` : null,
        typeof meta.limit === 'number' ? `credit limit ${formatNaira(meta.limit)}` : null,
      ].filter(Boolean).join(' · ') || null;
    case 'job_card.released':
      return [typeof meta.collectedBy === 'string' ? `Collected by ${meta.collectedBy}` : null, typeof meta.paymentRule === 'string' ? RELEASE_RULE_LABEL[meta.paymentRule] ?? null : null,
        typeof meta.owed === 'number' && meta.owed > 0 ? `${formatNaira(meta.owed)} owed` : null].filter(Boolean).join(' · ') || null;
    // "Accepted by Mary for Musa", "Declined by Musa: On leave" (lib/workshop/on-behalf.ts).
    case 'assignment.accepted':
    case 'assignment.rejected':
      return typeof meta.line === 'string' ? meta.line : typeof meta.reason === 'string' ? `Reason: ${meta.reason}` : null;
    case 'job_card.technician_assigned':
      return typeof meta.technicianName === 'string' ? `Technician: ${meta.technicianName}` : null;
    case 'job_card.technician_removed':
      return 'No technician for now';
    case 'job_card.rejected':
    case 'job_card.supervisor_reassigned':
    case 'cancellation.requested':
      return typeof meta.reason === 'string' ? `Reason: ${meta.reason}` : null;
    case 'cancellation.approved': {
      const parts: string[] = [];
      if (typeof meta.reason === 'string') parts.push(`Reason: ${meta.reason}`);
      if (typeof meta.notes === 'string' && meta.notes) parts.push(`Note: ${meta.notes}`);
      return parts.join(' — ') || null;
    }
    case 'payment.recorded': {
      const parts: string[] = [];
      if (typeof meta.amount === 'number') parts.push(formatNaira(meta.amount));
      if (typeof meta.method === 'string') parts.push(paymentMethodLabel(meta.method));
      if (typeof meta.notes === 'string' && meta.notes) parts.push(meta.notes);
      return parts.join(' — ') || null;
    }
    case 'payment.approved':
      return typeof meta.totalPaid === 'number' ? `Total confirmed: ${formatNaira(meta.totalPaid)}` : null;
    case 'collection.overdue_notice_sent': {
      const parts: string[] = [];
      if (typeof meta.daysElapsed === 'number') parts.push(`${pluralize(meta.daysElapsed, 'working day')} since cancellation`);
      if (typeof meta.notes === 'string' && meta.notes) parts.push(`Note: ${meta.notes}`);
      return parts.join(' — ') || null;
    }
    case 'part_request_slip.requested': {
      const parts: string[] = [];
      if (typeof meta.referenceNumber === 'string') parts.push(meta.referenceNumber);
      if (typeof meta.lineCount === 'number') parts.push(pluralize(meta.lineCount, 'line'));
      return parts.join(' — ') || null;
    }
    case 'part_request_slip.hod_approved':
    case 'part_request_slip.store_approved':
      return typeof meta.referenceNumber === 'string' ? meta.referenceNumber : null;
    case 'part_request_slip.released': {
      const parts: string[] = [];
      if (typeof meta.referenceNumber === 'string') parts.push(meta.referenceNumber);
      const collectedByName = typeof meta.receivedByName === 'string' ? meta.receivedByName : null;
      if (collectedByName) parts.push(`Collected by ${collectedByName}`);
      return parts.join(' — ') || null;
    }
    case 'part_request_slip.rejected': {
      const parts: string[] = [];
      if (typeof meta.referenceNumber === 'string') parts.push(meta.referenceNumber);
      if (typeof meta.stage === 'string') parts.push(`at ${meta.stage}`);
      if (typeof meta.reason === 'string') parts.push(`Reason: ${meta.reason}`);
      return parts.join(' — ') || null;
    }
    case 'external_procurement.requested':
    case 'external_procurement.approved': {
      const parts: string[] = [];
      if (typeof meta.referenceNumber === 'string') parts.push(meta.referenceNumber);
      if (typeof meta.estimatedAmount === 'number') parts.push(`Estimated: ${formatNaira(meta.estimatedAmount)}`);
      return parts.join(' — ') || null;
    }
    case 'external_procurement.disbursed': {
      const parts: string[] = [];
      if (typeof meta.referenceNumber === 'string') parts.push(meta.referenceNumber);
      if (typeof meta.disbursedAmount === 'number') parts.push(`Disbursed: ${formatNaira(meta.disbursedAmount)}`);
      return parts.join(' — ') || null;
    }
    case 'external_procurement.rejected': {
      const parts: string[] = [];
      if (typeof meta.referenceNumber === 'string') parts.push(meta.referenceNumber);
      if (typeof meta.reason === 'string') parts.push(`Reason: ${meta.reason}`);
      return parts.join(' — ') || null;
    }
    default:
      return typeof meta.notes === 'string' && meta.notes ? `Notes: ${meta.notes}` : null;
  }
}

const ESTIMATE_TYPE_LABEL: Record<string, string> = {
  STORE_PART: 'Store Part',
  EXTERNAL_PART: 'Part',
  EXTERNAL_JOB: 'External',
  INTERNAL_JOB: 'Internal Job',
  LABOUR: 'Labour',
  SUNDRY: 'Sundry',
};
// The subtotal legend, in order; no Store Part row when the Store is off.
const ESTIMATE_TYPES = (['STORE_PART', 'EXTERNAL_PART', 'EXTERNAL_JOB', 'INTERNAL_JOB', 'LABOUR', 'SUNDRY'] as const).filter((t) => t !== 'STORE_PART' || STORE_ON);

const PAYMENT_STATUS_LABEL: Record<string, string> = {
  AWAITING_PAYMENT: 'Awaiting Payment',
  PARTIAL: 'Partial Payment',
  DEPOSIT_MET: 'Deposit Met — Balance Pending',
  PAID_IN_FULL: 'Payment Completed',
  REFUND_DUE: 'Cancelled — Refund Due',
  REFUNDED: 'Cancelled — Refunded',
  OVERPAID: 'Paid more than owed — refund or credit due',
};

const PAYMENT_STATUS_COLOR: Record<string, string> = {
  AWAITING_PAYMENT: 'bg-[var(--ejo-text-muted)]/10 text-[var(--ejo-text-muted)]',
  PARTIAL: 'bg-[var(--ejo-warning)]/15 text-[var(--ejo-warning)]',
  DEPOSIT_MET: 'bg-[var(--ejo-info)]/15 text-[var(--ejo-info)]',
  PAID_IN_FULL: 'bg-[var(--ejo-success)]/15 text-[var(--ejo-success)]',
  REFUND_DUE: 'bg-[var(--ejo-warning)]/15 text-[var(--ejo-warning)]',
  REFUNDED: 'bg-[var(--ejo-text-muted)]/10 text-[var(--ejo-text-muted)]',
  OVERPAID: 'bg-[var(--ejo-warning)]/15 text-[var(--ejo-warning)]',
};

const ESTIMATE_STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Draft',
  SUBMITTED: 'Awaiting supervisor validation',
  APPROVED: 'Awaiting manager review',
  MANAGER_APPROVED: 'Approved',
};

// Prisma returns Decimal objects. Number() is safe here because amounts
// are rounded to 2dp when written (see addEstimateLineItem).
function formatNaira(value: unknown): string {
  if (value === null || value === undefined) return '—';
  return `₦${Number(value).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** One plain line: what is happening at this stage. */
const STAGE_HINT: Record<string, string> = {
  CHECKED_IN: 'Vehicle received — the estimate is being prepared.',
  AWAITING_CUSTOMER_APPROVAL: 'Estimate sent — waiting on the customer’s approval (and their deposit, when one applies).',
  IN_PROGRESS: 'Work is under way.',
  AWAITING_PARTS: 'Work paused — waiting on parts.',
  QUALITY_CHECK: 'Work done — being checked (inspection and road test) before sign-off.',
  COMPLETED: 'Signed off — preparing the vehicle for the customer.',
  READY_FOR_COLLECTION: 'The customer has been told to collect.',
  CLOSED: 'Closed by a Manager — waiting for the vehicle to be collected.',
  CHECKED_OUT: 'Vehicle collected — this Job Card is complete.',
  CANCELLED: 'Cancelled — the vehicle just needs handing back.',
};

/** Button wording for each forward step. */
const NEXT_STEP_LABEL: Record<string, string> = {
  'IN_PROGRESS>AWAITING_PARTS': 'Pause — waiting on parts',
  'IN_PROGRESS>QUALITY_CHECK': 'Work done — send to quality check',
  'AWAITING_PARTS>IN_PROGRESS': 'Parts arrived — resume work',
  'QUALITY_CHECK>COMPLETED': 'Passed quality check — mark Completed',
  'COMPLETED>READY_FOR_COLLECTION': 'Mark Ready for Collection',
};

/** Who takes the next step, for viewers who can't. */
const WAITING_ON: Record<string, string> = {
  IN_PROGRESS: "this Job Card's supervisor or technician",
  AWAITING_PARTS: "this Job Card's supervisor or technician",
  QUALITY_CHECK: "this Job Card's supervisor or a Manager",
  COMPLETED: "this Job Card's supervisor or a Manager",
  CLOSED: "this Job Card's supervisor, technician or a Manager",
};

export default async function JobCardDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ status?: string; error?: string; paymentError?: string; editLineId?: string; editStatus?: string; technician?: string; oneTap?: string; draft?: string }>;
}) {
  const refused = await layoutGuardRoute('/workshop/job-cards/[id]');
  if (refused) return refused;
  const reveal = await canRevealPrivate();
  const { id } = await params;
  const { status, error, paymentError: paymentErrorFlag, editLineId, editStatus, technician: technicianParam, oneTap: oneTapFor, draft } = await searchParams;
  // Flexible but documented: a step that answered with a one-line warning shows it here, with one "Continue".
  const oneTap = oneTapFor === 'ready' || oneTapFor === 'status' || oneTapFor === 'payment' ? readDraft(draft) : null;
  // Why a payment was refused: the address only says "yes"; the words come from this browser's own short-lived cookie.
  const paymentError = await readPaymentError(id, paymentErrorFlag);
  // Round 1: everything that needs only the id, in parallel (each database
  // round trip crosses regions). An id the viewer can't see is a 404.
  if (!(await jobCardVisible(id, 'page'))) notFound();
  const [jobCard, assignableStaff, isPlatformAdmin, viewerId, auditTrail, eligibleSupervisors, estimate, payments, cancellationRequests, closeRequests, sourcingFound, refunds, warranties, roadTests, billing, binOffer, invoice, principal] = await Promise.all([
    getJobCard(id),
    listAssignableStaff(id).catch(() => []),
    currentUserIsMasterAdmin(),
    currentUserId(),
    getJobCardAuditTrail(id),
    listEligibleSupervisorsForJobCard(id),
    getJobCardEstimate(id),
    getJobCardPayments(id),
    getCancellationRequests(id),
    getCloseRequests(id),
    getJobCardSourcingNeeds(id),
    listRefunds({ jobCardId: id }),
    WARRANTY_ON ? listWarrantiesFor({ jobCardId: id }) : Promise.resolve([]),
    listRoadTestsFor({ jobCardId: id }),
    getJobCardBilling(id),
    getRecycleBinOffer('JobCard', id),
    getJobCardInvoice(id).catch(() => null),
    getPrincipal(),
  ]);
  if (!jobCard) notFound();
  // The one-person workshop: a person who runs jobs alone has every step of
  // this job on their screen, as the platform's Master Administrator does.
  const [creditNotes, runsAloneHere, creditedHere, workshopContact, addressed, canRoadTest, mayNotifyHere, mayCreateOnBranch] = await Promise.all([
    invoice ? listCreditNotes(invoice.id).catch(() => null) : Promise.resolve(null),
    isPlatformAdmin ? Promise.resolve(false) : actsForAnyRole(jobCard.branchId),
    creditedOnJobCard(id),
    workshopContactFor(jobCard.branchId),
    addressee(jobCard.customer),
    canRequestRoadTestOn('JOB_CARD', jobCard.id),
    can('workshop.customer.notify', { branchId: jobCard.branchId }).then((d) => d.allowed),
    can('workshop.job_card.create', { branchId: jobCard.branchId }).then((d) => d.allowed),
  ]);
  const runsAlone = !isPlatformAdmin && runsAloneHere;
  const isMasterAdmin = isPlatformAdmin || runsAlone;
  const viewerIsOwner = isPlatformAdmin || principal.roleSlugs.includes('owner');
  const flowStaff = runsAlone ? await listJobStaff(id).catch(() => []) : [];
  // Parts requests (PRS) need the Store; external procurement (EPR) needs its
  // approvals. Either switched off: nothing to raise, list or link to.
  const sourcingNeeds = {
    ...sourcingFound,
    needsStoreParts: STORE_ON && sourcingFound.needsStoreParts,
    needsExternalProcurement: EPR_ON && sourcingFound.needsExternalProcurement,
    existingPartRequestSlips: STORE_ON ? sourcingFound.existingPartRequestSlips : [],
    existingExternalProcurementRequests: EPR_ON ? sourcingFound.existingExternalProcurementRequests : [],
  };
  const origin = jobCard.importJobId ? await getImportOrigin(jobCard.importJobId).catch(() => null) : null;
  // A Job Card opened as a service, once checked out: the next-service point it set.
  const nextService = jobCard.isService && jobCard.checkedOutAt ? await serviceJobCardCycle(id).catch(() => null) : null;
  // Customer names link to their Customers (CRM) page for those who may open it.
  const canSeeCustomers = await allows('crm.view');
  // What this person may see on the job: figures and customer contact details are cut where they are read (getJobCard and the others), and the panels that would only be empty are left out here.
  const [mayMoney, mayContact] = await Promise.all([allows('workshop.job_card.money'), allows('workshop.customer.contact')]);
  // Round 2: what needs the branch or the estimate.
  const [eligibleManagers, eligibleFinance, partCategories, partTypes, partWarrantyBadges, mayInvoice] = await Promise.all([
    listEligibleManagersForBranch(jobCard.branchId),
    listEligibleFinanceOfficersForBranch(jobCard.branchId),
    STORE_ON ? listPartCategories(jobCard.branchId) : Promise.resolve([]),
    STORE_ON ? listPartTypes(jobCard.branchId) : Promise.resolve([]),
    // No part-warranty badges when Warranty is off.
    WARRANTY_ON ? getPartWarrantyBadges((estimate?.lineItems ?? []).map((li: { matchedPartId: string | null }) => li.matchedPartId ?? '')) : Promise.resolve({} as Record<string, string>),
    canIssueInvoices(jobCard.branchId),
  ]);
  // Enyo, when switched on at Assist: unusual typed-in prices and when the vehicle is likely ready. Never in the way.
  // The record's own organisation decides (its model and level), never the viewer's.
  const enyoOrg = await organisationOfBranch(jobCard.branchId).catch(() => null);
  const [priceFlags, readyEstimate, enyoName] = await Promise.all([
    priceWarnings(enyoOrg, (estimate?.lineItems ?? []).map((li: { id: string; type: string; description: string; quantity: unknown; exactQuantity?: unknown; unitPrice: unknown }) => ({ id: li.id, type: li.type, description: li.description, quantity: lineQuantity(li) || 1, unitPrice: li.unitPrice == null ? null : Number(li.unitPrice) }))).catch(() => new Map()),
    jobCard.readyForCollectionAt ? Promise.resolve(null) : shownDuration({ kind: 'JOB_CARD', id: id }, enyoOrg).catch(() => null),
    getEnyoSettings(enyoOrg).then((x) => x.displayName),
  ]);
  const partCategoriesWithTypes = partCategories.map((category: (typeof partCategories)[number]) => ({
    id: category.id,
    name: category.name,
    types: partTypes.filter((t: (typeof partTypes)[number]) => t.categoryId === category.id).map((t: (typeof partTypes)[number]) => ({ id: t.id, name: t.name, typicalUnit: t.typicalUnit })),
  }));
  const isApprover = isMasterAdmin || jobCard.supervisor?.id === viewerId;
  // Emails go to Verified staff only; a technician without a login is told at the desk.
  const technicianVerified = Boolean(jobCard.assignedTechnician && isVerifiedStaff(jobCard.assignedTechnician));
  // Who picks, changes and answers for the technician: the job's supervisor, Front Desk (acting supervisor) or the MD.
  // The staff list comes back only for someone who may run the assignment here (the supervisor, Front Desk acting for any role, or the MD).
  const mayRunTechnician = assignableStaff.length > 0;
  // The check-in Job Order and the photos (photos stay off until the storage is set up).
  // The check-in page and its print are the front desk's (and the Manager's): the card is offered only to someone they open for.
  // Stage 3 (in the same round): the examination's findings, the repairs and old parts, QC and the MD's release.
  // Stage 5 (in the same round): rework (comeback) links and the MD's free-or-charged decision.
  const [mayCreateHere, mayRemoveAnyPhoto, photoData, examination, repairData, qcView, mayReleaseHere, reworkView, mayGoOverCreditLimit, mayContinueHere] = await Promise.all([
    allows('workshop.job_card.create'),
    allows('workshop.close.approve'),
    listJobCardPhotos(id).catch(() => ({ photos: [], canAdd: false, storageReady: false })),
    getExamination(id).catch(() => null),
    listRepairs(id).catch(() => ({ repairs: [], mayRecord: false })),
    getQualityCheck(id).catch(() => null),
    allows('workshop.vehicle.release', { branchId: jobCard.branchId }),
    getReworkView(id).catch(() => null),
    // Over a company's credit limit: the MD's own decision (finance.credit_terms.set, owner only).
    allows('finance.credit_terms.set'),
    // Stage 5: continuing without the customer (the MD, the Front Desk, a role the MD switched on; never a technician).
    allows(CONTINUE_WITHOUT_APPROVAL, { branchId: jobCard.branchId }),
  ]);
  // Row 27: the staff member the MD gave the right to release (an ordinary release) sees the release step too.
  const releaseRightHere = mayReleaseHere || (viewerId ? await holdsReleaseRight(viewerId, jobCard.branchId) : false);
  const mayOpenCheckIn = mayCreateHere || mayRemoveAnyPhoto;
  const checkIn = mayOpenCheckIn ? await checkInStatus(id).catch(() => null) : null;
  const isAssignedTechnician = isMasterAdmin || jobCard.assignedTechnician?.id === viewerId;
  const qcPassedNow = Boolean(qcView?.passedAt) && (qcView?.result.notOk.length ?? 0) === 0;
  // Row 16: gone past with the check not passed (one tap, recorded): say exactly what, here and on every paper.
  const qcNotPassed = qcPassedNow ? null : await qcNotPassedLine(jobCard.id);
  const qcNotOkNow = qcView?.result.notOk.length ?? 0;
  const workPhotoCounts: Record<string, number> = {};
  for (const p of photoData.photos as { stage?: string | null; slot?: string | null }[]) if (p.slot) workPhotoCounts[p.slot] = (workPhotoCounts[p.slot] ?? 0) + 1;
  const isCreator = isMasterAdmin || jobCard.createdBy.id === viewerId;
  const isEstimateContributor = isMasterAdmin || jobCard.supervisor?.id === viewerId || jobCard.assignedTechnician?.id === viewerId;
  const isEligibleManager = isMasterAdmin || eligibleManagers.supervisors.some((m: { id: string }) => m.id === viewerId);
  const isEligibleFinance = isMasterAdmin || eligibleFinance.supervisors.some((m: { id: string }) => m.id === viewerId);
  const canRequestCancellation = isCreator || isApprover;
  const canRequestClose = isCreator || isApprover;
  const pendingCancellationRequest = cancellationRequests.find((r: (typeof cancellationRequests)[number]) => r.status === 'PENDING');
  const approvedCancellation = cancellationRequests.find((r: (typeof cancellationRequests)[number]) => r.status === 'APPROVED') ?? null;
  const refundedTotal = refunds.reduce((sum: number, r: (typeof refunds)[number]) => sum + Number(r.amount), 0);
  const pendingCloseRequest = closeRequests.find((r: (typeof closeRequests)[number]) => r.status === 'PENDING');
  const paymentsTotal = payments.reduce((sum: number, p: (typeof payments)[number]) => sum + Number(p.amount ?? 0), 0);
  // What has been paid: payments less refunds (the one rule, @ejo/utils/billing paidNet), so a refund is owed again.
  const paidTotal = paidNet(payments, refunds);
  const estimateLineItems = estimate?.lineItems ?? [];
  // A matched Store Part line follows the part's current selling price
  // while the estimate is Draft. Used for every line, subtotal and total
  // so they always agree.
  function getLiveLineAmount(item: (typeof estimateLineItems)[number]): number {
    if (item.type === 'STORE_PART' && item.matchedPart && estimate?.status === 'DRAFT' && item.matchedPart.sellingPrice !== null) {
      return Math.round(item.quantity * Number(item.matchedPart.sellingPrice) * 100) / 100;
    }
    return item.amount !== null ? Number(item.amount) : 0;
  }
  // The estimate's headings (Engine, Brakes…), each with what the customer pays under it; none without headings.
  const lineSections = hasSections(estimateLineItems)
    ? groupBySection(estimateLineItems, { amountOf: (li: (typeof estimateLineItems)[number]) => (isCustomerLine(li) ? getLiveLineAmount(li) : 0) }).map((g) => ({ title: g.title, count: g.lines.length, subtotal: formatNaira(g.subtotal) }))
    : null;
  // With the Store off nothing waits on Store matching (the server agrees).
  const hasUnmatchedStoreParts = STORE_ON && estimateLineItems.some((li: (typeof estimateLineItems)[number]) => li.type === 'STORE_PART' && !li.matchedPartId);
  // What the customer pays — covered lines (warranty / goodwill / internal)
  // excluded, after discounts, with VAT when charged: the one shared
  // calculation (@ejo/utils/billing), as in every document and payment check.
  const billingSettings = billing?.settings ?? null;
  const estimateTotal = jobCardTotals(estimate, billingSettings).total;
  // Stage 5: what this page shows, sent back with an approval the colleague records (by phone, on WhatsApp, or a
  // payment that is the go-ahead): the server counts it only for these figures, to the kobo.
  const shownTotal = shownKobo(estimateTotal);
  const shownTerms = estimate && estimate.status === 'MANAGER_APPROVED' && !estimate.customerApprovedAt ? shownTermsVersion(await agreedTermsVersion(estimate.id)) : '';
  // The deposit before work starts: the one rule (none when switched off, never for an organisation).
  const deposit = depositDueOn(estimateTotal, jobCard.branch.businessUnit.organisation, jobCard.customer.customerType);
  // While the estimate waits: the amount that really starts the job, the deposit setting changed since it was sent included.
  const sentWith = estimate && jobCard.status === 'AWAITING_CUSTOMER_APPROVAL' && !estimate.customerApprovedAt
    ? sentFigures((await prisma.auditLog.findFirst({ where: { entityType: 'JobCard', entityId: id, action: 'estimate.customer_notified' }, orderBy: { createdAt: 'desc' }, select: { metadata: true } }))?.metadata)
    : null;
  const minimumDeposit = sentWith ? depositThatStarts({ depositKobo: Math.round(deposit.amount * 100), totalKobo: Math.round(estimateTotal * 100), sent: sentWith }) / 100 : deposit.amount;
  // Stage 4: approved credit notes lower what is owed (the invoice itself never changes),
  // as in the payment check, the release and the close.
  const owedTotal = Math.max(0, Math.round((estimateTotal - creditedHere) * 100) / 100);
  const depositPct = Math.round((minimumDeposit !== deposit.amount && estimateTotal > 0 ? minimumDeposit / estimateTotal : deposit.fraction) * 100);
  // The same figures on the lines as shown (a draft Store Part line follows its part's price).
  const liveTotals = jobCardTotals(estimate ? { discountAmount: estimate.discountAmount, vatRate: estimate.vatRate, lineItems: estimateLineItems.map((li: (typeof estimateLineItems)[number]) => ({ amount: getLiveLineAmount(li), billTo: li.billTo, discountAmount: li.discountAmount })) } : null, billingSettings);
  const discountForManager = Boolean(estimate && !estimate.discountApprovedAt && discountNeedsManager(liveTotals, billingSettings?.discountApprovalPercent ?? null));
  const canDiscount = Boolean(mayMoney && estimate && isEstimateContributor && (estimate.status === 'DRAFT' || estimate.status === 'SUBMITTED') && estimateLineItems.length > 0);
  // The one-screen estimate entry (components/estimate/EstimateEditor) for the people writing it.
  // With the Store on, Store Part lines need its part types and matching, so the line-by-line form stays.
  const useEstimateEditor = !moduleIsOn('inventory') && isEstimateContributor && (!estimate || estimate.status === 'DRAFT' || estimate.status === 'SUBMITTED');
  const invoiceable = ['COMPLETED', 'READY_FOR_COLLECTION', 'CHECKED_OUT', 'CLOSED'].includes(jobCard.status) && estimate?.status === 'MANAGER_APPROVED';
  // A cancelled job that took money shows refund progress, not payment progress.
  const paymentStatus: 'AWAITING_PAYMENT' | 'PARTIAL' | 'DEPOSIT_MET' | 'PAID_IN_FULL' | 'REFUND_DUE' | 'REFUNDED' | 'OVERPAID' =
    jobCard.status === 'CANCELLED' && paymentsTotal > 0
      ? refundedTotal >= paymentsTotal - 0.004
        ? 'REFUNDED'
        : 'REFUND_DUE'
      : paidTotal <= 0
      ? 'AWAITING_PAYMENT'
      // Paid more than is owed (a deposit taken before a rework was made free, say): money to refund or credit.
      : paidTotal > owedTotal + 0.004
      ? 'OVERPAID'
      : estimateTotal > 0 && paidInFull(paidTotal, owedTotal)
        ? 'PAID_IN_FULL'
        : estimateTotal > 0 && minimumDeposit > 0 && paidInFull(paidTotal, minimumDeposit)
          ? 'DEPOSIT_MET'
          : 'PARTIAL';
  // Cancelled is terminal; the only step left is handing the vehicle back.
  const isCancelled = jobCard.status === 'CANCELLED';
  // Phase 5: a direct invoice (lib/actions/direct-invoice.ts): the invoice and its money only, no workshop steps.
  const direct = Boolean(jobCard.directInvoice);
  // Checked out is the end of a Job Card: nothing is actionable except
  // printing and (Master Admin only) deletion.
  const isCheckedOut = jobCard.status === 'CHECKED_OUT';
  // Check-out is only offered once payments cover the total (the same rule
  // the server enforces). A Job Card with nothing owed counts as paid.
  // CLOSED is never offered here; it goes through the close request flow.
  const isPaidInFull = paidInFull(paidTotal, owedTotal);
  const outstanding = balanceDue(owedTotal, paidTotal);
  // An organisation on credit leaves with a balance once invoiced, within its
  // credit limit; a Job Card a Manager has closed has had that decision.
  const credit = mayMoney && !isPaidInFull && !isCancelled && jobCard.customer.customerType === 'ORGANIZATION' ? await creditStanding(id, outstanding) : null;
  // Row 18: the customer's credit (paid over a balance): on this job, and on their other jobs, to use here in one tap.
  const customerCreditNow = mayMoney && !isCancelled ? await customerCredit(jobCard.customerId) : null;
  const creditHere = customerCreditNow?.jobs.find((j) => j.jobCardId === jobCard.id)?.amount ?? 0;
  const advanceHere = customerCreditNow?.advances.find((j) => j.jobCardId === jobCard.id)?.amount ?? 0;
  const creditToUse = customerCreditNow && outstanding > 0 && estimateTotal > 0 ? customerCreditNow.jobs.filter((j) => j.jobCardId !== jobCard.id).slice(0, 3) : [];
  const mayLeaveOnCredit = Boolean(credit?.onCredit && (jobCard.status === 'CLOSED' || credit.withinLimit));
  // "Send on WhatsApp" next to the emails: the message is written here, the colleague sends it from their own phone.
  const asOrganisation = jobCard.customer.customerType === 'ORGANIZATION';
  const waVehicle = { make: jobCard.vehicle.make, model: jobCard.vehicle.model, plateNumber: vehicleTag(jobCard.vehicle, reveal) };
  // Stage 5 (N2): before the invoice is issued the customer is told only what they were last sent (the kept original
  // once "Prepare the invoice" changed the lines), never the half-prepared figure.
  const keptForCustomer = mayMoney && jobCard.status === 'READY_FOR_COLLECTION' && estimate && !invoice
    ? await prisma.estimateSnapshot.findMany({ where: { estimateId: estimate.id, ...KEPT_ORIGINAL_SELECT.where }, select: KEPT_ORIGINAL_SELECT.select })
    : [];
  const customerOutstanding = keptForCustomer.length && estimate
    ? balanceDue(Math.max(0, Math.round((jobCardTotals(shownToCustomer(estimate, { snapshots: keptForCustomer as KeptOriginal[], invoiced: false }), billingSettings).total - creditedHere) * 100) / 100), paidTotal)
    : outstanding;
  const readyWhatsApp = mayMoney && jobCard.status === 'READY_FOR_COLLECTION'
    ? customerWhatsAppUrl(jobCard.customer, readyForCollectionMessage({ ...addressed, organisation: asOrganisation, vehicle: waVehicle, jobNumber: jobCard.jobNumber, balance: customerOutstanding, onCredit: Boolean(credit?.onCredit), workshop: workshopContact }))
    : null;
  // The estimate, the invoice and each receipt go with their PDF (a secure
  // link): the button asks the server to prepare the message, as the email
  // (lib/actions/whatsapp makeWhatsAppMessage). No usable phone, no button.
  const canWhatsApp = mayMoney && customerCanWhatsApp(jobCard.customer);
  // The status notice the customer was emailed for where the Job Card is now (checked in … closed), as WhatsApp.
  // The internal steps (quality check, passed) only when the organisation tells customers about them (off in this edition).
  const noticeKind = (jobCardNoticesFor(jobCard.branch.businessUnit.organisation.customerHearsInternalSteps === true) as readonly string[]).includes(jobCard.status) ? (jobCard.status as JobCardNotice) : null;
  const noticeWhatsApp = noticeKind
    ? customerWhatsAppUrl(jobCard.customer, jobCardNoticeMessage({ notice: noticeKind, ...addressed, organisation: asOrganisation, vehicle: waVehicle, jobNumber: jobCard.jobNumber, collectedByName: jobCard.collectedByName ?? null, portalUrl: customerLinks(websiteBaseUrl()).jobCard(jobCard.id), workshop: workshopContact }))
    : null;
  const NOTICE_LABEL: Record<JobCardNotice, string> = { CHECKED_IN: 'Checked in', IN_PROGRESS: 'Work started', QUALITY_CHECK: 'Final checks', COMPLETED: 'Checks passed', CHECKED_OUT: 'Collected', CANCELLED: 'Cancelled', CLOSED: 'Closed' };
  // A refund, as its receipt email (there is no refund PDF): Finance, who records refunds.
  const refundWhatsApp = (r: { referenceNumber: string; amount: unknown; method: string; recordedAt: Date }) => {
    const refundedBy = refunds.filter((x: (typeof refunds)[number]) => new Date(x.recordedAt).getTime() <= new Date(r.recordedAt).getTime()).reduce((sum: number, x: (typeof refunds)[number]) => sum + Number(x.amount ?? 0), 0);
    const owedBack = jobCard.status === 'CANCELLED' || approvedCancellation ? paymentsTotal : Math.max(0, paymentsTotal - estimateTotal);
    return customerWhatsAppUrl(jobCard.customer, refundMessage({ ...addressed, organisation: asOrganisation, referenceNumber: r.referenceNumber, recordLabel: 'job card', recordNumber: jobCard.jobNumber, amount: Number(r.amount ?? 0), method: r.method, refundedAt: new Date(r.recordedAt), remaining: Math.max(0, Math.round((owedBack - refundedBy) * 100) / 100), workshop: workshopContact }));
  };
  // The customer's own answer to the estimate (approved by link, portal, phone or at the counter; or declined).
  const awaitingAnswer = jobCard.status === 'AWAITING_CUSTOMER_APPROVAL' && estimate?.status === 'MANAGER_APPROVED' && Boolean(estimate.customerNotifiedAt) && !estimate.customerApprovedAt;
  const mayTakeAnswer = isMasterAdmin || isCreator || isApprover || isEligibleManager || mayNotifyHere;
  // Next steps for this viewer's role. Master Admin sees the normal steps;
  // the override dropdown is separate. Handing a cancelled vehicle back is
  // a front-desk step (the server checks the same).
  const canFrontDesk = isCancelled ? mayCreateOnBranch : false;
  const nextSteps = isCancelled
    ? (canFrontDesk ? ['CHECKED_OUT'] : [])
    : (getSelectableJobCardStatuses(jobCard.status, {
        isMasterAdmin: false,
        isSupervisor: isApprover,
        isAssignedTechnician,
        isEligibleManager,
      }) as string[]);
  const selectableStatuses = isCancelled
    ? (canFrontDesk ? (['CHECKED_OUT'] as const) : ([] as const))
    : getSelectableJobCardStatuses(jobCard.status, {
        isMasterAdmin,
        isSupervisor: isApprover,
        isAssignedTechnician,
        isEligibleManager,
      }).filter((s) => s !== 'CHECKED_OUT')
        // Stage 5: past the customer's answer only through "Continue without the customer".
        .filter((s) => !skipsTheCustomersAnswer(jobCard.status, s, Boolean(estimate?.customerApprovedAt)));
  // Stage 5: "Continue without the customer", while waiting for them (the estimate sent or not yet).
  const continueOffered = mayContinueHere && !isCancelled && mayContinue({
    status: jobCard.status, reworkOfId: jobCard.reworkOfId, reworkCharge: jobCard.reworkCharge ? String(jobCard.reworkCharge) : null,
    estimate: estimate ? { status: estimate.status, approved: wentAhead(estimate), lines: estimate.lineItems.length } : null,
  });
  // Stage 5: a job that went ahead with no price agreed is invoiced through "Prepare the invoice".
  // Stage 5: the payments that reached the deposit while the estimate waited (all received by then, less refunds by then;
  // recorded by whoever recorded the last one): never "the customer approved".
  const startPayment = goAheadHow(estimate) === 'payment' && estimate?.customerApprovedAt
    ? (() => {
        const by = new Date(estimate.customerApprovedAt!).getTime() + 1000;
        const paid = [...payments].filter((p) => new Date(p.recordedAt).getTime() <= by);
        if (paid.length === 0) return null;
        const back = refunds.filter((r: (typeof refunds)[number]) => new Date(r.recordedAt).getTime() <= by).reduce((sum: number, r: (typeof refunds)[number]) => sum + Number(r.amount), 0);
        return { amount: paid.reduce((sum, p) => sum + Number(p.amount), 0) - back, recordedBy: paid[paid.length - 1]!.recordedBy };
      })()
    : null;
  const needsPrepare = mayMoney && mayInvoice && !invoice && prepareRefusal({ status: jobCard.status, workStartedAt: jobCard.workStartedAt, reworkOfId: jobCard.reworkOfId, reworkCharge: jobCard.reworkCharge ? String(jobCard.reworkCharge) : null, invoiced: false, approved: wentAhead(estimate), how: goAheadHow(estimate) }) === null;
  // Stage 5: "Use the estimate as it is" issues exactly the estimate this page shows (refused once someone changes it).
  const preparedVersionShown = needsPrepare && !invoice ? preparedVersion(preparedStateOf((await loadPrepareJob(prisma, jobCard.id))?.estimate)) : '';
  const continueAgreedTotal = mayMoney && estimate?.status === 'MANAGER_APPROVED' && estimate.lineItems.length > 0 ? formatNaira(estimateTotal) : null;
  // The MD's "No customer approval" tag: information only (the work went ahead without the customer's answer).
  const showNoApprovalTag = mayReleaseHere && noCustomerApproval({ status: jobCard.status, workStartedAt: jobCard.workStartedAt, directInvoice: jobCard.directInvoice, reworkCharge: jobCard.reworkCharge ? String(jobCard.reworkCharge) : null, estimate: estimate ? { customerApprovedAt: estimate.customerApprovedAt, customerApprovedVia: estimate.customerApprovedVia } : null });

  // Where a refused payment's message goes: beside the payment form when it is on the page, else at the top (never lost).
  // Row 17: an advance can be taken from check-in on, so the payments show on every open job.
  const paymentsSectionShown = mayMoney && (payments.length > 0 || (direct && Boolean(invoice)) || (!direct && ['CHECKED_IN', 'IN_PROGRESS', 'AWAITING_PARTS', 'QUALITY_CHECK', 'COMPLETED', 'READY_FOR_COLLECTION'].includes(jobCard.status)) || jobCard.status === 'AWAITING_CUSTOMER_APPROVAL' || (credit?.onCredit && Boolean(invoice)) || (estimateTotal > 0 && estimate?.status === 'MANAGER_APPROVED' && ['IN_PROGRESS', 'AWAITING_PARTS', 'QUALITY_CHECK', 'COMPLETED', 'READY_FOR_COLLECTION'].includes(jobCard.status)));
  const paymentFormMayShow = (['CHECKED_IN', 'AWAITING_CUSTOMER_APPROVAL', 'IN_PROGRESS', 'AWAITING_PARTS', 'QUALITY_CHECK', 'COMPLETED', 'READY_FOR_COLLECTION'].includes(jobCard.status) || (['CLOSED', 'CHECKED_OUT'].includes(jobCard.status) && Boolean(invoice))) && isEligibleFinance;
  const paymentErrorBesideForm = paymentsSectionShown && !(estimateTotal > 0 && isPaidInFull) && paymentFormMayShow;
  return (
    <div className="p-8">
      <LoadingLink href="/workshop/job-cards" className="inline-flex min-h-11 items-center text-sm text-[var(--ejo-text-muted)] hover:text-[var(--ejo-text)]">
        ← All Job Cards
      </LoadingLink>

      {error ? (
        <div className="mt-4">
          <FormFeedbackBanner kind="error" message={error} />
        </div>
      ) : null}

      {paymentError && !paymentErrorBesideForm ? (
        <div className="mt-4" data-testid="payment-error-top">
          <FormFeedbackBanner kind="error" message={paymentError} />
        </div>
      ) : null}

      {status && FLOW_STATUS_MESSAGE[status] ? (
        <div className="mb-6 mt-4 max-w-xl"><FormFeedbackBanner kind="success" message={FLOW_STATUS_MESSAGE[status]} /></div>
      ) : null}
      {status === 'estimate_returned' ? (
        <div className="mb-6 mt-4 max-w-xl">
          <FormFeedbackBanner kind="success" message="Sent back to the supervisor. The estimate can be edited again and needs the supervisor's approval before it returns to you." />
        </div>
      ) : null}
      {status === 'continued_md' || status === 'continued_agreed' || status === 'continued_agreed_started' ? (
        <div className="mb-6 mt-4 max-w-xl">
          <FormFeedbackBanner kind="success" message={status === 'continued_md' ? 'Recorded as the MD’s instruction, and the Job Card is In Progress: the work can start. Prepare the invoice from the work done before it is issued.' : status === 'continued_agreed_started' ? 'Recorded: the customer agreed by phone or in person. The Job Card is In Progress — the work can start.' : 'Recorded: the customer agreed by phone or in person. The work starts once the deposit is recorded.'} />
        </div>
      ) : null}
      {status === 'payment_still_waiting' ? (
        <div className="mb-6 mt-4 max-w-xl scroll-mt-24" id="payment-still-waiting" data-testid="payment-still-waiting">
          <FormFeedbackBanner kind="success" message={continueOffered ? PAYMENT_RECORDED_CONTINUE : PAYMENT_RECORDED_STILL_WAITING} />
          {continueOffered ? <a href="#continue-without-customer" className="mt-2 inline-flex min-h-11 items-center text-sm font-medium text-[var(--ejo-primary)] underline">Continue the job</a> : null}
        </div>
      ) : null}
      {status === 'customer_approved' || status === 'customer_approved_started' ? (
        <div className="mb-6 mt-4 max-w-xl">
          <FormFeedbackBanner kind="success" message={status === 'customer_approved_started' ? 'The customer’s approval is recorded and the Job Card is In Progress — the work can start.' : 'The customer’s approval is recorded. The work starts once the deposit is recorded under Payments.'} />
        </div>
      ) : null}
      {status === 'bill_to_set' ? (
        <div className="mb-6 max-w-xl">
          <FormFeedbackBanner kind="success" message="Who pays for that line is updated. The customer's total, deposit and balance have been recalculated." />
        </div>
      ) : null}
      {status === 'estimate-approved-alone' && !error ? (
        <div className="mb-6"><FormFeedbackBanner kind="success" message="Estimate approved. Send it to the customer when you are ready." /></div>
      ) : null}
      {status === 'estimate-approved-sent' || status === 'estimate-approved-sent-not-emailed' ? (
        <div className="mb-6" data-testid="estimate-approved-sent"><FormFeedbackBanner kind="success" message={status === 'estimate-approved-sent' ? 'Estimate approved and emailed to the customer with the PDF attached. You can send it on WhatsApp too, below.' : 'Estimate approved and sent. It was not emailed (no email address on file, or the email could not go just now): send it on WhatsApp below.'} /></div>
      ) : null}
      {status === 'estimate-with-md' ? (
        <div className="mb-6"><FormFeedbackBanner kind="success" message="The estimate is with the MD for approval. They have been told." /></div>
      ) : null}
      {status === 'discount-saved' ? (
        <div className="mb-6 max-w-xl">
          <FormFeedbackBanner kind="success" message="Discount saved. The customer's total, deposit and balance have been recalculated." />
        </div>
      ) : null}
      {status === 'invoice-issued' ? (
        <div className="mb-6 max-w-xl">
          <FormFeedbackBanner kind="success" message="Invoice issued — the customer has been emailed a copy if they have an email address." />
        </div>
      ) : null}
      {status === 'credit-note-asked' || status === 'credit-note-approved' || status === 'credit-note-declined' ? (
        <div className="mb-6 max-w-xl">
          <FormFeedbackBanner kind="success" message={status === 'credit-note-asked' ? (creditNotes?.mayApprove ? 'The credit note is raised. Approve it below to take it off what the customer owes.' : 'The credit note is with the MD for approval. They have been told.') : status === 'credit-note-approved' ? 'Credit note approved. What the customer owes on the invoice is lower by that amount.' : 'Credit note declined. The invoice is unchanged.'} />
        </div>
      ) : null}
      {status === 'invoice-emailed' ? (
        <div className="mb-6 max-w-xl">
          <FormFeedbackBanner kind="success" message="Invoice emailed to the customer." />
        </div>
      ) : null}
      {status === 'refund_recorded' ? (
        <div className="mb-6 max-w-xl">
          <FormFeedbackBanner kind="success" message="Refund recorded — the customer has been emailed their receipt." />
        </div>
      ) : null}
      {status === 'job_card_created' ? (
        <div className="mt-4">
          <FormFeedbackBanner kind="success" message="Job Card successfully created." />
        </div>
      ) : null}

      {jobCard.externalId ? (
        <div className="mt-4 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-info)]/40 bg-[var(--ejo-info)]/10 px-4 py-3 text-sm text-[var(--ejo-text)]" role="note" data-testid="job-card-origin">
          <span className="font-semibold">Brought in from {oldSystemName(jobCard.externalSource)} as job card {jobCard.externalId}.</span>{' '}
          Opened there on {formatDateOnly(jobCard.createdAt)}{origin ? <>, brought into EJO by import {origin.mayOpen ? <LoadingLink href={`/data-exchange/imports/${jobCard.importJobId}`} className="font-medium text-[var(--ejo-primary)] hover:underline">{origin.number}</LoadingLink> : origin.number}{origin.loadedAt ? ` on ${formatDateOnly(origin.loadedAt)}` : ''}</> : null}.
          {jobCard.approvalStatus === 'APPROVED' && jobCard.approvalNotes?.includes('before EJO') ? ' The estimate was approved before EJO; EJO’s approval was not asked again.' : ''}
          {payments.some((p) => p.notes?.startsWith('Paid before EJO')) ? ' Payments marked “Paid before EJO” were taken in the old system and confirmed by Finance.' : ''}
        </div>
      ) : null}
      <div className="ejo-hero relative mt-3 mb-6 flex flex-wrap items-center gap-3 overflow-hidden rounded-[var(--ejo-radius-xl)] border border-[var(--ejo-border)] p-4 sm:p-5">
        <div className="ejo-orb pointer-events-none absolute -right-12 -top-16 h-40 w-40 rounded-full bg-[var(--ejo-primary)]/15 blur-3xl" aria-hidden="true" />
        {direct ? (
          <>
            {/* The invoice number first: it is what the customer and the accounts know it by. */}
            <PageTitle icon="clipboard" className="relative mr-1">{mayMoney && invoice ? invoice.invoiceNumber : DIRECT_LABEL}</PageTitle>
            <span data-testid="direct-invoice-label"><StatusChip tone="neutral" label={DIRECT_LABEL} /></span>
            <span className="relative text-xs text-[var(--ejo-text-muted)]">Recorded as {jobCard.jobNumber}</span>
          </>
        ) : (
          <>
            <PageTitle icon="clipboard" className="relative mr-1">{jobCard.jobNumber}</PageTitle>
            {jobCard.isService ? <ServiceJobCardBadge className="relative text-xs" /> : null}
            <StatusChip status={jobCard.status} label={STATUS_LABEL[jobCard.status]} />
          </>
        )}
        {showNoApprovalTag ? <span data-testid="no-customer-approval" title="For your information: the work went ahead without the customer’s approval."><StatusChip tone="neutral" label="No customer approval" /></span> : null}
        {jobCard.approvalStatus !== 'APPROVED' && !direct ? (
        <StatusChip tone={jobCard.approvalStatus === 'REJECTED' ? 'error' : 'warning'} className="max-w-full whitespace-normal">
          {jobCard.approvalStatus === 'REJECTED' ? `Rejected — ${jobCard.rejectionReason}` : 'Awaiting Supervisor Approval'}
        </StatusChip>
        ) : null}
        {mayMoney && (payments.length > 0 || jobCard.status === 'AWAITING_CUSTOMER_APPROVAL') ? (
          <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${PAYMENT_STATUS_COLOR[paymentStatus]}`}>
            {PAYMENT_STATUS_LABEL[paymentStatus]}
          </span>
        ) : null}
      </div>

      {reworkView ? <ReworkPanel jobCardId={id} v={reworkView} /> : null}
      {status === 'rework_decided' ? <div className="mb-6 max-w-xl"><FormFeedbackBanner kind="success" message="Decision saved and written to the activity history." /></div> : null}
      {status === 'rework_started' ? <div className="mb-6 max-w-xl"><FormFeedbackBanner kind="success" message="Work started. A free rework needs no customer approval." /></div> : null}

      {direct ? null : (<>
      <div className="mb-6 flex flex-wrap items-center gap-2">
        {(() => {
          // Working days (Mon–Fri), from check-in to check-out rather than
          // closedAt: a closed vehicle can still be in the yard. Uses the
          // same rule as the prints (lib/visit-durations).
          const durations = visitDurations({
            checkedInAt: jobCard.createdAt,
            workStartedAt: jobCard.workStartedAt,
            completedAt: jobCard.completedAt,
            cancelledAt: approvedCancellation?.decidedAt ?? null,
            checkedOutAt: jobCard.checkedOutAt,
          });
          const isCheckedOut = durations.custody.final;
          const daysInWorkshop = durations.custody.days;
          const badges = [
            <span key="in-workshop" className="rounded-full bg-[var(--ejo-info)]/15 px-2.5 py-0.5 text-xs font-medium text-[var(--ejo-info)]">
              {isCheckedOut
                ? `Total time in custody: ${pluralize(daysInWorkshop, 'working day')}`
                : `${pluralize(daysInWorkshop, 'working day')} in workshop since check-in`}
            </span>,
          ];
          // "In Service" ends at completedAt, not Ready for Collection, so
          // the technician's turnaround excludes the sign-off wait.
          if (durations.inService) {
            const inServiceDuration = durations.inService.days;
            badges.push(
              durations.inService.final ? (
                <span key="in-service-duration" className="rounded-full bg-[var(--ejo-text-muted)]/10 px-2.5 py-0.5 text-xs font-medium text-[var(--ejo-text-muted)]">
                  {durations.inService.endedBy === 'CANCELLED' ? 'In Service before cancellation' : 'In Service duration'}: {pluralize(inServiceDuration, 'working day')}
                </span>
              ) : (
                <span key="in-service-ongoing" className="rounded-full bg-[var(--ejo-warning)]/15 px-2.5 py-0.5 text-xs font-medium text-[var(--ejo-warning)]">
                  In Service: {pluralize(inServiceDuration, 'working day')} so far
                </span>
              ),
            );
          }
          return badges;
        })()}
      </div>

      {oneTap ? (
        <div id="one-tap" className="mb-4 scroll-mt-24">
          <OneTapResend action={oneTapFor === 'ready' ? markReadyFormAction : oneTapFor === 'payment' ? recordPaymentFormAction : updateJobCardStatusFormAction} draft={oneTap} />
        </div>
      ) : null}
      {qcNotPassed ? (
        <p className="mb-4 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-warning)]/50 bg-[var(--ejo-warning)]/[0.08] px-3 py-2 text-sm text-[var(--ejo-text)]" data-testid="qc-not-passed">
          QC {qcNotPassed.charAt(0).toLowerCase()}{qcNotPassed.slice(1)}. Only the MD can release the car, with a short reason.
        </p>
      ) : null}
      <div className="mb-6">
        <JobFlowPanel
          jobCardId={jobCard.id}
          status={jobCard.status}
          steps={jobFlowSteps({ ...jobCard, qcNotPassed, qcPassedAt: qcPassedNow ? qcView?.passedAt ?? null : null, estimate: estimate ? { status: estimate.status, managerApprovedAt: estimate.managerApprovedAt, customerNotifiedAt: estimate.customerNotifiedAt, customerApprovedVia: estimate.customerApprovedVia, customerApprovedAt: estimate.customerApprovedAt } : null })}
          runsAlone={runsAlone}
          staff={flowStaff}
          needsSignOff={jobCard.needsSignOff}
          supervisorStaffId={jobCard.supervisorStaffId}
          hasTechnician={Boolean(jobCard.assignedTechnicianId)}
          maySendToQc={runsAlone || jobCard.assignedTechnician?.id === viewerId}
          qcBy={qcView?.qcBy ?? 'MD'}
          mayDoQc={Boolean(qcView?.mayDo)}
          qcNotOk={qcNotOkNow}
          qcPassed={qcPassedNow}
          mayRelease={releaseRightHere}
        />
      </div>

      {jobCard.status !== 'CANCELLED' ? (
        <JobWorkCards
          jobCardId={jobCard.id}
          examination={examination}
          repairs={repairData.repairs}
          mayRecordRepairs={repairData.mayRecord && !isCheckedOut}
          photosOn={photoData.canAdd && photoData.storageReady}
          photoCounts={workPhotoCounts}
          qc={qcView ? { open: qcView.open, passed: qcPassedNow, notOk: qcNotOkNow, started: Boolean(qcView.submittedAt), mayDo: qcView.mayDo, qcBy: qcView.qcBy } : null}
          mayRelease={releaseRightHere}
          released={isCheckedOut}
        />
      ) : null}

      {checkIn ? (
        <div className="mb-6" data-testid="check-in-card">
          <div className={`flex flex-col gap-3 rounded-[var(--ejo-radius-lg)] border p-4 sm:flex-row sm:items-center sm:justify-between ${checkIn.completedAt ? 'border-[var(--ejo-border)] bg-[var(--ejo-surface)]' : 'border-[var(--ejo-warning)]/40 bg-[var(--ejo-warning)]/10'}`}>
            <div>
              <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Check-in: Job Order</h2>
              <p className="mt-0.5 text-sm text-[var(--ejo-text-muted)]">
                {checkIn.completedAt
                  ? `Signed by the customer on ${checkIn.completedAt.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' })}.`
                  : checkIn.saved ? 'Saved. Waiting for the customer’s signature.' : 'Not filled in yet: warning lights, fuel, inventory, photos and the customer’s signature.'}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <LoadingLink href={`/workshop/job-cards/${jobCard.id}/check-in`} className={`inline-flex min-h-11 items-center justify-center rounded-full px-4 text-sm font-semibold ${!checkIn.completedAt && checkIn.mayFill ? 'bg-[var(--ejo-primary)] text-white' : 'border border-[var(--ejo-border)] text-[var(--ejo-text)]'}`} data-testid="check-in-open">
                {checkIn.completedAt || !checkIn.mayFill ? 'See the check-in' : checkIn.saved ? 'Finish the check-in' : 'Fill in the check-in'}
              </LoadingLink>
              <a href={`/print/job-cards/${jobCard.id}/check-in`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center justify-center rounded-full border border-[var(--ejo-border)] px-4 text-sm font-medium text-[var(--ejo-text)]">Print</a>
            </div>
          </div>
        </div>
      ) : null}

      {/* While the estimate is being written it gets the page's full width up to a wide screen, so its table has room. */}
      </>)}

      <div className={useEstimateEditor ? 'grid gap-6 2xl:grid-cols-[minmax(0,1fr)_320px]' : 'grid gap-6 xl:grid-cols-[minmax(0,1fr)_320px]'}>
        <div className="space-y-6">
          {nextService ? (
            <div data-testid="job-card-next-service" className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-info)]/30 bg-[var(--ejo-info)]/5 p-6">
              <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Next service due</h2>
              <p className="mt-2 text-sm text-[var(--ejo-text)]">
                {nextService.nextServiceDueOdometer ? `${nextService.nextServiceDueOdometer.toLocaleString('en-NG')} km` : null}
                {nextService.nextServiceDueOdometer && nextService.nextServiceDueDate ? ' or ' : null}
                {nextService.nextServiceDueDate ? formatDateOnly(nextService.nextServiceDueDate) : null}
                {' — whichever comes first.'}
              </p>
              <p className="mt-2 text-xs text-[var(--ejo-text-muted)]">
                Based on this service{nextService.primaryServiceMileage != null ? ` at ${nextService.primaryServiceMileage.toLocaleString('en-NG')} km` : ''}, checked out on {formatDateOnly(nextService.primaryServiceDate)}. The Service Tracker follows it from here.
              </p>
            </div>
          ) : null}
          <div className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-6">
            <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Customer & vehicle</h2>
            <dl className="mt-4 grid grid-cols-2 gap-4 text-sm">
              <div>
                <dt className="text-[var(--ejo-text-muted)]">Customer</dt>
                <dd className="mt-0.5 font-medium text-[var(--ejo-text)]">
                  <CustomerLink id={jobCard.customerId} name={customerName(jobCard.customer, reveal)} canView={canSeeCustomers} />
                  {jobCard.customer.customerType === 'ORGANIZATION' ? (
                    <span className="ml-2 rounded-full bg-[var(--ejo-info)]/15 px-2 py-0.5 text-[10px] font-medium text-[var(--ejo-info)]">
                      Organization
                    </span>
                  ) : (
                    <span className="ml-2 rounded-full bg-[var(--ejo-text-muted)]/10 px-2 py-0.5 text-[10px] font-medium text-[var(--ejo-text-muted)]">
                      Individual
                    </span>
                  )}
                </dd>
              </div>
              {mayContact && jobCard.customer.address ? (
                <div>
                  <dt className="text-[var(--ejo-text-muted)]">Address</dt>
                  <dd className="mt-0.5 font-medium text-[var(--ejo-text)]">{jobCard.customer.address}</dd>
                </div>
              ) : null}
              {mayContact ? <div>
                <dt className="text-[var(--ejo-text-muted)]">Contact</dt>
                <dd className="mt-0.5 font-medium text-[var(--ejo-text)]">
                  {jobCard.customer.phone || jobCard.customer.email}
                  {readyWhatsApp ? (
                    <div className="mt-1">
                      <WhatsAppLink href={readyWhatsApp} label="Ready for collection: send on WhatsApp" testId="ready-for-collection-whatsapp" />
                    </div>
                  ) : null}
                  {noticeKind && noticeWhatsApp ? (
                    <div className="mt-1">
                      <WhatsAppLink href={noticeWhatsApp} label={`${NOTICE_LABEL[noticeKind]}: send on WhatsApp`} testId="job-card-notice-whatsapp" />
                    </div>
                  ) : null}
                </dd>
              </div> : null}
              <div>
                <dt className="text-[var(--ejo-text-muted)]">Vehicle</dt>
                <dd className="mt-0.5 font-medium text-[var(--ejo-text)]">
                  <VehicleRecordLink vehicle={jobCard.vehicle}>
                    {[jobCard.vehicle.year, jobCard.vehicle.make, jobCard.vehicle.model, jobCard.vehicle.engineType].filter(Boolean).join(' ') || '—'}
                  </VehicleRecordLink>
                </dd>
              </div>
              <div>
                <dt className="text-[var(--ejo-text-muted)]">Plate</dt>
                <dd className="mt-0.5 font-medium text-[var(--ejo-text)]">
                  {vehicleTag(jobCard.vehicle, reveal) || '—'}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--ejo-text-muted)]">Chassis / VIN</dt>
                <dd className="mt-0.5 font-mono text-xs font-medium text-[var(--ejo-text)]">
                  {jobCard.vehicle.chassisNumber || '—'}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--ejo-text-muted)]">Mileage at check-in</dt>
                <dd className="mt-0.5 font-medium text-[var(--ejo-text)]">
                  {jobCard.mileageAtCheckIn != null ? `${jobCard.mileageAtCheckIn.toLocaleString('en-NG')} km` : '—'}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--ejo-text-muted)]">Workshop department</dt>
                <dd className="mt-0.5 font-medium text-[var(--ejo-text)]">
                  {jobCard.department?.name ?? '—'}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--ejo-text-muted)]">Supervisor</dt>
                <dd className="mt-0.5 font-medium text-[var(--ejo-text)]">
                  {jobCard.supervisor?.fullName ?? 'Unassigned'}
                  {jobCard.supervisor ? (
                    <span
                      className={`ml-2 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                        jobCard.approvalStatus === 'APPROVED'
                          ? 'bg-[var(--ejo-success)]/15 text-[var(--ejo-success)]'
                          : 'bg-[var(--ejo-warning)]/15 text-[var(--ejo-warning)]'
                      }`}
                    >
                      {jobCard.approvalStatus === 'APPROVED' ? 'Approved' : 'Awaiting approval'}
                    </span>
                  ) : null}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--ejo-text-muted)]">Technician</dt>
                <dd className="mt-0.5 font-medium text-[var(--ejo-text)]" data-testid="technician-main">
                  {technicianLine(jobCard.assignedTechnician?.fullName, jobCard.technicianAcceptanceStatus)}
                  {mayRunTechnician && !isCancelled && !isCheckedOut ? (
                    <>{' · '}<a href={`/workshop/job-cards/${jobCard.id}?technician=change#technician`} className="font-medium text-[var(--ejo-primary)] hover:underline">Change</a></>
                  ) : null}
                </dd>
              </div>
            </dl>
          </div>

          {direct ? null : (
          <div className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-6">
            {(() => {
              const realComplaints = jobCard.complaints.filter((c: (typeof jobCard.complaints)[number]) => !c.description.startsWith('[Inspection:'));
              const inspectionFindings = jobCard.complaints.filter((c: (typeof jobCard.complaints)[number]) => c.description.startsWith('[Inspection:'));
              return (
                <>
                  <h2 className="text-sm font-semibold text-[var(--ejo-text)]">
                    {realComplaints.length > 0 ? pluralize(realComplaints.length, 'Complaint') : 'Complaints'}
                  </h2>
                  {realComplaints.length > 0 ? (
                    <ol className="mt-2 space-y-1.5">
                      {realComplaints.map((c: (typeof jobCard.complaints)[number]) => (
                        <li key={c.id} className="flex gap-2 text-sm text-[var(--ejo-text)]">
                          <span className="shrink-0 font-medium text-[var(--ejo-text-muted)]">{c.sequenceNumber}.</span>
                          <span>{c.description}</span>
                        </li>
                      ))}
                    </ol>
                  ) : jobCard.complaints.length === 0 ? (
                    // Job Cards created before per-item complaints only have the old `complaint` field; a complaint is not compulsory.
                    jobCard.complaint ? <p className="mt-2 text-sm text-[var(--ejo-text)]">{jobCard.complaint}</p> : <p className="mt-2 inline-flex rounded-full bg-[var(--ejo-warning)]/10 px-2 py-0.5 text-xs font-medium text-[var(--ejo-text)]" data-testid="no-complaint">No complaint written</p>
                  ) : (
                    <p className="mt-2 text-xs text-[var(--ejo-text-muted)]">No complaints recorded. See the inspection findings below.</p>
                  )}
                  {inspectionFindings.length > 0 ? (
                    <>
                      <h2 className="mt-5 text-sm font-semibold text-[var(--ejo-text)]">
                        {pluralize(inspectionFindings.length, 'Inspection Finding')}
                      </h2>
                      <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">Carried over from the Vehicle Service inspection when it was escalated.</p>
                      <ol className="mt-2 space-y-1.5">
                        {inspectionFindings.map((c: (typeof jobCard.complaints)[number]) => (
                          <li key={c.id} className="flex gap-2 text-sm text-[var(--ejo-text)]">
                            <span className="shrink-0 font-medium text-[var(--ejo-text-muted)]">{c.sequenceNumber}.</span>
                            <span>{c.description.replace(/^\[Inspection: [^\]]+\]\s*/, '')}</span>
                          </li>
                        ))}
                      </ol>
                    </>
                  ) : null}
                </>
              );
            })()}
            {jobCard.diagnosis ? (
              <>
                <h2 className="mt-4 text-sm font-semibold text-[var(--ejo-text)]">Diagnosis</h2>
                <p className="mt-2 text-sm text-[var(--ejo-text)]">{jobCard.diagnosis}</p>
              </>
            ) : null}
          </div>
          )}

          <div id="estimate" className="scroll-mt-20 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-6">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[var(--ejo-text)]">{direct ? 'Items' : 'Estimate'}</h2>
              {estimate && !direct ? (
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                      estimate.status === 'MANAGER_APPROVED'
                        ? 'bg-[var(--ejo-success)]/15 text-[var(--ejo-success)]'
                        : estimate.status === 'SUBMITTED' || estimate.status === 'APPROVED'
                          ? 'bg-[var(--ejo-warning)]/15 text-[var(--ejo-warning)]'
                          : 'bg-[var(--ejo-text-muted)]/10 text-[var(--ejo-text-muted)]'
                    }`}
                  >
                    {estimate.status === 'APPROVED' && isEligibleManager && estimate.approvedById !== viewerId && estimate.createdById !== viewerId ? 'Waiting for you (Manager)' : ESTIMATE_STATUS_LABEL[estimate.status]}
                  </span>
                  {mayMoney && estimate.status === 'MANAGER_APPROVED' ? (
                    <PrintMenu
                      orgHref={`/print/job-cards/${jobCard.id}/estimate`}
                      clientHref={`/print/job-cards/${jobCard.id}/estimate?variant=client`}
                      clientLabel="Customer Copy"
                      size="compact"
                      align="right"
                    />
                  ) : null}
                  {mayMoney && estimate.status === 'MANAGER_APPROVED' && wentAhead(estimate) && jobCard.customer.customerType === 'ORGANIZATION' && !invoice ? (
                    // Stage 4: the fleet customer's proforma invoice (not a tax invoice), from the estimate the customer approved.
                    <a href={`/print/job-cards/${jobCard.id}/estimate?variant=proforma`} target="_blank" rel="noopener" data-testid="proforma-print"
                      className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 py-1.5 text-xs font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]">
                      Proforma invoice
                    </a>
                  ) : null}
                </div>
              ) : null}
            </div>

            {mayMoney && estimate && estimate.status === 'MANAGER_APPROVED' && wentAhead(estimate) ? (() => {
              // Stage 4: extra work found after the customer approved: a revision (approved lines never change).
              const openRev = estimate.revisions.find((r: { status: string }) => ['DRAFT', 'SUBMITTED', 'MD_APPROVED'].includes(r.status));
              return (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2" data-testid="estimate-revisions-bar">
                  <p className="text-sm text-[var(--ejo-text)]">
                    {openRev ? <>{revisionName(openRev.number)}: {revisionStatusLabel(openRev.status).toLowerCase()} ({openRev.reason})</> : estimate.revisions.length ? <>{estimate.revisions.length} revision{estimate.revisions.length === 1 ? '' : 's'} so far.</> : <>Extra work found? Add it as a revision: the lines above stay as they are.</>}
                  </p>
                  <LoadingLink href={`/workshop/job-cards/${jobCard.id}/revisions`} className="inline-flex min-h-10 items-center rounded-full border border-[var(--ejo-border)] px-3 text-sm font-semibold text-[var(--ejo-text)]" data-testid="estimate-revisions-open">
                    {openRev ? 'Open the revision' : estimate.revisions.length ? 'Versions and extra work' : 'Extra work found'}
                  </LoadingLink>
                </div>
              );
            })() : null}

            {useEstimateEditor ? (
              // Writing the estimate: the whole of it on one screen, saved in one step.
              <EstimateEditor
                // Rebuilt only when the estimate moves on (submitted, sent back); a first save keeps the screen as it is.
                key={estimate?.status ?? 'DRAFT'}
                jobCardId={jobCard.id}
                lines={estimateLineItems.filter((li: (typeof estimateLineItems)[number]) => isEntryType(li.type)).map((li: (typeof estimateLineItems)[number]) => ({
                  id: li.id, type: li.type as EntryType, description: li.description, quantity: lineQuantity(li),
                  unitPrice: li.unitPrice === null ? null : Number(li.unitPrice), unitOfMeasure: li.unitOfMeasure, section: li.section,
                  locked: !(viewerId === li.enteredById || isApprover),
                }))}
                discountAmount={estimate?.discountAmount != null ? Number(estimate.discountAmount) : 0}
                discountReason={estimate?.discountReason ?? ''}
                vat={{ enabled: Boolean(billingSettings?.vatEnabled), rate: Number(billingSettings?.vatRate ?? 0) }}
                vatOn={!estimate?.vatExempt}
                mileage={jobCard.mileageAtCheckIn}
                canAdd={!estimate || estimate.status === 'DRAFT'}
                // No money for technicians: someone who may not see money prices nothing (the supervisor prices their lines).
                canPrice={isApprover ? [...ENTRY_TYPES] : mayMoney ? ['EXTERNAL_PART', 'EXTERNAL_JOB'] : []}
                hideMoney={!mayMoney}
                discountNote={billingSettings?.discountApprovalPercent != null
                  ? `A discount above ${billingSettings.discountApprovalPercent}% of the subtotal needs the Manager's approval.`
                  : undefined}
                suggestions={COMMON_ESTIMATE_LINE_DESCRIPTIONS}
              />
            ) : jobCard.approvalStatus !== 'APPROVED' && (!estimate || estimate.lineItems.length === 0) ? (
              <p className="mt-2 text-sm text-[var(--ejo-text-muted)]">
                The supervisor has not approved this Job Card yet, and no estimate lines are written.
              </p>
            ) : !estimate || estimate.lineItems.length === 0 ? (
              <p className="mt-2 text-sm text-[var(--ejo-text-muted)]">No estimate lines yet.</p>
            ) : (
              <>
                {readyEstimate ? <ReadyEstimate prediction={readyEstimate} name={enyoName} /> : null}
                <EstimateLinesTable
                  showMoney={mayMoney}
                  withActions={isEstimateContributor}
                  sections={lineSections}
                  lines={estimate.lineItems.map((item: (typeof estimate.lineItems)[number]): EstimateLineView => {
                    const canModifyThis =
                      estimate.status !== 'MANAGER_APPROVED' && isEstimateContributor && (viewerId === item.enteredById || isApprover);
                    const isEditingThis = editLineId === item.id && canModifyThis;
                    // The matched part's unit, or the Part Type's typical
                    // unit until the Store matches it.
                    const storePartPreviewUnit =
                      item.type === 'STORE_PART'
                        ? (item.unitOfMeasure ?? partTypes.find((t: (typeof partTypes)[number]) => t.id === item.partTypeId)?.typicalUnit ?? null)
                        : null;
                    // "1 Set", "2 Sets".
                    const rawUnit = item.type === 'STORE_PART' ? storePartPreviewUnit : item.unitOfMeasure;
                    const displayUnit = rawUnit ? pluralizeWord(lineQuantity(item), rawUnit) : '—';
                    // While Draft, a matched Store Part line shows the
                    // part's current selling price. After Draft, the
                    // stored figures are shown as recorded.
                    const liveUnitPrice =
                      item.type === 'STORE_PART' && item.matchedPart && estimate?.status === 'DRAFT' && item.matchedPart.sellingPrice !== null
                        ? Number(item.matchedPart.sellingPrice)
                        : item.unitPrice !== null
                          ? Number(item.unitPrice)
                          : null;
                    const liveAmount = liveUnitPrice !== null ? getLiveLineAmount(item) : null;
                    return {
                      id: item.id,
                      typeLabel: ESTIMATE_TYPE_LABEL[item.type] ?? item.type,
                      description: item.description,
                      notes: (
                        <>
                          {WARRANTY_ON && item.type === 'STORE_PART' && item.matchedPartId && partWarrantyBadges[item.matchedPartId] ? (
                            <div className="mt-0.5 text-[11px] font-medium text-[var(--ejo-success)]">Warranty: {partWarrantyBadges[item.matchedPartId]} — issued automatically when released</div>
                          ) : null}
                          {item.type === 'STORE_PART' ? (
                            item.matchedPart ? (
                              <div className="mt-0.5 text-[11px] text-[var(--ejo-success)]">Matched: {item.matchedPart.name}</div>
                            ) : (
                              <div className="mt-0.5 text-[11px] font-medium text-[var(--ejo-warning-text)]">Awaiting Store match</div>
                            )
                          ) : null}
                          {mayMoney && priceFlags.get(item.id) ? <UnusualPrice check={priceFlags.get(item.id)!} /> : null}
                          {item.discountAmount !== null && Number(item.discountAmount) > 0 && isCustomerLine(item) ? (
                            <div className="mt-0.5 text-[11px] font-medium text-[var(--ejo-success)]">Discount −{formatNaira(item.discountAmount)}</div>
                          ) : null}
                        </>
                      ),
                      quantity: lineQuantity(item),
                      unit: displayUnit,
                      unitPrice: formatNaira(liveUnitPrice),
                      liveTag: item.type === 'STORE_PART' && Boolean(item.matchedPart) && estimate?.status === 'DRAFT',
                      amount: formatNaira(liveAmount),
                      enteredBy: item.enteredBy.fullName,
                      actions: canModifyThis ? (
                        <>
                          <EstimateLineEditLink href={`/workshop/job-cards/${jobCard.id}?editLineId=${item.id}`} />
                          <form action={deleteEstimateLineItemFormAction} className="inline-flex items-center">
                            <FormPendingOverlay />
                            <input type="hidden" name="jobCardId" value={jobCard.id} />
                            <input type="hidden" name="lineItemId" value={item.id} />
                            <EstimateLineRemoveButton />
                          </form>
                        </>
                      ) : null,
                      editor: isEditingThis ? (
                        <EstimateLineEditor
                          action={updateEstimateLineItemFormAction}
                          hidden={
                            <>
                              <input type="hidden" name="jobCardId" value={jobCard.id} />
                              <input type="hidden" name="lineItemId" value={item.id} />
                            </>
                          }
                          typeLabel={ESTIMATE_TYPE_LABEL[item.type] ?? item.type}
                          description={item.description}
                          quantity={lineQuantity(item)}
                          unitOfMeasure={item.unitOfMeasure}
                          storePartUnit={storePartPreviewUnit}
                          isStorePart={item.type === 'STORE_PART'}
                          unitPrice={item.unitPrice != null ? Number(item.unitPrice) : null}
                          hidePrice={!mayMoney}
                          datalistId="internal-job-suggestions"
                          cancelHref={`/workshop/job-cards/${jobCard.id}`}
                        />
                      ) : undefined,
                    };
                  })}
                />
                {mayMoney ? <div className="mt-3 space-y-1 border-t border-[var(--ejo-border)] pt-3 text-sm">
                  {ESTIMATE_TYPES.map((type) => {
                    const subtotal = estimate.lineItems
                      .filter((item: (typeof estimate.lineItems)[number]) => item.type === type)
                      .reduce((sum: number, item: (typeof estimate.lineItems)[number]) => sum + getLiveLineAmount(item), 0);
                    if (subtotal === 0) return null;
                    return (
                      <div key={type} className="flex justify-between text-[var(--ejo-text-muted)]">
                        <span>{ESTIMATE_TYPE_LABEL[type]} subtotal</span>
                        <span>{formatNaira(subtotal)}</span>
                      </div>
                    );
                  })}
                  <div className="flex justify-between text-base font-semibold text-[var(--ejo-text)]">
                    <span>Total Estimate</span>
                    <span>
                      {formatNaira(
                        estimate.lineItems.reduce(
                          (sum: number, item: (typeof estimate.lineItems)[number]) => sum + getLiveLineAmount(item),
                          0,
                        ),
                      )}
                    </span>
                  </div>
                  {estimate.lineItems.some((item: (typeof estimate.lineItems)[number]) => !isCustomerLine(item)) ? (
                    <>
                      <div className="flex justify-between text-sm text-[var(--ejo-success)]">
                        <span>{WARRANTY_ON ? 'Covered — warranty / goodwill / internal (not charged)' : 'Covered — goodwill / internal (not charged)'}</span>
                        <span>
                          −{formatNaira(
                            estimate.lineItems
                              .filter((item: (typeof estimate.lineItems)[number]) => !isCustomerLine(item))
                              .reduce((sum: number, item: (typeof estimate.lineItems)[number]) => sum + getLiveLineAmount(item), 0),
                          )}
                        </span>
                      </div>
                    </>
                  ) : null}
                  {liveTotals.lineDiscounts > 0 ? (
                    <div className="flex justify-between text-sm text-[var(--ejo-success)]">
                      <span>Line discounts</span>
                      <span>−{formatNaira(liveTotals.lineDiscounts)}</span>
                    </div>
                  ) : null}
                  {liveTotals.discountAmount > 0 ? (
                    <div className="flex justify-between text-sm text-[var(--ejo-success)]">
                      <span>
                        Discount ({discountPercent(liveTotals)}%){estimate.discountReason ? ` — ${estimate.discountReason}` : ''}
                        {estimate.discountApprovedAt ? ' · approved by the Manager' : discountForManager ? ' · needs the Manager' : ''}
                      </span>
                      <span>−{formatNaira(liveTotals.discountAmount)}</span>
                    </div>
                  ) : null}
                  {liveTotals.vatRate > 0 ? (
                    <div className="flex justify-between text-sm text-[var(--ejo-text-muted)]">
                      <span>{vatIsFixed(estimate) ? `VAT at ${liveTotals.vatRate}% (fixed when the Manager approved)` : `VAT (${liveTotals.vatRate}%)`}</span>
                      <span>{formatNaira(liveTotals.vatAmount)}</span>
                    </div>
                  ) : null}
                  {liveTotals.lineDiscounts > 0 || liveTotals.discountAmount > 0 || liveTotals.vatRate > 0 || estimate.lineItems.some((item: (typeof estimate.lineItems)[number]) => !isCustomerLine(item)) ? (
                    <div className="flex justify-between text-base font-bold text-[var(--ejo-text)]" data-testid="customer-pays">
                      <span>Customer pays</span>
                      <span>{formatNaira(liveTotals.total)}</span>
                    </div>
                  ) : null}
                </div> : null}
                {canDiscount ? (
                  <details className="mt-3 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] p-3">
                    <summary className="cursor-pointer text-xs font-medium text-[var(--ejo-text)]">Give a discount</summary>
                    <p className="mt-2 text-xs text-[var(--ejo-text-muted)]">
                      Only on what the customer pays, never more than the amount discounted.{' '}
                      {billingSettings?.discountApprovalPercent != null
                        ? `A discount on the whole estimate above ${billingSettings.discountApprovalPercent}% of the subtotal needs the Manager's approval.`
                        : 'A discount on the whole estimate needs the Manager\'s approval.'}
                    </p>
                    <form action={setEstimateDiscountFormAction} className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-[8rem_1fr_auto]">
                      <FormPendingOverlay />
                      <input type="hidden" name="jobCardId" value={jobCard.id} />
                      <input name="discountAmount" type="number" min="0" step="0.01" defaultValue={estimate.discountAmount !== null ? Number(estimate.discountAmount).toFixed(2) : ''} placeholder="₦0.00" aria-label="Discount on the whole estimate (₦)" className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-2 py-1.5 text-xs text-[var(--ejo-text)]" />
                      <input name="discountReason" maxLength={300} defaultValue={estimate.discountReason ?? ''} placeholder="Reason, e.g. Loyal fleet customer" aria-label="Reason for the discount" className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-2 py-1.5 text-xs text-[var(--ejo-text)]" />
                      <SubmitButton label="Save estimate discount" pendingLabel="Saving…" className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 py-1.5 text-xs font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]" />
                    </form>
                    <form action={setEstimateLineDiscountFormAction} className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_8rem_1fr_auto]">
                      <FormPendingOverlay />
                      <input type="hidden" name="jobCardId" value={jobCard.id} />
                      <select name="lineItemId" required aria-label="Line to discount" className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-2 py-1.5 text-xs text-[var(--ejo-text)]">
                        {estimate.lineItems.filter((item: (typeof estimate.lineItems)[number]) => isCustomerLine(item) && item.amount !== null).map((item: (typeof estimate.lineItems)[number]) => (
                          <option key={item.id} value={item.id}>{item.description} ({formatNaira(item.amount)})</option>
                        ))}
                      </select>
                      <input name="discountAmount" type="number" min="0" step="0.01" placeholder="₦0.00" aria-label="Discount on this line (₦)" className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-2 py-1.5 text-xs text-[var(--ejo-text)]" />
                      <input name="discountReason" maxLength={300} placeholder="Reason" aria-label="Reason for the line discount" className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-2 py-1.5 text-xs text-[var(--ejo-text)]" />
                      <SubmitButton label="Save line discount" pendingLabel="Saving…" className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 py-1.5 text-xs font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]" />
                    </form>
                    <p className="mt-2 text-[11px] text-[var(--ejo-text-muted)]">Enter 0 to remove a discount.</p>
                  </details>
                ) : null}
              </>
            )}

            {isEstimateContributor && (!estimate || estimate.status === 'DRAFT') ? (
              // Enyo (Suggest mode only): lines similar jobs had; "Add" fills in the form below.
              <Suspense fallback={null}>
                <LikelyLinesCard kind="JOB_CARD" id={jobCard.id} existing={estimateLineItems} />
              </Suspense>
            ) : null}

            {!useEstimateEditor && isEstimateContributor && (!estimate || estimate.status === 'DRAFT') ? (
              <EstimateLineItemForm
                key={estimate?.lineItems.length ?? 0}
                jobCardId={jobCard.id}
                categories={partCategoriesWithTypes}
                descriptionSuggestions={COMMON_ESTIMATE_LINE_DESCRIPTIONS}
                hasSundry={Boolean(estimate?.lineItems.some((li: (typeof estimateLineItems)[number]) => li.type === 'SUNDRY'))}
                isTechnicianOnly={isAssignedTechnician && !isApprover}
              />
            ) : null}

            {estimate?.status === 'DRAFT' && !runsAlone && isAssignedTechnician ? (
              <form action={notifySupervisorAboutEstimateFormAction} className="mt-4 flex flex-wrap items-end gap-2 border-t border-[var(--ejo-border)] pt-4">
                <FormPendingOverlay />
                <input type="hidden" name="jobCardId" value={jobCard.id} />
                <div className="flex-1 min-w-[180px]">
                  <label htmlFor="jc-note-supervisor" className="mb-1 block text-[11px] text-[var(--ejo-text-muted)]">Notify supervisor (optional note)</label>
                  <input id="jc-note-supervisor"
                    name="note"
                    placeholder="e.g. Compressor priced, ready to check"
                    className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-2 py-1.5 text-xs text-[var(--ejo-text)]"
                  />
                  <RefineTextButton targetId="jc-note-supervisor" />
                </div>
                <SubmitButton
                  label="Notify supervisor"
                  pendingLabel="Sending…"
                  className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 py-1.5 text-xs font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]"
                />
              </form>
            ) : null}

            {estimate?.status === 'DRAFT' && isApprover && technicianVerified && jobCard.assignedTechnician?.id !== viewerId ? (
              <form action={notifyTechnicianAboutEstimateFormAction} className="mt-4 flex flex-wrap items-end gap-2 border-t border-[var(--ejo-border)] pt-4">
                <FormPendingOverlay />
                <input type="hidden" name="jobCardId" value={jobCard.id} />
                <div className="flex-1 min-w-[180px]">
                  <label htmlFor="jc-note-technician" className="mb-1 block text-[11px] text-[var(--ejo-text-muted)]">Notify technician (optional note)</label>
                  <input id="jc-note-technician"
                    name="note"
                    placeholder="e.g. Please add the AC compressor price"
                    className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-2 py-1.5 text-xs text-[var(--ejo-text)]"
                  />
                  <RefineTextButton targetId="jc-note-technician" />
                </div>
                <SubmitButton
                  label="Notify technician"
                  pendingLabel="Sending…"
                  className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 py-1.5 text-xs font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]"
                />
              </form>
            ) : null}

            {estimate?.status === 'DRAFT' && isEstimateContributor && estimate.lineItems.length > 0 && hasUnmatchedStoreParts ? (
              <form action={requestStoreMatchingFormAction} className="mt-4 border-t border-[var(--ejo-border)] pt-4">
                <FormPendingOverlay />
                <input type="hidden" name="jobCardId" value={jobCard.id} />
                <p className="mb-2 text-xs text-[var(--ejo-text-muted)]">
                  {estimate.matchingRequestedAt
                    ? 'Store matching requested. You can submit once the Store has matched every Store Part line.'
                    : 'Store Part lines are priced when the Store matches them. Request Store matching to continue.'}
                </p>
                <SubmitButton
                  label={estimate.matchingRequestedAt ? 'Request Store Matching Again' : 'Request Store Matching'}
                  pendingLabel="Sending…"
                  className="rounded-[var(--ejo-radius-md)] bg-[var(--ejo-warning)] px-4 py-2 text-sm font-medium text-white hover:opacity-90"
                />
              </form>
            ) : null}

            {runsAlone && estimate && estimate.status !== 'MANAGER_APPROVED' && estimate.lineItems.length > 0 ? (
              estimate.status === 'APPROVED' && billingSettings?.estimateNeedsMdApproval && !viewerIsOwner ? (
                <p className="mt-4 border-t border-[var(--ejo-border)] pt-4 text-sm text-[var(--ejo-text-muted)]" data-testid="estimate-with-md">This estimate is with the MD for approval. It can be sent to the customer once the MD approves it.</p>
              ) : (
                <form action={approveEstimateAloneFormAction} className="mt-4 border-t border-[var(--ejo-border)] pt-4">
                  <FormPendingOverlay />
                  <input type="hidden" name="jobCardId" value={jobCard.id} />
                  <p className="mb-2 text-xs text-[var(--ejo-text-muted)]">
                    {billingSettings?.estimateNeedsMdApproval && !viewerIsOwner
                      ? 'Save the estimate first. Every line needs a price. The MD approves it before it goes to the customer.'
                      : 'Save the estimate first. Every line needs a price. Approving fixes the figures; then send it to the customer.'}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {/* One tap for both steps where no MD approval is needed and this person sends estimates. */}
                    {!(billingSettings?.estimateNeedsMdApproval && !viewerIsOwner) && isCreator && estimate.status !== 'APPROVED' ? (
                      <SubmitButton
                        label="Approve and send to the customer"
                        pendingLabel="Approving and sending…"
                        name="andSend"
                        value="1"
                        testId="approve-and-send"
                        className="min-h-11 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)] px-5 text-sm font-semibold text-white hover:opacity-90"
                      />
                    ) : null}
                    <SubmitButton
                      label={billingSettings?.estimateNeedsMdApproval && !viewerIsOwner ? 'Send to the MD for approval' : 'Approve estimate'}
                      pendingLabel="Saving…"
                      className={!(billingSettings?.estimateNeedsMdApproval && !viewerIsOwner) && isCreator && estimate.status !== 'APPROVED'
                        ? 'min-h-11 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-success)] px-5 text-sm font-semibold text-[var(--ejo-success)] hover:bg-[var(--ejo-success)]/10'
                        : 'min-h-11 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)] px-5 text-sm font-semibold text-white hover:opacity-90'}
                    />
                  </div>
                </form>
              )
            ) : null}

            {!runsAlone && estimate?.status === 'DRAFT' && isEstimateContributor && estimate.lineItems.length > 0 && !hasUnmatchedStoreParts ? (
              <form action={submitEstimateForValidationFormAction} className="mt-4 border-t border-[var(--ejo-border)] pt-4">
                <FormPendingOverlay />
                <input type="hidden" name="jobCardId" value={jobCard.id} />
                <p className="mb-2 text-xs text-[var(--ejo-text-muted)]">
                  Every line needs a price. The supervisor validates the estimate next.
                </p>
                <SubmitButton
                  label="Submit for validation"
                  pendingLabel="Submitting…"
                  className="rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90"
                />
              </form>
            ) : null}

            {!runsAlone && estimate?.status === 'SUBMITTED' && isApprover ? (
              <form action={approveEstimateFormAction} className="mt-4 border-t border-[var(--ejo-border)] pt-4">
                <FormPendingOverlay />
                <input type="hidden" name="jobCardId" value={jobCard.id} />
                <SubmitButton
                  label="Approve estimate"
                  pendingLabel="Approving…"
                  className="rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)] px-4 py-2 text-sm font-medium text-white hover:opacity-90"
                />
              </form>
            ) : null}

            {!runsAlone && estimate?.status === 'APPROVED' && isEligibleManager ? (
              <form action={approveEstimateAsManagerFormAction} className="mt-4 border-t border-[var(--ejo-border)] pt-4">
                <FormPendingOverlay />
                <input type="hidden" name="jobCardId" value={jobCard.id} />
                <p className="mb-2 text-xs text-[var(--ejo-text-muted)]">
                  Approved by the supervisor. When you approve, {jobCard.createdBy.fullName} (who opened this Job
                  Card) is asked to review it and tell the customer.
                </p>
                {mayMoney && discountForManager ? (
                  <div className="mb-3 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-warning)]/40 bg-[var(--ejo-warning)]/5 p-3 text-xs text-[var(--ejo-text)]" data-testid="discount-needs-manager">
                    <p className="font-medium">
                      This estimate carries a discount of {formatNaira(liveTotals.discountAmount)} ({discountPercent(liveTotals)}% of the customer&apos;s subtotal){estimate.discountReason ? ` — ${estimate.discountReason}` : ''}.
                      {billingSettings?.discountApprovalPercent != null ? ` Discounts above ${billingSettings.discountApprovalPercent}% need your approval.` : ' Every discount needs your approval.'}
                    </p>
                    <label className="mt-2 flex items-center gap-2">
                      <input type="checkbox" name="approveDiscount" required />
                      Approve the discount with the estimate
                    </label>
                  </div>
                ) : null}
                <SubmitButton
                  label="Approve as Manager"
                  pendingLabel="Approving…"
                  className="rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)] px-4 py-2 text-sm font-medium text-white hover:opacity-90"
                />
              </form>
            ) : null}
            {estimate?.status === 'APPROVED' && isEligibleManager ? (
              <details className="mt-3">
                <summary className="cursor-pointer text-xs font-medium text-[var(--ejo-text-muted)] hover:text-[var(--ejo-text)]">Needs changes? Send it back to the supervisor…</summary>
                <form action={returnEstimateForChangesFormAction} className="mt-2 flex flex-wrap items-center gap-2">
                  <input type="hidden" name="jobCardId" value={jobCard.id} />
                  <input name="reason" required minLength={3} maxLength={500} placeholder="What needs to change" className="min-w-0 flex-1 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-1.5 text-sm text-[var(--ejo-text)]" />
                  <SubmitButton label="Send back" pendingLabel="Sending…" className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-warning)]/50 px-3 py-1.5 text-sm font-medium text-[var(--ejo-warning)]" />
                </form>
              </details>
            ) : null}

            {estimate?.status === 'MANAGER_APPROVED' && !direct && !(reworkView?.charge === 'FREE' && !estimate.customerNotifiedAt) ? (
              <SendEstimatePanel
                jobCardId={jobCard.id}
                notifiedOn={estimate.customerNotifiedAt ? formatDateTime(estimate.customerNotifiedAt) : null}
                maySend={isCreator}
                hasEmail={Boolean(jobCard.customer.email)}
                intro={runsAlone ? 'The estimate is approved. Check it, then send it to the customer.' : 'Approved by the manager. Check the estimate, then send it to the customer.'}
              />
            ) : null}
            {estimate?.status === 'MANAGER_APPROVED' && estimate.customerNotifiedAt ? (
              <div className="mt-3 space-y-3" data-testid="customer-approval">
                {goAheadHow(estimate) === 'free' ? (
                  <p className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-info)]/40 bg-[var(--ejo-info)]/10 px-3 py-2 text-xs text-[var(--ejo-text)]" data-testid="approval-not-needed">
                    <span className="font-medium">No customer approval</span>: a free rework, started on {formatDateTime(estimate.customerApprovedAt!)}{estimate.customerApprovedByStaff ? ` by ${estimate.customerApprovedByStaff.fullName}` : ''}. The customer did not approve anything and is charged nothing.
                  </p>
                ) : wentAhead(estimate) ? (
                  <p className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-success)]/40 bg-[var(--ejo-success)]/10 px-3 py-2 text-xs text-[var(--ejo-text)]">
                    {goAheadHow(estimate) === 'payment' ? <span className="font-medium" data-testid="started-on-payment">{startedOnPaymentWords(startPayment ? Number(startPayment.amount) : null, startPayment?.recordedBy?.fullName ?? estimate.customerApprovedByStaff?.fullName ?? null)}</span> : estimate.customerApprovedVia === IN_PERSON_VIA ? <span className="font-medium">{CONTINUE_CHOICE_WORDS.CUSTOMER_AGREED}{estimate.customerApprovedByStaff ? `, recorded by ${estimate.customerApprovedByStaff.fullName}` : ''}</span> : <><span className="font-medium">Approved by the customer</span> — {APPROVED_VIA_LABEL[estimate.customerApprovedVia ?? ''] ?? 'recorded'}</>}
                    {(estimate.customerApprovedVia === 'PHONE' || estimate.customerApprovedVia === 'WHATSAPP') && estimate.customerApprovedByStaff ? ` (taken by ${estimate.customerApprovedByStaff.fullName})` : ''} on {formatDateTime(estimate.customerApprovedAt!)}.
                    {estimate.customerApprovalNote ? ` ${estimate.customerApprovalNote}` : ''}
                    {jobCard.status === 'AWAITING_CUSTOMER_APPROVAL' && minimumDeposit > 0 ? ` The work starts once the deposit (${formatNaira(minimumDeposit)}) is recorded.` : ''}
                  </p>
                ) : estimate.customerDeclinedAt ? (
                  <div className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-warning)]/40 bg-[var(--ejo-warning)]/10 px-3 py-2 text-xs text-[var(--ejo-text)]" data-testid="customer-declined">
                    <p><span className="font-medium">Declined</span> on {formatDateTime(estimate.customerDeclinedAt)}{estimate.customerDeclineNote ? `: ${estimate.customerDeclineNote}` : '.'}</p>
                    <p className="mt-1 text-[var(--ejo-text-muted)]">Next: call the customer. If they change their mind, record their approval by phone below or send a new approval link. To stop the job, request a cancellation.</p>
                  </div>
                ) : awaitingAnswer ? (
                  <p className="text-xs text-[var(--ejo-text-muted)]">Waiting for the customer to approve — by the link in their email, in the customer portal, or by phone.</p>
                ) : null}
                {awaitingAnswer && mayTakeAnswer && !isCancelled ? (
                  <>
                    <ApprovalLinkPanel jobCardId={jobCard.id} />
                    {canWhatsApp ? (
                      <div className="space-y-1">
                        <WhatsAppSendButton prepare={{ document: { kind: 'ESTIMATE', id: jobCard.id } }} label="Send estimate on WhatsApp" testId="estimate-whatsapp" sendNow={whatsAppConfigured()} />
                        <p className="text-[11px] text-[var(--ejo-text-muted)]">The estimate PDF and a fresh approval link, ready to send from your phone. The new approval link replaces the one we emailed.</p>
                      </div>
                    ) : null}
                    {continueOffered ? null : <details className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2">
                      <summary className="cursor-pointer text-xs font-medium text-[var(--ejo-text)]">Customer approved by phone or WhatsApp</summary>
                      <SaveForm action={recordCustomerApprovalByPhoneFormAction} className="mt-2 space-y-2">
                        <FormPendingOverlay />
                        <input type="hidden" name="jobCardId" value={jobCard.id} />
                        <input type="hidden" name="shownTotalKobo" value={shownTotal} />
                        <input type="hidden" name="shownTermsVersion" value={shownTerms} />
                        <fieldset className="flex flex-wrap gap-3 text-xs text-[var(--ejo-text)]">
                          <legend className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">How did they approve?</legend>
                          <label className="inline-flex min-h-10 items-center gap-1.5"><input type="radio" name="via" value="PHONE" defaultChecked /> By phone</label>
                          <label className="inline-flex min-h-10 items-center gap-1.5"><input type="radio" name="via" value="WHATSAPP" /> On WhatsApp</label>
                        </fieldset>
                        <label htmlFor="jc-spoke-with" className="block text-xs font-medium text-[var(--ejo-text-muted)]">Who approved? (name)</label>
                        <input id="jc-spoke-with" name="spokeWith" maxLength={120} defaultValue={customerName(jobCard.customer, reveal)} className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] px-2 py-2 text-xs text-[var(--ejo-text)]" />
                        <input name="note" maxLength={500} placeholder="Note (optional), e.g. the time of the call" className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] px-2 py-2 text-xs text-[var(--ejo-text)]" />
                        <p className="text-[11px] text-[var(--ejo-text-muted)]">Recorded with your name. {minimumDeposit > 0 ? `The work starts once the deposit (${formatNaira(minimumDeposit)}) is paid.` : 'No deposit applies, so the Job Card moves to In Progress at once.'}</p>
                        <SubmitButton label="Record the approval" pendingLabel="Recording…" className="rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)] px-3 py-1.5 text-xs font-medium text-white hover:opacity-90" />
                      </SaveForm>
                    </details>}
                  </>
                ) : null}
              </div>
            ) : null}
          </div>

          {continueOffered ? <ContinueWithoutCustomer jobCardId={jobCard.id} agreedTotal={continueAgreedTotal} shownTotalKobo={continueAgreedTotal ? shownTotal : ''} shownTermsVersion={shownTerms} /> : null}

          {mayMoney && billing ? <JobCardBillingPanel jobCardId={jobCard.id} billing={billing} /> : null}

          {SECURITY_ON && !direct ? <RoadTestsPanel rows={roadTests} ready={jobCard.status === 'QUALITY_CHECK'} requestHref={['CHECKED_IN', 'IN_PROGRESS', 'AWAITING_PARTS', 'QUALITY_CHECK', 'AWAITING_CUSTOMER_APPROVAL', 'COMPLETED', 'READY_FOR_COLLECTION', 'CLOSED'].includes(jobCard.status) && canRoadTest ? `/security/road-tests/new?jobCardId=${jobCard.id}` : null} /> : null}

          {WARRANTY_ON ? <WarrantyList warranties={warranties} title="Warranties issued" /> : null}

          {mayMoney && (invoice || invoiceable || needsPrepare) ? (
            <div id="invoice" className="scroll-mt-20 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-6" data-testid="invoice-panel">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Invoice</h2>
                {invoice ? <span className="font-mono text-sm font-semibold text-[var(--ejo-text)]" data-testid="invoice-number">{invoice.invoiceNumber}</span> : null}
              </div>
              {invoice ? (
                <>
                  <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">
                    Issued {formatDateTime(invoice.issuedAt)} · {formatNaira(invoice.total)}
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <a href={`/print/invoices/${invoice.id}`} target="_blank" rel="noopener" className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 py-1.5 text-xs font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]">
                      Print invoice
                    </a>
                    {mayInvoice && jobCard.customer.email ? (
                      <SaveForm action={emailInvoiceFormAction}>
                        <FormPendingOverlay />
                        <input type="hidden" name="jobCardId" value={jobCard.id} />
                        <input type="hidden" name="invoiceId" value={invoice.id} />
                        <SubmitButton label="Email invoice" pendingLabel="Sending…" className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 py-1.5 text-xs font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]" />
                      </SaveForm>
                    ) : null}
                    {mayInvoice && canWhatsApp ? <WhatsAppSendButton prepare={{ document: { kind: 'INVOICE', id: invoice.id } }} testId="invoice-whatsapp" sendNow={whatsAppConfigured()} /> : null}
                  </div>
                  {creditNotes ? (
                    <CreditNotesPanel
                      jobCardId={jobCard.id} invoiceId={invoice.id} rows={creditNotes.rows} mayAsk={creditNotes.mayAsk} mayApprove={creditNotes.mayApprove} credited={creditNotes.credited}
                      left={Math.max(0, Math.round((Number(invoice.total) - creditNotes.rows.filter((r) => r.status !== 'DECLINED').reduce((t, r) => t + r.amount, 0)) * 100) / 100)}
                    />
                  ) : null}
                </>
              ) : needsPrepare ? (
                <div className="mt-2 space-y-2" data-testid="prepare-invoice-panel">
                  <p className="text-xs text-[var(--ejo-text-muted)]">No price was agreed with the customer for this job, so its invoice is prepared from the work done before it is issued. The vehicle cannot leave before its invoice is issued.</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <LoadingLink href={`/workshop/job-cards/${jobCard.id}/invoice`} className="inline-flex min-h-11 items-center rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 text-sm font-semibold text-white hover:opacity-90">Prepare the invoice</LoadingLink>
                    {invoiceable && estimateLineItems.length > 0 ? (
                      <SaveForm action={issuePreparedInvoiceFormAction}>
                        <FormPendingOverlay />
                        <input type="hidden" name="jobCardId" value={jobCard.id} />
                        <input type="hidden" name="back" value="job" />
                        <input type="hidden" name="shownTotalKobo" value={shownKobo(estimateTotal)} />
                        <input type="hidden" name="version" value={preparedVersionShown} />
                        <SubmitButton label={`Use the estimate as it is (${formatNaira(estimateTotal)})`} pendingLabel="Issuing…" className="min-h-11 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-4 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]" />
                      </SaveForm>
                    ) : null}
                  </div>
                </div>
              ) : !mayInvoice ? (
                // Stage 5 (N3): invoices are switched off for this person's role: the job's invoice waits for the MD or
                // someone who issues invoices (it is on their to-do list). Nothing was emailed.
                <p className="mt-2 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-warning)]/40 bg-[var(--ejo-warning)]/10 px-3 py-2 text-xs text-[var(--ejo-text)]" data-testid="invoice-waiting">
                  <span className="font-semibold">{INVOICE_WAITING}.</span> {INVOICE_WAITING_NOTE}
                </p>
              ) : (
                <SaveForm action={issueInvoiceFormAction} className="mt-2">
                  <FormPendingOverlay />
                  <input type="hidden" name="jobCardId" value={jobCard.id} />
                  <p className="mb-2 text-xs text-[var(--ejo-text-muted)]"><span className="font-semibold text-[var(--ejo-text)]" data-testid="invoice-waiting">{INVOICE_WAITING}.</span> The work is finished but no invoice has been issued yet. Issuing one fixes its figures as they are now and emails the customer a copy.</p>
                  <SubmitButton label="Issue invoice" pendingLabel="Issuing…" className="rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90" />
                </SaveForm>
              )}
            </div>
          ) : null}

          {mayMoney && (refunds.length > 0 || ((jobCard.status === 'CANCELLED' || pendingCancellationRequest) && paymentsTotal > 0) || (billing?.overpaid ?? 0) > 0) ? (
            <RefundsPanel
              target={{ jobCardId: jobCard.id }}
              paid={paymentsTotal}
              refunds={refunds}
              isCancelled={jobCard.status === 'CANCELLED' || Boolean(approvedCancellation)}
              canRecord={isEligibleFinance}
              defaultPaidTo={customerName(jobCard.customer, reveal)}
              defaultReason={approvedCancellation?.reason ?? pendingCancellationRequest?.reason ?? ((billing?.overpaid ?? 0) > 0 ? 'Overpayment — lines now covered by warranty, goodwill or internally' : null)}
              customerOwes={jobCard.status === 'CANCELLED' || approvedCancellation ? 0 : owedTotal}
              whatsAppFor={isEligibleFinance ? refundWhatsApp : undefined}
            />
          ) : null}

          {paymentsSectionShown ? (
            <div id="payments" className="scroll-mt-20 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-6">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Payments</h2>
                <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${PAYMENT_STATUS_COLOR[paymentStatus]}`}>
                  {PAYMENT_STATUS_LABEL[paymentStatus]}
                </span>
              </div>
              {payments.length === 0 ? (
                <p className="mt-2 text-sm text-[var(--ejo-text-muted)]">No payments recorded yet.</p>
              ) : (
                <div className="mt-3 space-y-2 text-sm">
                  {payments.map((p: (typeof payments)[number]) => (
                    <div key={p.id} className="flex items-center justify-between border-b border-[var(--ejo-border)] pb-2 last:border-0">
                      <div>
                        <p className="text-[var(--ejo-text)]">
                          {formatNaira(p.amount)} — {paymentMethodLabel(p.method)}
                        </p>
                        <p className="text-xs text-[var(--ejo-text-muted)]">
                          Receipt {p.receiptNumber ?? '—'} · {p.recordedBy.fullName} · {formatDateTime(p.recordedAt)}
                          {p.notes ? ` · ${p.notes}` : ''}
                        </p>
                      </div>
                      {p.receiptNumber ? (
                        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                          <a href={`/print/receipts/${p.id}`} target="_blank" rel="noopener" className="text-xs font-medium text-[var(--ejo-primary)] hover:underline">
                            Print receipt
                          </a>
                          {isEligibleFinance && canWhatsApp ? <WhatsAppSendButton prepare={{ document: { kind: 'RECEIPT', id: p.id } }} label="Receipt on WhatsApp" testId="receipt-whatsapp" sendNow={whatsAppConfigured()} /> : null}
                        </div>
                      ) : null}
                    </div>
                  ))}
                  <div className="flex justify-between pt-1 text-sm font-semibold text-[var(--ejo-text)]">
                    <span>Total recorded</span>
                    <span>{formatNaira(paymentsTotal)}</span>
                  </div>
                  {refundedTotal > 0 && !isCancelled ? (
                    <div className="flex justify-between text-sm text-[var(--ejo-text)]" data-testid="paid-less-refunds">
                      <span>Paid, less {formatNaira(refundedTotal)} refunded</span>
                      <span>{formatNaira(paidTotal)}</span>
                    </div>
                  ) : null}
                  {estimateTotal > 0 && !isPaidInFull ? (
                    <div className="flex justify-between text-sm text-[var(--ejo-warning)]">
                      <span>Balance remaining</span>
                      <span>{formatNaira(outstanding)}</span>
                    </div>
                  ) : null}
                </div>
              )}

              {creditHere > 0 ? (
                <p data-testid="job-customer-credit" className="mt-3 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-surface-muted)] px-3 py-2 text-xs">
                  <span className="font-semibold">Customer’s credit: {formatNaira(creditHere)}</span> — paid over the balance, kept for the customer (never sales or profit). Use it on another job of this customer, or refund it.
                </p>
              ) : null}
              {advanceHere > 0 ? (
                <p data-testid="job-advance-held" className="mt-3 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-surface-muted)] px-3 py-2 text-xs">
                  <span className="font-semibold">Advance held for this job: {formatNaira(advanceHere)}</span> — it counts towards this job’s deposit and total once the estimate goes ahead. It stays with this job (it can be refunded).
                </p>
              ) : null}
              {creditToUse.map((c) => (
                <SaveForm key={c.jobCardId} action={applyCustomerCreditFormAction} className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                  <input type="hidden" name="jobCardId" value={jobCard.id} />
                  <input type="hidden" name="fromJobCardId" value={c.jobCardId} />
                  <span>The customer has {formatNaira(c.amount)} credit on {c.jobNumber}.</span>
                  <SubmitButton testId="use-customer-credit" label={`Use ${formatNaira(Math.min(c.amount, outstanding))} of it here`} pendingLabel="Using…" className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 py-1.5 text-xs font-medium" />
                </SaveForm>
              ))}

              {estimateTotal > 0 && isPaidInFull ? (
                <p className="mt-4 border-t border-[var(--ejo-border)] pt-4 text-xs font-medium text-[var(--ejo-success)]">
                  Paid in full — nothing further to record.
                </p>
              ) : paymentFormMayShow ? (
                <>
                  <p className="mt-4 border-t border-[var(--ejo-border)] pt-4 text-xs text-[var(--ejo-text-muted)]">
                    {!estimate?.customerNotifiedAt || estimateTotal <= 0
                      ? 'Before the estimate is sent, a payment is an advance: it counts towards the deposit and the total, and nothing starts by itself.'
                      : jobCard.status !== 'AWAITING_CUSTOMER_APPROVAL'
                      ? 'Record payments towards the balance as they come in.'
                      : minimumDeposit > 0
                        ? `When the ${depositPct}% deposit (${formatNaira(minimumDeposit)}) is paid in full, the work starts by itself, kept as “Started on a payment” (not as the customer’s approval). A smaller payment is recorded only.`
                        : 'No deposit applies. A payment here is recorded only: the job keeps waiting for the customer, and the MD or the Front Desk can start it in one tap.'}
                    {' '}Pick a suggested amount or choose &quot;Other&quot; to enter a different one.
                  </p>
                  {paymentError && paymentErrorBesideForm ? <div id="payment-error" className="mt-3 scroll-mt-24"><FormFeedbackBanner kind="error" message={paymentError} /></div> : null}
                  <SaveForm key={payments.length} action={recordPaymentFormAction} className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <IdempotencyKey />
                    <input type="hidden" name="jobCardId" value={jobCard.id} />
                    <input type="hidden" name="shownTotalKobo" value={shownTotal} />
                    <FormPendingOverlay />
                    <PaymentAmountField
                      options={
                        paidTotal > 0
                          ? [{ key: 'REMAINING', label: `Remaining balance (${formatNaira(outstanding)})`, value: outstanding.toFixed(2) }]
                          : [
                              ...(minimumDeposit > 0 ? [{ key: 'DEPOSIT', label: `${depositPct}% deposit (${formatNaira(minimumDeposit)})`, value: minimumDeposit.toFixed(2) }] : []),
                              { key: 'FULL', label: `Full payment (${formatNaira(estimateTotal)})`, value: estimateTotal.toFixed(2) },
                            ]
                      }
                    />
                    <PaymentMethodChoice />
                    <input
                      name="notes"
                      placeholder="Transfer reference or note (optional)"
                      aria-label="Transfer reference or note (optional)"
                      className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-2 py-2 text-xs text-[var(--ejo-text)]"
                    />
                    <SubmitButton
                      label="Record payment"
                      pendingLabel="Recording…"
                      className="col-span-full min-h-11 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 py-2 text-xs font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]"
                    />
                  </SaveForm>
                </>
              ) : null}
            </div>
          ) : null}

          {sourcingNeeds.isEligibleToSource && (sourcingNeeds.needsStoreParts || sourcingNeeds.needsExternalProcurement) ? (
            <div className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-6">
              <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Sourcing</h2>
              <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">
                Based on this Job Card&apos;s estimate. Store parts and external procurement are requested separately.
              </p>

              {sourcingNeeds.needsStoreParts ? (
                <div className="mt-4 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-info)]/5 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4 shrink-0 text-[var(--ejo-info)]">
                          <path d="M3 6.5L10 3l7 3.5-7 3.5-7-3.5z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
                          <path d="M3 6.5V14l7 3.5 7-3.5V6.5" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
                          <path d="M10 10v7.5" stroke="currentColor" strokeWidth="1.5" />
                        </svg>
                        <h3 className="text-xs font-semibold text-[var(--ejo-text)]">Store Parts</h3>
                      </div>
                      {sourcingNeeds.hasRequestablePartLines ? (
                        <LoadingLink
                          href={`/workshop/job-cards/${id}/request-parts`}
                          className="inline-flex items-center gap-1 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-2.5 py-1 text-xs font-medium text-white hover:opacity-90"
                        >
                          + Request Store Parts
                        </LoadingLink>
                      ) : sourcingNeeds.existingPartRequestSlips.length > 0 ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--ejo-success)]/15 px-2.5 py-1 text-xs font-medium text-[var(--ejo-success)]">
                          All requested
                        </span>
                      ) : null}
                    </div>
                    {sourcingNeeds.existingPartRequestSlips.length === 0 ? (
                      <p className="mt-2 text-xs text-[var(--ejo-text-muted)]">No requests raised yet.</p>
                    ) : (
                      <div className="mt-3 space-y-1.5">
                        {sourcingNeeds.existingPartRequestSlips.map((slip: (typeof sourcingNeeds.existingPartRequestSlips)[number]) => (
                          <LoadingLink
                            key={slip.id}
                            href={`/workshop/parts-requests/${slip.id}`}
                            className="flex items-center justify-between rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-xs hover:opacity-80"
                          >
                            <span className="font-medium text-[var(--ejo-text)]">{slip.referenceNumber}</span>
                            <span className={`rounded-full px-2 py-0.5 font-medium ${PART_REQUEST_STATUS_BADGE_CLASS[slip.status] ?? 'bg-[var(--ejo-text-muted)]/10 text-[var(--ejo-text-muted)]'}`}>
                              {PART_REQUEST_STATUS_LABEL[slip.status] ?? slip.status}
                            </span>
                          </LoadingLink>
                        ))}
                      </div>
                    )}
                  </div>
              ) : null}

              {sourcingNeeds.needsExternalProcurement ? (
                <div className="mt-4 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-warning)]/5 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4 shrink-0 text-[var(--ejo-warning)]">
                          <rect x="2.5" y="5" width="15" height="10" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
                          <circle cx="10" cy="10" r="2" stroke="currentColor" strokeWidth="1.5" />
                          <path d="M2.5 8h1.5M16 8h1.5M2.5 12h1.5M16 12h1.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                        </svg>
                        <h3 className="text-xs font-semibold text-[var(--ejo-text)]">External Procurement</h3>
                      </div>
                      {sourcingNeeds.hasRequestableExternalLines ? (
                        <LoadingLink
                          href={`/workshop/job-cards/${id}/request-procurement`}
                          className="inline-flex items-center gap-1 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-2.5 py-1 text-xs font-medium text-white hover:opacity-90"
                        >
                          + Request Procurement
                        </LoadingLink>
                      ) : sourcingNeeds.existingExternalProcurementRequests.length > 0 ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--ejo-success)]/15 px-2.5 py-1 text-xs font-medium text-[var(--ejo-success)]">
                          All requested
                        </span>
                      ) : null}
                    </div>
                    {sourcingNeeds.existingExternalProcurementRequests.length === 0 ? (
                      <p className="mt-2 text-xs text-[var(--ejo-text-muted)]">No requests raised yet.</p>
                    ) : (
                      <div className="mt-3 space-y-1.5">
                        {sourcingNeeds.existingExternalProcurementRequests.map((req: (typeof sourcingNeeds.existingExternalProcurementRequests)[number]) => (
                          <LoadingLink
                            key={req.id}
                            href={`/workshop/external-procurement/${req.id}`}
                            className="flex items-center justify-between rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-xs hover:opacity-80"
                          >
                            <span className="font-medium text-[var(--ejo-text)]">{req.referenceNumber}</span>
                            <span className={`rounded-full px-2 py-0.5 font-medium ${EXTERNAL_PROCUREMENT_STATUS_BADGE_CLASS[req.status] ?? 'bg-[var(--ejo-text-muted)]/10 text-[var(--ejo-text-muted)]'}`}>
                              {EXTERNAL_PROCUREMENT_STATUS_LABEL[req.status] ?? req.status}
                            </span>
                          </LoadingLink>
                        ))}
                      </div>
                    )}
                  </div>
              ) : null}
            </div>
          ) : null}

          {cancellationRequests.length > 0 ? (
            <div className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-error)]/30 bg-[var(--ejo-error)]/5 p-6">
              <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Cancellation history</h2>
              <div className="mt-3 space-y-3 text-sm">
                {cancellationRequests.map((r: (typeof cancellationRequests)[number]) => (
                  <div key={r.id} className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-3">
                    <div className="flex items-center justify-between">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                          r.status === 'APPROVED'
                            ? 'bg-[var(--ejo-error)]/15 text-[var(--ejo-error)]'
                            : r.status === 'DECLINED'
                              ? 'bg-[var(--ejo-text-muted)]/10 text-[var(--ejo-text-muted)]'
                              : 'bg-[var(--ejo-warning)]/15 text-[var(--ejo-warning)]'
                        }`}
                      >
                        {r.status === 'APPROVED' ? 'Approved' : r.status === 'DECLINED' ? 'Declined' : 'Awaiting Manager Decision'}
                      </span>
                      <span className="text-xs text-[var(--ejo-text-muted)]">{formatDateTime(r.requestedAt)}</span>
                    </div>
                    <p className="mt-1 text-[var(--ejo-text)]">{r.reason}</p>
                    <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">Requested by {r.requestedBy.fullName}</p>
                    {r.decidedBy ? (
                      <p className="text-xs text-[var(--ejo-text-muted)]">
                        {r.status === 'APPROVED' ? 'Approved' : 'Declined'} by {r.decidedBy.fullName}
                        {r.decisionNotes ? ` — ${r.decisionNotes}` : ''}
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-6 text-xs text-[var(--ejo-text-muted)]">
            Opened by {jobCard.createdBy.fullName} on {formatDateTime(jobCard.createdAt)}
            {jobCard.closedAt ? ` — closed ${formatDateTime(jobCard.closedAt)}` : null}
          </div>
        </div>

        <div className="space-y-6 ejo-side-panel xl:pb-6">
          {isCreator && !jobCard.supervisor && !isCheckedOut ? (
            <div className="h-fit rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-error)]/30 bg-[var(--ejo-error)]/5 p-5">
              <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Reassign supervisor</h2>
              <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">
                {jobCard.approvalStatus === 'REJECTED'
                  ? `This Job Card was rejected${jobCard.rejectionReason ? ` — ${jobCard.rejectionReason}` : ''}. Route it to another eligible supervisor in the same department.`
                  : 'No supervisor is currently assigned. Choose one to route this Job Card to.'}
              </p>
              {eligibleSupervisors.supervisors.length === 0 ? (
                <p className="mt-3 text-xs text-[var(--ejo-error)]">
                  No eligible supervisor is currently active.
                </p>
              ) : (
                <form action={reassignSupervisorFormAction} className="mt-3 space-y-2">
                  <FormPendingOverlay />
                  <input type="hidden" name="jobCardId" value={jobCard.id} />
                  <select data-search="person" aria-label="Supervisor"
                    name="supervisorId"
                    required
                    defaultValue=""
                    className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
                  >
                    <option value="" disabled>Select a supervisor…</option>
                    {eligibleSupervisors.supervisors.map((s) => (
                      <option key={s.id} value={s.id}>{s.fullName}</option>
                    ))}
                  </select>
                  <SubmitButton
                    label="Reassign"
                    pendingLabel="Reassigning…"
                    className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-4 py-2 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]"
                  />
                </form>
              )}
              {eligibleSupervisors.usingFallback ? (
                <p className="mt-1 text-[11px] text-[var(--ejo-warning)]">
                  No supervisor is set up for this department yet, so an administrator is listed instead.
                </p>
              ) : null}
            </div>
          ) : null}

          {isApprover && jobCard.approvalStatus === 'PENDING' && !isCheckedOut ? (
            <div id="review-approval" className="h-fit rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-warning)]/30 bg-[var(--ejo-warning)]/5 p-5">
              <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Review this Job Card</h2>
              <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">
                Approve to let the work go ahead, or reject it back to {jobCard.createdBy.fullName} with a reason
                (availability or workload are fine reasons).
              </p>
              <form action={approveJobCardFormAction} className="mt-4 space-y-2">
                <FormPendingOverlay />
                <input type="hidden" name="jobCardId" value={jobCard.id} />
                <textarea id="jc-approve-notes"
                  name="notes"
                  rows={2}
                  placeholder="Optional notes"
                  className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
                />
                <RefineTextButton targetId="jc-approve-notes" />
                <SubmitButton
                  label="Approve"
                  pendingLabel="Approving…"
                  className="w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)] px-4 py-2 text-sm font-medium text-white hover:opacity-90"
                />
              </form>
              <form action={rejectJobCardFormAction} className="mt-3 space-y-2">
                <FormPendingOverlay />
                <input type="hidden" name="jobCardId" value={jobCard.id} />
                <input
                  name="reason"
                  required
                  placeholder="Reason for rejection (required)"
                  className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
                />
                <textarea id="jc-reject-notes"
                  name="notes"
                  rows={2}
                  placeholder="Optional additional notes"
                  className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
                />
                <RefineTextButton targetId="jc-reject-notes" />
                <SubmitButton
                  label="Reject"
                  pendingLabel="Rejecting…"
                  className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-error)] px-4 py-2 text-sm font-medium text-[var(--ejo-error)] hover:bg-[var(--ejo-error)]/10"
                />
              </form>
            </div>
          ) : null}

          {direct ? null : (<>
          <div id="status-panel" className="h-fit rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Status</h2>
              <StatusChip status={jobCard.status} label={STATUS_LABEL[jobCard.status]} />
            </div>
            <p className="mt-2 text-xs text-[var(--ejo-text-muted)]">{STAGE_HINT[jobCard.status]}</p>

            {/* Automatic stages — nothing to click; say what moves them on. */}
            {jobCard.status === 'CHECKED_IN' ? (
              <p className="mt-3 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-xs text-[var(--ejo-text)]">
                {runsAlone
                  ? 'Next: write the estimate, approve it and send it to the customer. The status then moves on by itself.'
                  : 'Next: write the estimate → supervisor validates → manager approves → notify the customer. The status then moves on by itself.'}
              </p>
            ) : null}
            {jobCard.status === 'AWAITING_CUSTOMER_APPROVAL' ? (
              <p className="mt-3 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-xs text-[var(--ejo-text)]">
                {minimumDeposit > 0
                  ? `Moves to In Progress by itself once the customer approves and the ${depositPct}% deposit (${formatNaira(minimumDeposit)}) is recorded under Payments, or once payments cover that deposit in full. A smaller payment is recorded only: the job keeps waiting.`
                  : 'Moves to In Progress by itself as soon as the customer approves (by link, in the portal or by phone). A payment is recorded only: the job keeps waiting.'}
              </p>
            ) : null}
            {jobCard.status === 'READY_FOR_COLLECTION' && !pendingCloseRequest ? (
              <p className="mt-3 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-xs text-[var(--ejo-text)]">
                {runsAlone
                  ? isPaidInFull
                    ? (mayReleaseHere ? 'Next: release the vehicle in the Job timeline at the top.' : 'Paid. The MD releases the vehicle.')
                    : credit?.onCredit
                      ? `On credit: ${formatNaira(outstanding)} goes on the invoice${credit.paymentTermsDays ? ` (due in ${credit.paymentTermsDays} days)` : ''}. ${mayReleaseHere ? 'Release the vehicle in the Job timeline at the top.' : 'The MD releases the vehicle.'}`
                      : `Next: record the balance (${formatNaira(outstanding)}) under Payments${mayReleaseHere ? ', then release the vehicle in the Job timeline.' : '. The MD then releases the vehicle.'}`
                  : isPaidInFull
                  ? 'Next: request the close below — a Manager approves it, then the vehicle can be checked out.'
                  : credit?.onCredit
                    ? `On credit: ${formatNaira(outstanding)} goes on the invoice${credit.paymentTermsDays ? ` (due in ${credit.paymentTermsDays} days)` : ''}. Request the close below.${credit.withinLimit ? '' : ' It takes the organisation over its credit limit: only the MD can let it go over, at the release.'}`
                    : `Next: collect the balance (${formatNaira(outstanding)}), then request the close.`}
              </p>
            ) : null}
            {jobCard.status === 'READY_FOR_COLLECTION' && pendingCloseRequest ? (
              <p className="mt-3 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-info)]/40 bg-[var(--ejo-info)]/10 px-3 py-2 text-xs text-[var(--ejo-text)]">
                Close requested — waiting on a Manager&apos;s approval.
              </p>
            ) : null}

            {/* Forward steps for this viewer — one click each. */}
            {!isCheckedOut ? (
              <div className="mt-3 space-y-2">
                {/* Front Desk and the MD take every forward step from the Job timeline at the top: not repeated here. */}
                {runsAlone && !isCancelled && jobCard.status !== 'READY_FOR_COLLECTION' ? <p className="text-xs text-[var(--ejo-text-muted)]" data-testid="status-next-in-timeline">The next step is in the Job timeline at the top.</p> : null}
                {nextSteps
                  .filter((to) => !runsAlone && to !== 'CHECKED_OUT' && !isReworkTransition(jobCard.status, to))
                  .map((to) => (
                    <SaveForm key={to} action={updateJobCardStatusFormAction}>
                      <FormPendingOverlay />
                      <input type="hidden" name="jobCardId" value={jobCard.id} />
                      <input type="hidden" name="status" value={to} />
                      <SubmitButton
                        label={NEXT_STEP_LABEL[`${jobCard.status}>${to}`] ?? `Move to ${STATUS_LABEL[to]}`}
                        pendingLabel="Saving…"
                        className="w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90"
                      />
                    </SaveForm>
                  ))}

                {/* Releasing a finished job is the MD's, on the release page (QC, payment, who and when). Only a cancelled job is handed back here. */}
                {!isCancelled && ['READY_FOR_COLLECTION', 'CLOSED'].includes(jobCard.status) && !runsAlone ? (
                  mayReleaseHere
                    ? <LoadingLink href={`/workshop/job-cards/${jobCard.id}/release`} className="flex min-h-11 w-full items-center justify-center rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)] px-4 py-2 text-center text-sm font-medium text-white" data-testid="status-release-link">Release the vehicle</LoadingLink>
                    : <p className="text-xs text-[var(--ejo-text-muted)]" data-testid="status-md-releases">The MD releases the vehicle.</p>
                ) : null}
                {nextSteps.includes('CHECKED_OUT') && isCancelled ? (
                  isCancelled && paymentsTotal - refundedTotal > 0.004 ? (
                    <p className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-warning)]/40 bg-[var(--ejo-warning)]/10 px-3 py-2 text-xs text-[var(--ejo-text)]">
                      {formatNaira(paymentsTotal - refundedTotal)} must be refunded (see Refunds) before the vehicle can be handed back.
                    </p>
                  ) : !isCancelled && !isPaidInFull && !mayLeaveOnCredit ? (
                    <p className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-warning)]/40 bg-[var(--ejo-warning)]/10 px-3 py-2 text-xs text-[var(--ejo-text)]">
                      {credit?.onCredit
                        ? `${formatNaira(outstanding)} outstanding takes the organisation to ${formatNaira(credit.owedIncludingThis)} unpaid, over its credit limit of ${formatNaira(credit.limit ?? 0)}. Record a payment first; only the MD can let it go over the limit, at the release.`
                        : `Payment must be completed in full before check-out — ${formatNaira(outstanding)} outstanding.`}
                    </p>
                  ) : (
                    <SaveForm action={updateJobCardStatusFormAction} className="space-y-2">
                      <FormPendingOverlay />
                      <input type="hidden" name="jobCardId" value={jobCard.id} />
                      <input type="hidden" name="status" value="CHECKED_OUT" />
                      <label htmlFor="workshop-job-cards-collectedByName" className="block text-xs font-medium text-[var(--ejo-text-muted)]">
                        {isCancelled ? 'Hand the vehicle back — collected by (full name)' : 'Collected by (full name)'}
                      </label>
                      <input id="workshop-job-cards-collectedByName"
                        name="collectedByName"
                        required
                        defaultValue={customerName(jobCard.customer, reveal)}
                        className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
                      />
                      {!isCancelled && !isPaidInFull && mayLeaveOnCredit ? (
                        <p className="text-[11px] text-[var(--ejo-text-muted)]">On credit: {formatNaira(outstanding)} stays on the invoice{credit?.paymentTermsDays ? `, due ${credit.paymentTermsDays} days from its date` : ''}.</p>
                      ) : null}
                      <SubmitButton
                        label={isCancelled ? 'Hand vehicle back' : 'Check out vehicle'}
                        pendingLabel="Checking out…"
                        className="w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)] px-4 py-2 text-sm font-medium text-white hover:opacity-90"
                      />
                    </SaveForm>
                  )
                ) : null}

                {nextSteps.some((to) => isReworkTransition(jobCard.status, to)) ? (
                  <details className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2">
                    <summary className="cursor-pointer text-xs font-medium text-[var(--ejo-text)]">
                      {jobCard.status === 'QUALITY_CHECK' ? 'Failed quality check? Send back for rework' : 'Failed road test? Send back for rework'}
                    </summary>
                    <SaveForm action={updateJobCardStatusFormAction} className="mt-2 space-y-2">
                      <FormPendingOverlay />
                      <input type="hidden" name="jobCardId" value={jobCard.id} />
                      <input type="hidden" name="status" value="IN_PROGRESS" />
                      <textarea id="jc-rework-reason"
                        name="reworkReason"
                        required
                        rows={2}
                        placeholder="What still needs fixing?"
                        className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] px-2 py-2 text-xs text-[var(--ejo-text)]"
                      />
                      <RefineTextButton targetId="jc-rework-reason" />
                      <p className="text-[11px] text-[var(--ejo-text-muted)]">
                        Back to In Progress, logged as &quot;Sent back for rework&quot; with this reason.
                        {jobCard.status !== 'QUALITY_CHECK' ? ' The earlier completion is cleared so the final finish is what gets recorded.' : ''}
                      </p>
                      <SubmitButton
                        label="Send back for rework"
                        pendingLabel="Sending back…"
                        className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-warning)] px-4 py-2 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-warning)]/10"
                      />
                    </SaveForm>
                  </details>
                ) : null}

                {!runsAlone && nextSteps.length === 0 && !['CHECKED_IN', 'AWAITING_CUSTOMER_APPROVAL', 'READY_FOR_COLLECTION'].includes(jobCard.status) ? (
                  <p className="text-xs text-[var(--ejo-text-muted)]">
                    The next step here is taken by {WAITING_ON[jobCard.status] ?? 'the assigned team'}.
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="mt-3 text-xs text-[var(--ejo-text)]">
                Checked out{jobCard.checkedOutAt ? ` on ${formatDateTime(jobCard.checkedOutAt)}` : ''}
                {jobCard.collectedByName ? ` — collected by ${jobCard.collectedByName}` : ''}. This Job Card is complete.
              </p>
            )}

            {isMasterAdmin && !isCheckedOut ? (
              editStatus === 'true' ? (
                <div className="mt-4 border-t border-[var(--ejo-border)] pt-3">
                  {runsAlone
                    ? <p className="text-xs text-[var(--ejo-text-muted)]">Move this job to any step. Skipping a step (the customer&apos;s answer, the quality check) needs a short reason, which is kept in the job&apos;s history.</p>
                    : <p className="text-[11px] font-medium text-[var(--ejo-warning)]">Master Admin override — bypasses the normal rules; use only to correct mistakes.</p>}
                  <JobCardStatusForm jobCardId={jobCard.id} currentStatus={jobCard.status} selectableStatuses={selectableStatuses} statusLabels={STATUS_LABEL} askSkipReason={runsAlone} />
                </div>
              ) : (
                <LoadingLink
                  href={`/workshop/job-cards/${jobCard.id}?editStatus=true#status-panel`}
                  className="mt-4 inline-block text-[11px] text-[var(--ejo-text-muted)] hover:text-[var(--ejo-primary)] hover:underline"
                >
                  {runsAlone ? 'Move to another step, or skip one' : 'Override status (Master Admin)'}
                </LoadingLink>
              )
            ) : null}
          </div>

          <TechnicianBox
            jobCardId={jobCard.id}
            technician={jobCard.assignedTechnician ? { id: jobCard.assignedTechnician.id, fullName: jobCard.assignedTechnician.fullName, verified: technicianVerified } : null}
            acceptance={jobCard.technicianAcceptanceStatus}
            declinedNote={jobCard.technicianRejectionReason}
            viewerIsTechnician={jobCard.assignedTechnician?.id === viewerId}
            mayRun={mayRunTechnician}
            staff={assignableStaff}
            changing={technicianParam === 'change'}
            finished={isCancelled || isCheckedOut}
          />
          </>)}

          <JobCardPhotos jobCardId={jobCard.id} photos={photoData.photos} canAdd={photoData.canAdd && !isCancelled && !isCheckedOut} storageReady={photoData.storageReady} myUserId={viewerId ?? null} mayRemoveAny={mayRemoveAnyPhoto} />

          {pendingCancellationRequest && isEligibleManager && !isCheckedOut ? (
            <div id="cancellation-request" className="h-fit rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-error)]/30 bg-[var(--ejo-error)]/5 p-5">
              <h2 className="text-sm font-semibold text-[var(--ejo-error)]">Cancellation requested</h2>
              <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">
                {pendingCancellationRequest.requestedBy.fullName}: {pendingCancellationRequest.reason}
              </p>
              {paidTotal > 0 ? (
                <p className="mt-2 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-warning)]/40 bg-[var(--ejo-warning)]/10 px-3 py-2 text-xs text-[var(--ejo-text)]">
                  The customer has paid {formatNaira(paidTotal)}{refundedTotal > 0 ? ` (after ${formatNaira(refundedTotal)} already refunded)` : ''}. Approving this cancellation also authorises a full refund of that amount — Finance then pays it and records it under Refunds.
                </p>
              ) : null}
              <div className="mt-3 space-y-2">
                <form action={approveCancellationRequestFormAction} className="space-y-2">
                  <FormPendingOverlay />
                  <input type="hidden" name="jobCardId" value={jobCard.id} />
                  <input type="hidden" name="requestId" value={pendingCancellationRequest.id} />
                  <input
                    name="decisionNotes"
                    placeholder="Note (optional)"
                    className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-2 py-2 text-xs text-[var(--ejo-text)]"
                  />
                  <SubmitButton
                    label="Approve cancellation"
                    pendingLabel="Approving…"
                    className="w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-error)] px-4 py-2 text-sm font-medium text-white hover:opacity-90"
                  />
                </form>
                <form action={declineCancellationRequestFormAction} className="space-y-2">
                  <FormPendingOverlay />
                  <input type="hidden" name="jobCardId" value={jobCard.id} />
                  <input type="hidden" name="requestId" value={pendingCancellationRequest.id} />
                  <input
                    name="decisionNotes"
                    placeholder="Note (optional)"
                    className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-2 py-2 text-xs text-[var(--ejo-text)]"
                  />
                  <SubmitButton
                    label="Decline"
                    pendingLabel="Declining…"
                    className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-4 py-2 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]"
                  />
                </form>
              </div>
            </div>
          ) : !pendingCancellationRequest && canRequestCancellation && jobCard.status !== 'CANCELLED' && jobCard.status !== 'CLOSED' && !isCheckedOut ? (
            <div className="h-fit rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-error)]/30 bg-[var(--ejo-error)]/5 p-5">
              <h2 className="text-sm font-semibold text-[var(--ejo-error)]">{viewerIsOwner ? 'Cancel the job' : 'Request cancellation'}</h2>
              <p className="mt-1 text-xs text-[var(--ejo-text-muted)]" data-testid="cancel-who-decides">
                {/* Row 28: the MD cancels alone (kept in the history); anyone else asks, and a second person decides. */}
                {viewerIsOwner ? 'Use this when the customer asks to cancel. As the MD you cancel it alone: it is kept in the job’s history, and any payment is refunded before the car goes back.' : 'Use this when the customer asks to cancel. A Manager must approve it.'}
              </p>
              <form action={requestJobCardCancellationFormAction} className="mt-3 space-y-2">
                <FormPendingOverlay />
                <input type="hidden" name="jobCardId" value={jobCard.id} />
                <textarea id="jc-cancel-reason"
                  name="reason"
                  required
                  rows={2}
                  placeholder="Reason — e.g. customer called to cancel, could not afford repair"
                  className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-2 py-2 text-xs text-[var(--ejo-text)]"
                />
                <RefineTextButton targetId="jc-cancel-reason" />
                <SubmitButton
                  label={viewerIsOwner ? 'Cancel the job' : 'Request cancellation'}
                  pendingLabel={viewerIsOwner ? 'Cancelling…' : 'Requesting…'}
                  className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-error)] px-4 py-2 text-sm font-medium text-[var(--ejo-error)] hover:bg-[var(--ejo-error)]/10"
                />
              </form>
            </div>
          ) : null}

          {pendingCloseRequest && isEligibleManager && !isCheckedOut ? (
            <div id="close-request" className="h-fit rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-primary)]/30 bg-[var(--ejo-primary)]/5 p-5">
              <h2 className="text-sm font-semibold text-[var(--ejo-primary)]">Close requested</h2>
              <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">
                {pendingCloseRequest.requestedBy.fullName} has requested this Job Card be closed.
              </p>
              <div className="mt-3 space-y-2">
                <form action={approveCloseRequestFormAction} className="space-y-2">
                  <FormPendingOverlay />
                  <input type="hidden" name="jobCardId" value={jobCard.id} />
                  <input type="hidden" name="requestId" value={pendingCloseRequest.id} />
                  {credit?.onCredit ? (
                    <div className={`rounded-[var(--ejo-radius-md)] border px-3 py-2 text-xs text-[var(--ejo-text)] ${credit.withinLimit ? 'border-[var(--ejo-info)]/40 bg-[var(--ejo-info)]/10' : 'border-[var(--ejo-warning)]/40 bg-[var(--ejo-warning)]/10'}`} data-testid="close-on-credit">
                      <p>On credit: {formatNaira(outstanding)} stays on the invoice. {credit.companyName ?? 'The organisation'} would owe {formatNaira(credit.owedIncludingThis)}{credit.limit !== null ? ` against a credit limit of ${formatNaira(credit.limit)}` : ''}.</p>
                      {!credit.withinLimit ? (
                        mayGoOverCreditLimit ? (
                          <label className="mt-2 flex items-center gap-2 font-medium">
                            <input type="checkbox" name="overCreditLimit" required />
                            Close over the credit limit (the release asks you again, and records it)
                          </label>
                        ) : (
                          <p className="mt-2 font-medium">Over the credit limit: only the MD can let it go over, at the release.</p>
                        )
                      ) : null}
                    </div>
                  ) : null}
                  <input
                    name="decisionNotes"
                    placeholder="Note (optional)"
                    className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-2 py-2 text-xs text-[var(--ejo-text)]"
                  />
                  <SubmitButton
                    label="Approve close"
                    pendingLabel="Approving…"
                    className="w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90"
                  />
                </form>
                <form action={declineCloseRequestFormAction} className="space-y-2">
                  <FormPendingOverlay />
                  <input type="hidden" name="jobCardId" value={jobCard.id} />
                  <input type="hidden" name="requestId" value={pendingCloseRequest.id} />
                  <input
                    name="decisionNotes"
                    placeholder="Note (optional)"
                    className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-2 py-2 text-xs text-[var(--ejo-text)]"
                  />
                  <SubmitButton
                    label="Decline"
                    pendingLabel="Declining…"
                    className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-4 py-2 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]"
                  />
                </form>
              </div>
            </div>
          ) : !pendingCloseRequest && runsAlone && jobCard.status === 'READY_FOR_COLLECTION' ? (
            // Front Desk and the MD release the vehicle (close and check out in one) from the Job timeline at the top.
            null
          ) : !pendingCloseRequest && canRequestClose && jobCard.status === 'READY_FOR_COLLECTION' ? (
            <div className="h-fit rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-primary)]/30 bg-[var(--ejo-primary)]/5 p-5">
              <h2 className="text-sm font-semibold text-[var(--ejo-primary)]">Request close</h2>
              <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">
                A Manager must approve before this Job Card is closed.
              </p>
              <form action={requestJobCardCloseFormAction} className="mt-3">
                <FormPendingOverlay />
                <input type="hidden" name="jobCardId" value={jobCard.id} />
                <SubmitButton
                  label="Request close"
                  pendingLabel="Requesting…"
                  className="w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90"
                />
              </form>
            </div>
          ) : null}

          {jobCard.status === 'CHECKED_OUT' ? (
            <div className="h-fit rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5 print:hidden">
              <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Vehicle Collection Receipt</h2>
              <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">
                The vehicle has been checked out. The final record is ready to print.
              </p>
              <div className="mt-3">
                <PrintMenu orgHref={`/print/job-cards/${jobCard.id}`} clientHref={`/print/job-cards/${jobCard.id}?variant=client`} clientLabel="Customer Copy" />
              </div>
            </div>
          ) : null}

          {sourcingNeeds.existingPartRequestSlips.length > 0 || sourcingNeeds.existingExternalProcurementRequests.length > 0 ? (
            <div className="h-fit rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5 print:hidden">
              <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Attached records</h2>
              <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">
                Parts requests and external procurement requests raised against this Job Card.
              </p>
              {sourcingNeeds.existingPartRequestSlips.length > 0 ? (
                <div className="mt-3 space-y-1.5">
                  {sourcingNeeds.existingPartRequestSlips.map((slip: (typeof sourcingNeeds.existingPartRequestSlips)[number]) => (
                    <LoadingLink
                      key={slip.id}
                      href={`/workshop/parts-requests/${slip.id}`}
                      className="flex items-center justify-between rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-xs hover:opacity-80"
                    >
                      <span className="font-medium text-[var(--ejo-text)]">{slip.referenceNumber}</span>
                      <span className={`rounded-full px-2 py-0.5 font-medium ${PART_REQUEST_STATUS_BADGE_CLASS[slip.status] ?? 'bg-[var(--ejo-text-muted)]/10 text-[var(--ejo-text-muted)]'}`}>
                        {PART_REQUEST_STATUS_LABEL[slip.status] ?? slip.status}
                      </span>
                    </LoadingLink>
                  ))}
                </div>
              ) : null}
              {sourcingNeeds.existingExternalProcurementRequests.length > 0 ? (
                <div className="mt-3 space-y-1.5">
                  {sourcingNeeds.existingExternalProcurementRequests.map((request: (typeof sourcingNeeds.existingExternalProcurementRequests)[number]) => (
                    <LoadingLink
                      key={request.id}
                      href={`/workshop/external-procurement/${request.id}`}
                      className="flex items-center justify-between rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-xs hover:opacity-80"
                    >
                      <span className="font-medium text-[var(--ejo-text)]">{request.referenceNumber}</span>
                      <span className={`rounded-full px-2 py-0.5 font-medium ${EXTERNAL_PROCUREMENT_STATUS_BADGE_CLASS[request.status] ?? 'bg-[var(--ejo-text-muted)]/10 text-[var(--ejo-text-muted)]'}`}>
                        {EXTERNAL_PROCUREMENT_STATUS_LABEL[request.status] ?? request.status}
                      </span>
                    </LoadingLink>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          <RecycleBinPanel offer={binOffer} entity="JobCard" id={jobCard.id} />
        </div>
      </div>

      {featureOn('sap') ? <SapTrail entityType="JobCard" entityId={jobCard.id} /> : null}

      <div className="mt-6 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-6">
        <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Audit trail</h2>
        {auditTrail.length === 0 ? (
          <p className="mt-2 text-xs text-[var(--ejo-text-muted)]">No recorded activity yet.</p>
        ) : (
          <AuditTrail
            entries={auditTrail.map((entry) => ({
              id: entry.id,
              actionLabel: AUDIT_ACTION_LABEL[historyActionOf(entry)] ?? humanizeAction(entry.action),
              userName: actorLabel(entry.user?.fullName ?? null, entry.metadata),
              detail: formatAuditDetail(entry),
              dateLabel: formatDateTime(entry.createdAt),
            }))}
          />
        )}
      </div>
    </div>
  );
}
