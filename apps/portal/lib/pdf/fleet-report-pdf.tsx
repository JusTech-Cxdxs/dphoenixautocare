import { Document, Page, Text, View, Image, StyleSheet } from '@react-pdf/renderer';
import { PLATFORM } from '../brand';
import { PDF_FONT, registerPdfFonts } from './fonts';
import type { Letterhead } from './document-props';
import { dayText, type FleetReport } from '../fleet';

const s = StyleSheet.create({
  page: { paddingTop: 32, paddingBottom: 40, paddingHorizontal: 32, fontSize: 9, fontFamily: PDF_FONT, color: '#0F172A' },
  headerRow: { flexDirection: 'row', alignItems: 'center' },
  logo: { width: 40, height: 48 },
  wordmarkWrap: { marginLeft: 8 },
  wordmarkTop: { fontSize: 18, fontFamily: PDF_FONT, fontWeight: 'bold' },
  wordmarkBottomRow: { flexDirection: 'row', alignItems: 'center', marginTop: 2 },
  wordmarkRule: { flex: 1, borderBottomWidth: 1, borderBottomColor: '#D6890B', marginRight: 5 },
  wordmarkBottom: { fontSize: 9, fontFamily: PDF_FONT, fontWeight: 'bold', color: '#334155' },
  titleWrap: { marginLeft: 'auto', alignItems: 'flex-end' },
  title: { fontSize: 13, fontFamily: PDF_FONT, fontWeight: 'bold', color: '#0A1628' },
  sub: { fontSize: 9, color: '#475569', marginTop: 2 },
  rule: { borderBottomWidth: 1.5, borderBottomColor: '#D6890B', marginTop: 10, marginBottom: 8 },
  muted: { fontSize: 8.5, color: '#475569', marginTop: 1 },
  fleet: { fontSize: 14, fontFamily: PDF_FONT, fontWeight: 'bold', marginTop: 8 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 10 },
  tile: { width: '25%', paddingRight: 6, marginBottom: 8 },
  tileBox: { borderWidth: 0.5, borderColor: '#E2E8F0', borderRadius: 5, padding: 7, backgroundColor: '#F8FAFC' },
  tileLabel: { fontSize: 7, fontFamily: PDF_FONT, fontWeight: 'bold', color: '#64748B', letterSpacing: 0.4 },
  tileValue: { fontSize: 12, fontFamily: PDF_FONT, fontWeight: 'bold', marginTop: 2 },
  h2: { fontSize: 10.5, fontFamily: PDF_FONT, fontWeight: 'bold', marginTop: 12, marginBottom: 4 },
  thead: { flexDirection: 'row', borderBottomWidth: 1.2, borderBottomColor: '#0F172A', paddingBottom: 4 },
  row: { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: '#E2E8F0', paddingVertical: 4 },
  th: { fontSize: 7.5, fontFamily: PDF_FONT, fontWeight: 'bold', color: '#475569', paddingRight: 4 },
  td: { fontSize: 8.5, paddingRight: 4 },
  right: { textAlign: 'right' },
  // A number followed by a column of words keeps a gap after it.
  gap: { paddingRight: 10 },
  bold: { fontFamily: PDF_FONT, fontWeight: 'bold' },
  empty: { fontSize: 9, color: '#64748B', marginTop: 4 },
  footer: { position: 'absolute', bottom: 16, left: 32, right: 32, textAlign: 'center', fontSize: 7, color: '#94A3B8' },
});

const money = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const km = (n: number | null) => (n === null ? '—' : `${n.toLocaleString('en-NG')} km`);

export type FleetReportPdfProps = Letterhead & { report: FleetReport; contactName: string | null };

/**
 * The fleet report a client company is sent: the letterhead, the fleet's
 * figures for the period, each vehicle's service position and the jobs done.
 * A4, landscape tables kept narrow enough for portrait. Money columns are
 * left out when the report was made without money totals.
 */
