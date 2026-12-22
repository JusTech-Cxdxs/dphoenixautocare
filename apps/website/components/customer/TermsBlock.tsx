import { TERMS_AGREE_LINE, hasPrintableTerms, type DocumentTerms } from '@ejo/utils/document-terms';

/**
 * Phase 3: the Terms and Conditions at the foot of a customer's document
 * (the version it was issued with), with the notes, closing message and
 * tagline when set. Nothing for a document issued before the Terms existed.
 * `agreeLine` (estimates, invoices, the approval screen) adds "By approving
 * you agree to our Terms and Conditions".
 */
export function TermsBlock({ terms, agreeLine, paper, className = '' }: { terms: DocumentTerms | null | undefined; agreeLine?: boolean; /** On a white printable sheet (fixed dark ink in either theme). */ paper?: boolean; className?: string }) {
  if (!hasPrintableTerms(terms)) return null;
  const ink = paper ? 'text-[#0F172A]' : '${ink}';
  const muted = paper ? 'text-[#475569]' : '${muted}';
  return (
    <section className={`${paper ? 'mt-6 border-t border-[#E2E8F0] pt-4 text-xs' : 'rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] p-4 text-sm'} ${className}`} data-testid="customer-terms" data-terms-version={terms.version}>
      {agreeLine && terms.terms.length ? <p className={`mb-2 font-semibold ${ink}`} data-testid="terms-agree-line">{TERMS_AGREE_LINE}</p> : null}
      {terms.terms.length ? (
        <>
          <h3 className={`text-xs font-semibold uppercase tracking-wide ${muted}`}>Terms and Conditions (version {terms.version})</h3>
          <ol className={`mt-1 list-decimal space-y-1 pl-5 ${ink}`}>{terms.terms.map((t, i) => <li key={i} className="break-words">{t}</li>)}</ol>
        </>
      ) : null}
      {terms.notes.length ? (
        <>
          <h3 className={`mt-3 text-xs font-semibold uppercase tracking-wide ${muted}`}>Notes</h3>
          <ul className={`mt-1 list-disc space-y-1 pl-5 ${ink}`}>{terms.notes.map((t, i) => <li key={i} className="break-words">{t}</li>)}</ul>
        </>
      ) : null}
      {terms.closing ? <p className={`mt-3 text-center font-semibold ${ink}`}>{terms.closing}</p> : null}
      {terms.tagline ? <p className={`mt-1 text-center text-xs italic ${muted}`}>{terms.tagline}</p> : null}
    </section>
  );
}
