import { layoutGuard } from '@/lib/authz/layout-guard';
import Link from 'next/link';
import { getFleetVehicles } from '@/lib/actions/fleet';
import { naira, type Tone } from '@/lib/crm';
import { DUE_LABEL, VEHICLE_SHOWS, VEHICLE_SHOW_LABEL, VEHICLE_SORTS, VEHICLE_SORT_LABEL, dueText, isVehicleShow, isVehicleSort, lastServiceText, nextDueText, type DueStatus, type VehicleShow, type VehicleSort } from '@/lib/fleet';
import { CrmIcon } from '@/components/crm/CrmIcon';
import { Chip, Empty, Section } from '@/components/crm/ui';

export const metadata = { title: 'Fleet vehicles' };

const DUE_TONE: Record<DueStatus, Tone> = { OVERDUE: 'error', DUE_SOON: 'warning', ON_TRACK: 'success', UNKNOWN: 'muted' };
const km = (n: number | null) => (n === null ? '—' : `${n.toLocaleString('en-NG')} km`);
const th = 'px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-[var(--ejo-text-muted)]';
const td = 'px-3 py-2.5 align-top text-sm text-[var(--ejo-text)]';
const field = 'min-h-10 w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';

type Search = { show?: string | string[]; company?: string | string[]; q?: string | string[]; sort?: string | string[] };

/**
 * The vehicles behind a figure on the Fleet pages: all of them, the ones
 * overdue or due for service, or the ones in the workshop now; across every
 * fleet or for one company. Searched and sorted with a plain form, so it
 * works without JavaScript too.
 */
