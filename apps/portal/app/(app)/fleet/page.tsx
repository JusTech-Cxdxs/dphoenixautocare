import { layoutGuard } from '@/lib/authz/layout-guard';
import Link from 'next/link';
import { getFleets } from '@/lib/actions/fleet';
import { naira } from '@/lib/crm';
import { jobListHref, vehicleListHref } from '@/lib/fleet';
import { CrmIcon } from '@/components/crm/CrmIcon';
import { Chip, Empty, Kpi } from '@/components/crm/ui';

export const metadata = { title: 'Fleet' };

/**
 * Fleet: each client company with its vehicles in one view. The companies
 * with vehicles overdue or due for service come first.
 */
export default async function FleetPage() {
  const refused = await layoutGuard('crm.view', '/fleet');
  if (refused) return refused;
  const { fleets, money } = await getFleets();
  const sum = (pick: (f: (typeof fleets)[number]) => number) => fleets.reduce((s, f) => s + pick(f), 0);

  return (
    <div className="w-full max-w-7xl p-4 sm:p-8">
      <section className="ejo-roadmap-hero ejo-rise relative overflow-hidden rounded-[var(--ejo-radius-xl)] border border-[var(--ejo-border)] p-5 sm:p-8">
        <div className="ejo-orb pointer-events-none absolute -right-20 -top-24 h-72 w-72 rounded-full bg-[var(--ejo-primary)]/20 blur-3xl" aria-hidden="true" />
        <div className="relative flex min-w-0 items-start gap-4">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[var(--ejo-surface)] text-[var(--ejo-primary)] shadow-sm"><CrmIcon name="car" size={24} /></span>
          <div className="min-w-0">
            <h1 className="text-2xl font-bold text-[var(--ejo-text)] sm:text-3xl">Fleet</h1>
            <p className="mt-1 max-w-2xl text-sm text-[var(--ejo-text-muted)]">
              Each client company with its vehicles: mileage, last service, what is due next, what is in the workshop now, and what has been spent.
            </p>
          </div>
        </div>
      </section>

      {/* Each figure opens the list of exactly what it counts (the Fleets figure: the companies below). */}
      <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6" data-testid="fleet-figures">
        <Kpi icon="building" label="Fleets" value={fleets.length} href="#fleet-list" />
        <Kpi icon="car" label="Vehicles" value={sum((f) => f.totals.vehicles)} href={vehicleListHref('all')} delay={40} />
        <Kpi icon="alert" label="Overdue for service" value={sum((f) => f.totals.overdue)} tone={sum((f) => f.totals.overdue) > 0 ? 'error' : undefined} href={vehicleListHref('overdue')} delay={80} />
        <Kpi icon="clock" label="Due soon" value={sum((f) => f.totals.dueSoon)} tone={sum((f) => f.totals.dueSoon) > 0 ? 'warning' : undefined} href={vehicleListHref('due-soon')} delay={120} />
        <Kpi icon="wrench" label="In the workshop now" value={sum((f) => f.totals.inWorkshop)} href={vehicleListHref('in-workshop')} delay={160} />
        {money ? <Kpi icon="wallet" label="Spend this month" value={sum((f) => f.totals.spentThisMonth)} format="naira" href={jobListHref('month')} delay={200} /> : null}
      </div>

      <div className="mt-6">
        {fleets.length === 0 ? (
          <Empty
            icon="building"
            title="No fleets yet"
            text={<>A fleet is a client company with its vehicles. Register the company under <Link href="/crm?register=1#register" className="font-medium text-[var(--ejo-primary)] hover:underline">Customers</Link> as an organisation, then add its vehicles. It appears here once it has a vehicle.</>}
          />
        ) : (
          <ul id="fleet-list" className="grid scroll-mt-6 grid-cols-1 gap-4 lg:grid-cols-2" data-testid="fleet-list">
            {fleets.map((f) => (
              <li key={f.id}>
                <Link
                  href={`/fleet/${f.id}`}
                  prefetch={false}
                  data-testid="fleet-card"
                  className="ejo-rise block h-full rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 transition hover:border-[var(--ejo-primary)]/50 hover:shadow-md sm:p-5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h2 className="break-words text-base font-semibold text-[var(--ejo-text)]">{f.name}</h2>
                      <p className="mt-0.5 text-xs text-[var(--ejo-text-muted)]">
                        {f.totals.vehicles} {f.totals.vehicles === 1 ? 'vehicle' : 'vehicles'}
                        {f.contact.name !== f.name ? <> · Contact: {f.contact.name}{f.contact.role ? ` (${f.contact.role})` : ''}</> : null}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {f.totals.overdue > 0 ? <Chip tone="error">{f.totals.overdue} overdue</Chip> : null}
                      {f.totals.dueSoon > 0 ? <Chip tone="warning">{f.totals.dueSoon} due soon</Chip> : null}
                      {f.totals.inWorkshop > 0 ? <Chip tone="brand">{f.totals.inWorkshop} in the workshop</Chip> : null}
                      {f.totals.overdue + f.totals.dueSoon + f.totals.inWorkshop === 0 ? <Chip tone="success">All on track</Chip> : null}
                    </div>
                  </div>
                  {money ? (
                    <dl className="mt-4 grid grid-cols-3 gap-3 border-t border-[var(--ejo-border)] pt-3 text-sm">
                      <div className="min-w-0"><dt className="text-[11px] font-medium uppercase tracking-wide text-[var(--ejo-text-muted)]">This month</dt><dd className="break-words font-semibold tabular-nums text-[var(--ejo-text)]">{naira(f.totals.spentThisMonth)}</dd></div>
                      <div className="min-w-0"><dt className="text-[11px] font-medium uppercase tracking-wide text-[var(--ejo-text-muted)]">This year</dt><dd className="break-words font-semibold tabular-nums text-[var(--ejo-text)]">{naira(f.totals.spentThisYear)}</dd></div>
                      <div className="min-w-0"><dt className="text-[11px] font-medium uppercase tracking-wide text-[var(--ejo-text-muted)]">Still owed</dt><dd className={`break-words font-semibold tabular-nums ${f.totals.outstanding > 0 ? 'text-[var(--ejo-warning)]' : 'text-[var(--ejo-text)]'}`}>{naira(f.totals.outstanding)}</dd></div>
                    </dl>
                  ) : null}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
