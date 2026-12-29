import { layoutGuard } from '@/lib/authz/layout-guard';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { allows } from '@/lib/authz/server';
import { getFleetVehicle } from '@/lib/actions/fleet';
import { JOB_STATUS_LABEL, jobTone, naira, type Tone } from '@/lib/crm';
import { DUE_LABEL, dayText, dueText, lastServiceText, type DueStatus } from '@/lib/fleet';
import { jobCardPrefillHref } from '@/lib/enyo/prefill';
import { pdfAddress } from '@/lib/share-pdf';
import { CrmIcon } from '@/components/crm/CrmIcon';
import { Chip, Empty, Section } from '@/components/crm/ui';

export const metadata = { title: 'Fleet vehicle' };

const DUE_TONE: Record<DueStatus, Tone> = { OVERDUE: 'error', DUE_SOON: 'warning', ON_TRACK: 'success', UNKNOWN: 'muted' };
const km = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `${n.toLocaleString('en-NG')} km`);
const button = 'inline-flex min-h-10 items-center gap-2 rounded-[var(--ejo-radius-md)] px-3 py-2 text-sm font-medium';

function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] p-3">
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ejo-text-muted)]">{label}</dt>
      <dd className="mt-1 break-words text-sm text-[var(--ejo-text)]">{children}</dd>
    </div>
  );
}

/**
 * One fleet vehicle: its figures (mileage, last and next service, open job),
 * its service history, the documents of its jobs, and a quick way to open a
 * Job Card for it.
 */
