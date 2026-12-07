import { guardAnyPage } from '@/lib/authz/server';
import { listQcQueue } from '@/lib/actions/quality-check';
import { PageTitle } from '@/components/ui';
import { LoadingLink } from '@/components/LoadingLink';

const stamp = (d: Date) => d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' });

/** The QC queue: every job waiting for its quality check, for the person who does QC (Organisation → How the workshop runs). */
export default async function QcQueuePage() {
  await guardAnyPage(['workshop.view'], '/workshop');
  const { rows, qcBy, mayDo } = await listQcQueue();
  return (
    <div className="mx-auto max-w-4xl px-4 py-6 sm:px-8">
      <PageTitle icon="shield-check">QC queue</PageTitle>
      <p className="mb-5 mt-1 text-sm text-[var(--ejo-text-muted)]">
        Jobs with the work done, waiting for the quality check by {qcBy === 'FRONT_DESK' ? 'Front Desk or the MD' : 'the MD'}.
      </p>
      {!mayDo ? (
        <p className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5 text-sm text-[var(--ejo-text-muted)]" data-testid="qc-queue-not-yours">
          The quality check is done by {qcBy === 'FRONT_DESK' ? 'Front Desk or the MD' : 'the MD'}.
        </p>
      ) : rows.length === 0 ? (
        <p className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5 text-sm text-[var(--ejo-text-muted)]" data-testid="qc-queue-empty">Nothing is waiting for QC.</p>
      ) : (
        <ul className="space-y-3" data-testid="qc-queue">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-col gap-3 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:flex-row sm:items-center sm:justify-between" data-testid="qc-queue-row">
              <div>
                <p className="text-sm font-semibold text-[var(--ejo-text)]">{r.jobNumber} · {r.vehicle}{r.plate ? ` · ${r.plate}` : ''}</p>
                <p className="text-xs text-[var(--ejo-text-muted)]">{r.customer} · waiting since {stamp(r.since)}</p>
                {r.notOk ? <p className="mt-1 text-xs font-semibold text-[var(--ejo-error)]">{r.notOk} Not OK to recheck</p> : r.passed ? <p className="mt-1 text-xs font-semibold text-[var(--ejo-success)]">Passed: ready to mark ready for collection</p> : null}
              </div>
              <LoadingLink href={`/workshop/job-cards/${r.id}/qc`} className="inline-flex min-h-11 items-center justify-center rounded-full bg-[var(--ejo-primary)] px-4 text-sm font-semibold text-white">
                {r.notOk ? 'Recheck' : r.passed ? 'See the QC' : 'Do the QC'}
              </LoadingLink>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
