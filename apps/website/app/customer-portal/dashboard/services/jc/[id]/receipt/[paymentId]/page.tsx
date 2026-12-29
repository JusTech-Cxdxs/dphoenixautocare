import { notFound } from 'next/navigation';
import { titledName } from '@ejo/utils/customer-name';
import { prisma, vehicleAsKnownBy } from '@ejo/database';
import { jobTotalAt, receiptFigures, shownToCustomer } from '@ejo/utils/billing';
import { requireCustomer } from '@/lib/customer-portal/session';
import { fmtDateTime, naira, num } from '@/lib/customer-portal/format';
import { BackLink } from '@/components/customer/ui';
import { PrintButton } from '@/components/customer/PrintButton';
import { TermsBlock } from '@/components/customer/TermsBlock';
import { termsForVersion } from '@/lib/document-terms';

export const metadata = { title: 'Receipt' };

const METHOD: Record<string, string> = { CASH: 'Cash', BANK_TRANSFER: 'Bank transfer', CUSTOMER_CREDIT: 'Your credit from another job' };
const PRINT_ONLY_RECEIPT = '@media print { body * { visibility: hidden; } #customer-receipt, #customer-receipt * { visibility: visible; } #customer-receipt { position: absolute; inset: 0 auto auto 0; width: 100%; box-shadow: none; border: 0; } }';

/**
 * The receipt for one payment on one of the customer's own Job Cards (a
 * part-payment or the last one), to view, print or save as a PDF. Found by
 * the payment id, the Job Card id AND the signed-in customer: anyone
 * else's is "not found". Payments recorded before receipts existed have
 * no receipt number and no receipt page.
 */
