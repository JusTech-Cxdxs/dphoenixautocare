import { TERMS_AGREE_LINE, hasPrintableTerms, type DocumentTerms } from '@ejo/utils/document-terms';

/**
 * Phase 3: the foot of a printed document, in the printed pages' own style:
 * the Terms and Conditions of the version the document was issued with
 * (numbered, with the version), the notes, the closing message and the
 * tagline. Each prints only when set; nothing at all for a document issued
 * before the Terms existed. `agreeLine` (estimates and invoices) adds "By
 * approving you agree to our Terms and Conditions".
 */
export function DocumentTermsBlock({ terms, agreeLine }: { terms: DocumentTerms | null | undefined; agreeLine?: boolean }) {
  if (!hasPrintableTerms(terms)) return null;
  const heading = { fontSize: '10px', fontWeight: 700, color: '#475569', letterSpacing: '0.03em', margin: '0 0 4px' } as const;
  return (
    <div style={{ marginTop: '20px', paddingTop: '10px', borderTop: '1px solid #E2E8F0', breakInside: 'avoid' }} data-testid="document-terms" data-terms-version={terms.version}>
      {agreeLine && terms.terms.length ? <p style={{ fontSize: '11px', fontWeight: 700, color: '#0F172A', margin: '0 0 6px' }}>{TERMS_AGREE_LINE}</p> : null}
      {terms.terms.length ? (
        <>
          <p style={heading}>TERMS AND CONDITIONS (VERSION {terms.version})</p>
          <ol style={{ margin: '0 0 6px', paddingLeft: '18px', fontSize: '10px', lineHeight: '15px', color: '#334155' }}>
            {terms.terms.map((t, i) => <li key={i}>{t}</li>)}
          </ol>
        </>
      ) : null}
      {terms.notes.length ? (
        <>
          <p style={heading}>NOTES</p>
          <ul style={{ margin: '0 0 6px', paddingLeft: '18px', fontSize: '10px', lineHeight: '15px', color: '#334155' }}>
            {terms.notes.map((t, i) => <li key={i}>{t}</li>)}
          </ul>
        </>
      ) : null}
      {terms.closing ? <p style={{ fontSize: '12px', fontWeight: 700, color: '#0A1628', textAlign: 'center', margin: '12px 0 0' }}>{terms.closing}</p> : null}
      {terms.tagline ? <p style={{ fontSize: '11px', fontStyle: 'italic', color: '#475569', textAlign: 'center', margin: '6px 0 0' }}>{terms.tagline}</p> : null}
    </div>
  );
}
