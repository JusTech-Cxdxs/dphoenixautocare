import { prisma } from '@ejo/database';
import { goAheadHow, wentAhead } from '@ejo/utils/go-ahead';
import { allows } from '@/lib/authz/server';
import { printGuard } from '@/lib/authz/print-guard';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { canRevealPrivate } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { portalBaseUrl } from '@/lib/portal-url';
import { notFound } from 'next/navigation';
import { jobCardVisible } from '@/lib/authz/server';
import { getJobCard, getJobCardEstimate, getJobCardPayments, getJobCardAuditTrail } from '@/lib/actions/workshop';
import { getOrganisation } from '@/lib/actions/organisation';
import { termsOfEstimate } from '@/lib/document-terms';
import { getJobCardInvoice } from '@/lib/actions/invoices';
import { creditedOnJobCard } from '@/lib/invoices';
import { historyActionOf } from '@/lib/started-on-payment-core';
import { EstimatePrintDocument, isEstimateAuditAction } from '@/components/print/EstimatePrintDocument';
import { bankDetailsFor } from '@/lib/workshop-core';
import { billingOf, depositFractionFor, jobCardTotals } from '@/lib/estimate-billing';
import { orNotFound } from '@/lib/or-not-found';

const TYPE_ORDER = ['STORE_PART', 'EXTERNAL_PART', 'EXTERNAL_JOB', 'INTERNAL_JOB', 'LABOUR', 'SUNDRY'];
const TYPE_LABEL: Record<string, string> = {
  STORE_PART: 'Store Part',
  EXTERNAL_PART: 'External Part',
  EXTERNAL_JOB: 'External Job',
  INTERNAL_JOB: 'Internal Job',
  LABOUR: 'Labour',
  SUNDRY: 'Sundry',
};

/**
 * Printable Job Card estimate. Customer copy with ?variant=client. Available
 * after Manager approval. ?variant=proforma: the fleet (company) customer's
 * proforma invoice from the estimate the customer approved, the customer copy marked
 * "Proforma: not a tax invoice", until the tax invoice is issued.
 */
