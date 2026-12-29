import { layoutGuard } from '@/lib/authz/layout-guard';
import Link from 'next/link';
import { getFleetJobs, type FleetJobListRow } from '@/lib/actions/fleet';
import { JOB_STATUS_LABEL, jobTone, naira } from '@/lib/crm';
import { JOB_SHOWS, JOB_SHOW_LABEL, dayText, isJobShow, jobShowIsMoney, type JobShow } from '@/lib/fleet';
import { CrmIcon } from '@/components/crm/CrmIcon';
import { Chip, Empty, Section } from '@/components/crm/ui';

export const metadata = { title: 'Fleet jobs' };

const th = 'px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-[var(--ejo-text-muted)]';
const td = 'px-3 py-2.5 align-top text-sm text-[var(--ejo-text)]';
const field = 'min-h-10 w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';

/** What the list says about each line: when, and what the amount is. */
const WORDS: Record<JobShow, { intro: string; date: string; amount: string; total: string }> = {
  open: { intro: 'Job Cards not yet closed: the vehicles are in the workshop now.', date: 'Opened', amount: 'Billed so far', total: 'Billed so far, in all' },
  month: { intro: 'Money received this month, less refunds, job by job; and invoices from the system used before dated this month.', date: 'Paid on', amount: 'Paid', total: 'Spend this month' },
  year: { intro: 'Money received this year, less refunds, job by job; and invoices from the system used before dated this year.', date: 'Paid on', amount: 'Paid', total: 'Spend this year' },
  'all-time': { intro: 'All money received, less refunds, job by job; and every invoice from the system used before.', date: 'Last paid', amount: 'Paid', total: 'Spend, all time' },
  owed: { intro: 'Finished jobs with something still to pay, the oldest first.', date: 'Finished', amount: 'Still owed', total: 'Still owed, in all' },
};

/** Where a line opens: the Job Card, or for an invoice from before, the vehicle (or the company's history). */
function lineHref(l: FleetJobListRow): string {
  if (l.source === 'JOB_CARD') return `/workshop/job-cards/${l.id}`;
  if (l.vehicleId) return `/fleet/vehicles/${l.vehicleId}`;
  return `/crm/customers/${l.fleetId}?tab=jobs`;
}

function StatusChip({ l }: { l: FleetJobListRow }) {
  if (l.source !== 'JOB_CARD') return <Chip tone="muted">Earlier system</Chip>;
  return <Chip tone={l.status === 'CANCELLED' ? 'error' : jobTone('JC', l.status)}>{JOB_STATUS_LABEL.JC[l.status] ?? l.status}</Chip>;
}

type Search = { show?: string | string[]; company?: string | string[] };

/**
 * The jobs behind a figure on the Fleet pages: the open jobs, the spend this
 * month, this year or all time, and what is still owed; across every fleet
 * or for one company. The amounts add up to the figure.
 */
