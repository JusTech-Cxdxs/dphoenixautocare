import { allows } from '@/lib/authz/server';
import { printGuard } from '@/lib/authz/print-guard';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { canRevealPrivate } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { notFound } from 'next/navigation';
import { portalBaseUrl } from '@/lib/portal-url';
import { getJobCard } from '@/lib/actions/workshop';
import { getOrganisation } from '@/lib/actions/organisation';
import { getCheckIn } from '@/lib/actions/check-in';
import { listJobCardPhotos } from '@/lib/actions/job-card-photos';
import { DocumentHeader, DocumentFooter } from '@/components/print/DocumentHeader';
import { PrintOnLoad } from '@/components/print/PrintOnLoad';
import { formatDateTime } from '@/lib/utils/format-date';
import {
  FUEL_LEVELS, INVENTORY_SECTIONS, OBSERVATIONS_TITLE, WARNING_LIGHTS, inventoryItem, isOtherItem, photoSlotLabel,
} from '@/lib/check-in/job-order';
import { orNotFound } from '@/lib/or-not-found';
import { termsForVersion } from '@/lib/document-terms';
import { DocumentTermsBlock } from '@/components/print/DocumentTerms';

const small = { fontSize: '10px', color: '#94A3B8', fontWeight: 600, letterSpacing: '0.02em' } as const;
const heading = { fontSize: '11px', fontWeight: 700, color: '#475569', margin: '16px 0 6px' } as const;
const box = (on: boolean) => <span style={{ display: 'inline-block', width: '11px', height: '11px', border: '1px solid #0F172A', marginRight: '4px', verticalAlign: '-1px', textAlign: 'center', lineHeight: '10px', fontSize: '10px' }}>{on ? '✓' : ''}</span>;

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div style={small}>{label}</div>
      <div style={{ fontSize: '12px', fontWeight: 600, marginTop: '1px', minHeight: '15px', borderBottom: value ? 'none' : '1px dotted #94A3B8' }}>{value}</div>
    </div>
  );
}

/**
 * The printable check-in sheet (their Job Order, page 1): customer and
 * vehicle, warning lights, fuel, the inventory with ticks, observations,
 * the check-in photos, and the customer's and service consultant's
 * signature lines (with the signatures drawn on the screen, when there are).
 * Works before the check-in is filled in too: a blank form to fill by hand.
 */
