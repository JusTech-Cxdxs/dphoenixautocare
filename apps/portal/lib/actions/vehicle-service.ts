'use server';

import { addressee } from '@/lib/addressee';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { paidInFull, paidNet } from '@ejo/utils/billing';
import { canRevealPrivate, presentPrivate, privateContactRefusal, privateContactRefusalVehicleService, type ContactRefused, privateSearchFence, privateNumberMatch } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { customerNameForStaffText } from '@ejo/utils/customer-name';
import { NO_CUSTOMER_EMAIL } from '@/lib/customer-email';
import { highestBinnedReference, highestSequence } from '@/lib/recycle-bin/numbers';
import { portalBaseUrl, websiteBaseUrl } from '@/lib/portal-url';
import { logFailure } from '@/lib/log';

import { claimed, lockExisting } from '@/lib/integrity';
import { retryOnNumberClash } from '@/lib/integrity-core';
import { withdrawOpenSourcing } from '@/lib/sourcing-lifecycle';
import { historyWithoutMoney, withoutContact } from '@/lib/authz/redact';
import { allows, authorize, canSeeRecord, jobReach, reachWhere, serviceVisible, authorizeOnService, authorizeOnJobCard, refuse, branchWithinReach, orgWhere, seeService, seeVehicle, refuseDuringAssist, inMyOrganisation } from '@/lib/authz/server';

import { notifyGateOfRelease } from '@/lib/security-notify';
import { billingOf, jobCardTotals, ESTIMATE_TOTALS_SELECT, JOB_CARD_BILLING_SELECT } from '@/lib/estimate-billing';
import { prisma, type Prisma, type VehicleServiceStatus } from '@ejo/database';
import { clampPaging, type Paging } from '@/lib/list-paging';
import { OUTCOME_FILTERS, vehicleServiceOutcomeWhere, type OutcomeFilter } from '@/lib/visit-outcome';
import { featureOn } from '@/lib/modules';
import { requireUser, createJobCard, currentUserIsMasterAdmin, requireJobCardApprover, listEligibleManagersForBranch, requireEligibleManager } from './workshop';
import { writeAuditLog, getWorkshopBranchId, getWorkshopDepartmentForVehicleType, isEligibleSupervisor, getWorkshopOrgContext } from '@/lib/workshop-core';
import { computeServiceCycle, historyAnchorId, jobCardAnchorId, serviceAnchorHref, TRACKED_JOB_CARD_WHERE, loadServiceTracking, assertServiceNotEscalated, ESCALATION_CLAIM_MS, type WorkshopVisit } from '@/lib/vehicle-service-cycle';
import { custodyReminderState, notDueYetMessage } from '@/lib/custody-reminders';
import { pluralize } from '@/lib/utils/pluralize';
import { READY_FOR_COLLECTION_GRACE_WORKING_DAYS } from '@/lib/workshop-constants';
import { addWorkingDays, workingDaysBetween } from '@/lib/utils/working-days';
import { renderCustomerServiceCompletedEmail } from '@/lib/email-templates/customer-service-completed';
import { renderCustomerServiceReadyForCollectionEmail } from '@/lib/email-templates/customer-service-ready-for-collection';
import { renderCustomerServiceCheckedOutEmail } from '@/lib/email-templates/customer-service-checked-out';
import { renderVehicleServiceCheckedOutStaffEmail } from '@/lib/email-templates/vehicle-service-checked-out-staff';
import { renderServiceCloseRequestedEmail } from '@/lib/email-templates/service-close-requested';
import { renderServiceCloseRequestDeclinedEmail } from '@/lib/email-templates/service-close-request-declined';
import { renderCustomerServiceClosedEmail } from '@/lib/email-templates/customer-service-closed';
import { renderVehicleServiceClosedStaffEmail } from '@/lib/email-templates/vehicle-service-closed-staff';
import { renderServiceCancellationRequestedEmail } from '@/lib/email-templates/service-cancellation-requested';
import { renderServiceCancellationDeclinedEmail } from '@/lib/email-templates/service-cancellation-declined';
import { renderVehicleServiceCancelledStaffEmail } from '@/lib/email-templates/vehicle-service-cancelled-staff';
import { renderCustomerServiceCancelledEmail } from '@/lib/email-templates/customer-service-cancelled';
import { renderVehicleServiceEscalatedStaffEmail } from '@/lib/email-templates/vehicle-service-escalated-staff';
import { renderCustomerServiceCollectionOverdueEmail } from '@/lib/email-templates/customer-service-collection-overdue';
import { sendEmail } from '@/lib/email';
import { renderSupervisorVehicleServiceAssignedEmail } from '@/lib/email-templates/supervisor-vehicle-service-assigned';
import { renderVehicleServiceDecisionEmail } from '@/lib/email-templates/vehicle-service-decision';
import { renderTechnicianVehicleServiceAssignedEmail } from '@/lib/email-templates/technician-vehicle-service-assigned';
import { renderTechnicianVehicleServiceResponseEmail } from '@/lib/email-templates/technician-vehicle-service-response';
import { lagosDayKey, lagosYear } from '@/lib/utils/format-date';
import { schedulePrediction } from '@/lib/enyo/predict/lines';
import { customerLinks } from '@/lib/customer-links-core';
import { separateVehicleServiceOn, VEHICLE_SERVICE_OFF_MESSAGE } from '@/lib/service-entry';
import { whatsAppToCustomer, whatsAppToStaff } from '@/lib/whatsapp/send';
import { detailsLine, serviceRecord, vehicleText, waLongDate } from '@/lib/whatsapp/words';

/** The customer of a Vehicle Service, for its WhatsApp messages. */
const customerOfService = (id: string) => prisma.vehicleService.findUnique({ where: { id }, select: { customerId: true } }).then((r) => r?.customerId ?? null).catch(() => null);

class VehicleServiceActionError extends Error {}

async function generateServiceNumber(): Promise<string> {
  const year = lagosYear();
  const prefix = `SV-${year}-`;
  const latest = await prisma.vehicleService.findFirst({
    where: { serviceNumber: { startsWith: prefix } },
    orderBy: { serviceNumber: 'desc' },
    select: { serviceNumber: true },
  });
  // A binned number stays reserved (lib/recycle-bin/numbers.ts).
  const binned = await highestBinnedReference('VehicleService', prefix);
  const nextSequence = highestSequence(prefix, [latest?.serviceNumber, binned]) + 1;
  return `${prefix}${String(nextSequence).padStart(6, '0')}`;
}

export type CreateVehicleServiceInput = {
  customerId: string;
  vehicleId: string;
  customerComplaints: string[];
  mileageAtCheckIn?: number;
  supervisorId: string;
};

export async function createVehicleService(input: CreateVehicleServiceInput): Promise<{ id: string; serviceNumber: string }> {
  // No separate Vehicle Service for new work in this edition: a service is opened as a Job Card with Service chosen.
  if (!separateVehicleServiceOn()) throw new VehicleServiceActionError(VEHICLE_SERVICE_OFF_MESSAGE);
  await authorize('workshop.job_card.create', undefined, 'createVehicleService');
  const user = await requireUser();
  if (!input.supervisorId) {
    throw new VehicleServiceActionError('A supervisor must be assigned to open a Vehicle Service.');
  }
  const vehicle = await prisma.customerVehicle.findFirst({
    where: { id: input.vehicleId, customer: await orgWhere() },
    select: { customerId: true, vehicleType: true },
  });
  if (!vehicle || vehicle.customerId !== input.customerId) {
    throw new VehicleServiceActionError('This vehicle does not belong to the selected customer.');
  }
  if (!vehicle.vehicleType) {
    throw new VehicleServiceActionError(
      'This vehicle has no Passenger/Commercial type on file yet — set it on the Vehicles page before opening a Vehicle Service for it.',
    );
  }
  // Department comes from the vehicle's type, never from client input (as for Job Cards).
  const department = await getWorkshopDepartmentForVehicleType(vehicle.vehicleType);
  if (!(await isEligibleSupervisor(input.supervisorId, department.id))) {
    throw new VehicleServiceActionError("The selected supervisor is not eligible for this vehicle's Workshop department.");
  }
  const branchId = await getWorkshopBranchId();
  const realComplaints = input.customerComplaints.map((c) => c.trim()).filter((c) => c.length > 0);
  // Two bookings saved at the same moment can pick the same number: the
  // database refuses the second, which simply takes the next one.
  const service = await retryOnNumberClash('serviceNumber', async () => { const serviceNumber = await generateServiceNumber(); return prisma.$transaction(async (tx) => {
    // One active visit per vehicle at a time: locked while decided, so a
    // double click (or two desks at once) books exactly one.
    await lockExisting(tx, 'customerVehicle', [input.vehicleId], 'That vehicle could not be found.');
    const open = await tx.vehicleService.findFirst({ where: { vehicleId: input.vehicleId, status: { in: ['SCHEDULED', 'CHECKED_IN', 'IN_SERVICE', 'COMPLETED', 'READY_FOR_COLLECTION'] } }, select: { serviceNumber: true } });
    if (open) throw new VehicleServiceActionError(`This vehicle already has an open Vehicle Service (${open.serviceNumber}) — continue on that one.`);
    const created = await tx.vehicleService.create({
      data: {
        serviceNumber,
        branchId,
        departmentId: department.id,
        customerId: input.customerId,
        vehicleId: input.vehicleId,
        supervisorId: input.supervisorId,
        createdById: user.id,
        odometerAtService: input.mileageAtCheckIn ?? null,
      },
    });
    if (realComplaints.length > 0) {
      await tx.vehicleServiceComplaint.createMany({
        data: realComplaints.map((description, i) => ({ vehicleServiceId: created.id, sequenceNumber: i + 1, description })),
      });
    }
    return created;
  }); });
  const serviceNumber = service.serviceNumber;
  await writeAuditLog({ userId: user.id, action: 'vehicle_service.created', entityType: 'VehicleService', entityId: service.id, metadata: { serviceNumber } });
  // Enyo: what similar past jobs needed, stored after the booking has
  // committed (Shadow / Suggest mode). Never in the way: errors are only logged.
  schedulePrediction({ kind: 'SERVICE', id: service.id });

  // Notify the assigned supervisor. Fail-soft: an email failure never undoes
  // the booking.
  try {
    const [supervisor, customer, vehicleFull, complaints] = await Promise.all([
      prisma.user.findUnique({ where: { id: input.supervisorId }, select: { fullName: true, email: true } }),
      prisma.customer.findUnique({ where: { id: input.customerId }, select: { fullName: true, title: true, isPrivate: true, privateNumber: true } }),
      prisma.customerVehicle.findUnique({ where: { id: input.vehicleId }, select: { make: true, model: true } }),
      prisma.vehicleServiceComplaint.findMany({ where: { vehicleServiceId: service.id }, orderBy: { sequenceNumber: 'asc' }, select: { description: true } }),
    ]);
    if (supervisor && customer) {
      const orgContext = await getWorkshopOrgContext(department.name);
      const portalUrl = portalBaseUrl();
      await whatsAppToStaff({ to: [{ id: input.supervisorId }], key: 'staff_assigned', related: { type: 'VehicleService', id: service.id }, values: { what: `Vehicle Service ${serviceNumber}, to supervise`, details: detailsLine([['Customer', customerNameForStaffText(customer)], ['Vehicle', vehicleText(vehicleFull ?? {})]]), link: `${portalUrl}/workshop/vehicle-service/${service.id}` } });
      await sendEmail(
        supervisor.email,
        `New Vehicle Service ${serviceNumber} assigned to you`,
        renderSupervisorVehicleServiceAssignedEmail({
          supervisorName: supervisor.fullName,
          serviceNumber,
          customerName: customerNameForStaffText(customer),
          vehicleDescription: [vehicleFull?.make, vehicleFull?.model].filter(Boolean).join(' ') || 'Vehicle',
          reasons: complaints.map((c: (typeof complaints)[number]) => c.description),
          serviceUrl: `${portalUrl}/workshop/vehicle-service/${service.id}`,
          logoUrl: `${portalUrl}/images/logo/email-logo.png`,
          companyName: orgContext.companyName,
          branchName: orgContext.branchName,
          departmentName: orgContext.departmentName,
        }),
      );
    }
  } catch (err) {
    logFailure('Failed to send supervisor notification email for Vehicle Service', serviceNumber, err);
  }

  return { id: service.id, serviceNumber };
}

export type VehicleServiceAuditEntry = {
  id: string;
  action: string;
  createdAt: Date;
  metadata: unknown;
  user: { fullName: string } | null;
};