export default async function FleetVehiclesPage({ searchParams }: { searchParams: Promise<Search> }) {
  const refused = await layoutGuard('crm.view', '/fleet');
  if (refused) return refused;
  const sp = await searchParams;
  const show: VehicleShow = isVehicleShow(one(sp.show)) ? (one(sp.show) as VehicleShow) : 'all';
  const sort: VehicleSort = isVehicleSort(one(sp.sort)) ? (one(sp.sort) as VehicleSort) : 'attention';
  const q = one(sp.q).trim().slice(0, 80);
  const companyId = one(sp.company).trim().slice(0, 64) || undefined;
  const { rows, companies, company, money } = await getFleetVehicles({ show, company: companyId, q, sort });

  const hrefFor = (s: VehicleShow) => {
    const p = new URLSearchParams({ show: s });
    if (companyId) p.set('company', companyId);
    if (q) p.set('q', q);
    if (sort !== 'attention') p.set('sort', sort);
    return `/fleet/vehicles?${p.toString()}`;
  };
  const count = `${rows.length} ${rows.length === 1 ? 'vehicle' : 'vehicles'}`;

  return (
    <div className="w-full max-w-7xl p-4 sm:p-8">
      <Link href={company ? `/fleet/${company.id}` : '/fleet'} className="text-sm text-[var(--ejo-text-muted)] hover:text-[var(--ejo-text)]">← {company ? company.name : 'All fleets'}</Link>

      <section className="ejo-rise mt-3 rounded-[var(--ejo-radius-xl)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5 sm:p-6">
        <div className="flex min-w-0 items-start gap-4">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[var(--ejo-primary)]/10 text-[var(--ejo-primary)]"><CrmIcon name="car" size={24} /></span>
          <div className="min-w-0">
            <h1 className="break-words text-2xl font-bold text-[var(--ejo-text)]">{VEHICLE_SHOW_LABEL[show]}</h1>
            <p className="mt-1 text-sm text-[var(--ejo-text-muted)]">
              {company ? <>Vehicles of <span className="font-medium text-[var(--ejo-text)]">{company.name}</span></> : companyId ? 'This company is not one of your fleets.' : 'Vehicles of every fleet'}
              {q ? <> · matching “{q}”</> : null}
            </p>
            <p className="mt-2 text-base font-semibold text-[var(--ejo-text)]" data-testid="fleet-list-count">{count}</p>
          </div>
        </div>
      </section>

      <nav aria-label="Which vehicles" className="mt-4 flex flex-wrap gap-2">
        {VEHICLE_SHOWS.map((s) => (
          <Link
            key={s}
            href={hrefFor(s)}
            prefetch={false}
            aria-current={s === show ? 'page' : undefined}
            className={`inline-flex min-h-10 items-center rounded-full border px-4 text-sm font-medium ${s === show ? 'border-[var(--ejo-primary)] bg-[var(--ejo-primary)]/10 text-[var(--ejo-primary)]' : 'border-[var(--ejo-border)] text-[var(--ejo-text)] hover:border-[var(--ejo-primary)]/50'}`}
          >
            {VEHICLE_SHOW_LABEL[s]}
          </Link>
        ))}
      </nav>

      <form action="/fleet/vehicles" method="get" className="mt-4 grid grid-cols-1 gap-3 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-end">
        <input type="hidden" name="show" value={show} />
        <label className="block min-w-0 text-xs font-medium text-[var(--ejo-text-muted)]">
          Company
          <select name="company" defaultValue={companyId ?? ''} className={`${field} mt-1`}>
            <option value="">All companies</option>
            {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className="block min-w-0 text-xs font-medium text-[var(--ejo-text-muted)]">
          Search
          <input type="search" name="q" defaultValue={q} placeholder="Plate, make, model or company" className={`${field} mt-1`} />
        </label>
        <label className="block min-w-0 text-xs font-medium text-[var(--ejo-text-muted)]">
          Sort by
          <select name="sort" defaultValue={sort} className={`${field} mt-1`}>
            {VEHICLE_SORTS.map((s) => <option key={s} value={s}>{VEHICLE_SORT_LABEL[s]}</option>)}
          </select>
        </label>
        <button type="submit" className="min-h-10 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-semibold text-white hover:opacity-90">Show</button>
      </form>

      <div className="mt-6">
        <Section icon="car" title={VEHICLE_SHOW_LABEL[show]} subtitle={count}>
          {rows.length === 0 ? (
            <Empty icon="car" title="No vehicles here" text={q ? 'Nothing matches the search. Try fewer words, or clear it.' : 'No vehicle fits this list right now.'} />
          ) : (
            <>
              {/* Phones: one card per vehicle. */}
              <ul className="space-y-3 md:hidden">
                {rows.map((r) => (
                  <li key={r.id} data-testid="fleet-list-row" className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] p-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <Link href={`/fleet/vehicles/${r.id}`} prefetch={false} className="text-base font-semibold text-[var(--ejo-primary)] hover:underline">{r.plate}</Link>
                        <p className="text-sm text-[var(--ejo-text-muted)]">{r.name}</p>
                        <Link href={`/fleet/${r.fleetId}`} prefetch={false} className="break-words text-xs text-[var(--ejo-text-muted)] hover:text-[var(--ejo-primary)]">{r.fleetName}</Link>
                      </div>
                      <Chip tone={DUE_TONE[r.due]}>{DUE_LABEL[r.due]}</Chip>
                    </div>
                    <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
                      <div><dt className="text-[11px] uppercase tracking-wide text-[var(--ejo-text-muted)]">Mileage</dt><dd className="tabular-nums text-[var(--ejo-text)]">{km(r.mileage)}</dd></div>
                      <div><dt className="text-[11px] uppercase tracking-wide text-[var(--ejo-text-muted)]">Last service</dt><dd className="text-[var(--ejo-text)]">{lastServiceText(r)}</dd></div>
                      <div className="col-span-2"><dt className="text-[11px] uppercase tracking-wide text-[var(--ejo-text-muted)]">Next service due</dt><dd className="text-[var(--ejo-text)]">{nextDueText(r)}{r.nextDue ? <span className="text-[var(--ejo-text-muted)]"> · {dueText(r)}</span> : null}</dd></div>
                      <div><dt className="text-[11px] uppercase tracking-wide text-[var(--ejo-text-muted)]">Open jobs</dt><dd className="text-[var(--ejo-text)]">{r.openJobs.length === 0 ? 'None' : r.openJobs.map((j, i) => <span key={j.id}>{i > 0 ? ', ' : ''}<Link href={`/workshop/job-cards/${j.id}`} prefetch={false} className="font-medium text-[var(--ejo-primary)] hover:underline">{j.number}</Link></span>)}</dd></div>
                      {money ? <div><dt className="text-[11px] uppercase tracking-wide text-[var(--ejo-text-muted)]">Total spent</dt><dd className="font-semibold tabular-nums text-[var(--ejo-text)]">{naira(r.totalSpent)}</dd></div> : null}
                    </dl>
                  </li>
                ))}
              </ul>
              {/* Tablets and computers: a table. */}
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full min-w-[52rem] border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--ejo-border)]">
                      <th className={th}>Plate</th>
                      <th className={th}>Make and model</th>
                      <th className={th}>Company</th>
                      <th className={`${th} text-right`}>Mileage</th>
                      <th className={th}>Next service due</th>
                      <th className={th}>Open jobs</th>
                      {money ? <th className={`${th} text-right`}>Total spent</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id} data-testid="fleet-list-row" className="border-b border-[var(--ejo-border)] last:border-0">
                        <td className={`${td} whitespace-nowrap font-semibold`}><Link href={`/fleet/vehicles/${r.id}`} prefetch={false} className="text-[var(--ejo-primary)] hover:underline">{r.plate}</Link></td>
                        <td className={td}>{r.name}</td>
                        <td className={td}><Link href={`/fleet/${r.fleetId}`} prefetch={false} className="hover:text-[var(--ejo-primary)]">{r.fleetName}</Link></td>
                        <td className={`${td} text-right tabular-nums`}>{km(r.mileage)}</td>
                        <td className={td}>
                          <div className="flex flex-wrap items-center gap-2"><span>{nextDueText(r)}</span><Chip tone={DUE_TONE[r.due]}>{r.nextDue ? dueText(r) : DUE_LABEL[r.due]}</Chip></div>
                        </td>
                        <td className={td}>{r.openJobs.length === 0 ? <span className="text-[var(--ejo-text-muted)]">None</span> : r.openJobs.map((j, i) => <span key={j.id}>{i > 0 ? ', ' : ''}<Link href={`/workshop/job-cards/${j.id}`} prefetch={false} className="font-medium text-[var(--ejo-primary)] hover:underline">{j.number}</Link></span>)}</td>
                        {money ? <td className={`${td} text-right font-semibold tabular-nums`}>{naira(r.totalSpent)}</td> : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Section>
      </div>
    </div>
  );
}
