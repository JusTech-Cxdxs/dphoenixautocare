import Link from 'next/link';
import { layoutGuardRoute } from '@/lib/authz/layout-guard';
import { pageOf, readPaging } from '@/lib/list-paging';
import { ListPager } from '@/components/ListPager';
import { LiveSearchInput } from '@/components/LiveSearchInput';
import { dailyCashReportFor, outstandingReportFor, profitReportFor, type ProfitBy } from '@/lib/purchase-requests/server';
import { marginText, monthLabel, purchaseTypeLabel, reportPeriod } from '@/lib/purchase-requests/rules';
import { CUSTOMER_GROUP_LABEL } from '@/lib/estimate-line-types';
import { formatDateOnly, formatDayAndTime } from '@/lib/utils/format-date';
import { nairaText } from '@/lib/whatsapp-messages';
import { PageHeader } from '@/components/ui';
import { Empty } from '@/components/crm/ui';
import { ResponsiveTable } from '@/components/ui/ResponsiveTable';
import { ExportAction } from '@/components/ExportAction';
import { card, Figure, input, lbl, money, plain, primary, ProfitText, td, th } from '@/components/purchase-requests/ui';
import { canFindPrivate } from '@/lib/private-customers';
import { searchRowMatches } from '@/lib/private-mask';

export const metadata = { title: 'Profit and cash' };

type Tab = 'profit' | 'cash' | 'outstanding';
const BY: { key: ProfitBy; label: string; head: string }[] = [
  { key: 'job', label: 'Per job', head: 'Job Card' },
  { key: 'vehicle', label: 'Per vehicle', head: 'Vehicle' },
  { key: 'customer', label: 'Per customer', head: 'Customer' },
  { key: 'month', label: 'Per month', head: 'Month' },
];
const dayText = (key: string) => (key === 'Total' ? 'Total' : formatDateOnly(new Date(`${key}T12:00:00+01:00`)));

/**
 * Profit and cash, for the MD alone: profit per job, vehicle, customer and
 * month (Parts & services, Labour, Sundry: charged against cost, and the
 * margin), the daily cash summary and the cash still out with each person.
 * Each on screen, in Excel and as a PDF.
 */