/** Full audit history, not capped (same as the Job Card trail). */
export async function getVehicleServiceAuditTrail(serviceId: string): Promise<VehicleServiceAuditEntry[]> {
  await requireUser();
  await seeService(serviceId, 'getVehicleServiceAuditTrail');
  const entries = await prisma.auditLog.findMany({
    where: { entityType: 'VehicleService', entityId: serviceId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const userIds = [
    ...new Set(entries.map((e: (typeof entries)[number]) => e.userId).filter((id: string | null): id is string => Boolean(id))),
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

export async function approveVehicleService(serviceId: string, notes?: string): Promise<void> {
  // Decisions are never taken during an assisted session (the assistant approves nothing).
  await refuseDuringAssist('approveVehicleService');
  await assertServiceNotEscalated({ vehicleServiceId: serviceId });
  const service = await prisma.vehicleService.findUnique({
    where: { id: serviceId },
    select: {
      branchId: true, supervisorId: true,
      approvalStatus: true,
      serviceNumber: true,
      createdById: true,
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } },
      department: { select: { name: true } },
    },
  });
  if (!service) {
    throw new VehicleServiceActionError('Vehicle Service record not found.');
  }
  const approver = await requireJobCardApprover(service);
  claimed(await prisma.vehicleService.updateMany({ where: { id: serviceId, approvalStatus: service.approvalStatus, supervisorId: service.supervisorId },
    data: { approvalStatus: 'APPROVED', approvedById: approver.id, approvedAt: new Date(), rejectionReason: null, approvalNotes: notes?.trim() || null },
  }));
  await writeAuditLog({
    userId: approver.id,
    action: 'vehicle_service.approved',
    entityType: 'VehicleService',
    entityId: serviceId,
    metadata: { serviceNumber: service.serviceNumber, notes: notes?.trim() || undefined },
  });
  await notifyVehicleServiceCreatorOfDecision({
    serviceId,
    serviceNumber: service.serviceNumber,
    createdById: service.createdById,
    customerName: customerNameForStaffText(service.customer),
    departmentName: service.department?.name,
    decision: 'APPROVED',
    approverId: approver.id,
    notes,
  });
}

/** `reason` is shown on the status badge. A rejection can be about
 * availability or workload, not only the vehicle. */
export async function rejectVehicleService(serviceId: string, reason: string, notes?: string): Promise<void> {
  // Decisions are never taken during an assisted session (the assistant approves nothing).
  await refuseDuringAssist('rejectVehicleService');
  await assertServiceNotEscalated({ vehicleServiceId: serviceId });
  const trimmedReason = reason.trim();
  if (!trimmedReason) {
    throw new VehicleServiceActionError('A reason is required to reject a Vehicle Service.');
  }
  const service = await prisma.vehicleService.findUnique({
    where: { id: serviceId },
    select: {
      branchId: true, supervisorId: true,
      approvalStatus: true,
      serviceNumber: true,
      createdById: true,
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } },
      department: { select: { name: true } },
    },
  });
  if (!service) {
    throw new VehicleServiceActionError('Vehicle Service record not found.');
  }
  const approver = await requireJobCardApprover(service);
  claimed(await prisma.vehicleService.updateMany({ where: { id: serviceId, approvalStatus: service.approvalStatus, supervisorId: service.supervisorId },
    data: { approvalStatus: 'REJECTED', approvedById: approver.id, approvedAt: new Date(), rejectionReason: trimmedReason, approvalNotes: notes?.trim() || null },
  }));
  await writeAuditLog({
    userId: approver.id,
    action: 'vehicle_service.rejected',
    entityType: 'VehicleService',
    entityId: serviceId,
    metadata: { serviceNumber: service.serviceNumber, reason: trimmedReason },
  });
  await notifyVehicleServiceCreatorOfDecision({
    serviceId,
    serviceNumber: service.serviceNumber,
    createdById: service.createdById,
    customerName: customerNameForStaffText(service.customer),
    departmentName: service.department?.name,
    decision: 'REJECTED',
    approverId: approver.id,
    rejectionReason: trimmedReason,
    notes,
  });
}

/** Emails the creator when the service is approved or rejected. Fail-soft. */
async function notifyVehicleServiceCreatorOfDecision(params: {
  serviceId: string;
  serviceNumber: string;
  createdById: string;
  customerName: string;
  departmentName?: string;
  decision: 'APPROVED' | 'REJECTED';
  approverId: string;
  rejectionReason?: string;
  notes?: string;
}): Promise<void> {
  try {
    const [creator, approver] = await Promise.all([
      prisma.user.findUnique({ where: { id: params.createdById }, select: { fullName: true, email: true } }),
      prisma.user.findUnique({ where: { id: params.approverId }, select: { fullName: true } }),
    ]);
    if (!creator || !approver) return;
    const orgContext = await getWorkshopOrgContext(params.departmentName);
    const portalUrl = portalBaseUrl();
    await whatsAppToStaff({ to: [{ id: params.createdById }], key: 'staff_update', related: { type: 'VehicleService', id: params.serviceId }, values: { what: params.decision === 'APPROVED' ? `Vehicle Service ${params.serviceNumber} approved` : `Vehicle Service ${params.serviceNumber} returned for correction`, details: detailsLine([['Customer', params.customerName], ['By', approver.fullName], ['Reason', params.rejectionReason]]), link: `${portalUrl}/workshop/vehicle-service/${params.serviceId}` } });
    await sendEmail(
      creator.email,
      params.decision === 'APPROVED' ? `Vehicle Service ${params.serviceNumber} approved` : `Vehicle Service ${params.serviceNumber} returned for correction`,
      renderVehicleServiceDecisionEmail({
        decision: params.decision,
        recipientName: creator.fullName,
        serviceNumber: params.serviceNumber,
        customerName: params.customerName,
        approverName: approver.fullName,
        rejectionReason: params.rejectionReason,
        notes: params.notes,
        serviceUrl: `${portalUrl}/workshop/vehicle-service/${params.serviceId}`,
        logoUrl: `${portalUrl}/images/logo/email-logo.png`,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
        departmentName: orgContext.departmentName,
      }),
    );
  } catch (err) {
    logFailure('Failed to send decision email for Vehicle Service', params.serviceNumber, err);
  }
}

/** Approval first is not enforced here (same as Job Card's
 * assignTechnician); the UI only offers this after supervisor approval. */
export async function assignTechnicianToVehicleService(serviceId: string, technicianId: string): Promise<void> {
  await assertServiceNotEscalated({ vehicleServiceId: serviceId });
  const user = await requireUser();
  await authorizeOnService('workshop.technician.assign', serviceId, 'assignTechnicianToVehicleService');
  const service = await prisma.vehicleService.findUnique({
    where: { id: serviceId },
    select: {
      serviceNumber: true,
      status: true,
      supervisorId: true,
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } },
      vehicle: { select: { make: true, model: true } },
      supervisor: { select: { fullName: true } },
      department: { select: { name: true } },
    },
  });
  if (!service) {
    throw new VehicleServiceActionError('Vehicle Service record not found.');
  }
  if (service.supervisorId !== user.id && !(await currentUserIsMasterAdmin())) {
    return refuse('workshop.technician.assign', 'assignTechnicianToVehicleService', 'Only the assigned supervisor can assign the technician on this Vehicle Service.');
  }
  if (['COLLECTED', 'CANCELLED'].includes(service.status)) throw new VehicleServiceActionError('This Vehicle Service is finished — the technician can no longer change.');
  const org = (await prisma.user.findUnique({ where: { id: user.id }, select: { organisationId: true } }))?.organisationId;
  const technician = await prisma.user.findFirst({ where: { id: technicianId, isActive: true, ...(org ? { organisationId: org } : {}), roles: { some: { role: { OR: [{ slug: { in: ['technician', 'workshop-supervisor'] } }, { isSuperAdmin: true }] } } } }, select: { fullName: true, email: true } });
  if (!technician) {
    throw new VehicleServiceActionError('Choose an active technician (or supervisor) — only workshop staff can be assigned to a job.');
  }
  claimed(await prisma.vehicleService.updateMany({ where: { id: serviceId, status: service.status, supervisorId: service.supervisorId },
    data: {
      assignedTechnicianId: technicianId,
      technicianAcceptanceStatus: 'PENDING',
      technicianRespondedAt: null,
      technicianRejectionReason: null,
    },
  }));
  await writeAuditLog({
    userId: user.id,
    action: 'vehicle_service.technician_assigned',
    entityType: 'VehicleService',
    entityId: serviceId,
    metadata: { serviceNumber: service.serviceNumber, technicianName: technician.fullName },
  });

  try {
    const orgContext = await getWorkshopOrgContext(service.department?.name);
    const portalUrl = portalBaseUrl();
    await whatsAppToStaff({ to: [technician], key: 'staff_assigned', related: { type: 'VehicleService', id: serviceId }, values: { what: `Vehicle Service ${service.serviceNumber}, to work on`, details: detailsLine([['Customer', customerNameForStaffText(service.customer)], ['Vehicle', vehicleText(service.vehicle)], ['Supervisor', service.supervisor?.fullName]]), link: `${portalUrl}/workshop/vehicle-service/${serviceId}` } });
    await sendEmail(
      technician.email,
      `You are assigned to Vehicle Service ${service.serviceNumber}`,
      renderTechnicianVehicleServiceAssignedEmail({
        technicianName: technician.fullName,
        serviceNumber: service.serviceNumber,
        customerName: customerNameForStaffText(service.customer),
        vehicleDescription: [service.vehicle.make, service.vehicle.model].filter(Boolean).join(' ') || 'Vehicle',
        supervisorName: service.supervisor?.fullName ?? 'Supervisor',
        serviceUrl: `${portalUrl}/workshop/vehicle-service/${serviceId}`,
        logoUrl: `${portalUrl}/images/logo/email-logo.png`,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
        departmentName: orgContext.departmentName,
      }),
    );
  } catch (err) {
    logFailure('Failed to send technician notification email for Vehicle Service', service.serviceNumber, err);
  }
}

/** Only the assigned technician, or a Master Administrator, may respond to an assignment. */
async function requireAssignedVehicleServiceTechnician(service: { assignedTechnicianId: string | null }): Promise<{ id: string }> {
  const user = await requireUser();
  if (service.assignedTechnicianId === user.id) {
    return user;
  }
  if (await currentUserIsMasterAdmin()) {
    return user;
  }
  return refuse('workshop.job.work', 'requireAssignedVehicleServiceTechnician', 'Only the assigned technician can respond to this assignment.');
}

/** Emails the supervisor when the technician accepts or rejects. */
async function notifySupervisorOfVehicleServiceTechnicianResponse(params: {
  serviceId: string;
  serviceNumber: string;
  response: 'ACCEPTED' | 'REJECTED';
  technicianId: string;
  rejectionReason?: string;
}): Promise<void> {
  try {
    const service = await prisma.vehicleService.findUnique({
      where: { id: params.serviceId },
      select: {
        customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } },
        supervisor: { select: { fullName: true, email: true } },
        department: { select: { name: true } },
      },
    });
    if (!service?.supervisor) return;
    // Independent lookups for the email, run in parallel.
    const [technician, orgContext] = await Promise.all([prisma.user.findUnique({ where: { id: params.technicianId }, select: { fullName: true } }), getWorkshopOrgContext(service.department?.name)]);
    const portalUrl = portalBaseUrl();

    await whatsAppToStaff({ to: [service.supervisor], key: 'staff_update', related: { type: 'VehicleService', id: params.serviceId }, values: { what: params.response === 'ACCEPTED' ? `Assignment accepted on Vehicle Service ${params.serviceNumber}` : `Assignment declined on Vehicle Service ${params.serviceNumber}`, details: detailsLine([['Technician', technician?.fullName ?? 'Technician'], ['Customer', customerNameForStaffText(service.customer)], ['Reason', params.rejectionReason]]), link: `${portalUrl}/workshop/vehicle-service/${params.serviceId}` } });
    await sendEmail(
      service.supervisor.email,
      params.response === 'ACCEPTED'
        ? `Assignment accepted on Vehicle Service ${params.serviceNumber}`
        : `Assignment declined on Vehicle Service ${params.serviceNumber}`,
      renderTechnicianVehicleServiceResponseEmail({
        response: params.response,
        supervisorName: service.supervisor.fullName,
        serviceNumber: params.serviceNumber,
        customerName: customerNameForStaffText(service.customer),
        technicianName: technician?.fullName ?? 'Technician',
        rejectionReason: params.rejectionReason,
        serviceUrl: `${portalUrl}/workshop/vehicle-service/${params.serviceId}`,
        logoUrl: `${portalUrl}/images/logo/email-logo.png`,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
        departmentName: orgContext.departmentName,
      }),
    );
  } catch (err) {
    logFailure('Failed to send technician response email to supervisor', params.serviceNumber, err);
  }
}

export async function acceptVehicleServiceTechnicianAssignment(serviceId: string): Promise<void> {
  await assertServiceNotEscalated({ vehicleServiceId: serviceId });
  const service = await prisma.vehicleService.findUnique({
    where: { id: serviceId },
    select: { assignedTechnicianId: true, serviceNumber: true, technicianAcceptanceStatus: true },
  });
  if (!service) {
    throw new VehicleServiceActionError('Vehicle Service record not found.');
  }
  const technician = await requireAssignedVehicleServiceTechnician(service);

  claimed(await prisma.vehicleService.updateMany({ where: { id: serviceId, assignedTechnicianId: technician.id, technicianAcceptanceStatus: service.technicianAcceptanceStatus },
    data: { technicianAcceptanceStatus: 'ACCEPTED', technicianRespondedAt: new Date(), technicianRejectionReason: null },
  }), 'This assignment changed just now — refresh the page to see who it is assigned to.');

  await writeAuditLog({ userId: technician.id, action: 'assignment.accepted', entityType: 'VehicleService', entityId: serviceId });

  await notifySupervisorOfVehicleServiceTechnicianResponse({
    serviceId,
    serviceNumber: service.serviceNumber,
    response: 'ACCEPTED',
    technicianId: technician.id,
  });
}

export async function rejectVehicleServiceTechnicianAssignment(serviceId: string, reason: string): Promise<void> {
  await assertServiceNotEscalated({ vehicleServiceId: serviceId });
  const trimmedReason = reason.trim();
  if (!trimmedReason) {
    throw new VehicleServiceActionError('A reason is required to reject an assignment.');
  }
  const service = await prisma.vehicleService.findUnique({
    where: { id: serviceId },
    select: { assignedTechnicianId: true, serviceNumber: true, technicianAcceptanceStatus: true },
  });
  if (!service) {
    throw new VehicleServiceActionError('Vehicle Service record not found.');
  }
  const technician = await requireAssignedVehicleServiceTechnician(service);

  claimed(await prisma.vehicleService.updateMany({ where: { id: serviceId, assignedTechnicianId: technician.id, technicianAcceptanceStatus: service.technicianAcceptanceStatus },
    // Back to unassigned so the supervisor can pick someone else; the
    // rejection is kept in the audit log.
    data: { assignedTechnicianId: null, technicianAcceptanceStatus: null, technicianRespondedAt: null, technicianRejectionReason: null },
  }), 'This assignment changed just now — refresh the page to see who it is assigned to.');

  await writeAuditLog({
    userId: technician.id,
    action: 'assignment.rejected',
    entityType: 'VehicleService',
    entityId: serviceId,
    metadata: { reason: trimmedReason },
  });

  await notifySupervisorOfVehicleServiceTechnicianResponse({
    serviceId,
    serviceNumber: service.serviceNumber,
    response: 'REJECTED',
    technicianId: technician.id,
    rejectionReason: trimmedReason,
  });
}

export type VehicleServiceHealth = {
  status: 'UP_TO_DATE' | 'DUE_SOON' | 'OVERDUE' | 'NO_DATA';
  nextServiceDueOdometer: number | null;
  nextServiceDueDate: Date | null;
  primaryServiceMileage: number | null;
  primaryServiceDate: Date | null;
  serviceId: string;
  serviceNumber: string;
  serviceHref: string;
  kmRemaining: number | null;
  daysRemaining: number | null;
  attendedAt: Date | null;
  /** The vehicle is back in the workshop now; reminders are held meanwhile. */
  inWorkshop: WorkshopVisit | null;
  remindersSentThisCycle: number;
  lastReminderAt: Date | null;
  /** The reminder a person can send now, if any (reminders are semi-automatic). */
  reminderDue: { stage: 1 | 2 | 3 | 4 } | null;
  nextReminderFrom: Date | null;
  viaJobCard: { id: string; jobNumber: string } | null;
  /** Who to remind and on what: for "Send on WhatsApp" next to the emailed reminder. */
  customer: { name: string; phone: string | null; altPhone: string | null; organisation: boolean };
  vehicle: { description: string; plateNumber: string | null };
};

/**
 * The vehicle's service status (up to date, due soon, overdue), from the
 * latest completed service with a next-due prediction. This is about the
 * vehicle, not the status of any one visit. DUE_SOON starts 1,000 km or
 * 30 days before the due point. NO_DATA means no completed Primary Service
 * yet; it is never treated as overdue.
 */
export async function getVehicleServiceHealth(vehicleId: string): Promise<VehicleServiceHealth | null> {
  await requireUser();
  await seeVehicle(vehicleId, 'getVehicleServiceHealth');
  // Shared calculation, so custody, the Service Tracker and reminders agree.
  const [t] = await loadServiceTracking({ vehicleId }, await canRevealPrivate());
  if (!t) return null;
  return {
    status: t.status === 'ON_TRACK' ? 'UP_TO_DATE' : t.status,
    nextServiceDueOdometer: t.nextServiceDueOdometer,
    nextServiceDueDate: t.nextServiceDueDate,
    primaryServiceMileage: t.lastService.mileage,
    primaryServiceDate: t.lastService.date,
    serviceId: t.lastService.id,
    serviceNumber: t.lastService.serviceNumber,
    /** Where the last service is: EJO's Vehicle Service or service Job Card page, or (a job card from SAP before EJO) the vehicle's workshop page. */
    serviceHref: serviceAnchorHref(t),
    kmRemaining: t.kmRemaining,
    daysRemaining: t.daysRemaining,
    attendedAt: t.attendedAt,
    inWorkshop: t.inWorkshop,
    remindersSentThisCycle: t.reminders.sentThisCycle,
    lastReminderAt: t.reminders.lastSentAt,
    reminderDue: t.reminderDue,
    nextReminderFrom: t.nextReminderFrom,
    viaJobCard: t.viaJobCard,
    customer: { name: t.customerName, phone: t.customerPhone, altPhone: t.customerAltPhone, organisation: t.customerIsOrganisation },
    vehicle: { description: t.vehicleDescription, plateNumber: t.plateNumber },
  };
}