export function FleetReportPdf({ organisation, branch, logoUrl, report, contactName }: FleetReportPdfProps) {
  registerPdfFonts();
  const words = organisation.name.trim().split(/\s+/);
  const m = report.money;
  const t = report.totals;
  const tiles: [string, string][] = [
    ['VEHICLES', String(t.vehicles)],
    ['OVERDUE FOR SERVICE', String(t.overdue)],
    ['DUE SOON', String(t.dueSoon)],
    ['IN THE WORKSHOP NOW', String(t.inWorkshop)],
    ['JOBS IN THE PERIOD', String(t.jobs)],
    ...(m ? ([['BILLED IN THE PERIOD', money(t.billed)], ['PAID IN THE PERIOD', money(t.spent)], ['STILL OWED TODAY', money(t.outstanding)]] as [string, string][]) : []),
  ];
  // Column widths (per cent): with and without the money columns.
  const V = m ? [11, 18, 13, 18, 20, 6, 14] : [14, 24, 13, 20, 21, 8, 0];
  const J = m ? [11, 13, 10, 26, 12, 14, 14] : [12, 16, 12, 44, 16, 0, 0];
  const w = (n: number) => ({ width: `${n}%` });
  return (
    <Document title={`Fleet report: ${report.fleetName}`}>
      <Page size="A4" style={s.page} wrap>
        <View style={s.headerRow}>
          {/* @react-pdf/renderer's Image has no alt prop. */}
          {/* eslint-disable-next-line jsx-a11y/alt-text */}
          <Image src={logoUrl} style={s.logo} />
          <View style={s.wordmarkWrap}>
            <Text style={s.wordmarkTop}>{words[0] ?? organisation.name}</Text>
            {words.length > 1 ? (
              <View style={s.wordmarkBottomRow}>
                <View style={s.wordmarkRule} />
                <Text style={s.wordmarkBottom}>{words.slice(1).join(' ')}</Text>
              </View>
            ) : null}
          </View>
          <View style={s.titleWrap}>
            <Text style={s.title}>Fleet Report</Text>
            <Text style={s.sub}>{report.period.label}</Text>
          </View>
        </View>
        <View style={s.rule} />
        <Text style={s.muted}>{[branch.name, branch.address].filter(Boolean).join(' · ')}</Text>
        {branch.hotlines.length > 0 || branch.email ? <Text style={s.muted}>{[branch.hotlines.join('  |  '), branch.email].filter(Boolean).join(' · ')}</Text> : null}

        <Text style={s.fleet}>{report.fleetName}</Text>
        <Text style={s.muted}>{contactName ? `For the attention of ${contactName} · ` : ''}Made on {dayText(report.madeOn)}. Service positions are as they stand on that day.</Text>

        <View style={s.tiles}>
          {tiles.map(([label, value]) => (
            <View style={s.tile} key={label}>
              <View style={s.tileBox}>
                <Text style={s.tileLabel}>{label}</Text>
                <Text style={s.tileValue}>{value}</Text>
              </View>
            </View>
          ))}
        </View>

        <Text style={s.h2}>Vehicles</Text>
        <View style={s.thead}>
          <Text style={[s.th, w(V[0]!)]}>Plate</Text>
          <Text style={[s.th, w(V[1]!)]}>Vehicle</Text>
          <Text style={[s.th, w(V[2]!), s.right, s.gap]}>Mileage</Text>
          <Text style={[s.th, w(V[3]!)]}>Last service</Text>
          <Text style={[s.th, w(V[4]!)]}>Next service due</Text>
          <Text style={[s.th, w(V[5]!), s.right]}>Jobs</Text>
          {m ? <Text style={[s.th, w(V[6]!), s.right]}>Paid</Text> : null}
        </View>
        {report.vehicles.map((v, i) => (
          // eslint-disable-next-line react/no-array-index-key
          <View style={s.row} key={i} wrap={false}>
            <Text style={[s.td, s.bold, w(V[0]!)]}>{v.plate}</Text>
            <Text style={[s.td, w(V[1]!)]}>{v.name}</Text>
            <Text style={[s.td, w(V[2]!), s.right, s.gap]}>{km(v.mileage)}</Text>
            <Text style={[s.td, w(V[3]!)]}>{v.lastService}</Text>
            <Text style={[s.td, w(V[4]!)]}>{v.nextDue}{'\n'}{v.due}</Text>
            <Text style={[s.td, w(V[5]!), s.right]}>{v.jobs}</Text>
            {m ? <Text style={[s.td, w(V[6]!), s.right]}>{money(v.spent)}</Text> : null}
          </View>
        ))}
        {report.vehicles.length === 0 ? <Text style={s.empty}>No vehicles on record for this fleet.</Text> : null}

        <Text style={s.h2}>Jobs in the period</Text>
        <View style={s.thead} fixed>
          <Text style={[s.th, w(J[0]!)]}>Date</Text>
          <Text style={[s.th, w(J[1]!)]}>Job</Text>
          <Text style={[s.th, w(J[2]!)]}>Plate</Text>
          <Text style={[s.th, w(J[3]!)]}>Work</Text>
          <Text style={[s.th, w(J[4]!)]}>Status</Text>
          {m ? <Text style={[s.th, w(J[5]!), s.right]}>Billed</Text> : null}
          {m ? <Text style={[s.th, w(J[6]!), s.right]}>Paid</Text> : null}
        </View>
        {report.jobs.map((j, i) => (
          // eslint-disable-next-line react/no-array-index-key
          <View style={s.row} key={i} wrap={false}>
            <Text style={[s.td, w(J[0]!)]}>{dayText(j.date)}</Text>
            <Text style={[s.td, s.bold, w(J[1]!)]}>{j.number}</Text>
            <Text style={[s.td, w(J[2]!)]}>{j.plate}</Text>
            <Text style={[s.td, w(J[3]!)]}>{j.summary}{j.mileage !== null ? ` (${km(j.mileage)})` : ''}</Text>
            <Text style={[s.td, w(J[4]!)]}>{j.status}</Text>
            {m ? <Text style={[s.td, w(J[5]!), s.right]}>{money(j.billed)}</Text> : null}
            {m ? <Text style={[s.td, w(J[6]!), s.right]}>{money(j.paid)}</Text> : null}
          </View>
        ))}
        {report.jobs.length === 0 ? <Text style={s.empty}>No jobs were opened in this period.</Text> : null}
        {m && report.jobs.length > 0 ? (
          <View style={[s.row, { borderBottomWidth: 0, borderTopWidth: 1.2, borderTopColor: '#0F172A' }]} wrap={false}>
            <Text style={[s.td, s.bold, w(J[0]! + J[1]! + J[2]! + J[3]! + J[4]!)]}>Total for the period</Text>
            <Text style={[s.td, s.bold, w(J[5]!), s.right]}>{money(t.billed)}</Text>
            <Text style={[s.td, s.bold, w(J[6]!), s.right]}>{money(t.spent)}</Text>
          </View>
        ) : null}

        <Text style={s.footer} fixed render={({ pageNumber, totalPages }) => `${organisation.name} · Fleet report for ${report.fleetName} · Page ${pageNumber} of ${totalPages} · ${PLATFORM.poweredBy}`} />
      </Page>
    </Document>
  );
}
