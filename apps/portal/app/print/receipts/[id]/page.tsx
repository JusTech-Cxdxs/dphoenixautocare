import { paymentMethodLabel } from '@ejo/utils/billing';
import { printGuard } from '@/lib/authz/print-guard';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { canRevealPrivate } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { portalBaseUrl } from '@/lib/portal-url';
import { notFound } from 'next/navigation';
import { getReceipt } from '@/lib/actions/invoices';
import { getOrganisation } from '@/lib/actions/organisation';
import { billingOf } from '@/lib/estimate-billing';
import { receiptMoney } from '@/lib/receipt-money';
import { DocumentHeader, SignatureBlock, DocumentFooter } from '@/components/print/DocumentHeader';
import { DocumentTermsBlock } from '@/components/print/DocumentTerms';
import { termsOfPayment } from '@/lib/document-terms';
import { PrintOnLoad } from '@/components/print/PrintOnLoad';
import { formatDateTime } from '@/lib/utils/format-date';
import { orNotFound } from '@/lib/or-not-found';

function naira(n: number): string {
  return `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div style={{ fontSize: '10px', color: '#94A3B8', fontWeight: 600, letterSpacing: '0.02em' }}>{label}</div>
      <div style={{ fontSize: '13px', fontWeight: 600, color: '#0F172A', marginTop: '1px' }}>{value}</div>
    </div>
  );
}

/**
 * The customer's receipt for one Job Card payment (RCT-number), on the
 * letterhead: what was paid, how, who received it, and what is still due
 * after it, as it stood then (lib/receipt-money): the total, credit notes
 * approved by then, payments up to and including this one, refunds by then.
 */
export default async function PrintReceiptPage({ params }: { params: Promise<{ id: string }> }) {
  const refused = await printGuard({ all: ['workshop.job_card.money'] }, '/print/receipts');
  if (refused) return refused;
  const reveal = await canRevealPrivate();
  const { id } = await params;
  const [payment, organisation] = await orNotFound(Promise.all([getReceipt(id), getOrganisation()]));
  if (!payment?.jobCard || !organisation) notFound();
  const jc = payment.jobCard;
  // As it stood when this payment was recorded (lib/receipt-money), like the PDF, the emails and the client portal.
  const m = receiptMoney({ ...jc, vat: billingOf(jc) }, new Date(payment.recordedAt));
  const balanceAfter = m.balance;
  const payerName = jc.customer.customerType === 'ORGANIZATION' && jc.customer.customerCompany?.companyName ? jc.customer.customerCompany.companyName : customerName(jc.customer, reveal);
  const vehicle = [jc.vehicle.make, jc.vehicle.model].filter(Boolean).join(' ') || 'Vehicle';

  return (
    <div style={{ maxWidth: '780px', margin: '0 auto', padding: '32px 24px', fontFamily: 'Arial, Helvetica, sans-serif', color: '#0F172A' }}>
      <PrintOnLoad />
      <DocumentHeader
        organisation={organisation}
        branch={jc.branch}
        logoUrl={`${portalBaseUrl()}/images/logo/logo.png`}
        documentTitle="Payment Receipt"
        referenceNumber={payment.receiptNumber!}
        statusLabel={balanceAfter > 0 ? 'Part payment' : 'Paid in full'}
        accentColor="#D6890B"
      />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px 24px', marginTop: '20px' }}>
        <Field label="RECEIPT NO." value={payment.receiptNumber!} />
        <Field label="DATE" value={formatDateTime(new Date(payment.recordedAt))} />
        <Field label="RECEIVED FROM" value={payerName} />
        <Field label="JOB CARD" value={jc.jobNumber} />
        <Field label="VEHICLE" value={[vehicle, vehicleTag(jc.vehicle, reveal)].filter(Boolean).join(' · ')} />
        <Field label="PAID BY" value={paymentMethodLabel(payment.method)} />
        {payment.notes ? <Field label="REFERENCE / NOTE" value={payment.notes} /> : null}
        <Field label="RECEIVED BY" value={payment.recordedBy.fullName} />
      </div>

      <div style={{ marginTop: '20px', border: '1.5px solid #0F172A', borderRadius: '8px', padding: '12px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ fontSize: '11px', fontWeight: 700, color: '#475569', letterSpacing: '0.03em' }}>AMOUNT RECEIVED</div>
        <div style={{ fontSize: '20px', fontWeight: 800 }}>{naira(Number(payment.amount))}</div>
      </div>

      <table role="presentation" style={{ width: '100%', borderCollapse: 'collapse', marginTop: '16px', fontSize: '12px' }}>
        <tbody>
          <tr>
            <td style={{ padding: '4px 0', color: '#475569', width: '60%' }}>{m.totalLabel}</td>
            <td style={{ padding: '4px 0', textAlign: 'right', fontWeight: 700 }}>{naira(m.total)}</td>
          </tr>
          {m.credits.map((c) => (
            <tr key={c.number}>
              <td style={{ padding: '4px 0', color: '#475569' }}>Credit note {c.number}</td>
              <td style={{ padding: '4px 0', textAlign: 'right', fontWeight: 700 }}>−{naira(c.amount)}</td>
            </tr>
          ))}
          <tr>
            <td style={{ padding: '4px 0', color: '#475569' }}>Paid up to and including this receipt</td>
            <td style={{ padding: '4px 0', textAlign: 'right', fontWeight: 700 }}>{naira(m.paidToDate)}</td>
          </tr>
          <tr style={{ borderTop: '1.5px solid #0F172A' }}>
            <td style={{ padding: '6px 0', fontWeight: 700 }}>Balance after this payment</td>
            <td style={{ padding: '6px 0', textAlign: 'right', fontWeight: 700 }}>{naira(balanceAfter)}</td>
          </tr>
        </tbody>
      </table>

      <SignatureBlock issuerLabel="Received By (Finance)" issuerName={payment.recordedBy.fullName} collectorLabel="Paid By" collectorName={payerName} />
      <div style={{ marginTop: '20px', textAlign: 'center' }}>
        <div style={{ fontSize: '12px', fontWeight: 700, color: '#0A1628' }}>Thank you for choosing {organisation.name}.</div>
        <div style={{ borderTop: '2px solid #D6890B', width: '120px', margin: '6px auto 0' }} />
      </div>
      <DocumentTermsBlock terms={await termsOfPayment(payment.id)} />
      <DocumentFooter organisation={organisation} />
    </div>
  );
}