export type VehicleMileagePoint = { date: Date; mileage: number; label: string; source: 'VEHICLE_SERVICE' | 'JOB_CARD' };
export type VehicleVisitMonth = { month: string; vehicleServiceCount: number; jobCardCount: number };
export type VehicleFindingsBreakdown = { good: number; attention: number; serviceRequired: number; critical: number };
export type VehicleSpendPoint = { date: Date; amount: number; label: string; source: 'VEHICLE_SERVICE' | 'JOB_CARD' };

export type VehicleAnalytics = {
  mileageTimeline: VehicleMileagePoint[];
  visitHistory: VehicleVisitMonth[];
  /** Every inspection finding ever recorded for this vehicle. */
  findingsBreakdown: VehicleFindingsBreakdown;
  /** The most recent completed inspection: the vehicle's current condition. */
  latestInspection: { serviceNumber: string; completedAt: Date | null; breakdown: VehicleFindingsBreakdown } | null;
  spendTimeline: VehicleSpendPoint[];
  totalVisits: number;
  jobCardVisits: number;
  serviceVisits: number;
  /** Final (Manager-approved) estimate value; kept for compatibility. */
  totalSpend: number;
  approvedJobCard: number;
  approvedService: number;
  paidJobCard: number;
  paidService: number;
  totalPaid: number;
  outstanding: number;
};

/**
 * A vehicle's history across Vehicle Services and Job Cards: odometer
 * readings, approved amounts and inspection findings, as recorded. The
 * next-service prediction comes from getVehicleServiceHealth().
 */
export async function getVehicleAnalytics(vehicleId: string): Promise<VehicleAnalytics> {
  await requireUser();
  await seeVehicle(vehicleId, 'getVehicleAnalytics');

  const [services, jobCards, inspections, payments] = await Promise.all([
    // An escalated service became a Job Card; count the visit once, on the
    // Job Card side.
    prisma.vehicleService.findMany({
      where: { vehicleId, escalatedToJobCardId: null, status: { not: 'CANCELLED' } },
      orderBy: { createdAt: 'asc' },
      select: {
        serviceNumber: true,
        createdAt: true,
        odometerAtService: true,
        serviceEstimate: { select: { status: true, lineItems: { select: { amount: true } } } },
      },
    }),
    prisma.jobCard.findMany({
      where: { vehicleId, status: { not: 'CANCELLED' } },
      orderBy: { createdAt: 'asc' },
      select: {
        jobNumber: true,
        createdAt: true,
        mileageAtCheckIn: true,
        estimate: { select: { status: true, ...ESTIMATE_TOTALS_SELECT } },
        ...JOB_CARD_BILLING_SELECT,
      },
    }),
    prisma.vehicleInspection.findMany({
      where: { vehicleService: { vehicleId } },
      orderBy: { completedAt: 'desc' },
      select: { status: true, completedAt: true, vehicleService: { select: { serviceNumber: true } }, items: { select: { severity: true } } },
    }),
    prisma.payment.findMany({
      where: { OR: [{ jobCard: { vehicleId } }, { vehicleService: { vehicleId } }] },
      select: { amount: true, jobCardId: true, vehicleServiceId: true },
    }),
  ]);
  // Refunds (cancelled after a deposit): "paid" means money kept.
  const refunds = await prisma.refund.findMany({
    where: { OR: [{ jobCard: { vehicleId } }, { vehicleService: { vehicleId } }] },
    select: { amount: true, jobCardId: true, vehicleServiceId: true },
  });
  const refundedJobCard = refunds.filter((r: (typeof refunds)[number]) => r.jobCardId).reduce((sum: number, r: (typeof refunds)[number]) => sum + Number(r.amount), 0);
  const refundedService = refunds.filter((r: (typeof refunds)[number]) => r.vehicleServiceId).reduce((sum: number, r: (typeof refunds)[number]) => sum + Number(r.amount), 0);

  const mileageTimeline: VehicleMileagePoint[] = [
    ...services
      .filter((s: (typeof services)[number]) => s.odometerAtService !== null)
      .map((s: (typeof services)[number]) => ({ date: s.createdAt, mileage: s.odometerAtService as number, label: s.serviceNumber, source: 'VEHICLE_SERVICE' as const })),
    ...jobCards
      .filter((j: (typeof jobCards)[number]) => j.mileageAtCheckIn !== null)
      .map((j: (typeof jobCards)[number]) => ({ date: j.createdAt, mileage: j.mileageAtCheckIn as number, label: j.jobNumber, source: 'JOB_CARD' as const })),
  ].sort((a, b) => a.date.getTime() - b.date.getTime());

  const monthKey = (d: Date) => lagosDayKey(d).slice(0, 7);
  const monthLabel = (d: Date) => d.toLocaleDateString('en-NG', { month: 'short', year: '2-digit', timeZone: 'Africa/Lagos' });
  const visitsByMonth = new Map<string, VehicleVisitMonth>();
  for (const s of services) {
    const key = monthKey(s.createdAt);
    const existing = visitsByMonth.get(key) ?? { month: monthLabel(s.createdAt), vehicleServiceCount: 0, jobCardCount: 0 };
    existing.vehicleServiceCount += 1;
    visitsByMonth.set(key, existing);
  }
  for (const j of jobCards) {
    const key = monthKey(j.createdAt);
    const existing = visitsByMonth.get(key) ?? { month: monthLabel(j.createdAt), vehicleServiceCount: 0, jobCardCount: 0 };
    existing.jobCardCount += 1;
    visitsByMonth.set(key, existing);
  }
  const visitHistory = [...visitsByMonth.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, v]) => v);

  const tally = (items: { severity: string | null }[]): VehicleFindingsBreakdown => {
    const b: VehicleFindingsBreakdown = { good: 0, attention: 0, serviceRequired: 0, critical: 0 };
    for (const item of items) {
      if (item.severity === 'GOOD') b.good += 1;
      else if (item.severity === 'ATTENTION') b.attention += 1;
      else if (item.severity === 'SERVICE_REQUIRED') b.serviceRequired += 1;
      else if (item.severity === 'CRITICAL') b.critical += 1;
    }
    return b;
  };
  const findingsBreakdown = tally(inspections.flatMap((i: (typeof inspections)[number]) => i.items));
  const latestDone = inspections.find((i: (typeof inspections)[number]) => i.status === 'COMPLETED') ?? null;
  const latestInspection = latestDone
    ? { serviceNumber: latestDone.vehicleService.serviceNumber, completedAt: latestDone.completedAt, breakdown: tally(latestDone.items) }
    : null;

  // An estimate counts once the Manager has given final approval, for both
  // Job Cards and Vehicle Services.
  const sumLines = (lines: { amount: unknown }[]) => lines.reduce((sum: number, li: { amount: unknown }) => sum + Number(li.amount ?? 0), 0);
  const spendTimeline: VehicleSpendPoint[] = [
    ...services
      .filter((s: (typeof services)[number]) => s.serviceEstimate?.status === 'MANAGER_APPROVED')
      .map((s: (typeof services)[number]) => ({ date: s.createdAt, amount: sumLines(s.serviceEstimate?.lineItems ?? []), label: s.serviceNumber, source: 'VEHICLE_SERVICE' as const })),
    ...jobCards
      .filter((j: (typeof jobCards)[number]) => j.estimate?.status === 'MANAGER_APPROVED')
      // Job Cards: only what the customer pays. Warranty, goodwill and internal
      // lines are not the customer's spend or balance.
      .map((j: (typeof jobCards)[number]) => ({ date: j.createdAt, amount: jobCardTotals(j.estimate, billingOf(j)).total, label: j.jobNumber, source: 'JOB_CARD' as const })),
  ].sort((a, b) => a.date.getTime() - b.date.getTime());
  const approvedJobCard = spendTimeline.filter((p) => p.source === 'JOB_CARD').reduce((sum, p) => sum + p.amount, 0);
  const approvedService = spendTimeline.filter((p) => p.source === 'VEHICLE_SERVICE').reduce((sum, p) => sum + p.amount, 0);
  const paidJobCard = payments.filter((p: (typeof payments)[number]) => p.jobCardId).reduce((sum: number, p: (typeof payments)[number]) => sum + Number(p.amount), 0) - refundedJobCard;
  const paidService = payments.filter((p: (typeof payments)[number]) => p.vehicleServiceId).reduce((sum: number, p: (typeof payments)[number]) => sum + Number(p.amount), 0) - refundedService;
  const totalApproved = approvedJobCard + approvedService;
  const totalPaid = paidJobCard + paidService;

  return {
    mileageTimeline,
    visitHistory,
    findingsBreakdown,
    latestInspection,
    spendTimeline,
    totalVisits: services.length + jobCards.length,
    jobCardVisits: jobCards.length,
    serviceVisits: services.length,
    totalSpend: totalApproved,
    approvedJobCard,
    approvedService,
    paidJobCard,
    paidService,
    totalPaid,
    outstanding: Math.max(0, Math.round((totalApproved - totalPaid) * 100) / 100),
  };
}

export type VehicleDueForService = {
  serviceId: string;
  vehicleId: string;
  status: 'DUE_SOON' | 'OVERDUE';
  vehicleDescription: string;
  plateNumber: string | null;
  customerId?: string;
  customerName: string;
  nextServiceDueOdometer: number | null;
  nextServiceDueDate: Date | null;
  kmRemaining: number | null;
  daysRemaining: number | null;
  /** Back in the workshop now: still listed and named, never reminded. */
  inWorkshop: WorkshopVisit | null;
  remindersSentThisCycle: number;
  reminderDue: { stage: 1 | 2 | 3 | 4 } | null;
  nextReminderFrom: Date | null;
  vehicleType: 'PASSENGER' | 'COMMERCIAL' | null;
};

/**
 * Vehicles at this branch that are due soon or overdue. Only each vehicle's
 * latest Primary Service completion counts.
 */
export async function listVehiclesDueForService(branchId: string): Promise<VehicleDueForService[]> {
  await requireUser();
  branchId = await branchWithinReach('workshop.job_card.view', branchId);
  // Uses the shared calculation (lib/vehicle-service-cycle). A vehicle back
  // in the workshop is listed and tagged with its current visit; only
  // predictions already handled (Attend To) are left out.
  const tracked = await loadServiceTracking({ branchId }, await canRevealPrivate());
  return tracked
    .filter((t) => (t.status === 'DUE_SOON' || t.status === 'OVERDUE') && !t.attendedAt && !t.lapsed)
    .map((t) => ({
      serviceId: t.lastService.id,
      vehicleId: t.vehicleId,
      status: t.status as 'DUE_SOON' | 'OVERDUE',
      vehicleDescription: t.vehicleDescription,
      plateNumber: t.plateNumber,
      customerId: t.customerId,
      customerName: t.customerName,
      nextServiceDueOdometer: t.nextServiceDueOdometer,
      nextServiceDueDate: t.nextServiceDueDate,
      kmRemaining: t.kmRemaining,
      daysRemaining: t.daysRemaining,
      inWorkshop: t.inWorkshop,
      remindersSentThisCycle: t.reminders.sentThisCycle,
      reminderDue: t.reminderDue,
      nextReminderFrom: t.nextReminderFrom,
      vehicleType: t.vehicleType,
    }))
    .sort((a, b) => (a.status === b.status ? 0 : a.status === 'OVERDUE' ? -1 : 1));
}

/**
 * Marks an overdue prediction as handled (the customer is back, or staff
 * are dealing with it). The new Vehicle Service will carry its own
 * prediction once completed.
 */
export async function attendToOverdueVehicle(serviceId: string): Promise<void> {
  await authorize('workshop.customer.manage', undefined, 'attendToOverdueVehicle');
  const user = await requireUser();
  // A job card from SAP before EJO (P4): attended on the history row, after checking its vehicle is within reach.
  const hist = historyAnchorId(serviceId);
  if (hist) {
    const job = await prisma.historicalJob.findUnique({ where: { id: hist }, select: { id: true, jobNumber: true, vehicleId: true, attendedAt: true } });
    if (!job || !job.vehicleId) throw new VehicleServiceActionError('That past job card is not tracked.');
    await seeVehicle(job.vehicleId, 'attendToOverdueVehicle');
    if (job.attendedAt) throw new VehicleServiceActionError('This overdue prediction has already been attended to.');
    await prisma.historicalJob.update({ where: { id: job.id }, data: { attendedAt: new Date() } });
    await writeAuditLog({ userId: user.id, action: 'vehicle_service.attended_to', entityType: 'CustomerVehicle', entityId: job.vehicleId, metadata: { serviceNumber: `${job.jobNumber} (${featureOn('sap') ? 'SAP, ' : ''}before EJO)` } });
    return;
  }
  // A Job Card opened as a service: attended on the Job Card, after checking it is within reach.
  const jcId = jobCardAnchorId(serviceId);
  if (jcId) {
    await authorizeOnJobCard('workshop.customer.manage', jcId, 'attendToOverdueVehicle');
    const jc = await prisma.jobCard.findFirst({ where: { id: jcId, ...TRACKED_JOB_CARD_WHERE }, select: { id: true, jobNumber: true, serviceAttendedAt: true } });
    if (!jc) throw new VehicleServiceActionError('That Job Card is not tracked for service.');
    if (jc.serviceAttendedAt) throw new VehicleServiceActionError('This overdue prediction has already been attended to.');
    await prisma.jobCard.update({ where: { id: jc.id }, data: { serviceAttendedAt: new Date() } });
    await writeAuditLog({ userId: user.id, action: 'vehicle_service.attended_to', entityType: 'JobCard', entityId: jc.id, metadata: { serviceNumber: jc.jobNumber } });
    return;
  }
  // Only on a service within reach (never another branch's or organisation's).
  await authorizeOnService('workshop.customer.manage', serviceId, 'attendToOverdueVehicle');
  const service = await prisma.vehicleService.findUnique({ where: { id: serviceId }, select: { attendedAt: true, serviceNumber: true, vehicleId: true } });
  if (!service) {
    throw new VehicleServiceActionError('Vehicle Service record not found.');
  }
  if (service.attendedAt) {
    throw new VehicleServiceActionError('This overdue prediction has already been attended to.');
  }
  await prisma.vehicleService.update({ where: { id: serviceId }, data: { attendedAt: new Date() } });
  await writeAuditLog({
    userId: user.id,
    action: 'vehicle_service.attended_to',
    entityType: 'VehicleService',
    entityId: serviceId,
    metadata: { serviceNumber: service.serviceNumber },
  });
}

export type VehicleServiceCustodyEntry = {
  id: string;
  vehicleId: string;
  vehicleType: string | null;
  serviceNumber: string;
  customerId?: string;
  customerName: string;
  vehicleDescription: string;
  status: string;
  createdAt: Date;
  completedAt: Date | null;
  /** Ready-for-Collection deadline, same figures as Job Card custody. */
  collection?: {
    graceWorkingDays: number;
    daysElapsed: number;
    daysRemaining: number;
    dueDate: Date;
    isOverdue: boolean;
    remindersSent: number;
    /** Staged reminders (lib/custody-reminders), same as the Service Tracker. */
    nextNumber: number;
    dueNow: boolean;
    dueFrom: Date;
    lastSentByName: string | null;
    lastSentAt: Date | null;
  };
};

/**
 * Vehicle Service custody: in service, done but not collected, and
 * vehicles due or overdue for their next service (from
 * listVehiclesDueForService()).
 */
