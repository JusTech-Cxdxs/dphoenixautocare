import { printGuard } from '@/lib/authz/print-guard';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { canRevealPrivate } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { notFound } from 'next/navigation';
import { portalBaseUrl } from '@/lib/portal-url';
import { getJobCard } from '@/lib/actions/workshop';
import { getOrganisation } from '@/lib/actions/organisation';
import { getReleaseView, mayReleaseAsGiven } from '@/lib/actions/release';
import { DocumentHeader, DocumentFooter } from '@/components/print/DocumentHeader';
import { PrintOnLoad } from '@/components/print/PrintOnLoad';
import { formatDateTime } from '@/lib/utils/format-date';
import { nextServiceText, RELEASE_STATEMENT } from '@/lib/workshop/examination';
import { orNotFound } from '@/lib/or-not-found';

const small = { fontSize: '10px', color: '#94A3B8', fontWeight: 600, letterSpacing: '0.02em' } as const;
const heading = { fontSize: '11px', fontWeight: 700, color: '#475569', margin: '14px 0 6px' } as const;
const cell = { padding: '4px 6px', borderBottom: '1px solid #E2E8F0', fontSize: '11.5px', verticalAlign: 'top' } as const;

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div style={small}>{label}</div>
      <div style={{ fontSize: '12px', fontWeight: 600, marginTop: '1px', minHeight: '15px' }}>{value || '—'}</div>
    </div>
  );
}

/**
 * The one-page Authority to Release Vehicle: the job summary, the QC result,
 * the payment status and the inventory returned, the statement, and the
 * signature lines for the technician, QC, the workshop manager and the
 * customer (with the customer's on-screen signature, when there is one).
 */
/**
 * Row 16: exactly what was not checked and what was Not OK; never "Passed" unless it passed. After a release with the
 * check not passed, the list kept on the release at that moment.
 */
function qcWords(v: NonNullable<Awaited<ReturnType<typeof getReleaseView>>>): string {
  if (v.qc.passed) return 'Passed';
  const kept = v.released?.qcExceptions;
  const notChecked = kept ? kept.notChecked : v.qc.notChecked;
  const notOk = kept ? kept.notOk : v.qc.notOkItems;
  const parts = [notChecked.length ? `Not checked: ${notChecked.join(', ')}` : '', notOk.length ? `Not OK: ${notOk.join(', ')}` : ''].filter(Boolean);
  return parts.length ? `Not passed. ${parts.join('. ')}` : 'Not passed';
}

