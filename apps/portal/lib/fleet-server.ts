import { canRevealPrivate } from '@/lib/private-customers';
import { prisma } from '@ejo/database';
import { billingOf, ESTIMATE_TOTALS_SELECT, JOB_CARD_BILLING_SELECT, jobCardTotals } from '@/lib/estimate-billing';
import { shownToCustomer, type KeptOriginal } from '@ejo/utils/billing';
import { KEPT_ORIGINAL_SELECT } from '@/lib/receipt-money';
import { loadServiceTracking } from '@/lib/vehicle-service-cycle';
import { isOpenJob } from '@/lib/crm';
import { DIRECT_LABEL } from '@/lib/direct-invoice-core';
import type { FleetJob, FleetService, FleetVehicle, PastInvoice } from '@/lib/fleet';

/**
 * What the Fleet area reads for a set of client companies, in a handful of
 * queries however many fleets there are. The caller has already fenced the
 * customers to the person's own organisation and decided the branches in
 * reach (lib/actions/fleet.ts); nothing here checks who is asking.
 */
export type FleetData = { vehicles: FleetVehicle[]; services: FleetService[]; jobs: FleetJob[]; past: PastInvoice[] };

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
/** A date-only day counts at midday Lagos time (never the evening before in UTC). */
const midday = (d: Date) => new Date(`${d.toISOString().slice(0, 10)}T12:00:00+01:00`);
const short = (s: string | null | undefined, max = 120) => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