export async function getVehicleServiceCustodySummary(branchId: string, search?: string) {
  await requireUser();
  if (!(await allows('crm.view')) && !(await allows('crm.manage')) && !(await allows('workshop.customer.manage'))) {
    await authorize('crm.view', undefined, 'getVehicleServiceCustodySummary', 'Vehicle Service custody is not part of your role.');
  }
  branchId = await branchWithinReach('workshop.job_card.view', branchId);
  const [checkedIn, inService, completed, dueForService, cancelledAwaitingHandBack] = await Promise.all([
    listVehicleServicesByStatuses(branchId, ['CHECKED_IN'], search),
    listVehicleServicesByStatuses(branchId, ['IN_SERVICE'], search),
    // Work done but not yet checked out: the vehicle is still here.
    listVehicleServicesByStatuses(branchId, ['COMPLETED', 'READY_FOR_COLLECTION', 'CLOSED'], search),
    listVehiclesDueForService(branchId),
    listCancelledAwaitingHandBack(branchId, search),
  ]);
  return {
    checkedIn,
    inService,
    completed,
    cancelledAwaitingHandBack,
    dueSoon: dueForService.filter((v) => v.status === 'DUE_SOON'),
    overdue: dueForService.filter((v) => v.status === 'OVERDUE'),
    total: checkedIn.length + inService.length + completed.length + cancelledAwaitingHandBack.length,
  };
}

/** A cancelled Vehicle Service whose vehicle is still here; the equivalent
 * of Job Card custody's "Cancelled, pending collection". */
export type VehicleServiceCancelledEntry = {
  id: string;
  vehicleId: string;
  vehicleType: string | null;
  serviceNumber: string;
  customerId?: string;
  customerName: string;
  vehicleDescription: string;
  plateNumber: string | null;
  cancelledAt: Date;
  daysElapsed: number;
  graceWorkingDays: number;
  isOverdue: boolean;
  /** Paid and not yet refunded. Hand-back is blocked until this is 0. */
  refundOwed: number;
  notice: { sent: number; nextNumber: number; dueNow: boolean; dueFrom: Date; lastSentByName: string | null; lastSentAt: Date | null };
};

const CANCELLED_HAND_BACK_GRACE_WORKING_DAYS = 7;

async function listCancelledAwaitingHandBack(branchId: string, search?: string): Promise<VehicleServiceCancelledEntry[]> {
  const reveal = await canRevealPrivate();
  await requireUser();
  const q = search?.trim();
  const services = await prisma.vehicleService.findMany({
    where: {
      branchId,
      status: 'CANCELLED',
      collectedAt: null,
      cancelledAt: { not: null },
      escalatedToJobCardId: null,
      ...(q
        ? {
            OR: [
              { serviceNumber: { contains: q, mode: 'insensitive' } },
              { customer: { fullName: { contains: q, mode: 'insensitive' }, ...(await privateSearchFence()).customer } },
              { vehicle: { plateNumber: { contains: q, mode: 'insensitive' }, ...(await privateSearchFence()).vehicle } },
            ],
          }
        : {}),
    },
    orderBy: { cancelledAt: 'asc' },
    select: {
      id: true,
      serviceNumber: true,
      cancelledAt: true,
      customer: { select: { title: true, isPrivate: true, privateNumber: true, customerType: true, id: true, fullName: true } },
      vehicle: { select: { workshopNumber: true, isPrivate: true, id: true, make: true, model: true, plateNumber: true, vehicleType: true } },
      payments: { select: { amount: true } },
      refunds: { select: { amount: true } },
    },
  });
  if (services.length === 0) return [];
  const ids = services.map((x: (typeof services)[number]) => x.id);
  const sentLog = await prisma.auditLog.findMany({
    where: { entityId: { in: ids }, action: 'vehicle_service.cancelled_collection_notice_sent' },
    orderBy: { createdAt: 'asc' },
    select: { entityId: true, createdAt: true, userId: true },
  });
  const senderIds = [...new Set(sentLog.map((l: { userId: string | null }) => l.userId).filter((id: string | null): id is string => Boolean(id)))];
  const senders = senderIds.length ? await prisma.user.findMany({ where: { id: { in: senderIds } }, select: { id: true, fullName: true } }) : [];
  const senderName = new Map(senders.map((u: { id: string; fullName: string }) => [u.id, u.fullName]));
  const now = new Date();
  return services.map((x: (typeof services)[number]) => {
    const cancelledAt = x.cancelledAt as Date;
    const mine = sentLog.filter((l: { entityId: string | null }) => l.entityId === x.id);
    const state = custodyReminderState('CANCELLED_COLLECTION', cancelledAt, mine.map((l: { createdAt: Date }) => l.createdAt), now);
    const last = mine[mine.length - 1];
    const daysElapsed = workingDaysBetween(cancelledAt, now);
    const paid = x.payments.reduce((sum: number, p: { amount: unknown }) => sum + Number(p.amount), 0);
    const refunded = x.refunds.reduce((sum: number, r: { amount: unknown }) => sum + Number(r.amount), 0);
    return {
      id: x.id,
      vehicleId: x.vehicle.id,
      vehicleType: x.vehicle.vehicleType ?? null,
      serviceNumber: x.serviceNumber,
      customerId: x.customer.id,
      customerName: customerName(x.customer, reveal),
      vehicleDescription: [x.vehicle.make, x.vehicle.model].filter(Boolean).join(' ') || 'Vehicle',
      plateNumber: vehicleTag(x.vehicle, reveal),
      cancelledAt,
      daysElapsed,
      graceWorkingDays: CANCELLED_HAND_BACK_GRACE_WORKING_DAYS,
      isOverdue: daysElapsed >= CANCELLED_HAND_BACK_GRACE_WORKING_DAYS,
      refundOwed: Math.max(0, Math.round((paid - refunded) * 100) / 100),
      notice: {
        sent: state.sent,
        nextNumber: state.nextNumber,
        dueNow: state.dueNow,
        dueFrom: state.dueFrom,
        lastSentByName: last?.userId ? senderName.get(last.userId) ?? null : null,
        lastSentAt: last ? last.createdAt : null,
      },
    };
  });
}

async function listVehicleServicesByStatuses(branchId: string, statuses: string[], search?: string): Promise<VehicleServiceCustodyEntry[]> {
  const reveal = await canRevealPrivate();
  await requireUser();
  const q = search?.trim();
  const services = await prisma.vehicleService.findMany({
    take: 500, // newest 500 per status group; search reaches older records
    where: {
      branchId,
      status: { in: statuses as never[] },
      // Once escalated, the work is tracked on the Job Card; the service's own
      // status isn't changed at escalation, so filter on escalatedToJobCardId.
      escalatedToJobCardId: null,
      ...(q
        ? {
            OR: [
              { serviceNumber: { contains: q, mode: 'insensitive' } },
              { customer: { fullName: { contains: q, mode: 'insensitive' }, ...(await privateSearchFence()).customer } },
              { vehicle: { plateNumber: { contains: q, mode: 'insensitive' }, ...(await privateSearchFence()).vehicle } },
            ],
          }
        : {}),
    },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      serviceNumber: true,
      status: true,
      createdAt: true,
      completedAt: true,
      readyForCollectionAt: true,
      customer: { select: { title: true, isPrivate: true, privateNumber: true, customerType: true, id: true, fullName: true } },
      vehicle: { select: { workshopNumber: true, isPrivate: true, id: true, make: true, model: true, plateNumber: true, vehicleType: true } },
    },
  });
  // Ready-for-Collection deadline in working days (as for Job Cards), plus
  // how many collection reminders were sent.
  const readyIds = services.filter((s: (typeof services)[number]) => s.status === 'READY_FOR_COLLECTION').map((s: (typeof services)[number]) => s.id);
  const sentLog = readyIds.length
    ? await prisma.auditLog.findMany({
        where: { entityId: { in: readyIds }, action: 'vehicle_service.collection_reminder_sent' },
        orderBy: { createdAt: 'asc' },
        select: { entityId: true, createdAt: true, userId: true },
      })
    : [];
  const senderIds = [...new Set(sentLog.map((l: { userId: string | null }) => l.userId).filter((id: string | null): id is string => Boolean(id)))];
  const senders = senderIds.length ? await prisma.user.findMany({ where: { id: { in: senderIds } }, select: { id: true, fullName: true } }) : [];
  const senderName = new Map(senders.map((u: { id: string; fullName: string }) => [u.id, u.fullName]));
  const sentFor = (id: string) => sentLog.filter((l: { entityId: string | null }) => l.entityId === id);
  const now = new Date();
  return services.map((s: (typeof services)[number]) => ({
    id: s.id,
    vehicleId: s.vehicle.id,
    vehicleType: s.vehicle.vehicleType ?? null,
    serviceNumber: s.serviceNumber,
    status: s.status,
    createdAt: s.createdAt,
    completedAt: s.completedAt,
    collection:
      s.status === 'READY_FOR_COLLECTION' && s.readyForCollectionAt
        ? (() => {
            const daysElapsed = workingDaysBetween(s.readyForCollectionAt, now);
            const mine = sentFor(s.id);
            const state = custodyReminderState('COLLECTION', s.readyForCollectionAt, mine.map((l: { createdAt: Date }) => l.createdAt), now);
            const last = mine[mine.length - 1];
            return {
              graceWorkingDays: READY_FOR_COLLECTION_GRACE_WORKING_DAYS,
              daysElapsed,
              daysRemaining: Math.max(0, READY_FOR_COLLECTION_GRACE_WORKING_DAYS - daysElapsed),
              dueDate: addWorkingDays(s.readyForCollectionAt, READY_FOR_COLLECTION_GRACE_WORKING_DAYS),
              isOverdue: daysElapsed >= READY_FOR_COLLECTION_GRACE_WORKING_DAYS,
              remindersSent: state.sent,
              nextNumber: state.nextNumber,
              dueNow: state.dueNow,
              dueFrom: state.dueFrom,
              lastSentByName: last?.userId ? senderName.get(last.userId) ?? null : null,
              lastSentAt: last ? last.createdAt : null,
            };
          })()
        : undefined,
    customerId: s.customer.id,
    customerName: customerName(s.customer, reveal),
    vehicleDescription: [s.vehicle.make, s.vehicle.model].filter(Boolean).join(' ') || vehicleTag(s.vehicle, reveal) || 'Vehicle',
  }));
}

async function vehicleServiceListWhere(branchId: string, search?: string, vehicleType?: 'PASSENGER' | 'COMMERCIAL', status?: string): Promise<{ branchId: string; where: Prisma.VehicleServiceWhereInput }> {
  branchId = await branchWithinReach('workshop.job_card.view', branchId);
  const q = search?.trim();
  const reach = await jobReach();
  const fence = await privateSearchFence();
  return {
    branchId,
    where: {
      // Both must hold: the requested branch, within this person's reach.
      AND: [reach, { branchId }],
      ...(status ? { status: status as never } : {}),
      ...(vehicleType ? { vehicle: { vehicleType } } : {}),
      ...(q
        ? {
            OR: [
              { serviceNumber: { contains: q, mode: 'insensitive' } },
              { customer: { fullName: { contains: q, mode: 'insensitive' }, ...fence.customer } },
              { vehicle: { plateNumber: { contains: q, mode: 'insensitive' }, ...fence.vehicle } },
              { vehicle: { chassisNumber: { contains: q, mode: 'insensitive' }, ...fence.vehicle } },
              { vehicle: { workshopNumber: { contains: q, mode: 'insensitive' } } },
              { customer: { OR: privateNumberMatch(q) } },
              { assignedTechnician: { fullName: { contains: q, mode: 'insensitive' } } },
              // Brought in at the cut-over (P6b): the old booking or service number finds it too.
              { externalId: { equals: q, mode: 'insensitive' } },
            ],
          }
        : {}),
    },
  };
}

const VEHICLE_SERVICE_ROW = {
  id: true,
  serviceNumber: true,
  status: true,
  createdAt: true,
  bookedFor: true,
  escalatedToJobCard: { select: { id: true, jobNumber: true } },
  customerId: true,
  customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } },
  vehicle: { select: { workshopNumber: true, isPrivate: true, id: true, make: true, model: true, plateNumber: true, vehicleType: true } },
} satisfies Prisma.VehicleServiceSelect;

/**
 * The Vehicle Service list, one page read from the database (Phase 4, round 2), with the real total and the
 * count behind each outcome tab, all within this person's reach and the search.
 */
export async function listVehicleServicePage(o: { branchId: string; search?: string; vehicleType?: 'PASSENGER' | 'COMMERCIAL'; outcome?: OutcomeFilter; paging: Paging }) {
  await requireUser();
  const { where } = await vehicleServiceListWhere(o.branchId, o.search, o.vehicleType);
  const filtered: Prisma.VehicleServiceWhereInput = o.outcome ? { AND: [where, vehicleServiceOutcomeWhere(o.outcome) as Prisma.VehicleServiceWhereInput] } : where;
  const [total, ...counts] = await Promise.all([
    prisma.vehicleService.count({ where: filtered }),
    ...OUTCOME_FILTERS.map((f) => prisma.vehicleService.count({ where: { AND: [where, vehicleServiceOutcomeWhere(f.key) as Prisma.VehicleServiceWhereInput] } })),
  ]);
  const paging = clampPaging(o.paging, total);
  const rows = await prisma.vehicleService.findMany({ where: filtered, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: paging.skip, take: paging.take, select: VEHICLE_SERVICE_ROW });
  return { rows, total, paging, outcomeCounts: Object.fromEntries(OUTCOME_FILTERS.map((f, i) => [f.key, counts[i] ?? 0])) as Record<OutcomeFilter, number> };
}

async function getVehicleServiceUnscoped(serviceId: string) {
  await requireUser();
  return prisma.vehicleService.findUnique({
    where: { id: serviceId },
    include: {
      customer: true,
      vehicle: true,
      createdBy: { select: { id: true, fullName: true } },
      assignedTechnician: { select: { id: true, fullName: true } },
      supervisor: { select: { id: true, fullName: true } },
      approvedBy: { select: { id: true, fullName: true } },
      department: { select: { id: true, name: true } },
      escalatedToJobCard: { select: { id: true, jobNumber: true } },
      complaints: { orderBy: { sequenceNumber: 'asc' } },
      branch: { select: { name: true, address: true, hotlines: true, email: true, businessUnit: { select: { organisationId: true } } } },
    },
  });
}

/** Whether recorded payments cover the estimate total (a service with no
 * priced estimate owes nothing). Computed from the figures, not from the
 * estimate status: a status check once let a vehicle be collected unpaid. */
function servicePaymentPosition(service: { serviceEstimate: { lineItems: { amount: unknown }[] } | null; payments: { amount: unknown }[]; refunds: { amount: unknown }[] }) {
  const total = (service.serviceEstimate?.lineItems ?? []).reduce((sum: number, l: { amount: unknown }) => sum + (l.amount !== null ? Number(l.amount) : 0), 0);
  // Paid: payments less refunds (the one rule, @ejo/utils/billing paidNet), so a refund is owed again before check-out or close.
  const paid = paidNet(service.payments, service.refunds);
  return { total, paid, isPaidInFull: paidInFull(paid, total) };
}

/** Who may take each step (the Vehicle Service version of
 * getSelectableJobCardStatuses). Master Admin bypasses. */
async function requireVehicleServiceStepRole(
  service: { supervisorId: string | null; assignedTechnicianId: string | null; branchId: string },
  step: 'COMPLETE' | 'SIGN_OFF' | 'CHECK_OUT',
  userId: string,
): Promise<void> {
  if (await currentUserIsMasterAdmin()) return;
  const isSupervisor = service.supervisorId === userId;
  const isTechnician = service.assignedTechnicianId === userId;
  const managers = await listEligibleManagersForBranch(service.branchId);
  const isManager = managers.supervisors.some((m: { id: string }) => m.id === userId);
  const allowed =
    step === 'COMPLETE' ? isSupervisor || isTechnician || isManager
      : step === 'SIGN_OFF' ? isSupervisor || isManager
        // Stage 5: whoever releases vehicles (the MD) checks a Vehicle Service out too.
        : isSupervisor || isTechnician || isManager || (await allows('workshop.vehicle.release', { branchId: service.branchId }));
  if (!allowed) {
    const who =
      step === 'SIGN_OFF'
        ? "this Vehicle Service's supervisor or a Manager"
        : step === 'CHECK_OUT' ? "this Vehicle Service's supervisor, its assigned technician, a Manager or the MD" : "this Vehicle Service's supervisor, its assigned technician, or a Manager";
    return refuse('workshop.job.work', 'requireVehicleServiceStepRole', `Only ${who} can take this step.`);
  }
}

