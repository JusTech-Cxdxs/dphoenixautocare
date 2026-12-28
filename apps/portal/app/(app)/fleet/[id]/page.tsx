import { layoutGuard } from '@/lib/authz/layout-guard';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFleet } from '@/lib/actions/fleet';
import { JOB_STATUS_LABEL, jobTone, naira, type Tone } from '@/lib/crm';
import { DUE_LABEL, dayText, dueText, jobListHref, lastServiceText, nextDueText, vehicleListHref, type DueStatus } from '@/lib/fleet';
import { CrmIcon } from '@/components/crm/CrmIcon';
import { Chip, Empty, Kpi, NoticeBox, Section } from '@/components/crm/ui';
import { FleetReminderButton } from '@/components/fleet/FleetReminderButton';
import { FleetReportPanel } from '@/components/fleet/FleetReportPanel';
import { CreditTermsForm } from '@/components/crm/CreditTermsForm';
import { CreditTermsHistory } from '@/components/crm/CreditTermsHistory';

export const metadata = { title: 'Fleet' };

const DUE_TONE: Record<DueStatus, Tone> = { OVERDUE: 'error', DUE_SOON: 'warning', ON_TRACK: 'success', UNKNOWN: 'muted' };
const km = (n: number | null) => (n === null ? '—' : `${n.toLocaleString('en-NG')} km`);
const th = 'px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-[var(--ejo-text-muted)]';
const td = 'px-3 py-2.5 align-top text-sm text-[var(--ejo-text)]';

