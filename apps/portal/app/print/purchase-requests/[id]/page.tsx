import { notFound } from 'next/navigation';
import { printGuard } from '@/lib/authz/print-guard';
import { PURCHASE_REQUEST_KEYS } from '@/lib/authz/catalogue';
import { orNotFound } from '@/lib/or-not-found';
import { prisma } from '@ejo/database';
import { portalBaseUrl } from '@/lib/portal-url';
import { getPurchaseRequest } from '@/lib/actions/purchase-requests';
import { getOrganisation } from '@/lib/actions/organisation';
import { purchaseTypeLabel } from '@/lib/purchase-requests/rules';
import { DocumentHeader, DocumentFooter } from '@/components/print/DocumentHeader';
import { PrintOnLoad } from '@/components/print/PrintOnLoad';
import { formatDateTime } from '@/lib/utils/format-date';
import { nairaText } from '@/lib/whatsapp-messages';

export const metadata = { title: 'Purchase Slip' };

/** A label above its value. */
function Field({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div>
      <div style={{ fontSize: '10px', color: '#94A3B8', fontWeight: 600, letterSpacing: '0.02em' }}>{label}</div>
      <div style={{ fontSize: '13px', fontWeight: 600, color: '#0F172A', marginTop: '1px' }} data-testid={testId}>{value}</div>
    </div>
  );
}

function Signature({ label, name }: { label: string; name: string | null }) {
  return (
    <div style={{ flex: '1 1 30%', minWidth: '180px' }}>
      <div style={{ height: '40px' }} />
      <div style={{ borderTop: '1px solid #0F172A', paddingTop: '6px' }}>
        <div style={{ fontSize: '11px', color: '#475569' }}>{label}</div>
        <div style={{ fontSize: '13px', fontWeight: 600, color: '#0F172A', marginTop: '2px' }}>{name ?? ''}</div>
        <div style={{ fontSize: '10px', color: '#94A3B8', marginTop: '10px' }}>Signature and date</div>
      </div>
    </div>
  );
}

/**
 * The Purchase Slip (staff only, kept by the workshop): the cash given for a
 * part bought outside or an outside job: the Job Card, the item, the amount,
 * who collected it and who approved it, with lines to sign. Printed once the
 * cash has been given.
 */
export default async function PurchaseSlipPage({ params }: { params: Promise<{ id: string }> }) {
  // Those who work Purchase Requests (never a technician, never a customer); the request itself checks the job is theirs to see.
  const refused = await printGuard({ any: PURCHASE_REQUEST_KEYS }, '/print/purchase-requests');
  if (refused) return refused;
  const { id } = await params;
  const [data, organisation] = await orNotFound(Promise.all([getPurchaseRequest(id), getOrganisation()]));
  if (!data || !organisation) notFound();
  const { r } = data;
  if (r.status !== 'DISBURSED' || r.cashGiven === null) notFound();
  const branch = await prisma.branch.findUnique({ where: { id: r.branchId }, select: { name: true, address: true, email: true, hotlines: true } });
  if (!branch) notFound();

  return (
    <div style={{ maxWidth: '780px', margin: '0 auto', padding: '32px 24px', fontFamily: 'Arial, Helvetica, sans-serif', color: '#0F172A' }} data-testid="purchase-slip">
      <PrintOnLoad />
      <DocumentHeader organisation={organisation} branch={branch} logoUrl={`${portalBaseUrl()}/images/logo/logo.png`} documentTitle="Purchase Slip" referenceNumber={r.referenceNumber} statusLabel="Cash given" accentColor="#D6890B" />

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px 24px', marginTop: '20px' }}>
        <Field label={r.job.direct ? 'INVOICE NO. (DIRECT INVOICE)' : 'JOB CARD NO.'} value={r.job.ref} testId="slip-job" />
        <Field label="VEHICLE" value={[r.job.plate, r.job.vehicle].filter(Boolean).join(' · ') || '—'} />
        <Field label="ITEM" value={`${purchaseTypeLabel(r.purchaseType)}: ${r.description}`} testId="slip-item" />
        <Field label="AMOUNT GIVEN" value={nairaText(r.cashGiven)} testId="slip-amount" />
        <Field label="HOW" value={`${r.method ?? 'Cash'}${r.reference ? ` (${r.reference})` : ''}`} />
        <Field label="DATE GIVEN" value={r.givenAt ? formatDateTime(r.givenAt) : '—'} />
        <Field label="COLLECTED BY" value={r.collectedByName ?? '—'} testId="slip-collector" />
        <Field label="GIVEN BY" value={r.givenBy ?? '—'} />
        <Field label="APPROVED BY" value={r.approvedBy ?? '—'} testId="slip-approver" />
      </div>

      <p style={{ fontSize: '11px', color: '#475569', marginTop: '20px' }}>
        The collector brings back the receipt and any change. The purchase is retired against this slip.
      </p>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '24px', marginTop: '36px' }}>
        <Signature label="Collected by" name={r.collectedByName} />
        <Signature label="Given by" name={r.givenBy} />
        <Signature label="Approved by (the MD)" name={r.approvedBy} />
      </div>

      <DocumentFooter organisation={organisation} />
    </div>
  );
}