/** Moves a Vehicle Service along its forward-only status line. CANCELLED
 * and CLOSED are only set by Manager approval. */
export async function updateVehicleServiceStatus(
  serviceId: string,
  newStatus: 'CHECKED_IN' | 'IN_SERVICE' | 'COMPLETED' | 'READY_FOR_COLLECTION' | 'CLOSED' | 'COLLECTED' | 'CANCELLED',
  input?: { odometerAtService?: number; technicianNotes?: string; collectedByName?: string },
): Promise<void> {
  const user = await requireUser();
  const service = await prisma.vehicleService.findUnique({
    where: { id: serviceId },
    select: {
      status: true,
      serviceNumber: true,
      vehicleId: true,
      branchId: true,
      createdById: true,
      supervisorId: true,
      assignedTechnicianId: true,
      odometerAtService: true,
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, email: true } },
      department: { select: { name: true } },
      vehicle: { select: { make: true, model: true, serviceIntervalKm: true, serviceIntervalDays: true } },
      branch: { select: { businessUnit: { select: { organisation: { select: { id: true, primaryServiceIntervalKm: true, primaryServiceIntervalDays: true } } } } } },
      serviceEstimate: { select: { lineItems: { select: { amount: true } } } },
      payments: { select: { amount: true } },
      refunds: { select: { amount: true } },
    },
  });
  if (!service) {
    throw new VehicleServiceActionError('Vehicle Service record not found.');
  }
  // CANCELLED is only set when a Manager approves a cancellation request.
  if (newStatus === 'CANCELLED') {
    throw new VehicleServiceActionError('A Vehicle Service is cancelled by a Manager approving a cancellation request, not directly — see Request cancellation.');
  }
  // CLOSED is only set when a Manager approves a close request.
  if (newStatus === 'CLOSED') {
    throw new VehicleServiceActionError('A Vehicle Service is closed by a Manager approving a close request, not directly — see Request Close.');
  }
  // IN_SERVICE is reached through the deposit payment only, as for Job Cards.
  if (newStatus === 'IN_SERVICE') {
    throw new VehicleServiceActionError('This Vehicle Service moves to In Service automatically once the required deposit is paid.');
  }
  // COMPLETED only follows IN_SERVICE.
  if (newStatus === 'COMPLETED' && service.status !== 'IN_SERVICE') {
    throw new VehicleServiceActionError('This Vehicle Service must be In Service, with its deposit paid, before it can be marked Completed.');
  }
  const ladder: Record<string, string[]> = {
    SCHEDULED: ['CHECKED_IN', 'CANCELLED'],
    CHECKED_IN: ['IN_SERVICE', 'CANCELLED'],
    IN_SERVICE: ['COMPLETED', 'CANCELLED'],
    COMPLETED: ['READY_FOR_COLLECTION'],
    // Ready for Collection → Closed only via an approved close request.
    READY_FOR_COLLECTION: [],
    CLOSED: ['COLLECTED'],
    COLLECTED: [],
    CANCELLED: [],
  };
  if (!ladder[service.status]?.includes(newStatus)) {
    throw new VehicleServiceActionError(`A Vehicle Service currently ${service.status} cannot move directly to ${newStatus}.`);
  }
  // Every move needs someone who may see this service (its branch, their organisation).
  await authorizeOnService('workshop.job_card.view', serviceId, 'vehicleService.updateStatus');
  if (newStatus === 'CHECKED_IN') {
    // Receiving the vehicle is the front desk's step for that branch.
    await authorizeOnService('workshop.job_card.create', serviceId, 'vehicleService.checkIn');
    const km = input?.odometerAtService;
    if (km !== undefined && (!Number.isInteger(km) || km < 0 || km > 5_000_000)) {
      throw new VehicleServiceActionError('Enter the odometer reading as a whole number of kilometres.');
    }
  }
  if (newStatus === 'COMPLETED') await requireVehicleServiceStepRole(service, 'COMPLETE', user.id);
  if (newStatus === 'READY_FOR_COLLECTION') await requireVehicleServiceStepRole(service, 'SIGN_OFF', user.id);
  if (newStatus === 'COLLECTED') {
    await requireVehicleServiceStepRole(service, 'CHECK_OUT', user.id);
    // No collection while money is owed, as at Job Card checkout.
    if (!servicePaymentPosition(service).isPaidInFull) {
      throw new VehicleServiceActionError('Payment must be completed in full before this vehicle can be checked out.');
    }
    // Name of the person collecting the vehicle.
    if (!input?.collectedByName?.trim()) {
      throw new VehicleServiceActionError('The name of whoever is collecting the vehicle is required to check it out.');
    }
  }

  const now = new Date();
  const data: Record<string, unknown> = { status: newStatus };
  let cycle: ReturnType<typeof computeServiceCycle> | null = null;
  if (newStatus === 'CHECKED_IN') {
    data.checkedInAt = now;
    if (input?.odometerAtService !== undefined) data.odometerAtService = input.odometerAtService;
  }
  if (newStatus === 'COMPLETED') {
    data.completedAt = now;
    if (input?.technicianNotes !== undefined) data.technicianNotes = input.technicianNotes.trim() || null;
    // Each completed service starts the next-service count from this visit's
    // odometer reading and completion date.
    cycle = computeServiceCycle(input?.odometerAtService ?? service.odometerAtService, now, service);
    Object.assign(data, cycle);
  }
  if (newStatus === 'READY_FOR_COLLECTION') data.readyForCollectionAt = now;
  if (newStatus === 'COLLECTED') {
    data.collectedAt = now;
    data.collectedByName = input?.collectedByName?.trim();
  }

  await prisma.$transaction(async (tx) => {
    claimed(await tx.vehicleService.updateMany({ where: { id: serviceId, status: service.status }, data }));
    // Same "last known odometer" field that Job Card check-in writes.
    if (newStatus === 'CHECKED_IN' && input?.odometerAtService !== undefined) {
      // Only ever forward: a lower reading (a typo, a replaced instrument
      // cluster) stays on this visit but never lowers the vehicle's mileage.
      await tx.customerVehicle.updateMany({ where: { id: service.vehicleId, OR: [{ mileage: null }, { mileage: { lt: input.odometerAtService } }] }, data: { mileage: input.odometerAtService } });
    }
  });

  await writeAuditLog({
    userId: user.id,
    action: 'vehicle_service.status_updated',
    entityType: 'VehicleService',
    entityId: serviceId,
    metadata: {
      serviceNumber: service.serviceNumber,
      from: service.status,
      to: newStatus,
      ...(newStatus === 'COLLECTED' ? { collectedByName: input?.collectedByName?.trim() } : {}),
      ...(cycle ? { nextServiceDueOdometer: cycle.nextServiceDueOdometer, nextServiceDueDate: cycle.nextServiceDueDate?.toISOString() ?? null } : {}),
    },
  });

  // Security expects the vehicle at the gate.
  if (newStatus === 'COLLECTED' && service.status !== 'COLLECTED') {
    await notifyGateOfRelease('VEHICLE_SERVICE', serviceId, user.id);
  }

  // Lifecycle emails, once per actual transition.
  if (newStatus !== 'COMPLETED' && newStatus !== 'READY_FOR_COLLECTION' && newStatus !== 'COLLECTED') return;
  try {
    const orgContext = await getWorkshopOrgContext(service.department?.name);
    const websiteUrl = websiteBaseUrl();
    const portalUrl = portalBaseUrl();
    const vehicleDescription = [service.vehicle.make, service.vehicle.model].filter(Boolean).join(' ') || 'Vehicle';
    const dashboardUrl = `${customerLinks(websiteUrl).service(serviceId)}`;
    const websiteLogoUrl = `${websiteUrl}/images/logo/email-logo.png`;
    const longDate = (d: Date) => d.toLocaleDateString('en-NG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Africa/Lagos' });

    if (newStatus === 'COMPLETED') {
      await whatsAppToCustomer({ customerId: await customerOfService(serviceId), key: 'job_completed', related: { type: 'VehicleService', id: serviceId }, values: { vehicle: vehicleText(service.vehicle), record: serviceRecord(service.serviceNumber), link: dashboardUrl } });
      await sendEmail(
        service.customer.email,
        `Your vehicle service is complete: ${service.serviceNumber}`,
        renderCustomerServiceCompletedEmail({
          ...(await addressee(service.customer)),
          serviceNumber: service.serviceNumber,
          vehicleDescription,
          nextServiceDueMileage: cycle?.nextServiceDueOdometer != null ? `${cycle.nextServiceDueOdometer.toLocaleString('en-NG')} km` : null,
          nextServiceDueDate: cycle?.nextServiceDueDate ? longDate(cycle.nextServiceDueDate) : null,
          dashboardUrl,
          logoUrl: websiteLogoUrl,
          companyName: orgContext.companyName,
          branchName: orgContext.branchName,
        }),
      );
    } else if (newStatus === 'READY_FOR_COLLECTION') {
      await whatsAppToCustomer({ customerId: await customerOfService(serviceId), key: 'ready_for_collection', related: { type: 'VehicleService', id: serviceId }, values: { vehicle: vehicleText(service.vehicle), branch: orgContext.branchName || 'the branch', record: serviceRecord(service.serviceNumber), collectBy: longDate(addWorkingDays(now, READY_FOR_COLLECTION_GRACE_WORKING_DAYS)) } });
      await sendEmail(
        service.customer.email,
        `Your vehicle is ready for collection: ${service.serviceNumber}`,
        renderCustomerServiceReadyForCollectionEmail({
          ...(await addressee(service.customer)),
          serviceNumber: service.serviceNumber,
          vehicleDescription,
          dueDate: longDate(addWorkingDays(now, READY_FOR_COLLECTION_GRACE_WORKING_DAYS)),
          dashboardUrl,
          logoUrl: websiteLogoUrl,
          companyName: orgContext.companyName,
          branchName: orgContext.branchName,
        }),
      );
    } else {
      const collectedByName = input?.collectedByName?.trim() ?? 'the customer';
      await whatsAppToCustomer({ customerId: await customerOfService(serviceId), key: 'vehicle_collected', related: { type: 'VehicleService', id: serviceId }, values: { vehicle: vehicleText(service.vehicle), record: serviceRecord(service.serviceNumber), collectedBy: collectedByName, nextService: 'we will remind you when it is due.' } });
      await sendEmail(
        service.customer.email,
        `Your vehicle has been collected: ${service.serviceNumber}`,
        renderCustomerServiceCheckedOutEmail({
          ...(await addressee(service.customer)),
          serviceNumber: service.serviceNumber,
          vehicleDescription,
          collectedByName,
          dashboardUrl,
          logoUrl: websiteLogoUrl,
          companyName: orgContext.companyName,
          branchName: orgContext.branchName,
        }),
      );
      // Creator, supervisor, technician and every branch Manager, as at Job Card checkout.
      const staff = await vehicleServiceStaffRecipients(service);
      for (const recipient of staff) {
        await sendEmail(
          recipient.email,
          `Vehicle checked out — Vehicle Service ${service.serviceNumber}`,
          renderVehicleServiceCheckedOutStaffEmail({
            recipientName: recipient.fullName,
            serviceNumber: service.serviceNumber,
            customerName: customerNameForStaffText(service.customer),
            collectedByName,
            serviceUrl: `${portalUrl}/workshop/vehicle-service/${serviceId}`,
            logoUrl: `${portalUrl}/images/logo/email-logo.png`,
            companyName: orgContext.companyName,
            branchName: orgContext.branchName,
            departmentName: orgContext.departmentName,
          }),
        );
      }
    }
  } catch (err) {
    // Fail-soft: the status change is already saved.
    logFailure('Failed to send Vehicle Service lifecycle email', serviceId, newStatus, err);
  }
}

/** Creator, supervisor, assigned technician and every branch Manager, de-duplicated. */
async function vehicleServiceStaffRecipients(service: { createdById: string; supervisorId: string | null; assignedTechnicianId: string | null; branchId: string }) {
  const ids = new Set<string>([service.createdById]);
  if (service.supervisorId) ids.add(service.supervisorId);
  if (service.assignedTechnicianId) ids.add(service.assignedTechnicianId);
  const managers = await listEligibleManagersForBranch(service.branchId);
  for (const m of managers.supervisors) ids.add(m.id);
  return prisma.user.findMany({ where: { id: { in: [...ids] } }, select: { id: true, fullName: true, email: true } });
}

/** Reminds a customer whose vehicle is Ready for Collection (Vehicle Service
 * version of sendReadyForCollectionReminder). Repeatable, audited
 * (`vehicle_service.collection_reminder_sent`) and numbered; reuses the
 * original notice email and collection date. */
export async function sendVehicleServiceCollectionReminder(serviceId: string): Promise<void | ContactRefused> {
  const user = await requireUser();
  // Telling the customer is front-desk work, on a service within reach.
  await authorizeOnService('workshop.customer.notify', serviceId, 'sendVehicleServiceCollectionReminder');
  const refused = await privateContactRefusalVehicleService(serviceId);
  if (refused) return refused;
  const service = await prisma.vehicleService.findUnique({
    where: { id: serviceId },
    select: {
      status: true,
      serviceNumber: true,
      readyForCollectionAt: true,
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, email: true } },
      vehicle: { select: { make: true, model: true } },
      department: { select: { name: true } },
    },
  });
  if (!service || service.status !== 'READY_FOR_COLLECTION' || !service.readyForCollectionAt) {
    throw new VehicleServiceActionError('This Vehicle Service is not currently ready for collection.');
  }
  // Staged, semi-automatic (lib/custody-reminders): refused until due.
  const priorSends = await prisma.auditLog.findMany({ where: { entityId: serviceId, action: 'vehicle_service.collection_reminder_sent' }, select: { createdAt: true } });
  const reminderState = custodyReminderState('COLLECTION', service.readyForCollectionAt, priorSends.map((r: { createdAt: Date }) => r.createdAt));
  if (!reminderState.dueNow) {
    throw new VehicleServiceActionError(notDueYetMessage('COLLECTION', reminderState));
  }

  // No email on file (an imported customer): stop before anything is recorded as sent.
  if (!service.customer.email) throw new VehicleServiceActionError(NO_CUSTOMER_EMAIL);

  await writeAuditLog({
    userId: user.id,
    action: 'vehicle_service.collection_reminder_sent',
    entityType: 'VehicleService',
    entityId: serviceId,
    metadata: { serviceNumber: service.serviceNumber },
  });
  // Counted after the audit entry above, so this send is included.
  const reminderNumber = await prisma.auditLog.count({ where: { entityId: serviceId, action: 'vehicle_service.collection_reminder_sent' } });
  const dueDate = addWorkingDays(service.readyForCollectionAt, READY_FOR_COLLECTION_GRACE_WORKING_DAYS);
  const websiteUrl = websiteBaseUrl();
  const orgContext = await getWorkshopOrgContext(service.department?.name);
  await whatsAppToCustomer({ customerId: await customerOfService(serviceId), key: 'ready_for_collection', related: { type: 'VehicleService', id: serviceId }, values: { vehicle: vehicleText(service.vehicle), branch: orgContext.branchName || 'the branch', record: serviceRecord(service.serviceNumber), collectBy: waLongDate(dueDate) } });
  await sendEmail(
    service.customer.email,
    `Reminder: your vehicle is ready for collection: ${service.serviceNumber}`,
    renderCustomerServiceReadyForCollectionEmail({
      ...(await addressee(service.customer)),
      serviceNumber: service.serviceNumber,
      vehicleDescription: [service.vehicle.make, service.vehicle.model].filter(Boolean).join(' ') || 'Vehicle',
      dueDate: dueDate.toLocaleDateString('en-NG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Africa/Lagos' }),
      reminderNumber,
      dashboardUrl: `${customerLinks(websiteUrl).service(serviceId)}`,
      logoUrl: `${websiteUrl}/images/logo/email-logo.png`,
      companyName: orgContext.companyName,
      branchName: orgContext.branchName,
    }),
  );
}