/** One fleet: the client company, its vehicles with their figures, the report, the reminders and the full job history. */
export default async function FleetDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ status?: string; error?: string }> }) {
  const refused = await layoutGuard('crm.view', '/fleet');
  if (refused) return refused;
  const { id } = await params;
  const sp = await searchParams;
  const fleet = await getFleet(id);
  if (!fleet) notFound();
  const t = fleet.totals;
  const money = fleet.money;
  const today = new Date(Date.now() + 3600000).toISOString().slice(0, 10);

  return (
    <div className="w-full max-w-7xl p-4 sm:p-8">
      <Link href="/fleet" className="inline-flex min-h-11 items-center text-sm text-[var(--ejo-text-muted)] hover:text-[var(--ejo-text)]">← All fleets</Link>

      {sp.status === 'credit_saved' ? <NoticeBox n={{ kind: 'success', title: 'Credit terms saved.', text: 'New invoices for this company show the due date from these payment days.' }} /> : null}
      {sp.status === 'credit_removed' ? <NoticeBox n={{ kind: 'success', title: 'Credit switched off.', text: 'This company now pays before its vehicles leave.' }} /> : null}
      {sp.error ? <NoticeBox n={{ kind: 'error', title: 'Not saved', text: String(sp.error).slice(0, 300) }} /> : null}

      <section className="ejo-rise mt-3 rounded-[var(--ejo-radius-xl)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-4">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[var(--ejo-primary)]/10 text-[var(--ejo-primary)]"><CrmIcon name="building" size={24} /></span>
            <div className="min-w-0">
              <h1 className="break-words text-2xl font-bold text-[var(--ejo-text)]">{fleet.name}</h1>
              <p className="mt-1 text-sm text-[var(--ejo-text-muted)]">
                Fleet contact: <span className="font-medium text-[var(--ejo-text)]">{fleet.contact.name}</span>
                {fleet.contact.role ? ` (${fleet.contact.role})` : ''}
                {fleet.contact.phone ? <> · {fleet.contact.phone}</> : null}
                {fleet.contact.email ? <> · <span className="break-all">{fleet.contact.email}</span></> : null}
              </p>
              {!fleet.contact.email && !fleet.contact.phone ? <p className="mt-1 text-xs text-[var(--ejo-warning)]">No email address or phone on file: add a fleet contact on the customer’s page so reports and reminders can reach them.</p> : null}
            </div>
          </div>
          <Link href={`/crm/customers/${fleet.id}`} prefetch={false} className="inline-flex min-h-11 items-center gap-2 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 py-2 text-sm font-medium text-[var(--ejo-text)] hover:border-[var(--ejo-primary)]/50">
            <CrmIcon name="users" size={16} /> Customer page
          </Link>
        </div>
      </section>

      {/* Each figure opens the list of exactly what it counts, for this company. */}
      <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3" data-testid="fleet-figures">
        <Kpi icon="car" label="Vehicles" value={t.vehicles} href={vehicleListHref('all', fleet.id)} />
        <Kpi icon="alert" label="Overdue for service" value={t.overdue} tone={t.overdue > 0 ? 'error' : undefined} href={vehicleListHref('overdue', fleet.id)} delay={40} />
        <Kpi icon="clock" label="Due soon" value={t.dueSoon} tone={t.dueSoon > 0 ? 'warning' : undefined} href={vehicleListHref('due-soon', fleet.id)} delay={80} />
        <Kpi icon="wrench" label="In the workshop now" value={t.inWorkshop} href={vehicleListHref('in-workshop', fleet.id)} delay={120} />
        <Kpi icon="activity" label="Open jobs" value={t.openJobs} href={jobListHref('open', fleet.id)} delay={160} />
        {money ? (
          <>
            <Kpi icon="wallet" label="Spend this month" value={t.spentThisMonth} format="naira" href={jobListHref('month', fleet.id)} delay={200} />
            <Kpi icon="chart" label="Spend this year" value={t.spentThisYear} format="naira" href={jobListHref('year', fleet.id)} delay={240} />
            <Kpi icon="receipt" label="Spend, all time" value={t.spentAllTime} format="naira" href={jobListHref('all-time', fleet.id)} delay={280} />
            <Kpi icon="note" label="Still owed" value={t.outstanding} format="naira" tone={t.outstanding > 0 ? 'warning' : undefined} hint={fleet.company.paymentTermsDays ? `On credit: ${fleet.company.paymentTermsDays} days` : undefined} href={jobListHref('owed', fleet.id)} delay={320} />
          </>
        ) : null}
      </div>
      {!money ? <p className="mt-2 text-xs text-[var(--ejo-text-muted)]">Money totals are switched off for the Front Desk (Organisation → How the workshop runs).</p> : null}

      <div className="mt-6 space-y-6">
        <Section icon="wallet" title="Payment terms" subtitle={fleet.company.onCredit ? `On credit: ${fleet.company.paymentTermsDays} ${fleet.company.paymentTermsDays === 1 ? 'day' : 'days'} to pay after the invoice` : fleet.company.awaitingLimit ? 'No credit until the MD sets a credit limit: pays before collection' : 'Not on credit: pays before collection'}>
          {/* The terms as plain text for everyone who opens the fleet (the money-totals setting hides totals, not the terms); only the MD gets the form. */}
          <dl className="grid grid-cols-2 gap-3 text-sm sm:max-w-md" data-testid="fleet-terms">
            <div><dt className="text-xs text-[var(--ejo-text-muted)]">Payment days</dt><dd className="font-semibold text-[var(--ejo-text)]" data-testid="fleet-terms-days">{fleet.company.paymentTermsDays ? `${fleet.company.paymentTermsDays} ${fleet.company.paymentTermsDays === 1 ? 'day' : 'days'}` : 'Not on credit'}</dd></div>
            <div><dt className="text-xs text-[var(--ejo-text-muted)]">Credit limit</dt><dd className="font-semibold text-[var(--ejo-text)]" data-testid="fleet-terms-limit">{fleet.company.paymentTermsDays ? (fleet.company.creditLimit !== null ? naira(fleet.company.creditLimit) : 'Not set') : '—'}</dd></div>
          </dl>
          {fleet.company.awaitingLimit ? <p className="mt-2 text-sm text-[var(--ejo-warning)]" data-testid="fleet-terms-awaiting">No credit limit is set, so this company gets no credit: its vehicles leave only when paid in full, until the MD sets a credit limit.</p> : null}
          {fleet.can.owed ? <p className="mt-2 text-sm"><Link href={`/workshop/owed?customer=${fleet.id}`} prefetch={false} className="inline-flex min-h-11 items-center font-medium text-[var(--ejo-primary)] hover:underline" data-testid="fleet-owed-link">Owed and overdue for this company</Link></p> : null}
          {fleet.can.credit ? (
            <>
              <details className="mt-3 border-t border-[var(--ejo-border)] pt-3" open={!fleet.company.onCredit}>
                <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium text-[var(--ejo-primary)]">{fleet.company.paymentTermsDays ? 'Change payment days or credit limit' : 'Put on credit'}</summary>
                <CreditTermsForm customerId={fleet.id} days={fleet.company.paymentTermsDays} limit={fleet.company.creditLimit} returnTo="fleet" />
              </details>
              <CreditTermsHistory rows={fleet.creditHistory} />
            </>
          ) : null}
        </Section>
        <Section icon="car" title="Vehicles" subtitle="The ones needing attention come first. Service is due by date or by mileage, whichever comes first.">
          {fleet.rows.length === 0 ? (
            <Empty icon="car" title="No vehicles yet" text="Add this company’s vehicles on its customer page." />
          ) : (
            <>
              {/* Phones: one card per vehicle. */}
              <ul className="space-y-3 md:hidden" data-testid="fleet-vehicle-cards">
                {fleet.rows.map((r) => (
                  <li key={r.id} className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] p-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <Link href={`/fleet/vehicles/${r.id}`} prefetch={false} className="inline-flex min-h-11 items-center text-base font-semibold text-[var(--ejo-text)] hover:text-[var(--ejo-primary)]">{r.plate}</Link>
                        <p className="text-sm text-[var(--ejo-text-muted)]">{r.name}</p>
                      </div>
                      <Chip tone={DUE_TONE[r.due]}>{DUE_LABEL[r.due]}</Chip>
                    </div>
                    <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
                      <div><dt className="text-[11px] uppercase tracking-wide text-[var(--ejo-text-muted)]">Mileage</dt><dd className="tabular-nums text-[var(--ejo-text)]">{km(r.mileage)}</dd></div>
                      <div><dt className="text-[11px] uppercase tracking-wide text-[var(--ejo-text-muted)]">Last service</dt><dd className="text-[var(--ejo-text)]">{lastServiceText(r)}</dd></div>
                      <div className="col-span-2"><dt className="text-[11px] uppercase tracking-wide text-[var(--ejo-text-muted)]">Next service due</dt><dd className="text-[var(--ejo-text)]">{nextDueText(r)}{r.nextDue ? <span className="text-[var(--ejo-text-muted)]"> · {dueText(r)}</span> : null}</dd></div>
                      <div><dt className="text-[11px] uppercase tracking-wide text-[var(--ejo-text-muted)]">Open jobs</dt><dd className="text-[var(--ejo-text)]">{r.openJobs.length === 0 ? 'None' : r.openJobs.map((j, i) => <span key={j.id}>{i > 0 ? ', ' : ''}<Link href={`/workshop/job-cards/${j.id}`} prefetch={false} className="inline-flex min-h-11 items-center font-medium text-[var(--ejo-primary)] hover:underline">{j.number}</Link></span>)}</dd></div>
                      {money ? <div><dt className="text-[11px] uppercase tracking-wide text-[var(--ejo-text-muted)]">Total spent</dt><dd className="font-semibold tabular-nums text-[var(--ejo-text)]">{naira(r.totalSpent)}</dd></div> : null}
                    </dl>
                  </li>
                ))}
              </ul>
              {/* Tablets and computers: a table. */}
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full min-w-[46rem] border-collapse" data-testid="fleet-vehicle-table">
                  <thead>
                    <tr className="border-b border-[var(--ejo-border)]">
                      <th className={th}>Plate</th>
                      <th className={th}>Make and model</th>
                      <th className={`${th} text-right`}>Mileage</th>
                      <th className={th}>Last service</th>
                      <th className={th}>Next service due</th>
                      <th className={th}>Open jobs</th>
                      {money ? <th className={`${th} text-right`}>Total spent</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {fleet.rows.map((r) => (
                      <tr key={r.id} className="border-b border-[var(--ejo-border)] last:border-0">
                        <td className={`${td} font-semibold`}><Link href={`/fleet/vehicles/${r.id}`} prefetch={false} className="inline-flex min-h-11 items-center hover:text-[var(--ejo-primary)]">{r.plate}</Link></td>
                        <td className={td}>{r.name}</td>
                        <td className={`${td} text-right tabular-nums`}>{km(r.mileage)}</td>
                        <td className={td}>{lastServiceText(r)}</td>
                        <td className={td}>
                          <div className="flex flex-wrap items-center gap-2"><span>{nextDueText(r)}</span><Chip tone={DUE_TONE[r.due]}>{r.nextDue ? dueText(r) : DUE_LABEL[r.due]}</Chip></div>
                        </td>
                        <td className={td}>{r.openJobs.length === 0 ? <span className="text-[var(--ejo-text-muted)]">None</span> : r.openJobs.map((j, i) => <span key={j.id}>{i > 0 ? ', ' : ''}<Link href={`/workshop/job-cards/${j.id}`} prefetch={false} className="inline-flex min-h-11 items-center font-medium text-[var(--ejo-primary)] hover:underline">{j.number}</Link></span>)}</td>
                        {money ? <td className={`${td} text-right font-semibold tabular-nums`}>{naira(r.totalSpent)}</td> : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Section>

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          <Section icon="broadcast" title="Service reminders" subtitle="Tell the fleet contact which vehicles are due, in one message.">
            {fleet.toRemind === 0 ? (
              <p className="text-sm text-[var(--ejo-text-muted)]">{t.overdue + t.dueSoon > 0 ? 'The vehicles that are due are already in the workshop.' : 'No vehicle is due for service right now.'}</p>
            ) : fleet.can.remind ? (
              <FleetReminderButton customerId={fleet.id} vehicles={fleet.toRemind} contactName={fleet.contact.name} />
            ) : (
              <p className="text-sm text-[var(--ejo-text-muted)]">{fleet.toRemind} {fleet.toRemind === 1 ? 'vehicle is' : 'vehicles are'} due. The front desk sends the reminder.</p>
            )}
          </Section>

          <Section icon="chart" title="Fleet report" subtitle="For the client company: each vehicle’s service position, the jobs done and the money, for the period you choose.">
            {fleet.can.report ? (
              <FleetReportPanel customerId={fleet.id} fleetName={fleet.name} contact={{ name: fleet.contact.name, email: fleet.contact.email }} today={today} />
            ) : (
              <p className="text-sm text-[var(--ejo-text-muted)]">The report shows money totals, which are switched off for the Front Desk. The Owner / MD can make and send it.</p>
            )}
          </Section>
        </div>

        <Section icon="clock" title="Job history" subtitle={`Every job for this fleet, newest first${fleet.history.some((j) => j.source === 'PAST') ? ', including jobs from the system used before' : ''}.`}>
          {fleet.history.length === 0 ? (
            <Empty icon="wrench" title="No jobs yet" text="Jobs appear here as soon as a Job Card is opened for one of this fleet’s vehicles." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[40rem] border-collapse" data-testid="fleet-history">
                <thead>
                  <tr className="border-b border-[var(--ejo-border)]">
                    <th className={th}>Date</th>
                    <th className={th}>Job</th>
                    <th className={th}>Plate</th>
                    <th className={th}>Work</th>
                    <th className={th}>Status</th>
                    {money ? <th className={`${th} text-right`}>Billed</th> : null}
                    {money ? <th className={`${th} text-right`}>Paid</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {fleet.history.map((j) => (
                    <tr key={`${j.source}-${j.id}`} className="border-b border-[var(--ejo-border)] last:border-0">
                      <td className={`${td} whitespace-nowrap`}>{dayText(j.openedAt)}</td>
                      <td className={`${td} whitespace-nowrap font-medium`}>
                        {j.source === 'JOB_CARD' ? <Link href={`/workshop/job-cards/${j.id}`} prefetch={false} className="inline-flex min-h-11 items-center text-[var(--ejo-primary)] hover:underline">{j.number}</Link> : j.number}
                        {j.service ? <span className="ml-1 text-xs font-normal text-[var(--ejo-text-muted)]">Service</span> : null}
                      </td>
                      <td className={`${td} whitespace-nowrap`}>{j.plate}</td>
                      <td className={td}>{j.summary}{j.mileage !== null ? <span className="text-[var(--ejo-text-muted)]"> · {km(j.mileage)}</span> : null}</td>
                      <td className={td}>
                        {j.source === 'PAST' ? <Chip tone="muted">Earlier system</Chip> : <Chip tone={j.cancelled ? 'error' : jobTone('JC', j.status)}>{j.cancelled ? 'Cancelled' : JOB_STATUS_LABEL.JC[j.status] ?? j.status}</Chip>}
                      </td>
                      {money ? <td className={`${td} whitespace-nowrap text-right tabular-nums`}>{naira(j.billed)}</td> : null}
                      {money ? <td className={`${td} whitespace-nowrap text-right tabular-nums`}>{j.source === 'PAST' ? '—' : naira(j.paid)}</td> : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      </div>
    </div>
  );
}