export default async function FleetJobsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const refused = await layoutGuard('crm.view', '/fleet');
  if (refused) return refused;
  const sp = await searchParams;
  const show: JobShow = isJobShow(one(sp.show)) ? (one(sp.show) as JobShow) : 'open';
  const companyId = one(sp.company).trim().slice(0, 64) || undefined;
  const { rows, total, hidden, money, companies, company } = await getFleetJobs({ show, company: companyId });
  const words = WORDS[show];
  // Without money totals only the open jobs are listed, with no amounts.
  const withMoney = money;

  const hrefFor = (s: JobShow) => {
    const p = new URLSearchParams({ show: s });
    if (companyId) p.set('company', companyId);
    return `/fleet/jobs?${p.toString()}`;
  };
  const count = `${rows.length} ${rows.length === 1 ? 'job' : 'jobs'}`;
  const shows = JOB_SHOWS.filter((s) => money || !jobShowIsMoney(s));

  return (
    <div className="w-full max-w-7xl p-4 sm:p-8">
      <Link href={company ? `/fleet/${company.id}` : '/fleet'} className="inline-flex min-h-11 items-center text-sm text-[var(--ejo-text-muted)] hover:text-[var(--ejo-text)]">← {company ? company.name : 'All fleets'}</Link>

      <section className="ejo-rise mt-3 rounded-[var(--ejo-radius-xl)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5 sm:p-6">
        <div className="flex min-w-0 items-start gap-4">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[var(--ejo-primary)]/10 text-[var(--ejo-primary)]"><CrmIcon name={jobShowIsMoney(show) ? 'wallet' : 'wrench'} size={24} /></span>
          <div className="min-w-0">
            <h1 className="break-words text-2xl font-bold text-[var(--ejo-text)]">{JOB_SHOW_LABEL[show]}</h1>
            <p className="mt-1 text-sm text-[var(--ejo-text-muted)]">
              {company ? <>For <span className="font-medium text-[var(--ejo-text)]">{company.name}</span>. </> : companyId ? 'This company is not one of your fleets. ' : 'For every fleet. '}
              {words.intro}
            </p>
            {hidden ? null : (
              <p className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-base font-semibold text-[var(--ejo-text)]">
                <span data-testid="fleet-list-count">{count}</span>
                {withMoney ? <span className="tabular-nums" data-testid="fleet-list-total" data-amount={total}>{words.total}: {naira(total)}</span> : null}
              </p>
            )}
          </div>
        </div>
      </section>

      <nav aria-label="Which jobs" className="mt-4 flex flex-wrap gap-2">
        {shows.map((s) => (
          <Link
            key={s}
            href={hrefFor(s)}
            prefetch={false}
            aria-current={s === show ? 'page' : undefined}
            className={`inline-flex min-h-10 items-center rounded-full border px-4 text-sm font-medium ${s === show ? 'border-[var(--ejo-primary)] bg-[var(--ejo-primary)]/10 text-[var(--ejo-primary)]' : 'border-[var(--ejo-border)] text-[var(--ejo-text)] hover:border-[var(--ejo-primary)]/50'}`}
          >
            {JOB_SHOW_LABEL[s]}
          </Link>
        ))}
      </nav>

      <form action="/fleet/jobs" method="get" className="mt-4 grid grid-cols-1 gap-3 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <input type="hidden" name="show" value={show} />
        <label className="block min-w-0 text-xs font-medium text-[var(--ejo-text-muted)]">
          Company
          <select name="company" defaultValue={companyId ?? ''} className={`${field} mt-1`}>
            <option value="">All companies</option>
            {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <button type="submit" className="min-h-10 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-semibold text-white hover:opacity-90">Show</button>
      </form>

      <div className="mt-6">
        {hidden ? (
          <Empty icon="wallet" title="Money totals are switched off" text="Money totals are switched off for the Front Desk (Organisation → How the workshop runs). The Owner / MD can see this list." />
        ) : (
          <Section icon={jobShowIsMoney(show) ? 'wallet' : 'wrench'} title={JOB_SHOW_LABEL[show]} subtitle={count}>
            {rows.length === 0 ? (
              <Empty icon="wrench" title="Nothing here" text={show === 'open' ? 'No job is open for these vehicles right now.' : show === 'owed' ? 'Nothing is owed on finished jobs.' : 'No money was received in this period.'} />
            ) : (
              <>
                {/* Phones: one card per job. */}
                <ul className="space-y-3 md:hidden">
                  {rows.map((l) => (
                      <li key={`${l.source}-${l.id}`} data-testid="fleet-list-row" className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] p-3">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <Link href={lineHref(l)} prefetch={false} className="inline-flex min-h-11 items-center text-base font-semibold text-[var(--ejo-primary)] hover:underline">{l.number}</Link>
                            <p className="text-xs text-[var(--ejo-text-muted)]">{words.date} {dayText(l.at)}</p>
                          </div>
                          <StatusChip l={l} />
                        </div>
                        <p className="mt-2 break-words text-sm text-[var(--ejo-text)]">{l.summary}</p>
                        <p className="mt-1 break-words text-xs text-[var(--ejo-text-muted)]">
                          {l.vehicleId ? <Link href={`/fleet/vehicles/${l.vehicleId}`} prefetch={false} className="inline-flex min-h-11 items-center hover:text-[var(--ejo-primary)]">{l.plate}</Link> : l.plate}
                          {' · '}
                          <Link href={`/fleet/${l.fleetId}`} prefetch={false} className="inline-flex min-h-11 items-center hover:text-[var(--ejo-primary)]">{l.fleetName}</Link>
                        </p>
                        {withMoney ? <p className="mt-2 text-sm"><span className="text-[var(--ejo-text-muted)]">{words.amount}: </span><span className="font-semibold tabular-nums text-[var(--ejo-text)]">{naira(l.amount)}</span></p> : null}
                      </li>
                  ))}
                </ul>
                {withMoney ? (
                  <p className="mt-3 flex justify-between gap-3 border-t border-[var(--ejo-border)] pt-3 text-sm font-semibold text-[var(--ejo-text)] md:hidden"><span>{words.total}</span><span className="tabular-nums">{naira(total)}</span></p>
                ) : null}
                {/* Tablets and computers: a table. */}
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full min-w-[50rem] border-collapse">
                    <thead>
                      <tr className="border-b border-[var(--ejo-border)]">
                        <th className={th}>{words.date}</th>
                        <th className={th}>Job</th>
                        <th className={th}>Plate</th>
                        <th className={th}>Company</th>
                        <th className={th}>Work</th>
                        <th className={th}>Status</th>
                        {withMoney ? <th className={`${th} text-right`}>{words.amount}</th> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((l) => (
                          <tr key={`${l.source}-${l.id}`} data-testid="fleet-list-row" className="border-b border-[var(--ejo-border)] last:border-0">
                            <td className={`${td} whitespace-nowrap`}>{dayText(l.at)}</td>
                            <td className={`${td} whitespace-nowrap font-medium`}><Link href={lineHref(l)} prefetch={false} className="text-[var(--ejo-primary)] hover:underline">{l.number}</Link></td>
                            <td className={`${td} whitespace-nowrap`}>{l.vehicleId ? <Link href={`/fleet/vehicles/${l.vehicleId}`} prefetch={false} className="hover:text-[var(--ejo-primary)]">{l.plate}</Link> : l.plate}</td>
                            <td className={td}><Link href={`/fleet/${l.fleetId}`} prefetch={false} className="hover:text-[var(--ejo-primary)]">{l.fleetName}</Link></td>
                            <td className={td}>{l.summary}</td>
                            <td className={td}><StatusChip l={l} /></td>
                            {withMoney ? <td className={`${td} whitespace-nowrap text-right tabular-nums`}>{naira(l.amount)}</td> : null}
                          </tr>
                      ))}
                    </tbody>
                    {withMoney ? (
                      <tfoot>
                        <tr className="border-t-2 border-[var(--ejo-border)]">
                          <td className={`${td} font-semibold`} colSpan={6}>{words.total}</td>
                          <td className={`${td} whitespace-nowrap text-right font-semibold tabular-nums`}>{naira(total)}</td>
                        </tr>
                      </tfoot>
                    ) : null}
                  </table>
                </div>
              </>
            )}
          </Section>
        )}
      </div>
    </div>
  );
}