/**
 * Every vehicle's current next-service prediction at this branch, once it
 * has left the workshop. Uses the shared calculation in
 * lib/vehicle-service-cycle.
 */
export async function getServiceTracker(branchId: string) {
  await requireUser();
  if (!(await allows('crm.view')) && !(await allows('crm.manage')) && !(await allows('workshop.customer.manage'))) {
    await authorize('crm.view', undefined, 'getServiceTracker', 'The Service Tracker is not part of your role.');
  }
  branchId = await branchWithinReach('workshop.job_card.view', branchId);
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const [vehicles, remindersLast30Days, isMasterAdmin, managers] = await Promise.all([
    loadServiceTracking({ branchId }, await canRevealPrivate()),
    // Vehicles serviced at this branch: on a Vehicle Service or a service Job Card.
    prisma.serviceReminderLog.count({ where: { sentAt: { gte: since }, vehicle: { OR: [{ vehicleServices: { some: { branchId } } }, { jobCards: { some: { branchId, isService: true } } }] } } }),
    currentUserIsMasterAdmin(),
    listEligibleManagersForBranch(branchId),
  ]);
  const user = await requireUser();
  const order: Record<string, number> = { OVERDUE: 0, DUE_SOON: 1, ON_TRACK: 2 };
  vehicles.sort((a, b) => {
    const byStatus = (order[a.status] ?? 9) - (order[b.status] ?? 9);
    if (byStatus !== 0) return byStatus;
    const aDays = a.daysRemaining ?? Number.POSITIVE_INFINITY;
    const bDays = b.daysRemaining ?? Number.POSITIVE_INFINITY;
    return aDays - bDays;
  });
  return {
    vehicles,
    remindersLast30Days,
    canRunReminders: isMasterAdmin || managers.supervisors.some((m: { id: string }) => m.id === user.id),
  };
}

/**
 * Stops tracking a vehicle's current service cycle (e.g. the customer asked
 * not to be reminded, or sold the vehicle). A reason is required and audited.
 * Tracking restarts with a fresh cycle at the next completed service.
 */
/** Marks the current anchor's prediction handled: a Vehicle Service, a service Job Card, or a job card from SAP before EJO (P4). */
async function markAnchorAttended(serviceId: string, at: Date): Promise<void> {
  const hist = historyAnchorId(serviceId);
  const jc = jobCardAnchorId(serviceId);
  if (hist) await prisma.historicalJob.update({ where: { id: hist }, data: { attendedAt: at } });
  else if (jc) await prisma.jobCard.update({ where: { id: jc }, data: { serviceAttendedAt: at } });
  else await prisma.vehicleService.update({ where: { id: serviceId }, data: { attendedAt: at } });
}

export async function stopTrackingVehicle(vehicleId: string, reason: string): Promise<void> {
  await authorize('workshop.customer.manage', undefined, 'stopTrackingVehicle');
  const user = await requireUser();
  await seeVehicle(vehicleId, 'stopTrackingVehicle');
  const why = reason.trim();
  if (!why) throw new VehicleServiceActionError('A reason is required to stop tracking this vehicle.');
  const [current] = await loadServiceTracking({ vehicleId }, await canRevealPrivate());
  if (!current) throw new VehicleServiceActionError('This vehicle has no service cycle being tracked.');
  if (current.attendedAt) throw new VehicleServiceActionError('This vehicle is already not being tracked for its current cycle.');
  await markAnchorAttended(current.lastService.id, new Date());
  await writeAuditLog({
    userId: user.id,
    action: 'vehicle.tracking_stopped',
    entityType: 'CustomerVehicle',
    entityId: vehicleId,
    metadata: { reason: why, lastServiceNumber: current.lastService.serviceNumber, status: current.status },
  });
}

export async function getVehicleServiceCancellationRequests(serviceId: string) {
  await requireUser();
  await seeService(serviceId, 'getVehicleServiceCancellationRequests');
  return prisma.vehicleServiceCancellationRequest.findMany({
    where: { vehicleServiceId: serviceId },
    orderBy: { requestedAt: 'desc' },
    include: { requestedBy: { select: { fullName: true } }, decidedBy: { select: { fullName: true } } },
  });
}

/** Statuses a Vehicle Service can still be cancelled from. */
const CANCELLABLE_SERVICE_STATUSES = ['SCHEDULED', 'CHECKED_IN', 'IN_SERVICE', 'COMPLETED', 'READY_FOR_COLLECTION'];

/** Vehicle Service version of requestJobCardCancellation(): reason required,
 * status unchanged, only the creator, supervisor or a Master Admin, never
 * two pending at once; branch Managers are emailed. */
export async function requestVehicleServiceCancellation(serviceId: string, reason: string): Promise<void> {
  const trimmedReason = reason.trim();
  if (!trimmedReason) throw new VehicleServiceActionError('A reason is required to request cancellation.');
  const service = await prisma.vehicleService.findUnique({
    where: { id: serviceId },
    select: { status: true, branchId: true, serviceNumber: true, createdById: true, supervisorId: true, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } }, department: { select: { name: true } } },
  });
  if (!service) throw new VehicleServiceActionError('Vehicle Service record not found.');
  if (!CANCELLABLE_SERVICE_STATUSES.includes(service.status)) {
    throw new VehicleServiceActionError('This Vehicle Service is already cancelled, closed, checked out or escalated.');
  }
  const user = await requireUser();
  if (user.id !== service.createdById && user.id !== service.supervisorId && !(await currentUserIsMasterAdmin())) {
    return refuse('workshop.close.request', 'requestVehicleServiceCancellation', "Only this Vehicle Service's creator or its assigned supervisor can request a cancellation.");
  }
  // Checked and created with the service locked: never two pending requests.
  await prisma.$transaction(async (tx) => {
    await lockExisting(tx, 'vehicleService', [serviceId]);
    const existingPending = await tx.vehicleServiceCancellationRequest.findFirst({ where: { vehicleServiceId: serviceId, status: 'PENDING' }, select: { id: true } });
    if (existingPending) throw new VehicleServiceActionError('A cancellation request is already pending for this Vehicle Service.');
    await tx.vehicleServiceCancellationRequest.create({ data: { vehicleServiceId: serviceId, reason: trimmedReason, requestedById: user.id } });
  });
  await writeAuditLog({ userId: user.id, action: 'vehicle_service.cancellation_requested', entityType: 'VehicleService', entityId: serviceId, metadata: { reason: trimmedReason } });
  try {
    // Independent lookups for the email, run in parallel.
    const [requester, orgContext] = await Promise.all([prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true } }), getWorkshopOrgContext(service.department?.name)]);
    const portalUrl = portalBaseUrl();
    const managers = await listEligibleManagersForBranch(service.branchId);
    await whatsAppToStaff({ to: managers.supervisors, key: 'staff_approval', related: { type: 'VehicleService', id: serviceId }, values: { what: `a request to cancel Vehicle Service ${service.serviceNumber}`, details: detailsLine([['Requested by', requester?.fullName], ['Reason', trimmedReason]]), link: `${portalUrl}/workshop/vehicle-service/${serviceId}` } });
    for (const manager of managers.supervisors) {
      await sendEmail(
        manager.email,
        `Cancellation request needs your decision — Vehicle Service ${service.serviceNumber}`,
        renderServiceCancellationRequestedEmail({
          managerName: manager.fullName,
          serviceNumber: service.serviceNumber,
          customerName: customerNameForStaffText(service.customer),
          requestedByName: requester?.fullName ?? 'A team member',
          reason: trimmedReason,
          serviceUrl: `${portalUrl}/workshop/vehicle-service/${serviceId}`,
          logoUrl: `${portalUrl}/images/logo/email-logo.png`,
          companyName: orgContext.companyName,
          branchName: orgContext.branchName,
        }),
      );
    }
  } catch (err) {
    logFailure('Failed to send Vehicle Service cancellation-requested emails', serviceId, err);
  }
}

/** A Manager approves: the service becomes CANCELLED, any amount paid is
 * authorised for refund (Finance records it), a pending close request is
 * resolved, and service tracking stops until the next completed service.
 * The customer and staff are emailed. */
export async function approveVehicleServiceCancellationRequest(requestId: string, decisionNotes?: string): Promise<void> {
  // Decisions are never taken during an assisted session (the assistant approves nothing).
  await refuseDuringAssist('approveVehicleServiceCancellationRequest');
  const request = await prisma.vehicleServiceCancellationRequest.findUnique({
    where: { id: requestId },
    select: {
      status: true,
      reason: true,
      vehicleServiceId: true,
      vehicleService: {
        select: {
          status: true,
          branchId: true,
          serviceNumber: true,
          vehicleId: true,
          createdById: true,
          supervisorId: true,
          assignedTechnicianId: true,
          customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, email: true } },
          vehicle: { select: { make: true, model: true } },
          department: { select: { name: true } },
          payments: { select: { amount: true } },
          refunds: { select: { amount: true } },
        },
      },
    },
  });
  if (!request) throw new VehicleServiceActionError('Cancellation request not found.');
  if (request.status !== 'PENDING') throw new VehicleServiceActionError('This cancellation request has already been decided.');
  const service = request.vehicleService;
  if (!CANCELLABLE_SERVICE_STATUSES.includes(service.status)) {
    throw new VehicleServiceActionError('This Vehicle Service has since been closed, checked out or escalated, so it can no longer be cancelled — decline this request.');
  }
  const user = await requireEligibleManager(service.branchId, 'workshop.close.approve');
  const now = new Date();
  // The refund it authorises: what the customer has paid and not yet had back.
  const paid = paidNet(service.payments, service.refunds);
  // All-or-nothing, each step only from the state it was decided on: a close
  // approved at the same moment, or a second click, changes nothing.
  let withdrawn: Awaited<ReturnType<typeof withdrawOpenSourcing>> | undefined;
  await prisma.$transaction(async (tx) => {
    // Lock the service first so a close and a cancellation queue instead of deadlocking.
    await lockExisting(tx, 'vehicleService', [request.vehicleServiceId]);
    claimed(await tx.vehicleServiceCancellationRequest.updateMany({
      where: { id: requestId, status: 'PENDING' },
      data: { status: 'APPROVED', decidedById: user.id, decidedAt: now, decisionNotes: decisionNotes?.trim() || null },
    }), 'This cancellation request was just decided by someone else — refresh the page.');
    claimed(await tx.vehicleService.updateMany({
      // ...and never while an escalation is opening its Job Card (escalatedAt claim).
      where: { id: request.vehicleServiceId, status: { in: CANCELLABLE_SERVICE_STATUSES as VehicleServiceStatus[] }, escalatedToJobCardId: null, OR: [{ escalatedAt: null }, { escalatedAt: { lt: new Date(Date.now() - ESCALATION_CLAIM_MS) } }] },
      data: { status: 'CANCELLED', cancelledAt: now },
    }), 'This Vehicle Service was just closed, checked out or escalated — refresh the page.');
    await tx.vehicleServiceCloseRequest.updateMany({
      where: { vehicleServiceId: request.vehicleServiceId, status: 'PENDING' },
      data: { status: 'DECLINED', decidedById: user.id, decidedAt: now, decisionNotes: 'Superseded — the Vehicle Service was cancelled.' },
    });
    // Withdraw parts requests and outside purchases still open for it, and
    // return reserved stock to the shelf.
    withdrawn = await withdrawOpenSourcing(tx, { vehicleServiceId: request.vehicleServiceId }, user.id, 'Withdrawn automatically — the Vehicle Service was cancelled.');
  });
  await writeAuditLog({
    userId: user.id,
    action: 'vehicle_service.cancellation_approved',
    entityType: 'VehicleService',
    entityId: request.vehicleServiceId,
    metadata: { withdrawn: withdrawn && (withdrawn.slips.length || withdrawn.procurements.length) ? withdrawn : undefined,  reason: request.reason, notes: decisionNotes?.trim() || undefined, ...(paid > 0 ? { refundAuthorised: Math.round(paid * 100) / 100 } : {}) },
  });
  // Cancelling stops service tracking; no reminders until a service is next completed.
  const [tracked] = await loadServiceTracking({ vehicleId: service.vehicleId }, await canRevealPrivate());
  if (tracked && !tracked.attendedAt) {
    await markAnchorAttended(tracked.lastService.id, now);
    await writeAuditLog({
      userId: user.id,
      action: 'vehicle.tracking_stopped',
      entityType: 'CustomerVehicle',
      entityId: service.vehicleId,
      metadata: { reason: `Vehicle Service ${service.serviceNumber} cancelled`, lastServiceNumber: tracked.lastService.serviceNumber },
    });
  }
  try {
    // Independent lookups for the email, run in parallel.
    const [approver, orgContext] = await Promise.all([prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true } }), getWorkshopOrgContext(service.department?.name)]);
    const portalUrl = portalBaseUrl();
    const staff = await vehicleServiceStaffRecipients(service);
    for (const recipient of staff) {
      await sendEmail(
        recipient.email,
        `Vehicle Service ${service.serviceNumber} cancelled`,
        renderVehicleServiceCancelledStaffEmail({
          recipientName: recipient.fullName,
          serviceNumber: service.serviceNumber,
          customerName: customerNameForStaffText(service.customer),
          approvedByName: approver?.fullName ?? 'The manager',
          reason: request.reason,
          serviceUrl: `${portalUrl}/workshop/vehicle-service/${request.vehicleServiceId}`,
          logoUrl: `${portalUrl}/images/logo/email-logo.png`,
          companyName: orgContext.companyName,
          branchName: orgContext.branchName,
          departmentName: orgContext.departmentName,
        }),
      );
    }
  } catch (err) {
    logFailure('Failed to send Vehicle Service staff cancellation emails', request.vehicleServiceId, err);
  }
  try {
    const orgContext = await getWorkshopOrgContext(service.department?.name);
    const websiteUrl = websiteBaseUrl();
    await whatsAppToCustomer({ customerId: await customerOfService(request.vehicleServiceId), key: 'job_cancelled', related: { type: 'VehicleService', id: request.vehicleServiceId }, values: { record: serviceRecord(service.serviceNumber), vehicle: vehicleText(service.vehicle) } });
    await sendEmail(
      service.customer.email,
      `Your vehicle service ${service.serviceNumber} has been cancelled`,
      renderCustomerServiceCancelledEmail({
        ...(await addressee(service.customer)),
        serviceNumber: service.serviceNumber,
        vehicleDescription: [service.vehicle.make, service.vehicle.model].filter(Boolean).join(' ') || 'Vehicle',
        dashboardUrl: `${customerLinks(websiteUrl).service(request.vehicleServiceId)}`,
        logoUrl: `${websiteUrl}/images/logo/email-logo.png`,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
      }),
    );
  } catch (err) {
    logFailure('Failed to send customer Vehicle Service cancellation email', request.vehicleServiceId, err);
  }
}

