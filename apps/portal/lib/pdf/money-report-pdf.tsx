import { Document, Page, Text, View, Image, StyleSheet } from '@react-pdf/renderer';
import { PLATFORM } from '../brand';
import { PDF_FONT, registerPdfFonts } from './fonts';
import type { Letterhead } from './document-props';

/**
 * Stage 6: the MD's money reports as a PDF on the letterhead (profit, daily
 * cash, cash outstanding): the figures, then one table. A4 portrait, staff
 * only (it is never sent to a customer).
 */
const s = StyleSheet.create({
  page: { paddingTop: 32, paddingBottom: 40, paddingHorizontal: 28, fontSize: 8.5, fontFamily: PDF_FONT, color: '#0F172A' },
  headerRow: { flexDirection: 'row', alignItems: 'center' },
  logo: { width: 36, height: 44 },
  name: { marginLeft: 8, fontSize: 15, fontFamily: PDF_FONT, fontWeight: 'bold' },
  titleWrap: { marginLeft: 'auto', alignItems: 'flex-end' },
  title: { fontSize: 13, fontFamily: PDF_FONT, fontWeight: 'bold', color: '#0A1628' },
  sub: { fontSize: 8.5, color: '#475569', marginTop: 2 },
  rule: { borderBottomWidth: 1.5, borderBottomColor: '#D6890B', marginTop: 10, marginBottom: 8 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 4 },
  tile: { width: '25%', paddingRight: 6, marginBottom: 8 },
  tileBox: { borderWidth: 0.5, borderColor: '#E2E8F0', borderRadius: 5, padding: 7, backgroundColor: '#F8FAFC' },
  tileLabel: { fontSize: 7, fontFamily: PDF_FONT, fontWeight: 'bold', color: '#64748B', letterSpacing: 0.4 },
  tileValue: { fontSize: 11, fontFamily: PDF_FONT, fontWeight: 'bold', marginTop: 2 },
  note: { fontSize: 8, color: '#475569', marginBottom: 6 },
  thead: { flexDirection: 'row', borderBottomWidth: 1.2, borderBottomColor: '#0F172A', paddingBottom: 4, marginTop: 6 },
  row: { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: '#E2E8F0', paddingVertical: 3.5 },
  total: { flexDirection: 'row', borderTopWidth: 1.2, borderTopColor: '#0F172A', paddingVertical: 4 },
  th: { fontSize: 7, fontFamily: PDF_FONT, fontWeight: 'bold', color: '#475569', paddingRight: 4 },
  td: { fontSize: 8, paddingRight: 4 },
  bold: { fontFamily: PDF_FONT, fontWeight: 'bold' },
  right: { textAlign: 'right' },
  empty: { fontSize: 9, color: '#64748B', marginTop: 6 },
  footer: { position: 'absolute', bottom: 16, left: 28, right: 28, textAlign: 'center', fontSize: 7, color: '#94A3B8' },
});

/** Names and figures wrap at spaces only, never mid-word ("Kemi Por-/tal"). */
export const wholeWords = (word: string): string[] => [word];

export type MoneyReportColumn = { header: string; width: number; right?: boolean };
export type MoneyReportPdfProps = Letterhead & {
  title: string;
  period: string;
  tiles: [string, string][];
  note?: string;
  columns: MoneyReportColumn[];
  rows: string[][];
  total?: string[];
  printedAt: string;
};

export function MoneyReportPdf({ organisation, logoUrl, title, period, tiles, note, columns, rows, total, printedAt }: MoneyReportPdfProps) {
  registerPdfFonts();
  const w = (c: MoneyReportColumn) => ({ width: `${c.width}%`, ...(c.right ? s.right : {}) });
  return (
    <Document title={title}>
      <Page size="A4" style={s.page} wrap>
        <View style={s.headerRow}>
          {/* @react-pdf/renderer's Image has no alt prop. */}
          {/* eslint-disable-next-line jsx-a11y/alt-text */}
          <Image src={logoUrl} style={s.logo} />
          <Text style={s.name}>{organisation.name}</Text>
          <View style={s.titleWrap}>
            <Text style={s.title}>{title}</Text>
            <Text style={s.sub}>{period}</Text>
            <Text style={s.sub}>Staff only · printed {printedAt}</Text>
          </View>
        </View>
        <View style={s.rule} />
        <View style={s.tiles}>
          {tiles.map(([l, v]) => (
            <View key={l} style={s.tile}><View style={s.tileBox}><Text style={s.tileLabel}>{l.toUpperCase()}</Text><Text style={s.tileValue}>{v}</Text></View></View>
          ))}
        </View>
        {note ? <Text style={s.note}>{note}</Text> : null}
        {rows.length === 0 ? <Text style={s.empty}>Nothing in this period.</Text> : (
          <>
            <View style={s.thead} fixed>
              {columns.map((c) => <Text key={c.header} style={[s.th, w(c)]} hyphenationCallback={wholeWords}>{c.header}</Text>)}
            </View>
            {rows.map((r, i) => (
              // eslint-disable-next-line react/no-array-index-key
              <View key={i} style={s.row} wrap={false}>
                {r.map((cell, j) => <Text key={columns[j]!.header} style={[s.td, w(columns[j]!)]} hyphenationCallback={wholeWords}>{cell}</Text>)}
              </View>
            ))}
            {total ? (
              <View style={s.total} wrap={false}>
                {total.map((cell, j) => <Text key={columns[j]!.header} style={[s.td, s.bold, w(columns[j]!)]} hyphenationCallback={wholeWords}>{cell}</Text>)}
              </View>
            ) : null}
          </>
        )}
        <Text style={s.footer} render={({ pageNumber, totalPages }) => `${title} · page ${pageNumber} of ${totalPages} · ${PLATFORM.poweredBy}`} fixed />
      </Page>
    </Document>
  );
}