export default async function PrintCheckInPage({ params }: { params: Promise<{ id: string }> }) {
  const refused = await printGuard({ any: ['workshop.job_card.create', 'workshop.close.approve'], all: ['workshop.job_card.view'] }, '/print/job-cards/check-in');
  if (refused) return refused;
  const mayContact = await allows('workshop.customer.contact');
  const reveal = await canRevealPrivate();
  const { id } = await params;
  const [jobCard, organisation] = await orNotFound(Promise.all([getJobCard(id), getOrganisation()]));
  if (!jobCard || !organisation) notFound();
  const [v, photoData] = await orNotFound(Promise.all([getCheckIn(id), listJobCardPhotos(id)]));
  if (!v) notFound();
  const photos = photoData.photos.filter((p) => p.stage === 'CHECK_IN');
  const otherLight = v.warningOther ?? '';
  // Once the Job Order is saved, the sheet prints what was recorded only: no empty fields, only the lights
  // that were on, only the items that were marked. Before that it is the blank paper form, to fill by hand.
  const filled = Object.keys(v.inventory).length > 0;
  const terms = await termsForVersion(v.organisationId, v.termsVersion);
  const lightsOn = WARNING_LIGHTS.filter((w) => v.warningLights.includes(w.code));
  const fields: [string, string][] = [
    ['CUSTOMER', customerName(v.customer, reveal)],
    ['ADDRESS', mayContact ? v.customer.address ?? '' : ''],
    ['EMAIL', mayContact && v.customer.email && !v.customer.email.endsWith('.invalid') ? v.customer.email : ''],
    ['PHONE (WORK)', mayContact ? v.customer.phone ?? '' : ''],
    ['PHONE (HOME)', mayContact ? v.customer.altPhone ?? '' : ''],
    ['DATE IN', formatDateTime(new Date(jobCard.createdAt))],
    ['REGISTRATION', vehicleTag(v.vehicle, reveal) ?? ''],
    // Row 21: the workshop's own number, always printed when the vehicle has one, so the car can always be found.
    ['SYSTEM NO.', v.vehicle.workshopNumber ?? ''],
    ['MAKE / MODEL', [v.vehicle.make, v.vehicle.model].filter(Boolean).join(' ')],
    ['YEAR', v.vehicle.year ? String(v.vehicle.year) : ''],
    ['VIN', v.vehicle.chassisNumber ?? ''],
    ['ODOMETER (KM)', v.mileageAtCheckIn != null ? v.mileageAtCheckIn.toLocaleString('en-NG') : ''],
    ['COLOUR', v.vehicle.colour ?? ''],
    ['ENGINE CAPACITY', v.vehicle.engineCapacity ?? ''],
  ];
  const shownFields = filled ? fields.filter(([, value]) => value.trim()) : fields;
  const sections = INVENTORY_SECTIONS.map((sec) => ({ ...sec, items: filled ? sec.items.filter((i) => v.inventory[i.code]) : sec.items })).filter((sec) => sec.items.length);

  return (
    <div style={{ maxWidth: '780px', margin: '0 auto', padding: '28px 24px', fontFamily: 'Arial, Helvetica, sans-serif', color: '#0F172A' }}>
      <PrintOnLoad />
      <DocumentHeader
        organisation={organisation}
        branch={jobCard.branch}
        logoUrl={`${portalBaseUrl()}/images/logo/logo.png`}
        documentTitle="Job Order: Vehicle Check-in"
        referenceNumber={jobCard.jobNumber}
        statusLabel={v.completedAt ? 'Signed' : 'Not signed yet'}
        accentColor="#D6890B"
      />

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px 20px', marginTop: '16px' }} data-testid="print-fields">
        {shownFields.map(([label, value]) => <Field key={label} label={label} value={value} />)}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr', gap: '20px' }}>
        <div>
          <div style={heading}>DASHBOARD WARNING LIGHTS (IGNITION ON)</div>
          {filled ? (
            <div style={{ fontSize: '12px', lineHeight: '20px' }} data-testid="print-lights">
              {/* Only the lights that were on. */}
              {lightsOn.map((w) => <span key={w.code} style={{ marginRight: '12px', whiteSpace: 'nowrap' }}>{box(true)}{w.label}</span>)}
              {otherLight ? <span style={{ whiteSpace: 'nowrap' }}>{box(true)}Others: {otherLight}</span> : null}
              {!lightsOn.length && !otherLight ? <span>No warning lights on.</span> : null}
            </div>
          ) : (
            <div style={{ fontSize: '12px', lineHeight: '20px' }}>
              {WARNING_LIGHTS.map((w) => <span key={w.code} style={{ marginRight: '12px', whiteSpace: 'nowrap' }}>{box(false)}{w.label}</span>)}
              <span style={{ whiteSpace: 'nowrap' }}>{box(false)}Others: ________</span>
            </div>
          )}
        </div>
        {/* Filled in: the level recorded, or nothing when none was. The blank paper form keeps every box. */}
        {!filled || v.fuelLevel ? (
          <div data-testid="print-fuel">
            <div style={heading}>FUEL LEVEL</div>
            <div style={{ fontSize: '12px', lineHeight: '20px' }}>
              {(filled ? FUEL_LEVELS.filter((f) => f.code === v.fuelLevel) : FUEL_LEVELS).map((f) => <span key={f.code} style={{ marginRight: '12px', whiteSpace: 'nowrap' }}>{box(v.fuelLevel === f.code)}{f.label}</span>)}
            </div>
          </div>
        ) : null}
      </div>

      {!filled || v.complaints.length || v.serviceRequested ? (
        <>
          <div style={heading}>SERVICE REQUESTED AND COMPLAINTS</div>
          <div style={{ fontSize: '12px', minHeight: '34px', border: '1px solid #E2E8F0', borderRadius: '4px', padding: '6px 8px' }}>
            {v.complaints.length ? <ol style={{ margin: 0, paddingLeft: '16px' }}>{v.complaints.map((c, i) => <li key={i}>{c}</li>)}</ol> : null}
            {v.serviceRequested ? <div style={{ whiteSpace: 'pre-line', marginTop: v.complaints.length ? '4px' : 0 }}>{v.serviceRequested}</div> : null}
          </div>
        </>
      ) : null}

      <div style={heading}>VEHICLE INVENTORY (P = PRESENT, M = MISSING, D = DAMAGED)</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 20px' }} data-testid="print-inventory">
        {sections.map((s) => (
          <table key={s.key} role="presentation" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid #0F172A', textAlign: 'left' }}>
                <th style={{ padding: '3px 2px' }}>{s.title}</th>
                <th style={{ padding: '3px 2px', width: '18px', textAlign: 'center' }}>P</th>
                <th style={{ padding: '3px 2px', width: '18px', textAlign: 'center' }}>M</th>
                <th style={{ padding: '3px 2px', width: '18px', textAlign: 'center' }}>D</th>
              </tr>
            </thead>
            <tbody>
              {s.items.map((i) => {
                const a = v.inventory[i.code];
                return (
                  <tr key={i.code} style={{ borderBottom: '1px solid #E2E8F0' }}>
                    <td style={{ padding: '3px 2px' }}>{i.label}{a?.note ? <span style={{ color: '#475569' }}> ({a.note})</span> : isOtherItem(i.code) ? ': ____________' : ''}{filled && !a && !isOtherItem(i.code) ? <span style={{ color: '#475569' }}> (not checked)</span> : ''}</td>
                    <td style={{ textAlign: 'center' }}>{a?.state === 'PRESENT' ? '✓' : ''}</td>
                    <td style={{ textAlign: 'center' }}>{a?.state === 'MISSING' ? '✓' : ''}</td>
                    <td style={{ textAlign: 'center' }}>{a?.state === 'DAMAGED' ? '✓' : ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ))}
      </div>
      {!filled || v.observations ? (
        <>
          <div style={heading}>{OBSERVATIONS_TITLE.toUpperCase()}</div>
          <div style={{ fontSize: '12px', minHeight: '40px', border: '1px solid #E2E8F0', borderRadius: '4px', padding: '6px 8px', whiteSpace: 'pre-line' }}>{v.observations ?? ''}</div>
        </>
      ) : null}

      {v.ticks.length ? (
        <>
          <div style={heading}>AGREED WITH THE CUSTOMER</div>
          <table role="presentation" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px' }} data-testid="print-ticks">
            <tbody>
              {v.ticks.map((t) => (
                <tr key={t.position} style={{ borderBottom: '1px solid #E2E8F0' }}>
                  <td style={{ padding: '4px 2px', width: '18px', verticalAlign: 'top' }}>{box(t.ticked)}</td>
                  <td style={{ padding: '4px 2px' }}>{t.text}{t.required ? <span style={{ color: '#475569' }}> (required)</span> : null}</td>
                  <td style={{ padding: '4px 2px', textAlign: 'right', color: '#475569', whiteSpace: 'nowrap' }}>
                    {t.ticked && t.tickedAt
                      // A customer's tick carries no name to a staff page (lib/check-in/ticks).
                      ? `Ticked by ${t.tickedByCustomer ? 'the customer in the client portal' : t.tickedByName ?? 'staff'}, ${formatDateTime(new Date(t.tickedAt))}`
                      : 'Not ticked'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}

      {photos.length ? (
        <>
          <div style={heading}>CHECK-IN PHOTOS ({photos.length})</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: '6px' }}>
            {photos.slice(0, 12).map((p) => (
              <figure key={p.id} style={{ margin: 0, breakInside: 'avoid' }}>
                {/* eslint-disable-next-line @next/next/no-img-element -- served by the portal's own access-checked route */}
                <img src={`/api/job-cards/${id}/photos/${p.id}`} alt="" style={{ width: '100%', aspectRatio: '4 / 3', objectFit: 'cover', borderRadius: '3px' }} />
                <figcaption style={{ fontSize: '9px', color: '#475569', overflowWrap: 'break-word', wordBreak: 'normal' }}>{photoSlotLabel(p.slot) || inventoryItem(p.slot ?? '')?.label || 'Photo'} · {formatDateTime(new Date(p.takenAt))}{p.takenBy ? ` · ${p.takenBy}` : ''}</figcaption>
              </figure>
            ))}
          </div>
        </>
      ) : null}

      <p style={{ fontSize: '11px', color: '#475569', marginTop: '18px' }}>
        I confirm the condition of the vehicle, the items listed above and the work requested. Valuables left in the vehicle are at the owner’s risk.
      </p>
      <table role="presentation" style={{ width: '100%', borderCollapse: 'collapse', marginTop: '8px', breakInside: 'avoid' }}>
        <tbody>
          <tr>
            {[
              { label: 'Customer signature', name: v.customerSignedName ?? '', img: v.customerSignature, at: v.customerSignedAt },
              { label: 'Service consultant signature', name: v.consultant?.fullName ?? '', img: v.consultantSignature, at: v.consultantSignedAt },
            ].map((s, i) => (
              <td key={s.label} style={{ width: '48%', verticalAlign: 'bottom', paddingLeft: i ? '4%' : 0 }}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a small drawn signature */}
                {s.img ? <img src={s.img} alt={s.label} style={{ height: '56px', display: 'block' }} /> : <div style={{ height: '56px' }} />}
                <div style={{ borderTop: '1px solid #0F172A', paddingTop: '4px' }}>
                  <div style={{ fontSize: '11px', color: '#475569' }}>{s.label}</div>
                  <div style={{ fontSize: '12px', fontWeight: 600 }}>{s.name || 'Name: ____________________'}</div>
                  <div style={{ fontSize: '10px', color: '#94A3B8' }}>{s.at ? formatDateTime(new Date(s.at)) : 'Date: ____________'}</div>
                </div>
              </td>
            ))}
          </tr>
        </tbody>
      </table>
      {/* Phase 3: the Terms of the version this Job Order was issued with (none before the Terms existed). */}
      <DocumentTermsBlock terms={terms} />
      <DocumentFooter organisation={organisation} />
    </div>
  );
}