export async function loadFleetData(customerIds: string[], organisationId: string, reach: { branchId?: string | { in: string[] } }): Promise<Map<string, FleetData>> {
  const out = new Map<string, FleetData>(customerIds.map((id) => [id, { vehicles: [], services: [], jobs: [], past: [] }]));
  if (customerIds.length === 0) return out;
  const branchId = typeof reach.branchId === 'string' ? reach.branchId : null;
  const [vehicles, cards, pastJobs, pastInvoices] = await Promise.all([
    prisma.customerVehicle.findMany({
      where: { customerId: { in: customerIds } },
      orderBy: { createdAt: 'asc' },
      select: { id: true, customerId: true, plateNumber: true, make: true, model: true, year: true, mileage: true },
    }),
    prisma.jobCard.findMany({
      where: { customerId: { in: customerIds }, ...reach },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, jobNumber: true, status: true, vehicleId: true, customerId: true, createdAt: true, completedAt: true, checkedOutAt: true, closedAt: true,
        isService: true, mileageAtCheckIn: true, complaint: true, directInvoice: true,
        complaints: { orderBy: { sequenceNumber: 'asc' }, take: 3, select: { description: true } },
        branch: JOB_CARD_BILLING_SELECT.branch,
        cancellationRequests: { where: { status: 'APPROVED' }, orderBy: { decidedAt: 'desc' }, take: 1, select: { decidedAt: true } },
        // Stage 5: before the invoice is issued the fleet is told only what it was last sent (never the half-prepared lines).
        estimate: { select: { ...ESTIMATE_TOTALS_SELECT, snapshots: KEPT_ORIGINAL_SELECT } },
        payments: { select: { amount: true, recordedAt: true, method: true } },
        refunds: { select: { amount: true, recordedAt: true, method: true } },
        invoice: { select: { invoiceNumber: true, total: true, creditNotes: { where: { status: 'APPROVED' }, select: { amount: true } } } },
      },
    }),
    // Jobs from the system used before (read-only history).
    prisma.historicalJob.findMany({
      where: { customerId: { in: customerIds }, organisationId, voidedAt: null, status: 'CLOSED', ...(branchId ? { branchId } : {}) },
      orderBy: { openedAt: 'desc' },
      take: 5000,
      select: { id: true, customerId: true, jobNumber: true, kind: true, openedAt: true, completedAt: true, mileage: true, vehicleId: true, description: true, workDone: true, totalAmount: true },
    }),
    // Invoices from the system used before: spend on their date.
    prisma.historicalInvoice.findMany({
      where: { customerId: { in: customerIds }, organisationId, voidedAt: null, ...(branchId ? { branchId } : {}) },
      orderBy: { invoiceDate: 'desc' },
      take: 5000,
      select: { id: true, customerId: true, invoiceNumber: true, invoiceDate: true, amount: true, vehicleId: true },
    }),
  ]);

  const ownerOf = new Map<string, string>();
  for (const v of vehicles) {
    ownerOf.set(v.id, v.customerId);
    out.get(v.customerId)?.vehicles.push({ id: v.id, plateNumber: v.plateNumber, make: v.make, model: v.model, year: v.year, mileage: v.mileage });
  }
  for (const j of cards) {
    const cancelledAt = j.cancellationRequests[0]?.decidedAt;
    const cancelled = j.status === 'CANCELLED' || Boolean(cancelledAt && (!j.completedAt || +new Date(cancelledAt) > +new Date(j.completedAt)));
    out.get(j.customerId)?.jobs.push({
      // Phase 5: a direct invoice by its invoice number; in spend and owed, never a visit or a job counted (lib/fleet).
      id: j.id, number: j.directInvoice ? (j.invoice?.invoiceNumber ?? j.jobNumber) : j.jobNumber, source: 'JOB_CARD', vehicleId: j.vehicleId, openedAt: j.createdAt, direct: j.directInvoice,
      finishedAt: cancelled ? null : j.completedAt ?? j.checkedOutAt ?? j.closedAt ?? null,
      status: j.status, open: isOpenJob('JC', j.status), cancelled, service: j.isService, mileage: j.mileageAtCheckIn,
      summary: j.directInvoice ? DIRECT_LABEL : short(j.complaints.map((c: { description: string }) => c.description).join('; ') || j.complaint) || (j.isService ? 'Service' : 'Repair'),
      billed: jobCardTotals(j.estimate ? shownToCustomer(j.estimate, { snapshots: j.estimate.snapshots as KeptOriginal[], invoiced: Boolean(j.invoice) }) : null, billingOf(j)).total,
      // Row 18: the customer's credit moved between their jobs pays the job but is no money collected.
      payments: j.payments.map((p: { amount: unknown; recordedAt: Date; method: string }) => ({ at: p.recordedAt, amount: num(p.amount), credit: p.method === 'CUSTOMER_CREDIT' })),
      refunds: j.refunds.map((p: { amount: unknown; recordedAt: Date; method: string }) => ({ at: p.recordedAt, amount: num(p.amount), credit: p.method === 'CUSTOMER_CREDIT' })),
      invoice: j.invoice ? { total: num(j.invoice.total), credited: j.invoice.creditNotes.reduce((s: number, c: { amount: unknown }) => s + num(c.amount), 0) } : null,
    });
  }
  for (const j of pastJobs) {
    out.get(j.customerId)?.jobs.push({
      id: j.id, number: j.jobNumber, source: 'PAST', vehicleId: j.vehicleId, openedAt: midday(j.openedAt), finishedAt: midday(j.completedAt ?? j.openedAt),
      status: 'CLOSED', open: false, cancelled: false, service: j.kind === 'SERVICE', mileage: j.mileage,
      summary: short(j.workDone || j.description) || (j.kind === 'SERVICE' ? 'Service' : 'Repair'),
      billed: num(j.totalAmount), payments: [], refunds: [],
    });
  }
  for (const i of pastInvoices) out.get(i.customerId)?.past.push({ id: i.id, number: i.invoiceNumber, at: midday(i.invoiceDate), amount: num(i.amount), vehicleId: i.vehicleId });

  // Each vehicle's service position: the same reading as the vehicle's own page and the reminders.
  const tracked = vehicles.length ? await loadServiceTracking({ vehicleIds: vehicles.map((v: { id: string }) => v.id) }, await canRevealPrivate()) : [];
  for (const t of tracked) {
    const owner = ownerOf.get(t.vehicleId);
    if (!owner) continue;
    out.get(owner)?.services.push({
      vehicleId: t.vehicleId, lastServiceDate: t.lastService.date, lastServiceMileage: t.lastService.mileage, lastServiceNumber: t.lastService.serviceNumber,
      nextDueDate: t.nextServiceDueDate, nextDueOdometer: t.nextServiceDueOdometer, status: t.status, kmRemaining: t.kmRemaining, daysRemaining: t.daysRemaining,
    });
  }
  for (const d of out.values()) d.jobs.sort((a, b) => +b.openedAt - +a.openedAt);
  return out;
}
