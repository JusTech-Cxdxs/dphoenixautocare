import { notFound } from 'next/navigation';
import { prisma, vehicleAsKnownBy } from '@ejo/database';
import { requireCustomer } from '@/lib/customer-portal/session';
import { customerEstimateLines, estimateSentFigures, jobCardEstimateSelect, jobCardItem, jobCardItemSelect } from '@/lib/customer-portal/data';
import { ServiceDetail } from '@/components/customer/ServiceDetail';
import { CheckInRecord } from '@/components/customer/CheckInRecord';
import { customerCheckIn, customerWorkPhotos } from '@/lib/customer-portal/check-in';
import { WorkPhotos } from '@/components/customer/WorkPhotos';
import { waitingRevisionFor } from '@/lib/estimate-revision-core';
import { RevisionToApprove } from '@/components/RevisionToApprove';
import { VisitDocuments } from '@/components/customer/VisitDocuments';
import { CheckInTicks } from '@/components/customer/CheckInTicks';
import { customerTicks } from '@/lib/customer-portal/ticks';
import { estimateTerms } from '@/lib/document-terms';

export const metadata = { title: 'Job card' };

const branchSelect = { name: true, address: true, hotlines: true, email: true, bankName: true, bankAccountName: true, bankAccountNumber: true } as const;

/**
 * One Job Card. Found by id AND the signed-in customer's id — someone
 * else's Job Card is "not found". The estimate shows only once the
 * customer has been notified of it, and only the lines billed to the
 * customer. No internal notes, diagnosis, costs or staff names.
 */
export default async function JobCardPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await requireCustomer();
  const { id } = await params;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) notFound();
  const jc = await prisma.jobCard.findFirst({
    where: { id, customerId: me.id },
    select: {
      ...jobCardItemSelect,
      complaint: true,
      mileageAtCheckIn: true,
      complaints: { orderBy: { sequenceNumber: 'asc' }, select: { description: true } },
      // With the service interval, for a service Job Card's next-service point.
      branch: { select: { ...branchSelect, businessUnit: jobCardItemSelect.branch.select.businessUnit } },
      estimate: { select: jobCardEstimateSelect },
      warranties: { where: { customerId: me.id }, select: { id: true, warrantyNumber: true, subjectDescription: true, endsAt: true, status: true } },
    },
  });
  if (!jc) notFound();
  // Extra A: a car the customer has since sold, as they knew it (never its new owner's plate).
  jc.vehicle = await vehicleAsKnownBy(prisma, me.id, jc.vehicle);
  const [checkIn, revision, work, sent, ticks, est] = await Promise.all([
    customerCheckIn(jc.id, me.id), waitingRevisionFor(jc.id, me.id), customerWorkPhotos(jc.id, me.id), estimateSentFigures([jc.id]),
    // Phase 3: the check-in tick boxes, and the Terms the estimate was sent with.
    customerTicks(jc.id, me.id), prisma.estimate.findFirst({ where: { jobCardId: jc.id, customerNotifiedAt: { not: null } }, select: { id: true } }),
  ]);
  const terms = est ? await estimateTerms(est.id) : null;
  const item = jobCardItem(jc, new Date(), sent.get(jc.id) ?? null);
  return (
    <div className="space-y-6">
    {revision ? (
      // Stage 4: extra work found, waiting for the customer: only the new items.
      <section className="rounded-2xl border-2 border-[var(--ejo-primary)]/40 bg-[var(--ejo-surface,#fff)] p-5 sm:p-6" data-testid="portal-revision">
        <h2 className="mb-3 text-lg font-bold text-[var(--ejo-text)]">Extra work found: your approval is needed</h2>
        <RevisionToApprove view={revision} revisionId={revision.revisionId} />
      </section>
    ) : null}
    <ServiceDetail
      item={item}
      complaints={jc.complaints.length ? jc.complaints.map((c) => c.description) : jc.complaint ? [jc.complaint] : []}
      lines={customerEstimateLines(jc.estimate)}
      branch={jc.branch ? { name: jc.branch.name, address: jc.branch.address, hotlines: jc.branch.hotlines, email: jc.branch.email, bank: { bankName: jc.branch.bankName, accountName: jc.branch.bankAccountName, accountNumber: jc.branch.bankAccountNumber } } : null}
      mileage={jc.mileageAtCheckIn}
      mayPay={me.customerType !== 'ORGANIZATION'}
      warranties={jc.warranties.map((w) => ({ id: w.id, number: w.warrantyNumber, subject: w.subjectDescription, endsAt: w.endsAt, status: String(w.status) }))}
      terms={terms}
    />
    {ticks.length ? <CheckInTicks jobCardId={jc.id} boxes={ticks} /> : null}
    <VisitDocuments
      jobCardId={jc.id}
      checkIn={Boolean(checkIn)}
      photos={checkIn?.photos.length ?? 0}
      workPhotos={Boolean(work)}
      estimate={item.money.estimateTotal !== null}
      invoice={item.invoice ? item.invoice.number : null}
      receipts={jc.payments.filter((p) => p.receiptNumber).map((p) => ({ id: p.id, number: p.receiptNumber ?? '' }))}
    />
    {checkIn ? <CheckInRecord jobCardId={jc.id} record={checkIn} /> : null}
    {work ? <WorkPhotos jobCardId={jc.id} work={work} /> : null}
    </div>
  );
}
