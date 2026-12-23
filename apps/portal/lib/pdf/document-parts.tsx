import { Text, View, StyleSheet } from '@react-pdf/renderer';
import { TERMS_AGREE_LINE, hasPrintableTerms, type DocumentTerms } from '@ejo/utils/document-terms';
import { PLATFORM } from '../brand';
import { PDF_FONT } from './fonts';
import { letterheadBlocks, type LetterheadBranch, type LetterheadOrg } from './letterhead-core';

/**
 * The parts every customer PDF shares (estimate, invoice, receipt,
 * inspection report), drawn in the documents' own style: the letterhead's one
 * block ("Registered business" beside "Workshop", nothing printed twice) and
 * the foot (Phase 3: the Terms and Conditions of the version the document was
 * issued with, the notes, the closing message and the tagline, each only when
 * set, then the footer line).
 */
const bold = { fontFamily: PDF_FONT, fontWeight: 'bold' } as const;
const s = StyleSheet.create({
  block: { flexDirection: 'row', borderTopWidth: 1.5, borderTopColor: '#D6890B', marginTop: 12, paddingTop: 8 },
  col: { width: '50%', paddingRight: 10 },
  eyebrow: { fontSize: 8, ...bold, color: '#94A3B8', letterSpacing: 0.5 },
  name: { fontSize: 11, ...bold, marginTop: 2 },
  line: { fontSize: 9, color: '#475569', marginTop: 1 },
  terms: { marginTop: 18, paddingTop: 8, borderTopWidth: 0.5, borderTopColor: '#E2E8F0' },
  agree: { fontSize: 9, ...bold, color: '#0F172A', marginBottom: 6 },
  termsTitle: { fontSize: 8, ...bold, color: '#475569', letterSpacing: 0.5, marginBottom: 3 },
  point: { flexDirection: 'row', marginBottom: 2 },
  pointNo: { width: 14, fontSize: 8, color: '#475569' },
  pointText: { flex: 1, fontSize: 8, color: '#334155', lineHeight: 1.35 },
  closing: { marginTop: 18, fontSize: 10, ...bold, textAlign: 'center', color: '#0A1628' },
  closingRule: { borderTopWidth: 1.5, borderTopColor: '#D6890B', marginTop: 6, marginHorizontal: 160 },
  tagline: { marginTop: 10, fontSize: 9, textAlign: 'center', color: '#475569' },
  footer: { marginTop: 18, paddingTop: 8, borderTopWidth: 0.5, borderTopColor: '#E2E8F0', textAlign: 'center' },
  footerText: { fontSize: 8, color: '#94A3B8' },
  footerCredit: { fontSize: 7, color: '#CBD5E1', marginTop: 3 },
});

/** "Registered business" and "Workshop", side by side in one block. */
export function PdfLetterheadBlock({ organisation, branch, taxId }: { organisation: LetterheadOrg; branch: LetterheadBranch; taxId?: string | null }) {
  const { registered, workshop } = letterheadBlocks(organisation, branch, { taxId });
  return (
    <View style={s.block}>
      {[registered, workshop].filter((b): b is NonNullable<typeof b> => Boolean(b)).map((b) => (
        <View key={b.eyebrow} style={s.col}>
          <Text style={s.eyebrow}>{b.eyebrow}</Text>
          <Text style={s.name}>{b.name}</Text>
          {b.lines.map((l, i) => <Text key={i} style={s.line}>{l}</Text>)}
        </View>
      ))}
    </View>
  );
}

/** The Terms of one version (and, with `agreeLine`, "By approving you agree to our Terms and Conditions"), then the notes. Nothing when empty. */
export function PdfTerms({ terms, agreeLine }: { terms?: DocumentTerms | null; agreeLine?: boolean }) {
  if (!hasPrintableTerms(terms) || (!terms.terms.length && !terms.notes.length)) return null;
  return (
    <View style={s.terms}>
      {agreeLine && terms.terms.length ? <Text style={s.agree}>{TERMS_AGREE_LINE}</Text> : null}
      {terms.terms.length ? <Text style={s.termsTitle}>TERMS AND CONDITIONS (VERSION {terms.version})</Text> : null}
      {terms.terms.map((t, i) => (
        <View key={`t${i}`} style={s.point} wrap={false}>
          <Text style={s.pointNo}>{i + 1}.</Text>
          <Text style={s.pointText}>{t}</Text>
        </View>
      ))}
      {terms.notes.length ? <Text style={[s.termsTitle, { marginTop: terms.terms.length ? 6 : 0 }]}>NOTES</Text> : null}
      {terms.notes.map((t, i) => (
        <View key={`n${i}`} style={s.point} wrap={false}>
          <Text style={s.pointNo}>-</Text>
          <Text style={s.pointText}>{t}</Text>
        </View>
      ))}
    </View>
  );
}

/**
 * The foot of a customer PDF: the Terms, the closing message (the version's
 * own, else the document's usual line, else none), the tagline, and the
 * footer line with the registered business.
 */
export function PdfDocumentFoot({ organisation, terms, agreeLine, closing }: { organisation: LetterheadOrg; terms?: DocumentTerms | null; agreeLine?: boolean; closing?: string | null }) {
  const closingLine = terms?.closing || closing || null;
  return (
    <>
      <PdfTerms terms={terms} agreeLine={agreeLine} />
      {closingLine ? (
        <View wrap={false}>
          <Text style={s.closing}>{closingLine}</Text>
          <View style={s.closingRule} />
        </View>
      ) : null}
      {terms?.tagline ? <Text style={s.tagline}>{terms.tagline}</Text> : null}
      <View style={s.footer}>
        <Text style={s.footerText}>{organisation.legalName ?? organisation.name}{organisation.hqAddress ? ` · ${organisation.hqAddress}` : ''}</Text>
        <Text style={s.footerCredit}>{PLATFORM.poweredBy}</Text>
      </View>
    </>
  );
}