export default async function FleetVehiclePage({ params }: { params: Promise<{ id: string }> }) {
  const refused = await layoutGuard('crm.view', '/fleet');
  if (refused) return refused;
  const { id } = await params;
  const view = await getFleetVehicle(id);
  if (!view) notFound();
  const { fleet, vehicle: v, money, history, pastInvoices, documents } = view;
  const canOpenJob = await allows('workshop.job_card.create');
  const openJobHref = jobCardPrefillHref({ customerId: fleet.id, vehicleId: v.id, complaints: [], ...(v.mileage !== null ? { mileage: v.mileage } : {}) });
  const days = v.nextDue?.daysRemaining ?? null;
  const kmLeft = v.nextDue?.kmRemaining ?? null;

  return (
    <div className="w-full max-w-7xl p-4 sm:p-8">
      <Link href={`/fleet/${fleet.id}`} className="inline-flex min-h-11 items-center text-sm text-[var(--ejo-text-muted)] hover:text-[var(--ejo-text)]">← {fleet.name}</Link>

      <section className="ejo-rise mt-3 rounded-[var(--ejo-radius-xl)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-4">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[var(--ejo-primary)]/10 text-[var(--ejo-primary)]"><CrmIcon name="car" size={24} /></span>
            <div className="min-w-0">
              <h1 className="break-words text-2xl font-bold text-[var(--ejo-text)]">{v.plate}</h1>
              <p className="mt-1 text-sm text-[var(--ejo-text-muted)]">
                {v.name} · <Link href={`/fleet/${fleet.id}`} prefetch={false} className="font-medium text-[var(--ejo-primary)] hover:underline" data-testid="fleet-vehicle-company">{fleet.name}</Link>
              </p>
              <div className="mt-2"><Chip tone={DUE_TONE[v.due]}>{v.nextDue ? dueText(v) : DUE_LABEL[v.due]}</Chip></div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {canOpenJob ? (
              <Link href={openJobHref} prefetch={false} data-testid="fleet-vehicle-open-job" className={`${button} bg-[var(--ejo-primary)] font-semibold text-white hover:opacity-90`}>
                <CrmIcon name="plus" size={16} /> Open a job card
              </Link>
            ) : null}
            <Link href={`/workshop/vehicles/${v.id}/edit`} prefetch={false} className={`${button} border border-[var(--ejo-border)] text-[var(--ejo-text)] hover:border-[var(--ejo-primary)]/50`}>
              <CrmIcon name="edit" size={16} /> Edit vehicle
            </Link>
          </div>
        </div>
      </section>

      <dl className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="fleet-vehicle-figures">
        <Figure label="Mileage now"><span className="text-base font-semibold tabular-nums">{km(v.mileage)}</span></Figure>
        <Figure label="Last service">{lastServiceText(v)}{v.lastService?.number ? <span className="text-[var(--ejo-text-muted)]"> · {v.lastService.number}</span> : null}</Figure>
        <Figure label="Open job">
          {v.openJobs.length === 0 ? <span className="text-[var(--ejo-text-muted)]">None: not in the workshop</span> : v.openJobs.map((j, i) => (
            <span key={j.id}>{i > 0 ? ', ' : ''}<Link href={`/workshop/job-cards/${j.id}`} prefetch={false} className="font-medium text-[var(--ejo-primary)] hover:underline">{j.number}</Link> <span className="text-[var(--ejo-text-muted)]">({JOB_STATUS_LABEL.JC[j.status] ?? j.status})</span></span>
          ))}
        </Figure>
        <Figure label="Next service by date">
          {v.nextDue?.date ? <>{dayText(v.nextDue.date)}{days !== null ? <span className="text-[var(--ejo-text-muted)]"> · {days < 0 ? `${-days} ${days === -1 ? 'day' : 'days'} ago` : days === 0 ? 'today' : `in ${days} ${days === 1 ? 'day' : 'days'}`}</span> : null}</> : <span className="text-[var(--ejo-text-muted)]">Not known yet</span>}
        </Figure>
        <Figure label="Next service by mileage">
          {v.nextDue?.odometer !== null && v.nextDue?.odometer !== undefined ? <>{km(v.nextDue.odometer)}{kmLeft !== null ? <span className="text-[var(--ejo-text-muted)]"> · {kmLeft < 0 ? `${km(-kmLeft)} past it` : kmLeft === 0 ? 'now' : `${km(kmLeft)} to go`}</span> : null}</> : <span className="text-[var(--ejo-text-muted)]">Not known yet</span>}
        </Figure>
        {money ? <Figure label="Total spent"><span className="text-base font-semibold tabular-nums">{naira(v.totalSpent)}</span></Figure> : <Figure label="Jobs on record">{v.jobs}</Figure>}
      </dl>
      {v.chassisNumber ? <p className="mt-2 break-all text-xs text-[var(--ejo-text-muted)]">Chassis number: {v.chassisNumber}</p> : null}

      <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Section icon="clock" title="Service history" subtitle="Every job for this vehicle, newest first.">
          {history.length === 0 ? (
            <Empty icon="wrench" title="No jobs yet" text="Jobs appear here as soon as a Job Card is opened for this vehicle." />
          ) : (
            <ol className="relative space-y-4 border-l-2 border-[var(--ejo-border)] pl-4" data-testid="fleet-vehicle-history">
              {history.map((j) => (
                <li key={`${j.source}-${j.id}`} className="relative">
                  <span className={`absolute -left-[23px] top-1.5 h-3 w-3 rounded-full border-2 border-[var(--ejo-surface)] ${j.service ? 'bg-[var(--ejo-primary)]' : 'bg-[var(--ejo-text-muted)]'}`} aria-hidden="true" />
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-[var(--ejo-text-muted)]">{dayText(j.openedAt)}</span>
                    {j.source === 'JOB_CARD' ? (
                      <Link href={`/workshop/job-cards/${j.id}`} prefetch={false} className="text-sm font-semibold text-[var(--ejo-primary)] hover:underline">{j.number}</Link>
                    ) : (
                      <span className="text-sm font-semibold text-[var(--ejo-text)]">{j.number}</span>
                    )}
                    {j.service ? <Chip tone="brand">Service</Chip> : null}
                    {j.source === 'PAST' ? <Chip tone="muted">Earlier system</Chip> : <Chip tone={j.cancelled ? 'error' : jobTone('JC', j.status)}>{j.cancelled ? 'Cancelled' : JOB_STATUS_LABEL.JC[j.status] ?? j.status}</Chip>}
                  </div>
                  <p className="mt-1 break-words text-sm text-[var(--ejo-text)]">{j.summary}</p>
                  <p className="mt-0.5 text-xs text-[var(--ejo-text-muted)]">
                    {j.mileage !== null ? <>At {km(j.mileage)}</> : 'Mileage not recorded'}
                    {j.finishedAt ? <> · finished {dayText(j.finishedAt)}</> : null}
                    {money ? <> · billed {naira(j.billed)}{j.source === 'PAST' ? null : <>, paid {naira(j.paid)}</>}</> : null}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </Section>

        <div className="space-y-6">
          <Section icon="note" title="Documents" subtitle={money ? 'Approved estimates, invoices and receipts of this vehicle’s jobs.' : 'Approved estimates of this vehicle’s jobs.'}>
            {documents.length === 0 ? (
              <p className="text-sm text-[var(--ejo-text-muted)]">No documents yet.</p>
            ) : (
              <ul className="divide-y divide-[var(--ejo-border)]" data-testid="fleet-vehicle-documents">
                {documents.map((d) => (
                  <li key={`${d.kind}-${d.id}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <a href={pdfAddress(d.kind, d.id)} target="_blank" rel="noopener noreferrer" className="min-w-0 break-words text-sm font-medium text-[var(--ejo-primary)] hover:underline">{d.label}</a>
                    <span className="text-xs text-[var(--ejo-text-muted)]">{dayText(d.at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          {money && pastInvoices.length > 0 ? (
            <Section icon="receipt" title="Invoices from the system used before" subtitle="Settled there; they count as spend on their date.">
              <ul className="divide-y divide-[var(--ejo-border)]">
                {pastInvoices.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                    <span className="min-w-0 break-words font-medium text-[var(--ejo-text)]">{p.number} <span className="font-normal text-[var(--ejo-text-muted)]">· {dayText(p.at)}</span></span>
                    <span className="tabular-nums text-[var(--ejo-text)]">{naira(p.amount)}</span>
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