export default async function ProfitPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const refused = await layoutGuardRoute('/workshop/profit');
  if (refused) return refused;
  const sp = await searchParams;
  const tab: Tab = sp.tab === 'cash' || sp.tab === 'outstanding' ? sp.tab : 'profit';
  const pill = (on: boolean) => `inline-flex min-h-11 items-center rounded-full px-4 text-sm font-medium ${on ? 'bg-[var(--ejo-primary)] text-white' : 'border border-[var(--ejo-border)] text-[var(--ejo-text)] hover:border-[var(--ejo-primary)]'}`;
  const q = (over: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...sp, ...over })) if (v) u.set(k, v);
    return `/workshop/profit?${u.toString()}`;
  };
  // The period being shown (this month so far unless chosen): the date boxes start with it.
  const period = reportPeriod({ from: sp.from, to: sp.to });
  const pdfHref = `/api/reports/profit?${new URLSearchParams(Object.entries({ ...sp, tab }).filter(([, v]) => Boolean(v)) as [string, string][]).toString()}`;

  return (
    <div className="w-full max-w-7xl p-4 sm:p-8">
      <PageHeader
        icon="money"
        back={{ href: '/workshop/purchase-requests', label: 'Back to Purchase Requests' }}
        title="Profit and cash"
        description="The MD’s figures: profit on invoiced jobs, the cash that came in and went out each day, and the cash still out with staff. Staff only; customers never see these. Money in Naira, days in Lagos time; VAT is left out of profit."
      />
      <div className="flex flex-wrap items-center gap-2" role="navigation" aria-label="Which report">
        <Link href={q({ tab: 'profit' })} className={pill(tab === 'profit')} data-testid="report-tab-profit">Profit</Link>
        <Link href={q({ tab: 'cash' })} className={pill(tab === 'cash')} data-testid="report-tab-cash">Daily cash</Link>
        <Link href={q({ tab: 'outstanding' })} className={pill(tab === 'outstanding')} data-testid="report-tab-outstanding">Cash outstanding</Link>
      </div>

      {tab !== 'outstanding' ? (
        <form method="get" action="/workshop/profit" className="mt-4 grid grid-cols-2 gap-3 sm:flex sm:flex-wrap sm:items-end" data-testid="report-period">
          <input type="hidden" name="tab" value={tab} />
          {sp.by ? <input type="hidden" name="by" value={sp.by} /> : null}
          {sp.cash ? <input type="hidden" name="cash" value={sp.cash} /> : null}
          <div><label className={lbl} htmlFor="from">From</label><input id="from" name="from" type="date" defaultValue={period.from} className={input} /></div>
          <div><label className={lbl} htmlFor="to">To</label><input id="to" name="to" type="date" defaultValue={period.to} className={input} /></div>
          <button type="submit" className={`${primary} col-span-2 sm:col-span-1`}>Show</button>
        </form>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {tab === 'profit' ? <ExportAction kind="profit" params={sp} label="Excel" align="left" /> : tab === 'cash' ? <ExportAction kind="daily-cash" params={sp} label="Excel" align="left" /> : <ExportAction kind="cash-outstanding" params={sp} label="Excel" align="left" />}
        <a href={`${pdfHref}&download=1`} className={plain} data-testid="report-pdf">PDF</a>
      </div>

      <div className="mt-5">
        {tab === 'profit' ? <ProfitTab sp={sp} q={q} pill={pill} /> : tab === 'cash' ? <CashTab sp={sp} q={q} pill={pill} /> : <OutstandingTab sp={sp} />}
      </div>
    </div>
  );
}

async function ProfitTab({ sp, q, pill }: { sp: Record<string, string | undefined>; q: (o: Record<string, string | undefined>) => string; pill: (on: boolean) => string }) {
  const r = await profitReportFor(sp);
  const t = r.total;
  const head = BY.find((b) => b.key === r.by)!.head;
  // Phase 4: 25 or 50 rows to a page, with a search by job card, plate, customer or month.
  // A private client's row is found by its own numbers or P-number only for anyone who may not find private clients (lib/private-mask).
  const search = (sp.q ?? '').trim();
  const find = await canFindPrivate();
  const found = search ? r.rows.filter((row) => searchRowMatches(search, r.by === 'month' ? { isPrivate: false, open: [row.label, monthLabel(row.label)] } : row.search, find)) : r.rows;
  const shown = pageOf(found, readPaging(sp));
  const params = Object.fromEntries(Object.entries({ ...sp, tab: 'profit', page: undefined, size: undefined }).filter(([, v]) => Boolean(v)));
  return (
    <>
      <p className="mb-3 text-sm text-[var(--ejo-text-muted)]" data-testid="profit-period">Jobs invoiced {formatDateOnly(r.period.gte)} to {formatDateOnly(new Date(r.period.lt.getTime() - 1))}.</p>
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="profit-figures">
        <Figure label="Charged" value={nairaText(t.charged)} hint={`${r.jobs} ${r.jobs === 1 ? 'job' : 'jobs'}`} testId="profit-charged" />
        <Figure label="Cost" value={nairaText(t.cost)} testId="profit-cost" />
        <Figure label="Profit" value={nairaText(t.profit)} tone={t.profit < 0 ? 'error' : 'success'} testId="profit-total" />
        <Figure label="Margin" value={marginText(t.margin)} testId="profit-margin" />
      </div>
      <div className="mb-4 flex flex-wrap gap-2" role="navigation" aria-label="Profit by">
        {BY.map((b) => <Link key={b.key} href={q({ tab: 'profit', by: b.key })} className={pill(r.by === b.key)} data-testid={`profit-by-${b.key}`}>{b.label}</Link>)}
      </div>
      <form method="get" action="/workshop/profit" role="search" className="mb-4 flex flex-wrap gap-2" data-testid="profit-search">
        {Object.entries(params).filter(([k]) => k !== 'q').map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <label htmlFor="profit-q" className="sr-only">Search the profit list</label>
        <LiveSearchInput id="profit-q" type="search" name="q" defaultValue={sp.q ?? ''} placeholder="Job card, plate, customer or month…" className="min-h-11 w-full max-w-md rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]" />
        <button type="submit" className="min-h-11 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-4 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-surface)]">Search</button>
      </form>
      {t.missingCost ? <p className="mb-3 text-sm text-[var(--ejo-text-muted)]">{t.missingCost} line{t.missingCost === 1 ? ' has' : 's have'} no cost price, counted as ₦0.00 (labour usually has none).</p> : null}
      {shown.total === 0 ? <Empty icon="chart" title={search ? 'Nothing matches the search' : 'No invoiced jobs in this period'} /> : (
        <section className={card}>
          <ResponsiveTable label="Profit" flush>
            <table className="w-full" data-testid="profit-table">
              <thead><tr><th className={th}>{head}</th><th className={th}>{CUSTOMER_GROUP_LABEL.services}</th><th className={th}>{CUSTOMER_GROUP_LABEL.labour}</th><th className={th}>{CUSTOMER_GROUP_LABEL.sundry}</th><th className={th}>Charged</th><th className={th}>Cost</th><th className={th}>Profit</th></tr></thead>
              <tbody>
                {shown.items.map((row) => (
                  <tr key={row.key} className="border-t border-[var(--ejo-border)]" data-testid="profit-row" data-key={row.label}>
                    <td className={td}>
                      {row.href ? <Link href={row.href} prefetch={false} className="font-medium text-[var(--ejo-primary)] hover:underline">{r.by === 'month' ? monthLabel(row.label) : row.label}</Link> : <span className="font-medium">{r.by === 'month' ? monthLabel(row.label) : row.label}</span>}
                      {row.sub ? <span className="block text-xs text-[var(--ejo-text-muted)]">{row.sub}</span> : null}
                      {r.by !== 'job' ? <span className="block text-xs text-[var(--ejo-text-muted)]">{row.jobs} {row.jobs === 1 ? 'job' : 'jobs'}</span> : null}
                    </td>
                    {(['services', 'labour', 'sundry'] as const).map((g) => (
                      <td key={g} className={`${td} tabular-nums`} data-label={CUSTOMER_GROUP_LABEL[g]}>{money(row.profit.groups[g].charged)}<span className="block text-xs text-[var(--ejo-text-muted)]">cost {money(row.profit.groups[g].cost)}</span></td>
                    ))}
                    <td className={`${td} tabular-nums`} data-label="Charged">{money(row.profit.charged)}{row.profit.deductions ? <span className="block text-xs text-[var(--ejo-text-muted)]">after {money(row.profit.deductions)} off</span> : null}</td>
                    <td className={`${td} tabular-nums`} data-label="Cost">{money(row.profit.cost)}</td>
                    <td className={td} data-label="Profit"><ProfitText profit={row.profit.profit} margin={row.profit.margin} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ResponsiveTable>
          <ListPager basePath="/workshop/profit" params={params} paging={shown.paging} total={shown.total} noun="rows" testId="profit-pager" />
        </section>
      )}
    </>
  );
}

async function CashTab({ sp, q, pill }: { sp: Record<string, string | undefined>; q: (o: Record<string, string | undefined>) => string; pill: (on: boolean) => string }) {
  const r = await dailyCashReportFor(sp);
  const t = r.total;
  const moves = pageOf(r.entries, readPaging(sp));
  const params = Object.fromEntries(Object.entries({ ...sp, tab: 'cash', page: undefined, size: undefined }).filter(([, v]) => Boolean(v)));
  return (
    <>
      <p className="mb-3 text-sm text-[var(--ejo-text-muted)]" data-testid="cash-period">Money in and out {formatDateOnly(r.period.gte)} to {formatDateOnly(new Date(r.period.lt.getTime() - 1))}.</p>
      <div className="mb-4 flex flex-wrap gap-2" role="navigation" aria-label="Which money">
        <Link href={q({ tab: 'cash', cash: undefined })} className={pill(!r.cashOnly)} data-testid="cash-all">Cash and transfers</Link>
        <Link href={q({ tab: 'cash', cash: 'only' })} className={pill(r.cashOnly)} data-testid="cash-only">Cash only</Link>
      </div>
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="cash-figures">
        <Figure label="In from customers" value={nairaText(t.fromCustomers)} hint={t.refunds ? `${nairaText(t.refunds)} refunded` : undefined} testId="cash-in" />
        <Figure label="Out on purchases" value={nairaText(t.cashGiven + t.extraPaid)} hint={t.extraPaid ? `incl. ${nairaText(t.extraPaid)} extra paid` : undefined} testId="cash-out" />
        <Figure label="Change brought back" value={nairaText(t.changeReturned)} testId="cash-change" />
        <Figure label="Balance" value={nairaText(t.balance)} tone={t.balance < 0 ? 'error' : undefined} testId="cash-balance" />
      </div>
      {r.days.length === 0 ? <Empty icon="wallet" title="No money moved in this period" /> : (
        <section className={`${card} mb-5`}>
          <ResponsiveTable label="Daily cash" flush>
            <table className="w-full" data-testid="cash-table">
              <thead><tr><th className={th}>Day</th><th className={th}>From customers</th><th className={th}>Refunds</th><th className={th}>Cash out on purchases</th><th className={th}>Change back</th><th className={th}>Extra paid</th><th className={th}>Balance</th></tr></thead>
              <tbody>
                {[...r.days, t].map((d) => (
                  <tr key={d.day} className={`border-t border-[var(--ejo-border)] ${d.day === 'Total' ? 'font-semibold' : ''}`} data-testid="cash-row">
                    <td className={td}>{dayText(d.day)}</td>
                    <td className={`${td} tabular-nums`} data-label="From customers">{money(d.fromCustomers)}</td>
                    <td className={`${td} tabular-nums`} data-label="Refunds">{money(d.refunds)}</td>
                    <td className={`${td} tabular-nums`} data-label="Cash out on purchases">{money(d.cashGiven)}</td>
                    <td className={`${td} tabular-nums`} data-label="Change back">{money(d.changeReturned)}</td>
                    <td className={`${td} tabular-nums`} data-label="Extra paid">{money(d.extraPaid)}</td>
                    <td className={`${td} tabular-nums`} data-label="Balance">{money(d.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ResponsiveTable>
        </section>
      )}
      {r.entries.length ? (
        <section className={card}>
          <h2 className="mb-2 text-base font-semibold text-[var(--ejo-text)]">Every movement</h2>
          <ul className="divide-y divide-[var(--ejo-border)]" data-testid="cash-entries">
            {moves.items.map((e, i) => (
              // eslint-disable-next-line react/no-array-index-key
              <li key={i} className="flex flex-wrap items-start justify-between gap-2 py-2 text-sm">
                <span className="min-w-0 text-[var(--ejo-text)]">{e.what}{e.who ? ` · ${e.who}` : ''}<span className="block text-xs text-[var(--ejo-text-muted)]">{formatDayAndTime(e.at)}{e.method ? ` · ${e.method === 'CASH' ? 'cash' : e.method === 'BANK_TRANSFER' || e.method === 'TRANSFER' ? 'transfer' : e.method.toLowerCase()}` : ''}</span></span>
                <span className={`font-medium tabular-nums ${e.kind === 'FROM_CUSTOMER' || e.kind === 'CHANGE_RETURNED' ? 'text-[var(--ejo-success)]' : 'text-[var(--ejo-text)]'}`}>{e.kind === 'FROM_CUSTOMER' || e.kind === 'CHANGE_RETURNED' ? '+' : '-'}{nairaText(e.amount)}</span>
              </li>
            ))}
          </ul>
          <ListPager basePath="/workshop/profit" params={params} paging={moves.paging} total={moves.total} noun="movements" testId="cash-pager" />
        </section>
      ) : null}
    </>
  );
}

async function OutstandingTab({ sp }: { sp: Record<string, string | undefined> }) {
  const r = await outstandingReportFor();
  const out = pageOf(r.requests, readPaging(sp));
  return (
    <>
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Figure label="Cash still out" value={nairaText(r.total)} tone={r.total > 0 ? 'warning' : undefined} testId="outstanding-total" />
        <Figure label="People holding cash" value={String(r.people.length)} />
      </div>
      {r.people.length === 0 ? <Empty icon="check" title="No cash is out" text="Every purchase is retired and its change brought back." /> : (
        <>
          <section className={`${card} mb-5`}>
            <ResponsiveTable label="Cash outstanding per person" flush>
              <table className="w-full" data-testid="outstanding-table">
                <thead><tr><th className={th}>Person</th><th className={th}>Requests</th><th className={th}>Still out</th><th className={th}>Given since</th></tr></thead>
                <tbody>
                  {r.people.map((p) => (
                    <tr key={p.personId} className="border-t border-[var(--ejo-border)]" data-testid="outstanding-row" data-person={p.personName}>
                      <td className={td}>{p.personName}</td>
                      <td className={td} data-label="Requests">{p.requests}</td>
                      <td className={`${td} font-semibold tabular-nums`} data-label="Still out">{money(p.amount)}</td>
                      <td className={td} data-label="Given since">{p.oldest ? formatDateOnly(p.oldest) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ResponsiveTable>
          </section>
          <section className={card}>
            <h2 className="mb-2 text-base font-semibold text-[var(--ejo-text)]">The purchases</h2>
            <ul className="divide-y divide-[var(--ejo-border)]">
              {out.items.map((v) => (
                <li key={v.id} className="flex flex-wrap items-start justify-between gap-2 py-2 text-sm">
                  <span className="min-w-0"><Link href={`/workshop/purchase-requests/${v.id}`} className="font-medium text-[var(--ejo-primary)] hover:underline">{v.referenceNumber}</Link> · {purchaseTypeLabel(v.purchaseType)}: {v.description}<span className="block text-xs text-[var(--ejo-text-muted)]">Job Card {v.job.jobNumber} · {v.collectedByName ?? 'not recorded'} · {v.retiredAt ? 'retired, change still to come' : 'not retired yet'}</span></span>
                  <span className="font-medium tabular-nums">{money(v.outstanding)}</span>
                </li>
              ))}
            </ul>
            <ListPager basePath="/workshop/profit" params={{ tab: 'outstanding' }} paging={out.paging} total={out.total} noun="purchases" testId="outstanding-pager" />
          </section>
        </>
      )}
    </>
  );
}