export default async function PrintJobCardEstimatePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ variant?: string; version?: string }>;
}) {
  const refused = await printGuard({ all: ['workshop.job_card.money'] }, '/print/job-cards/estimate');
  if (refused) return refused;
  const mayContact = await allows('workshop.customer.contact');
  const reveal = await canRevealPrivate();
  const { id } = await params;
  const { variant, version } = await searchParams;
  // An id the viewer can't see is a 404.
  if (!(await jobCardVisible(id, 'estimate'))) notFound();
  const [jobCard, estimate, payments, auditTrail, organisation] = await orNotFound(Promise.all([
    getJobCard(id),
    getJobCardEstimate(id),
    getJobCardPayments(id),
    getJobCardAuditTrail(id),
    getOrganisation(),
  ]));
  if (!jobCard || !estimate || !organisation) notFound();
  // Stage 5: the estimate as it stood before "Prepare the invoice" first changed it, marked "Original estimate".
  // The customer's copy too, until the invoice is issued: the customer is given only what they were sent.
  const customerCopyKept = variant === 'client' && !(await getJobCardInvoice(id).catch(() => null));
  const original = version === 'original' || customerCopyKept
    ? await prisma.estimateSnapshot.findUnique({ where: { estimateId_kind: { estimateId: estimate.id, kind: 'ORIGINAL' } } })
    : null;
  if (version === 'original' && !original) notFound();
  if (!original && estimate.status !== 'MANAGER_APPROVED') notFound();
  const proforma = !original && variant === 'proforma';
  // The proforma is drawn from the approved estimate: only once the customer approved it, and until the tax invoice is issued.
  if (proforma && (jobCard.customer.customerType !== 'ORGANIZATION' || !wentAhead(estimate) || (await getJobCardInvoice(id).catch(() => null)))) notFound();

  // Money returned on this job: the printed paid figure and balance are payments less refunds.
  const refunded = (await prisma.refund.findMany({ where: { jobCardId: id }, select: { amount: true } })).reduce((sum: number, r: { amount: unknown }) => sum + Number(r.amount), 0);
  const vehicleDescription = [jobCard.vehicle.make, jobCard.vehicle.model].filter(Boolean).join(' ') || 'Vehicle';
  const portalUrl = portalBaseUrl();
  // The same figures as the estimate email, its PDF and every payment check.
  const totals = original
    ? { lineDiscounts: 0, discountAmount: Number(original.discountAmount ?? 0), vatRate: Number(original.vatRate), vatAmount: Number(original.vatAmount), total: Number(original.total) }
    : jobCardTotals(estimate, billingOf(jobCard));
  type Kept = { type: string; description: string; quantity: number; unitOfMeasure: string | null; unitPrice: number | null; amount: number | null; billTo: string; section: string | null };
  const keptLines = original ? (original.lines as unknown as Kept[]) : null;
  // Phase 3: the Terms of the version the estimate was sent with.
  const terms = await termsOfEstimate(estimate.id);

  return (
    <EstimatePrintDocument
      isOrgCopy={variant !== 'client' && !proforma}
      proforma={proforma}
      original={Boolean(original)}
      terms={terms}
      continuedHow={jobCard.continuedWithoutCustomerHow ?? null}
      goAhead={goAheadHow(estimate)}
      started={jobCard.workStartedAt ? (goAheadHow(estimate) === 'payment' ? 'payment' : 'yes') : null}
      organisation={organisation}
      branch={jobCard.branch}
      logoUrl={`${portalUrl}/images/logo/logo.png`}
      kindLabel="Job Card"
      referenceNumber={jobCard.jobNumber}
      customer={{ name: customerName(jobCard.customer, reveal), address: mayContact ? jobCard.customer.address : null, phone: mayContact ? jobCard.customer.phone : null, email: mayContact ? jobCard.customer.email : null }}
      vehicle={{
        summary: [jobCard.vehicle.year, jobCard.vehicle.make, jobCard.vehicle.model, jobCard.vehicle.engineType].filter(Boolean).join(' ') || 'No vehicle details on file',
        plateNumber: vehicleTag(jobCard.vehicle, reveal),
        chassisNumber: jobCard.vehicle.chassisNumber,
        mileageKm: jobCard.mileageAtCheckIn,
      }}
      requestsTitle="Reported Complaints"
      requests={jobCard.complaints.map((c: (typeof jobCard.complaints)[number]) => c.description)}
      people={{
        technician: ((jobCard as { technicianAcceptanceStatus?: string | null }).technicianAcceptanceStatus === 'ACCEPTED' ? jobCard.assignedTechnician?.fullName : null) ?? null,
        supervisor: jobCard.supervisor?.fullName ?? null,
        department: jobCard.department?.name ?? null,
        openedBy: jobCard.createdBy?.fullName ?? null,
        openedAt: new Date(jobCard.createdAt),
      }}
      approvals={{
        validatedBy: estimate.approvedBy?.fullName ?? null,
        validatedAt: estimate.approvedAt ? new Date(estimate.approvedAt) : null,
        managerApprovedBy: estimate.managerApprovedBy?.fullName ?? null,
        managerApprovedAt: estimate.managerApprovedAt ? new Date(estimate.managerApprovedAt) : null,
        customerNotifiedAt: estimate.customerNotifiedAt ? new Date(estimate.customerNotifiedAt) : null,
      }}
      lines={keptLines ? keptLines.map((l, i) => ({
        id: `original-${i}`, description: l.description, typeKey: l.type, typeLabel: TYPE_LABEL[l.type] ?? l.type, quantity: Number(l.quantity),
        unitOfMeasure: l.unitOfMeasure, unitPrice: l.unitPrice, amount: l.amount, enteredBy: null, billTo: l.billTo as never, section: l.section,
      })) : estimate.lineItems.map((l: (typeof estimate.lineItems)[number]) => ({
        id: l.id,
        description: l.description,
        typeKey: l.type,
        typeLabel: TYPE_LABEL[l.type] ?? l.type,
        quantity: Number(l.quantity),
        unitOfMeasure: l.unitOfMeasure,
        unitPrice: l.unitPrice !== null ? Number(l.unitPrice) : null,
        amount: l.amount !== null ? Number(l.amount) : null,
        enteredBy: l.enteredBy?.fullName ?? null,
        billTo: l.billTo,
        section: l.section,
      }))}
      billing={{ lineDiscounts: totals.lineDiscounts, discountAmount: totals.discountAmount, discountReason: original ? original.discountReason : estimate.discountReason, vatRate: totals.vatRate, vatAmount: totals.vatAmount, total: totals.total }}
      typeOrder={TYPE_ORDER}
      typeLabels={TYPE_LABEL}
      refunded={refunded}
      credited={await creditedOnJobCard(id)}
      payments={original ? [] : payments.map((p: (typeof payments)[number]) => ({
        id: p.id,
        recordedAt: new Date(p.recordedAt),
        method: p.method,
        amount: Number(p.amount),
        recordedBy: p.recordedBy.fullName,
        notes: p.notes,
      }))}
      auditEntries={auditTrail
        // Stage 5: a payment that went ahead reads as such, never as the customer's approval (older entries too).
        .map((e: (typeof auditTrail)[number]) => ({ ...e, action: historyActionOf(e) }))
        .filter((e: (typeof auditTrail)[number]) => isEstimateAuditAction(e.action))
        .sort((a: (typeof auditTrail)[number], b: (typeof auditTrail)[number]) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())}
      bank={await bankDetailsFor(jobCard.branchId)}
      minimumDepositFraction={depositFractionFor(billingOf(jobCard), jobCard.customer.customerType)}
      paymentReference={[jobCard.jobNumber, vehicleDescription, vehicleTag(jobCard.vehicle, reveal)].filter(Boolean).join(' — ')}
    />
  );
}
