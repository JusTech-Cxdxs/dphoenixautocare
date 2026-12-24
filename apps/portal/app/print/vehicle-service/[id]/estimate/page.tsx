import { prisma } from '@ejo/database';
import { allows } from '@/lib/authz/server';
import { printGuard } from '@/lib/authz/print-guard';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { canRevealPrivate } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { portalBaseUrl } from '@/lib/portal-url';
import { notFound } from 'next/navigation';
import { serviceVisible } from '@/lib/authz/server';
import { getVehicleService, getVehicleServiceAuditTrail } from '@/lib/actions/vehicle-service';
import { getServiceEstimate } from '@/lib/actions/vehicle-service-estimate';
import { getVehicleServicePayments } from '@/lib/actions/vehicle-service-payment';
import { getOrganisation } from '@/lib/actions/organisation';
import { EstimatePrintDocument, isEstimateAuditAction } from '@/components/print/EstimatePrintDocument';
import { depositFractionFor } from '@/lib/estimate-billing';
import { bankDetailsFor } from '@/lib/workshop-core';
import { orNotFound } from '@/lib/or-not-found';

const TYPE_ORDER = ['STORE_PART', 'INTERNAL_JOB', 'LABOUR', 'SUNDRY'];
const TYPE_LABEL: Record<string, string> = {
  STORE_PART: 'Store Part',
  INTERNAL_JOB: 'Internal Job',
  LABOUR: 'Labour',
  SUNDRY: 'Sundry',
};

/**
 * Printable Vehicle Service estimate (shared EstimatePrintDocument).
 * Customer copy with ?variant=client. Available after Manager approval.
 */
export default async function PrintVehicleServiceEstimatePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ variant?: string }>;
}) {
  const refused = await printGuard({ all: ['workshop.job_card.money'] }, '/print/vehicle-service/estimate');
  if (refused) return refused;
  const mayContact = await allows('workshop.customer.contact');
  const reveal = await canRevealPrivate();
  const { id } = await params;
  const { variant } = await searchParams;
  // An id the viewer can't see is a 404.
  if (!(await serviceVisible(id, 'estimate'))) notFound();
  const [service, estimate, payments, auditTrail, organisation] = await orNotFound(Promise.all([
    getVehicleService(id),
    getServiceEstimate(id),
    getVehicleServicePayments(id),
    getVehicleServiceAuditTrail(id),
    getOrganisation(),
  ]));
  if (!service || !estimate || !organisation) notFound();
  if (estimate.status !== 'MANAGER_APPROVED') notFound();

  // Money returned on this job: the printed paid figure and balance are payments less refunds.
  const refunded = (await prisma.refund.findMany({ where: { vehicleServiceId: id }, select: { amount: true } })).reduce((sum: number, r: { amount: unknown }) => sum + Number(r.amount), 0);
  const vehicleDescription = [service.vehicle.make, service.vehicle.model].filter(Boolean).join(' ') || 'Vehicle';
  const portalUrl = portalBaseUrl();

  return (
    <EstimatePrintDocument
      isOrgCopy={variant !== 'client'}
      organisation={organisation}
      branch={service.branch}
      logoUrl={`${portalUrl}/images/logo/logo.png`}
      kindLabel="Vehicle Service"
      referenceNumber={service.serviceNumber}
      customer={{ name: customerName(service.customer, reveal), address: mayContact ? service.customer.address : null, phone: mayContact ? service.customer.phone : null, email: mayContact ? service.customer.email : null }}
      vehicle={{
        summary: [service.vehicle.year, service.vehicle.make, service.vehicle.model, service.vehicle.engineType].filter(Boolean).join(' ') || 'No vehicle details on file',
        plateNumber: vehicleTag(service.vehicle, reveal),
        chassisNumber: service.vehicle.chassisNumber,
        mileageKm: service.odometerAtService,
      }}
      requestsTitle="Customer's Requests"
      requests={service.complaints.map((c: (typeof service.complaints)[number]) => c.description)}
      people={{
        technician: ((service as { technicianAcceptanceStatus?: string | null }).technicianAcceptanceStatus === 'ACCEPTED' ? service.assignedTechnician?.fullName : null) ?? null,
        supervisor: service.supervisor?.fullName ?? null,
        department: service.department?.name ?? null,
        openedBy: service.createdBy?.fullName ?? null,
        openedAt: new Date(service.createdAt),
      }}
      approvals={{
        validatedBy: estimate.approvedBy?.fullName ?? null,
        validatedAt: estimate.approvedAt ? new Date(estimate.approvedAt) : null,
        managerApprovedBy: estimate.managerApprovedBy?.fullName ?? null,
        managerApprovedAt: estimate.managerApprovedAt ? new Date(estimate.managerApprovedAt) : null,
        customerNotifiedAt: estimate.customerNotifiedAt ? new Date(estimate.customerNotifiedAt) : null,
      }}
      lines={estimate.lineItems.map((l: (typeof estimate.lineItems)[number]) => ({
        id: l.id,
        description: l.description,
        typeKey: l.type,
        typeLabel: TYPE_LABEL[l.type] ?? l.type,
        quantity: Number(l.quantity),
        unitOfMeasure: l.unitOfMeasure,
        unitPrice: l.unitPrice !== null ? Number(l.unitPrice) : null,
        amount: l.amount !== null ? Number(l.amount) : null,
        enteredBy: l.enteredBy?.fullName ?? null,
      }))}
      typeOrder={TYPE_ORDER}
      typeLabels={TYPE_LABEL}
      refunded={refunded}
      payments={payments.map((p: (typeof payments)[number]) => ({
        id: p.id,
        recordedAt: new Date(p.recordedAt),
        method: p.method,
        amount: Number(p.amount),
        recordedBy: p.recordedBy.fullName,
        notes: p.notes,
      }))}
      auditEntries={auditTrail
        .filter((e: (typeof auditTrail)[number]) => isEstimateAuditAction(e.action))
        .sort((a: (typeof auditTrail)[number], b: (typeof auditTrail)[number]) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())}
      bank={await bankDetailsFor(service.branchId)}
      minimumDepositFraction={depositFractionFor(organisation, service.customer.customerType)}
      paymentReference={[service.serviceNumber, vehicleDescription, vehicleTag(service.vehicle, reveal)].filter(Boolean).join(' — ')}
    />
  );
}
