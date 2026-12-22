import { LOGO, PLATFORM } from '@/lib/brand';
import { letterheadBlocks } from '@/lib/pdf/letterhead-core';
type OrganisationInfo = {
  name: string;
  legalName: string | null;
  website: string | null;
  email: string | null;
  hotlines: string[];
  hqAddress: string | null;
  poBox: string | null;
  rcNumber: string | null;
};

type BranchInfo = {
  name: string;
  address: string | null;
  email: string | null;
  hotlines: string[];
};

/**
 * The shared letterhead every printable document starts with: the
 * wordmark and the document's title, then one block with "Registered
 * business" (the registered company: legal name, address, RC number,
 * hotlines) beside "Workshop" (this workshop's own address and contacts);
 * a detail the two share is printed once (lib/pdf/letterhead-core).
 * Everything comes from the database.
 *
 * The wordmark splits the organisation's name on its first word (bold,
 * large) from the rest (smaller, set off by a thin accent rule). Quiet
 * everywhere else: the accent color marks only the wordmark rule,
 * the document title, and the section rules, never a full-width
 * colored band, since this needs to read cleanly even on a
 * black-and-white office printer.
 */
export function DocumentHeader({
  organisation,
  branch,
  divisionName,
  logoUrl,
  documentTitle,
  referenceNumber,
  statusLabel,
  accentColor,
}: {
  organisation: OrganisationInfo;
  branch: BranchInfo;
  divisionName?: string;
  logoUrl: string;
  documentTitle: string;
  referenceNumber: string;
  statusLabel?: string;
  accentColor: string;
}) {
  const blocks = letterheadBlocks(organisation, branch);
  const nameWords = organisation.name.trim().split(/\s+/);
  const wordmarkTop = nameWords[0] ?? organisation.name;
  const wordmarkBottom = nameWords.slice(1).join(' ');

  return (
    <div>
      <table role="presentation" style={{ width: '100%', borderCollapse: 'collapse' }}>
        <tbody>
          <tr>
            <td style={{ verticalAlign: 'middle', padding: 0 }}>
              {/* Flex, not table cells, so the 4px gap beside the logo
                  matches the 4px gap between the two wordmark lines. */}
              <div style={{ display: 'flex', alignItems: 'center' }}>
                {/* Fixed width and height (the logo's aspect ratio): some PDF engines
                    squash an image with width:auto. Height equals the wordmark's. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={logoUrl} alt={organisation.name} style={{ width: `${Math.round(47 * (LOGO.width / LOGO.height))}px`, height: '47px', display: 'block', marginRight: '4px' }} />
                <div style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'stretch' }}>
                  <div style={{ fontSize: '26px', fontWeight: 800, color: '#0F172A', letterSpacing: '0.01em', whiteSpace: 'nowrap' }}>{wordmarkTop}</div>
                  {wordmarkBottom ? (
                    <div style={{ display: 'flex', alignItems: 'center', marginTop: '4px' }}>
                      {/* A border, not a background: backgrounds don't print by default.
                          flex:1 makes it end flush with the line above. */}
                      <div style={{ flex: 1, borderBottom: `1.25px solid ${accentColor}`, marginRight: '6px' }} />
                      <span style={{ fontSize: '13px', fontWeight: 600, color: '#334155', whiteSpace: 'nowrap' }}>{wordmarkBottom}</span>
                    </div>
                  ) : null}
                </div>
              </div>
            </td>
            <td style={{ verticalAlign: 'top', textAlign: 'right', whiteSpace: 'nowrap' }}>
              {/* The logo gold is for lines; on white text it is too light to read, so titles in the brand colour print navy. */}
              <div style={{ fontSize: '15px', fontWeight: 700, color: accentColor.toUpperCase() === '#D6890B' ? '#0A1628' : accentColor }}>{documentTitle}</div>
              {divisionName ? <div style={{ fontSize: '12px', fontWeight: 600, color: '#475569', marginTop: '1px' }}>{divisionName}</div> : null}
              <div style={{ fontSize: '13px', color: '#0F172A', marginTop: '2px' }}>{referenceNumber}</div>
              {statusLabel ? <div style={{ fontSize: '11px', color: '#475569', marginTop: '2px' }}>{statusLabel}</div> : null}
            </td>
          </tr>
        </tbody>
      </table>
      {/* One block: the registered business beside this workshop; a detail they share is printed once. */}
      <table role="presentation" style={{ width: '100%', borderCollapse: 'collapse', borderTop: `2px solid ${accentColor}`, marginTop: '12px' }} data-testid="letterhead-block">
        <tbody>
          <tr>
            {[blocks.registered, blocks.workshop].filter((b): b is NonNullable<typeof b> => Boolean(b)).map((b, i) => (
              <td key={b.eyebrow} style={{ width: '50%', verticalAlign: 'top', padding: `10px ${i ? 0 : '12px'} 0 ${i ? '12px' : 0}` }}>
                <div style={{ fontSize: '10px', fontWeight: 700, color: '#94A3B8', letterSpacing: '0.03em' }}>{b.eyebrow}</div>
                <div style={{ fontSize: '13px', fontWeight: 600, color: '#0F172A', marginTop: '2px' }}>{b.name}</div>
                {b.lines.map((l, n) => <div key={n} style={{ fontSize: '11px', color: '#475569', marginTop: '1px' }}>{l}</div>)}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** Two signature lines (issued by, collected by), each with the name printed underneath. */
export function SignatureBlock({ issuerLabel, issuerName, collectorLabel, collectorName }: { issuerLabel: string; issuerName: string | null; collectorLabel: string; collectorName: string | null }) {
  return (
    <table role="presentation" style={{ width: '100%', borderCollapse: 'collapse', marginTop: '48px' }}>
      <tbody>
        <tr>
          <td style={{ width: '48%', verticalAlign: 'top' }}>
            <div style={{ borderTop: '1px solid #0F172A', paddingTop: '6px' }}>
              <div style={{ fontSize: '11px', color: '#475569' }}>{issuerLabel}</div>
              <div style={{ fontSize: '13px', fontWeight: 600, color: '#0F172A', marginTop: '2px' }}>{issuerName ?? ''}</div>
            </div>
          </td>
          <td style={{ width: '4%' }} />
          <td style={{ width: '48%', verticalAlign: 'top' }}>
            <div style={{ borderTop: '1px solid #0F172A', paddingTop: '6px' }}>
              <div style={{ fontSize: '11px', color: '#475569' }}>{collectorLabel}</div>
              <div style={{ fontSize: '13px', fontWeight: 600, color: '#0F172A', marginTop: '2px' }}>{collectorName ?? ''}</div>
            </div>
          </td>
        </tr>
      </tbody>
    </table>
  );
}

/** Footer on every printed document: the organisation's details again (so a
 * loose page can be traced) and a small platform credit. */
export function DocumentFooter({ organisation }: { organisation: OrganisationInfo }) {
  return (
    <div style={{ marginTop: '32px', paddingTop: '8px', borderTop: '1px solid #E2E8F0', textAlign: 'center' }}>
      <div style={{ fontSize: '10px', color: '#94A3B8' }}>
        {organisation.legalName ?? organisation.name}
        {organisation.hqAddress ? ` · ${organisation.hqAddress}` : ''}
      </div>
      <div style={{ fontSize: '8px', color: '#CBD5E1', marginTop: '4px' }}>{PLATFORM.poweredBy}</div>
    </div>
  );
}