export default async function CustomerReceiptPage({ params }: { params: Promise<{ id: string; paymentId: string }> }) {
  const me = await requireCustomer();
  const { id, paymentId } = await params;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || !/^[A-Za-z0-9_-]{1,64}$/.test(paymentId)) notFound();
  const pay = await prisma.payment.findFirst({
    where: { id: paymentId, jobCardId: id, receiptNumber: { not: null }, jobCard: { customerId: me.id } },
    select: {
      receiptNumber: true, amount: true, method: true, recordedAt: true, termsVersion: true,
      jobCard: {
        select: {
          jobNumber: true,
          vehicle: { select: { id: true, make: true, model: true, year: true, plateNumber: true, workshopNumber: true } },
          branch: { select: { name: true, address: true, businessUnit: { select: { organisation: { select: { name: true, legalName: true, hqAddress: true, rcNumber: true, hotlines: true, email: true, vatEnabled: true, vatRate: true } } } } } },
          payments: { select: { id: true, amount: true, recordedAt: true } },
          refunds: { select: { amount: true, recordedAt: true } },
          // Only what the customer pays counts; each approved revision keeps the lines it replaced.
          estimate: { select: { customerNotifiedAt: true, discountAmount: true, vatRate: true, lineItems: { where: { billTo: 'CUSTOMER' }, select: { amount: true, discountAmount: true } }, snapshots: { where: { kind: 'ORIGINAL' }, select: { kind: true, lines: true, discountAmount: true, vatRate: true } }, revisions: { where: { status: 'APPROVED' }, select: { customerApprovedAt: true, before: true } } } },
          invoice: { select: { invoiceNumber: true, total: true, issuedAt: true, creditNotes: { where: { status: 'APPROVED' }, orderBy: { decidedAt: 'asc' }, select: { creditNoteNumber: true, amount: true, decidedAt: true } } } },
        },
      },
    },
  });
  if (!pay?.jobCard) notFound();
  const jc = pay.jobCard;
  const org = jc.branch.businessUnit.organisation;
  // A receipt is a record of one moment: the money as it stood when this payment was recorded (the one
  // rule in @ejo/utils/billing, as on the receipt's PDF, its email and WhatsApp). Later payments, refunds
  // and credit notes are not on it.
  const at = pay.recordedAt;
  const invoiced = Boolean(jc.invoice && jc.invoice.issuedAt.getTime() <= at.getTime());
  const notes = (jc.invoice?.creditNotes ?? []).filter((c) => c.decidedAt && c.decidedAt.getTime() <= at.getTime());
  const priced = Boolean(jc.estimate?.customerNotifiedAt) || invoiced;
  // Stage 5: before the invoice, the estimate the customer was sent (never the half-prepared invoice), as on the staff receipt.
  const shown = jc.estimate && !invoiced ? shownToCustomer(jc.estimate, { snapshots: jc.estimate.snapshots, invoiced: false, customerOnly: true }) : null;
  const total = jobTotalAt({ at, estimate: shown ?? jc.estimate, vat: org, revisions: shown?.kept ? [] : (jc.estimate?.revisions ?? []), invoice: jc.invoice });
  const m = receiptFigures({ at, total, payments: jc.payments, refunds: jc.refunds, creditNotes: notes });
  const paidToDate = m.paidToDate;
  const left = priced ? m.balance : null;
  // Extra A: a car the customer has since sold, as they knew it.
  const v = await vehicleAsKnownBy(prisma, me.id, jc.vehicle);
  const billTo = me.customerType === 'ORGANIZATION' && me.companyName ? me.companyName : titledName(me);
  const row = 'flex justify-between gap-3 py-1';

  return (
    <div className="space-y-4">
      <style>{PRINT_ONLY_RECEIPT}</style>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <BackLink href={`/customer-portal/dashboard/services/jc/${id}`}>Back to your job</BackLink>
        <PrintButton />
      </div>
      <article id="customer-receipt" data-testid="customer-receipt" className="mx-auto max-w-2xl rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-white p-6 text-[#0F172A] sm:p-10">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-[#D6890B] pb-4">
          <div>
            <p className="text-2xl font-extrabold">{org.name}</p>
            {org.legalName && org.legalName !== org.name ? <p className="text-sm font-semibold">{org.legalName}</p> : null}
            {org.hqAddress ? <p className="text-xs text-[#475569]">{org.hqAddress}</p> : null}
            <p className="text-xs text-[#475569]">{[org.rcNumber ? `RC Number: ${org.rcNumber}` : null, org.hotlines.join(' | ') || null, org.email].filter(Boolean).join(' · ')}</p>
            <p className="mt-1 text-xs text-[#475569]">{[jc.branch.name, jc.branch.address].filter(Boolean).join(' — ')}</p>
          </div>
          <div className="text-right">
            <p className="text-lg font-bold text-[#0A1628]">Receipt</p>
            <p className="font-mono text-sm">{pay.receiptNumber}</p>
            <p className="text-xs text-[#475569]">{fmtDateTime(pay.recordedAt)}</p>
          </div>
        </header>

        <dl className="mt-5 grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">
          <div><dt className="text-[10px] font-semibold tracking-wide text-[#94A3B8]">RECEIVED FROM</dt><dd className="font-semibold">{billTo}</dd></div>
          <div><dt className="text-[10px] font-semibold tracking-wide text-[#94A3B8]">JOB CARD</dt><dd className="font-semibold">{jc.jobNumber}</dd>{jc.invoice ? <dd className="text-xs text-[#475569]">Invoice {jc.invoice.invoiceNumber}</dd> : null}</div>
          <div><dt className="text-[10px] font-semibold tracking-wide text-[#94A3B8]">VEHICLE</dt><dd className="font-semibold">{[v.year, v.make, v.model].filter(Boolean).join(' ') || 'Your vehicle'}{v.plateNumber ?? v.workshopNumber ? ` (${v.plateNumber ?? v.workshopNumber})` : ''}</dd></div>
          <div><dt className="text-[10px] font-semibold tracking-wide text-[#94A3B8]">PAID BY</dt><dd className="font-semibold">{METHOD[String(pay.method)] ?? String(pay.method)}</dd></div>
        </dl>

        <dl className="ml-auto mt-6 max-w-xs text-sm">
          <div className={`${row} text-base font-bold`}><dt>Amount received</dt><dd className="tabular-nums" data-testid="receipt-amount">{naira(num(pay.amount))}</dd></div>
          {priced ? <div className={row}><dt className="text-[#475569]">{invoiced ? 'Invoice total' : 'Estimate total'}</dt><dd className="tabular-nums">{naira(m.total)}</dd></div> : null}
          {notes.map((c) => <div key={c.creditNoteNumber ?? String(c.decidedAt)} className={row} data-testid="receipt-credit-note"><dt className="text-[#475569]">Credit note {c.creditNoteNumber}</dt><dd className="tabular-nums">−{naira(num(c.amount))}</dd></div>)}
          <div className={row}><dt className="text-[#475569]">Paid to date</dt><dd className="tabular-nums">{naira(paidToDate)}</dd></div>
          {left !== null ? <div className={`${row} border-t border-[#E2E8F0] font-bold`}><dt>Balance after this payment</dt><dd className="tabular-nums" data-testid="receipt-balance">{naira(left)}</dd></div> : null}
        </dl>
        {left === 0 ? <p className="mt-3 text-right text-2xl font-extrabold tracking-[0.3em] text-[#15803D]" data-testid="receipt-paid">PAID</p> : null}

        {/* Phase 3: the Terms of the version the receipt was issued with. */}
        <TermsBlock paper terms={await termsForVersion(me.organisationId, pay.termsVersion)} />

        <footer className="mt-8 text-center">
          <p className="font-bold text-[#0A1628]">Thank you for your payment.</p>
          <div className="mx-auto mt-2 w-40 border-t-2 border-[#D6890B]" />
        </footer>
      </article>
    </div>
  );
}