export default async function PrintReleasePage({ params }: { params: Promise<{ id: string }> }) {
  const refused = await printGuard({ all: ['workshop.vehicle.release'] }, '/print/job-cards/release');
  const { id } = await params;
  // Row 27: the staff member the MD gave the right to release prints it too (read now).
  if (refused && !(await mayReleaseAsGiven(id))) return refused;
  const reveal = await canRevealPrivate();
  const [jobCard, organisation] = await orNotFound(Promise.all([getJobCard(id), getOrganisation()]));
  if (!jobCard || !organisation) notFound();
  const v = await orNotFound(getReleaseView(id));
  if (!v) notFound();
  const yn = (code: string) => (v.qc.final[code] === 'YES' ? 'Yes' : v.qc.final[code] === 'NO' ? 'No' : v.qc.final[code] === 'NA' ? 'N/A' : '—');
  const next = v.released ? nextServiceText({ date: v.released.nextServiceDate, km: v.released.nextServiceKm }) : null;

  return (
    <div style={{ maxWidth: '780px', margin: '0 auto', padding: '24px', fontFamily: 'Arial, Helvetica, sans-serif', color: '#0F172A' }}>
      <PrintOnLoad />
      <DocumentHeader
        organisation={organisation}
        branch={jobCard.branch}
        logoUrl={`${portalBaseUrl()}/images/logo/logo.png`}
        documentTitle="Authority to Release Vehicle"
        referenceNumber={v.jobNumber}
        statusLabel={v.released ? 'Released' : v.blockers.length ? 'Not ready' : 'Ready to release'}
        accentColor="#D6890B"
      />

      {/* Only what was recorded: an empty field is left out. */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '8px 18px', marginTop: '14px' }} data-testid="print-fields">
        {([
          ['CUSTOMER (OWNER)', customerName(v.customer, reveal)],
          ['VEHICLE', v.vehicle.description],
          ['REGISTRATION NO.', vehicleTag(v.vehicle, reveal) ?? ''],
          ['VIN', v.vehicle.chassisNumber ?? ''],
          ['MILEAGE IN / OUT (KM)', v.mileageIn != null || v.mileageOut != null ? `${v.mileageIn != null ? v.mileageIn.toLocaleString('en-NG') : '—'} / ${v.mileageOut != null ? v.mileageOut.toLocaleString('en-NG') : '—'}` : ''],
          ['TECHNICIAN', v.technician ?? ''],
        ] as [string, string][]).filter(([, value]) => value.trim()).map(([label, value]) => <Field key={label} label={label} value={value} />)}
      </div>

      <div style={heading}>JOB SUMMARY</div>
      <table role="presentation" style={{ width: '100%', borderCollapse: 'collapse' }}>
        <tbody>
          {v.complaints.length ? <tr><td style={{ ...cell, width: '30%', color: '#475569' }}>Complaint</td><td style={cell}>{v.complaints.join('; ')}</td></tr> : null}
          {v.work.length ? v.work.map((w, i) => (
            <tr key={i}><td style={{ ...cell, width: '30%', color: '#475569' }}>{i === 0 ? 'Work done' : ''}</td><td style={cell}>{w.description}{w.oldPart ? ` · old part: ${w.oldPart} (${w.disposition.toLowerCase()})` : ''}</td></tr>
          )) : <tr><td style={{ ...cell, width: '30%', color: '#475569' }}>Work done</td><td style={cell}>See the job card</td></tr>}
        </tbody>
      </table>

      <div style={heading}>QC RESULT</div>
      <table role="presentation" style={{ width: '100%', borderCollapse: 'collapse' }}>
        <tbody>
          <tr><td style={{ ...cell, width: '30%', color: '#475569' }}>Quality check</td><td style={{ ...cell, fontWeight: 700 }} data-testid="print-qc">{qcWords(v)}{v.qc.by ? ` · by ${v.qc.by}` : ''}{v.qc.at ? ` · ${formatDateTime(new Date(v.qc.at))}` : ''}</td></tr>
          {v.released?.qcOverrideReason ? <tr><td style={{ ...cell, color: '#475569' }}>Released with QC not passed</td><td style={cell} data-testid="print-qc-reason">By the MD. Reason: {v.released.qcOverrideReason}</td></tr> : null}
          <tr><td style={{ ...cell, color: '#475569' }}>Road test</td><td style={cell}>{v.roadTestPerformed === true ? `Performed · ${v.roadTestKm ?? 'Distance not recorded'} km` : v.roadTestPerformed === false ? `Not performed · ${v.roadTestNotPerformedReason ?? 'No reason recorded'}` : 'Not recorded'}</td></tr>
          {yn('f-work-matches') !== '—' ? <tr><td style={{ ...cell, color: '#475569' }}>Work matches the job card</td><td style={cell}>{yn('f-work-matches')}</td></tr> : null}
          {yn('f-complaint-resolved') !== '—' ? <tr><td style={{ ...cell, color: '#475569' }}>Customer complaint resolved</td><td style={cell}>{yn('f-complaint-resolved')}</td></tr> : null}
          {yn('f-old-parts-returned') !== '—' ? <tr><td style={{ ...cell, color: '#475569' }}>Old parts returned</td><td style={cell}>{yn('f-old-parts-returned')}</td></tr> : null}
          <tr><td style={{ ...cell, color: '#475569' }}>Inventory returned</td><td style={cell}>{!v.inventory.checked ? 'Not checked' : v.inventory.differences.length ? `No: ${v.inventory.differences.join(', ')}` : 'Yes, as at check-in'}</td></tr>
          {v.newDamage.found !== null ? <tr><td style={{ ...cell, color: '#475569' }}>New damage</td><td style={cell}>{v.newDamage.found ? `Yes: ${v.newDamage.note ?? ''}` : 'None'}</td></tr> : null}
          <tr><td style={{ ...cell, color: '#475569' }}>Payment</td><td style={{ ...cell, fontWeight: 700 }}>{v.money.text}</td></tr>
          {next ? <tr><td style={{ ...cell, color: '#475569' }}>Next service</td><td style={cell}>{next}</td></tr> : null}
          {v.released ? <tr><td style={{ ...cell, color: '#475569' }}>Released</td><td style={cell}>By {v.released.by}, {formatDateTime(new Date(v.released.at))}, {v.released.byDelegate ? ' (given the right to release by the MD)' : ''}, {v.released.collectedByOwner ? `collected by the owner, ${v.released.collectedByName}` : `collected by ${v.released.collectedByName}`}</td></tr> : null}
        </tbody>
      </table>

      <p style={{ fontSize: '12px', fontWeight: 600, marginTop: '16px' }} data-testid="release-statement">{RELEASE_STATEMENT}</p>

      <table role="presentation" style={{ width: '100%', borderCollapse: 'collapse', marginTop: '6px', breakInside: 'avoid' }}>
        <tbody>
          <tr>
            {[
              { label: 'Technician', name: v.technician ?? '', img: null as string | null, at: null as Date | null },
              { label: 'QC', name: v.qc.by ?? '', img: null, at: null },
              { label: 'Workshop manager', name: v.released?.by ?? '', img: null, at: null },
              { label: 'Customer', name: v.released?.customerSignedName ?? '', img: v.released?.customerSignature ?? null, at: v.released?.customerSignedAt ?? null },
            ].map((s, i) => (
              <td key={s.label} style={{ width: '23.5%', verticalAlign: 'bottom', paddingLeft: i ? '2%' : 0 }}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a small drawn signature */}
                {s.img ? <img src={s.img} alt={`${s.label} signature`} style={{ height: '48px', display: 'block' }} /> : <div style={{ height: '48px' }} />}
                <div style={{ borderTop: '1px solid #0F172A', paddingTop: '4px' }}>
                  <div style={{ fontSize: '10.5px', color: '#475569' }}>{s.label} signature</div>
                  <div style={{ fontSize: '11.5px', fontWeight: 600 }}>{s.name || 'Name: ______________'}</div>
                  <div style={{ fontSize: '10px', color: '#94A3B8' }}>{s.at ? formatDateTime(new Date(s.at)) : 'Date: __________'}</div>
                </div>
              </td>
            ))}
          </tr>
        </tbody>
      </table>
      <DocumentFooter organisation={organisation} />
    </div>
  );
}