/** A Manager declines. Status is unchanged; only the requester is emailed. */
export async function declineVehicleServiceCancellationRequest(requestId: string, decisionNotes?: string): Promise<void> {
  // Decisions are never taken during an assisted session (the assistant approves nothing).
  await refuseDuringAssist('declineVehicleServiceCancellationRequest');
  const request = await prisma.vehicleServiceCancellationRequest.findUnique({
    where: { id: requestId },
    select: {
      status: true,
      requestedById: true,
      vehicleServiceId: true,
      vehicleService: { select: { branchId: true, serviceNumber: true, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } }, department: { select: { name: true } } } },
    },
  });
  if (!request) throw new VehicleServiceActionError('Cancellation request not found.');
  if (request.status !== 'PENDING') throw new VehicleServiceActionError('This cancellation request has already been decided.');
  const user = await requireEligibleManager(request.vehicleService.branchId, 'workshop.close.approve');
  claimed(await prisma.vehicleServiceCancellationRequest.updateMany({ where: { id: requestId, status: 'PENDING' },
    data: { status: 'DECLINED', decidedById: user.id, decidedAt: new Date(), decisionNotes: decisionNotes?.trim() || null },
  }), 'This cancellation request was just decided by someone else — refresh the page.');
  await writeAuditLog({ userId: user.id, action: 'vehicle_service.cancellation_declined', entityType: 'VehicleService', entityId: request.vehicleServiceId, metadata: { notes: decisionNotes?.trim() || undefined } });
  try {
    const [decliner, requester] = await Promise.all([
      prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true } }),
      prisma.user.findUnique({ where: { id: request.requestedById }, select: { fullName: true, email: true } }),
    ]);
    if (!requester) return;
    const orgContext = await getWorkshopOrgContext(request.vehicleService.department?.name);
    const portalUrl = portalBaseUrl();
    await whatsAppToStaff({ to: [{ id: request.requestedById }], key: 'staff_update', related: { type: 'VehicleService', id: request.vehicleServiceId }, values: { what: `Your request to cancel Vehicle Service ${request.vehicleService.serviceNumber} was declined`, details: detailsLine([['By', decliner?.fullName ?? 'The manager'], ['Note', decisionNotes?.trim()]]), link: `${portalUrl}/workshop/vehicle-service/${request.vehicleServiceId}` } });
    await sendEmail(
      requester.email,
      `Cancellation request declined — Vehicle Service ${request.vehicleService.serviceNumber}`,
      renderServiceCancellationDeclinedEmail({
        recipientName: requester.fullName,
        serviceNumber: request.vehicleService.serviceNumber,
        customerName: customerNameForStaffText(request.vehicleService.customer),
        declinedByName: decliner?.fullName ?? 'The manager',
        decisionNotes,
        serviceUrl: `${portalUrl}/workshop/vehicle-service/${request.vehicleServiceId}`,
        logoUrl: `${portalUrl}/images/logo/email-logo.png`,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
      }),
    );
  } catch (err) {
    logFailure('Failed to send Vehicle Service cancellation-declined email', request.vehicleServiceId, err);
  }
}

/** Hands the vehicle back after a cancellation (like Job Card CANCELLED →
 * CHECKED_OUT). Records who collected it and when; status stays CANCELLED.
 * Refused until anything paid has been refunded. */
export async function handBackCancelledVehicleService(serviceId: string, collectedByName: string): Promise<void> {
  await authorize('workshop.job_card.create', undefined, 'handBackCancelledVehicleService');
  const user = await requireUser();
  await authorizeOnService('workshop.job_card.create', serviceId, 'handBackCancelledVehicleService');
  const name = collectedByName.trim();
  if (!name) throw new VehicleServiceActionError('The name of whoever is collecting the vehicle is required.');
  const service = await prisma.vehicleService.findUnique({
    where: { id: serviceId },
    select: { status: true, serviceNumber: true, collectedAt: true, payments: { select: { amount: true } }, refunds: { select: { amount: true } } },
  });
  if (!service || service.status !== 'CANCELLED') throw new VehicleServiceActionError('Only a cancelled Vehicle Service can be handed back this way.');
  if (service.collectedAt) throw new VehicleServiceActionError('This vehicle has already been handed back.');
  const paid = service.payments.reduce((sum: number, p: { amount: unknown }) => sum + Number(p.amount), 0);
  const refunded = service.refunds.reduce((sum: number, r: { amount: unknown }) => sum + Number(r.amount), 0);
  const owed = Math.round((paid - refunded) * 100) / 100;
  if (owed > 0) {
    throw new VehicleServiceActionError(`₦${owed.toLocaleString('en-NG', { minimumFractionDigits: 2 })} paid on this Vehicle Service must be refunded (recorded under Refunds) before the vehicle can be handed back.`);
  }
  claimed(await prisma.vehicleService.updateMany({ where: { id: serviceId, status: 'CANCELLED', collectedAt: null }, data: { collectedAt: new Date(), collectedByName: name } }), 'This vehicle was just handed back by someone else — refresh the page.');
  await notifyGateOfRelease('VEHICLE_SERVICE', serviceId, user.id);
  await writeAuditLog({ userId: user.id, action: 'vehicle_service.handed_back', entityType: 'VehicleService', entityId: serviceId, metadata: { serviceNumber: service.serviceNumber, collectedByName: name } });
}

/** Notifies the customer that a cancelled service's vehicle is still here
 * (Vehicle Service version of notifyOverdueCancelledVehicle). Workshop
 * Manager only; staged per lib/custody-reminders CANCELLED_COLLECTION
 * (first after the 7-working-day grace, then every 2 working days);
 * refused until due; audited. */
export async function sendVehicleServiceCancelledCollectionNotice(serviceId: string, notes?: string): Promise<void | ContactRefused> {
  const service = await prisma.vehicleService.findUnique({
    where: { id: serviceId },
    select: { status: true, branchId: true, serviceNumber: true, cancelledAt: true, collectedAt: true, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, email: true } }, vehicle: { select: { make: true, model: true } } },
  });
  if (!service || service.status !== 'CANCELLED' || !service.cancelledAt) {
    throw new VehicleServiceActionError('This Vehicle Service is not currently cancelled.');
  }
  if (service.collectedAt) throw new VehicleServiceActionError('This vehicle has already been handed back.');
  const user = await requireEligibleManager(service.branchId, 'workshop.close.approve');
  const refused = await privateContactRefusal(service.customer);
  if (refused) return refused;
  const priorSends = await prisma.auditLog.findMany({ where: { entityId: serviceId, action: 'vehicle_service.cancelled_collection_notice_sent' }, select: { createdAt: true } });
  const reminderState = custodyReminderState('CANCELLED_COLLECTION', service.cancelledAt, priorSends.map((r: { createdAt: Date }) => r.createdAt));
  if (!reminderState.dueNow) {
    throw new VehicleServiceActionError(notDueYetMessage('CANCELLED_COLLECTION', reminderState));
  }
  const daysElapsed = workingDaysBetween(service.cancelledAt, new Date());
  // No email on file (an imported customer): stop before anything is recorded as sent.
  if (!service.customer.email) throw new VehicleServiceActionError(NO_CUSTOMER_EMAIL);

  await writeAuditLog({
    userId: user.id,
    action: 'vehicle_service.cancelled_collection_notice_sent',
    entityType: 'VehicleService',
    entityId: serviceId,
    metadata: { daysElapsed, notes: notes?.trim() || undefined },
  });
  const websiteUrl = websiteBaseUrl();
  const orgContext = await getWorkshopOrgContext();
  await whatsAppToCustomer({ customerId: await customerOfService(serviceId), key: 'cancelled_vehicle_waiting', related: { type: 'VehicleService', id: serviceId }, values: { vehicle: vehicleText(service.vehicle), branch: orgContext.branchName || 'the branch', record: serviceRecord(service.serviceNumber) } });
  await sendEmail(
    service.customer.email,
    `Please collect your vehicle: ${service.serviceNumber}`,
    renderCustomerServiceCollectionOverdueEmail({
      ...(await addressee(service.customer)),
      serviceNumber: service.serviceNumber,
      vehicleDescription: [service.vehicle.make, service.vehicle.model].filter(Boolean).join(' ') || 'Vehicle',
      daysSinceCancellationLabel: pluralize(daysElapsed, 'working day'),
      reminderNumber: reminderState.nextNumber,
      dashboardUrl: `${customerLinks(websiteUrl).service(serviceId)}`,
      logoUrl: `${websiteUrl}/images/logo/email-logo.png`,
      companyName: orgContext.companyName,
      branchName: orgContext.branchName,
    }),
  );
}

export async function getVehicleServiceCloseRequests(serviceId: string) {
  await requireUser();
  await seeService(serviceId, 'getVehicleServiceCloseRequests');
  return prisma.vehicleServiceCloseRequest.findMany({
    where: { vehicleServiceId: serviceId },
    orderBy: { requestedAt: 'desc' },
    include: { requestedBy: { select: { fullName: true } }, decidedBy: { select: { fullName: true } } },
  });
}

/** Vehicle Service version of requestJobCardClose(): only when Ready for
 * Collection and fully paid, only by the creator, supervisor or a Master
 * Admin, never two pending at once. Branch Managers are emailed. */
export async function requestVehicleServiceClose(serviceId: string): Promise<void> {
  const service = await prisma.vehicleService.findUnique({
    where: { id: serviceId },
    select: {
      status: true,
      branchId: true,
      serviceNumber: true,
      createdById: true,
      supervisorId: true,
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } },
      department: { select: { name: true } },
      serviceEstimate: { select: { lineItems: { select: { amount: true } } } },
      payments: { select: { amount: true } },
      refunds: { select: { amount: true } },
    },
  });
  if (!service) {
    throw new VehicleServiceActionError('Vehicle Service record not found.');
  }
  if (service.status !== 'READY_FOR_COLLECTION') {
    throw new VehicleServiceActionError('A close can only be requested once this Vehicle Service is Ready for Collection.');
  }
  // Checked now so a request that could never be approved isn't sent.
  if (!servicePaymentPosition(service).isPaidInFull) {
    throw new VehicleServiceActionError('Payment must be completed in full before a close can be requested.');
  }
  const user = await requireUser();
  if (user.id !== service.createdById && user.id !== service.supervisorId && !(await currentUserIsMasterAdmin())) {
    return refuse('workshop.close.request', 'requestVehicleServiceClose', "Only this Vehicle Service's creator or its assigned supervisor can request a close.");
  }
  await prisma.$transaction(async (tx) => {
    await lockExisting(tx, 'vehicleService', [serviceId]);
    const existingPending = await tx.vehicleServiceCloseRequest.findFirst({ where: { vehicleServiceId: serviceId, status: 'PENDING' }, select: { id: true } });
    if (existingPending) {
      throw new VehicleServiceActionError('A close request is already pending for this Vehicle Service.');
    }
    await tx.vehicleServiceCloseRequest.create({ data: { vehicleServiceId: serviceId, requestedById: user.id } });
  });
  await writeAuditLog({
    userId: user.id,
    action: 'vehicle_service.close_requested',
    entityType: 'VehicleService',
    entityId: serviceId,
    metadata: { serviceNumber: service.serviceNumber },
  });

  try {
    // Independent lookups for the email, run in parallel.
    const [requester, orgContext] = await Promise.all([prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true } }), getWorkshopOrgContext(service.department?.name)]);
    const portalUrl = portalBaseUrl();
    const managers = await listEligibleManagersForBranch(service.branchId);
    await whatsAppToStaff({ to: managers.supervisors, key: 'staff_approval', related: { type: 'VehicleService', id: serviceId }, values: { what: `a request to close Vehicle Service ${service.serviceNumber}`, details: detailsLine([['Requested by', requester?.fullName]]), link: `${portalUrl}/workshop/vehicle-service/${serviceId}` } });
    for (const manager of managers.supervisors) {
      await sendEmail(
        manager.email,
        `Close request needs your decision — Vehicle Service ${service.serviceNumber}`,
        renderServiceCloseRequestedEmail({
          managerName: manager.fullName,
          serviceNumber: service.serviceNumber,
          customerName: customerNameForStaffText(service.customer),
          requestedByName: requester?.fullName ?? 'A team member',
          serviceUrl: `${portalUrl}/workshop/vehicle-service/${serviceId}`,
          logoUrl: `${portalUrl}/images/logo/email-logo.png`,
          companyName: orgContext.companyName,
          branchName: orgContext.branchName,
        }),
      );
    }
  } catch (err) {
    logFailure('Failed to send Vehicle Service close-requested emails', serviceId, err);
  }
}

/** A Manager approves: the service becomes CLOSED. Status and payment are
 * re-checked at decision time. The customer and staff are emailed. */
export async function approveVehicleServiceCloseRequest(requestId: string, decisionNotes?: string): Promise<void> {
  // Decisions are never taken during an assisted session (the assistant approves nothing).
  await refuseDuringAssist('approveVehicleServiceCloseRequest');
  const request = await prisma.vehicleServiceCloseRequest.findUnique({
    where: { id: requestId },
    select: {
      status: true,
      vehicleServiceId: true,
      vehicleService: {
        select: {
          status: true,
          branchId: true,
          serviceNumber: true,
          createdById: true,
          supervisorId: true,
          assignedTechnicianId: true,
          customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true, email: true } },
          vehicle: { select: { make: true, model: true } },
          department: { select: { name: true } },
          serviceEstimate: { select: { lineItems: { select: { amount: true } } } },
          payments: { select: { amount: true } },
          refunds: { select: { amount: true } },
        },
      },
    },
  });
  if (!request) {
    throw new VehicleServiceActionError('Close request not found.');
  }
  if (request.status !== 'PENDING') {
    throw new VehicleServiceActionError('This close request has already been decided.');
  }
  const service = request.vehicleService;
  if (service.status !== 'READY_FOR_COLLECTION') {
    throw new VehicleServiceActionError('This Vehicle Service is no longer Ready for Collection, so it cannot be closed.');
  }
  if (!servicePaymentPosition(service).isPaidInFull) {
    throw new VehicleServiceActionError('Payment is no longer complete in full, so this close cannot be approved.');
  }
  const user = await requireEligibleManager(service.branchId, 'workshop.close.approve');
  const now = new Date();
  let withdrawn: Awaited<ReturnType<typeof withdrawOpenSourcing>> | undefined;
  await prisma.$transaction(async (tx) => {
    // Lock the service first so a close and a cancellation queue instead of deadlocking.
    await lockExisting(tx, 'vehicleService', [request.vehicleServiceId]);
    claimed(await tx.vehicleServiceCloseRequest.updateMany({
      where: { id: requestId, status: 'PENDING' },
      data: { status: 'APPROVED', decidedById: user.id, decidedAt: now, decisionNotes: decisionNotes?.trim() || null },
    }), 'This close request was just decided by someone else — refresh the page.');
    claimed(await tx.vehicleService.updateMany({
      where: { id: request.vehicleServiceId, status: 'READY_FOR_COLLECTION' },
      data: { status: 'CLOSED', closedAt: now },
    }), 'This Vehicle Service is no longer Ready for Collection (it was just changed) — refresh the page.');
    // A pending cancellation can no longer happen; resolve it.
    await tx.vehicleServiceCancellationRequest.updateMany({
      where: { vehicleServiceId: request.vehicleServiceId, status: 'PENDING' },
      data: { status: 'DECLINED', decidedById: user.id, decidedAt: now, decisionNotes: 'Superseded — the Vehicle Service was closed.' },
    });
    // Withdraw parts requests and outside purchases still open for it, and
    // return reserved stock to the shelf.
    withdrawn = await withdrawOpenSourcing(tx, { vehicleServiceId: request.vehicleServiceId }, user.id, 'Withdrawn automatically — the Vehicle Service was closed.');
  });
  await writeAuditLog({
    userId: user.id,
    action: 'vehicle_service.status_updated',
    entityType: 'VehicleService',
    entityId: request.vehicleServiceId,
    metadata: { withdrawn: withdrawn && (withdrawn.slips.length || withdrawn.procurements.length) ? withdrawn : undefined,  serviceNumber: service.serviceNumber, from: 'READY_FOR_COLLECTION', to: 'CLOSED', notes: decisionNotes?.trim() || undefined },
  });

  try {
    // Independent lookups for the email, run in parallel.
    const [approver, orgContext] = await Promise.all([prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true } }), getWorkshopOrgContext(service.department?.name)]);
    const websiteUrl = websiteBaseUrl();
    const portalUrl = portalBaseUrl();
    const vehicleDescription = [service.vehicle.make, service.vehicle.model].filter(Boolean).join(' ') || 'Vehicle';
    await whatsAppToCustomer({ customerId: await customerOfService(request.vehicleServiceId), key: 'job_closed', related: { type: 'VehicleService', id: request.vehicleServiceId }, values: { vehicle: vehicleText(service.vehicle), record: serviceRecord(service.serviceNumber), link: customerLinks(websiteUrl).service(request.vehicleServiceId) } });
    await sendEmail(
      service.customer.email,
      `Your vehicle service ${service.serviceNumber} is closed`,
      renderCustomerServiceClosedEmail({
        ...(await addressee(service.customer)),
        serviceNumber: service.serviceNumber,
        vehicleDescription,
        dashboardUrl: `${customerLinks(websiteUrl).service(request.vehicleServiceId)}`,
        logoUrl: `${websiteUrl}/images/logo/email-logo.png`,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
      }),
    );
    const staff = await vehicleServiceStaffRecipients(service);
    for (const recipient of staff) {
      await sendEmail(
        recipient.email,
        `Vehicle Service ${service.serviceNumber} closed`,
        renderVehicleServiceClosedStaffEmail({
          recipientName: recipient.fullName,
          serviceNumber: service.serviceNumber,
          customerName: customerNameForStaffText(service.customer),
          closedByName: approver?.fullName ?? 'The manager',
          serviceUrl: `${portalUrl}/workshop/vehicle-service/${request.vehicleServiceId}`,
          logoUrl: `${portalUrl}/images/logo/email-logo.png`,
          companyName: orgContext.companyName,
          branchName: orgContext.branchName,
          departmentName: orgContext.departmentName,
        }),
      );
    }
  } catch (err) {
    logFailure('Failed to send Vehicle Service close-approval emails', request.vehicleServiceId, err);
  }
}

/** A Manager declines. Status is unchanged; only the requester is told. */
export async function declineVehicleServiceCloseRequest(requestId: string, decisionNotes?: string): Promise<void> {
  // Decisions are never taken during an assisted session (the assistant approves nothing).
  await refuseDuringAssist('declineVehicleServiceCloseRequest');
  const request = await prisma.vehicleServiceCloseRequest.findUnique({
    where: { id: requestId },
    select: {
      status: true,
      requestedById: true,
      vehicleServiceId: true,
      vehicleService: { select: { branchId: true, serviceNumber: true, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } }, department: { select: { name: true } } } },
    },
  });
  if (!request) {
    throw new VehicleServiceActionError('Close request not found.');
  }
  if (request.status !== 'PENDING') {
    throw new VehicleServiceActionError('This close request has already been decided.');
  }
  const user = await requireEligibleManager(request.vehicleService.branchId, 'workshop.close.approve');
  claimed(await prisma.vehicleServiceCloseRequest.updateMany({ where: { id: requestId, status: 'PENDING' },
    data: { status: 'DECLINED', decidedById: user.id, decidedAt: new Date(), decisionNotes: decisionNotes?.trim() || null },
  }), 'This close request was just decided by someone else — refresh the page.');
  await writeAuditLog({
    userId: user.id,
    action: 'vehicle_service.close_declined',
    entityType: 'VehicleService',
    entityId: request.vehicleServiceId,
    metadata: { serviceNumber: request.vehicleService.serviceNumber, notes: decisionNotes?.trim() || undefined },
  });
  try {
    const [decliner, requester] = await Promise.all([
      prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true } }),
      prisma.user.findUnique({ where: { id: request.requestedById }, select: { fullName: true, email: true } }),
    ]);
    if (!requester) return;
    const orgContext = await getWorkshopOrgContext(request.vehicleService.department?.name);
    const portalUrl = portalBaseUrl();
    await whatsAppToStaff({ to: [{ id: request.requestedById }], key: 'staff_update', related: { type: 'VehicleService', id: request.vehicleServiceId }, values: { what: `Your request to close Vehicle Service ${request.vehicleService.serviceNumber} was declined`, details: detailsLine([['By', decliner?.fullName ?? 'The manager'], ['Note', decisionNotes?.trim()]]), link: `${portalUrl}/workshop/vehicle-service/${request.vehicleServiceId}` } });
    await sendEmail(
      requester.email,
      `Close request declined — Vehicle Service ${request.vehicleService.serviceNumber}`,
      renderServiceCloseRequestDeclinedEmail({
        recipientName: requester.fullName,
        serviceNumber: request.vehicleService.serviceNumber,
        customerName: customerNameForStaffText(request.vehicleService.customer),
        declinedByName: decliner?.fullName ?? 'The manager',
        serviceUrl: `${portalUrl}/workshop/vehicle-service/${request.vehicleServiceId}`,
        logoUrl: `${portalUrl}/images/logo/email-logo.png`,
        companyName: orgContext.companyName,
        branchName: orgContext.branchName,
      }),
    );
  } catch (err) {
    logFailure('Failed to send Vehicle Service close-declined email', request.vehicleServiceId, err);
  }
}

/** Moves the visit to a Job Card created from the service's customer,
 * vehicle and complaint (via createJobCard). The service becomes ESCALATED
 * and read-only. */
export async function escalateVehicleServiceToJobCard(
  serviceId: string,
  supervisorId: string,
  additionalComplaint?: string,
): Promise<{ jobCardId: string }> {
  await authorizeOnService('workshop.job.work', serviceId, 'escalateVehicleServiceToJobCard');
  const user = await requireUser();
  const service = await prisma.vehicleService.findUnique({
    where: { id: serviceId },
    select: {
      serviceNumber: true,
      customerId: true,
      vehicleId: true,
      status: true,
      escalatedToJobCardId: true,
      odometerAtService: true,
      complaints: { orderBy: { sequenceNumber: 'asc' }, select: { description: true } },
      inspection: {
        select: {
          items: {
            where: { severity: { in: ['ATTENTION', 'SERVICE_REQUIRED', 'CRITICAL'] } },
            select: { section: true, name: true, condition: true, severity: true, action: true },
          },
        },
      },
    },
  });
  if (!service) {
    throw new VehicleServiceActionError('Vehicle Service record not found.');
  }
  if (service.escalatedToJobCardId) {
    throw new VehicleServiceActionError('This Vehicle Service has already been escalated to a Job Card.');
  }
  // Once the work is done (completed, ready, closed, collected) or the
  // service is cancelled, there is nothing left to escalate.
  if (['COMPLETED', 'READY_FOR_COLLECTION', 'CLOSED', 'COLLECTED', 'CANCELLED', 'ESCALATED'].includes(service.status)) {
    throw new VehicleServiceActionError(`A Vehicle Service that's already ${service.status.toLowerCase().replace(/_/g, ' ')} cannot be escalated.`);
  }
  // Escalation happens before any pricing or money. Once an estimate exists
  // (the customer may have been quoted) or a payment is recorded, escalating
  // would orphan them: cancel the estimate first (only possible before
  // Manager approval, so before any payment), or finish this service and open
  // a separate Job Card.
  const [estimateExists, paymentCount] = await Promise.all([
    prisma.serviceEstimate.findUnique({ where: { vehicleServiceId: serviceId }, select: { id: true } }),
    prisma.payment.count({ where: { vehicleServiceId: serviceId } }),
  ]);
  if (paymentCount > 0) {
    throw new VehicleServiceActionError('Payments have already been recorded on this Vehicle Service, so it cannot be escalated — complete it here, then open a separate Job Card for the repair.');
  }
  if (estimateExists) {
    throw new VehicleServiceActionError('This Vehicle Service already has an estimate — cancel the estimate first, then escalate.');
  }

  // Inspection findings become complaint lines on the new Job Card, in the
  // inspection's own words.
  const findingLines = (service.inspection?.items ?? []).map((item: { section: string; name: string; condition: string | null; severity: string | null; action: string | null }) => {
    const severityLabel = item.severity === 'CRITICAL' ? 'Critical' : item.severity === 'SERVICE_REQUIRED' ? 'Service Required' : 'Attention';
    const detail = [item.condition, item.action].filter(Boolean).join(' — ');
    return `[Inspection: ${severityLabel}] ${item.section} — ${item.name}${detail ? `: ${detail}` : ''}`;
  });

  const complaints = [
    ...service.complaints.map((c: { description: string }) => c.description),
    ...findingLines,
    additionalComplaint?.trim(),
  ].filter((c): c is string => Boolean(c));
  // Claim the hand-over first (compare-and-set on escalatedAt): a second
  // escalation (double click, or a second person) stops here instead of
  // opening a second Job Card. The service keeps its status meanwhile. A claim
  // left by a request that died part-way expires after ten minutes.
  const claimedAt = new Date();
  claimed(await prisma.vehicleService.updateMany({
    where: {
      id: serviceId,
      status: service.status,
      escalatedToJobCardId: null,
      OR: [{ escalatedAt: null }, { escalatedAt: { lt: new Date(claimedAt.getTime() - ESCALATION_CLAIM_MS) } }],
    },
    data: { escalatedAt: claimedAt },
  }), 'This Vehicle Service is already being escalated — refresh the page in a moment.');
  // Re-checked now that the claim is held (estimates and payments refuse an
  // in-flight escalation from here on): one added just before the claim
  // releases it and stops.
  const [estimateNow, paymentsNow] = await Promise.all([
    prisma.serviceEstimate.findUnique({ where: { vehicleServiceId: serviceId }, select: { id: true } }),
    prisma.payment.count({ where: { vehicleServiceId: serviceId } }),
  ]);
  if (estimateNow || paymentsNow > 0) {
    await prisma.vehicleService.updateMany({ where: { id: serviceId, escalatedToJobCardId: null, escalatedAt: claimedAt }, data: { escalatedAt: null } });
    throw new VehicleServiceActionError('An estimate or payment was just added to this Vehicle Service, so it can no longer be escalated — refresh the page.');
  }
  let jobCard: Awaited<ReturnType<typeof createJobCard>>;
  try {
    // Created already linked to this service (one write), so a Job Card never
    // exists without the link back.
    jobCard = await createJobCard({
      customerId: service.customerId,
      vehicleId: service.vehicleId,
      complaints: complaints.length > 0 ? complaints : ['Escalated from Vehicle Service — see the linked record for the original request.'],
      supervisorId,
      mileageAtCheckIn: service.odometerAtService ?? undefined,
      escalatedFromServiceNumber: service.serviceNumber,
    });
  } catch (err) {
    // Nothing was opened: release the claim so the service carries on.
    await prisma.vehicleService.updateMany({
      where: { id: serviceId, escalatedToJobCardId: null, escalatedAt: claimedAt },
      data: { escalatedAt: null },
    });
    throw err;
  }

  // Handed over: the service becomes ESCALATED, terminal and read-only. If
  // the request dies right here, normaliseEscalatedServices completes it
  // (linked → ESCALATED).
  claimed(await prisma.vehicleService.updateMany({
    where: { id: serviceId, escalatedToJobCardId: jobCard.id },
    data: { status: 'ESCALATED', escalatedAt: claimedAt },
  }));
  await writeAuditLog({
    userId: user.id,
    action: 'vehicle_service.escalated_to_job_card',
    entityType: 'VehicleService',
    entityId: serviceId,
    metadata: { serviceNumber: service.serviceNumber, jobCardId: jobCard.id, jobNumber: jobCard.jobNumber, findingsIncluded: findingLines.length },
  });
  // Also log on the new Job Card where it came from.
  await writeAuditLog({
    userId: user.id,
    action: 'job_card.created_from_vehicle_service',
    entityType: 'JobCard',
    entityId: jobCard.id,
    metadata: { serviceNumber: service.serviceNumber, vehicleServiceId: serviceId },
  });

  // Everyone on the original service is told where it moved. (The Job Card's
  // supervisor gets the normal "assigned" email, and the customer's
  // acknowledgment explains the escalation.)
  try {
    const people = await prisma.vehicleService.findUnique({
      where: { id: serviceId },
      select: { createdById: true, supervisorId: true, assignedTechnicianId: true, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } } },
    });
    const ids = new Set<string>([people?.createdById, people?.supervisorId, people?.assignedTechnicianId].filter((x): x is string => Boolean(x)));
    ids.delete(supervisorId);
    if (ids.size > 0) {
      const [recipients, escalator, orgContext] = await Promise.all([
        prisma.user.findMany({ where: { id: { in: [...ids] } }, select: { fullName: true, email: true } }),
        prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true } }),
        getWorkshopOrgContext(),
      ]);
      const portalUrl = portalBaseUrl();
      await whatsAppToStaff({ to: recipients, key: 'staff_update', related: { type: 'VehicleService', id: serviceId }, values: { what: `Vehicle Service ${service.serviceNumber} moved to Job Card ${jobCard.jobNumber}`, details: detailsLine([['By', escalator?.fullName]]), link: `${portalUrl}/workshop/job-cards/${jobCard.id}` } });
      for (const r of recipients) {
        await sendEmail(
          r.email,
          `Vehicle Service ${service.serviceNumber} moved to Job Card ${jobCard.jobNumber}`,
          renderVehicleServiceEscalatedStaffEmail({
            recipientName: r.fullName,
            serviceNumber: service.serviceNumber,
            jobNumber: jobCard.jobNumber,
            customerName: people?.customer ? customerNameForStaffText(people.customer) : 'the customer',
            escalatedByName: escalator?.fullName ?? 'A team member',
            jobCardUrl: `${portalUrl}/workshop/job-cards/${jobCard.id}`,
            logoUrl: `${portalUrl}/images/logo/email-logo.png`,
            companyName: orgContext.companyName,
            branchName: orgContext.branchName,
          }),
        );
      }
    }
  } catch (err) {
    logFailure('Failed to send escalation emails', serviceId, err);
  }
  return { jobCardId: jobCard.id };
}

/** The organisation's Primary Service interval ("whichever comes first"),
 * which next-service predictions are based on. Master Admin only. */
export async function updatePrimaryServiceInterval(
  organisationId: string,
  intervalKm: number | undefined,
  intervalDays: number | undefined,
): Promise<void> {
  const user = await requireUser();
  const isMasterAdmin = await currentUserIsMasterAdmin();
  if (!isMasterAdmin) {
    throw new VehicleServiceActionError('You do not have permission to change the Primary Service interval.');
  }
  // Only the person's own organisation (the platform team may change any).
  if (!(await inMyOrganisation(organisationId))) {
    throw new VehicleServiceActionError('You do not have permission to change the Primary Service interval.');
  }
  await prisma.organisation.update({
    where: { id: organisationId },
    data: { primaryServiceIntervalKm: intervalKm ?? null, primaryServiceIntervalDays: intervalDays ?? null },
  });
  await writeAuditLog({
    userId: user.id,
    action: 'organisation.primary_service_interval_updated',
    entityType: 'Organisation',
    entityId: organisationId,
    metadata: { intervalKm: intervalKm ?? null, intervalDays: intervalDays ?? null },
  });
}

/** Only within the person's scope (branch); out of scope behaves as "not found". */
export async function getVehicleService(serviceId: string) {
  const rec = await getVehicleServiceUnscoped(serviceId);
  if (!rec) return rec;
  // The people on the job count: a technician opens only the services assigned to them.
  const allowed = await serviceVisible(serviceId, `VehicleService:${serviceId}`);
  if (!allowed) return null;
  // Cut where it is read: no phone, email or address without the contact permission.
  const shown = await presentPrivate(rec);
  return (await allows('workshop.customer.contact')) ? shown : { ...shown, customer: withoutContact(shown.customer) };
}
