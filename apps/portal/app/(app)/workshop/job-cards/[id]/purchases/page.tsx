import Link from 'next/link';
import { notFound } from 'next/navigation';
import { guardAnyPage } from '@/lib/authz/server';
import { getJobCard } from '@/lib/actions/workshop';
import { getJobPurchases } from '@/lib/actions/purchase-requests';
import { saveLineCostsFormAction } from '@/lib/actions/purchase-requests-form-handlers';
import { defaultPurchaseType, expectedProfit, purchaseTypeLabel } from '@/lib/purchase-requests/rules';
import { lineTypeWord } from '@/lib/estimate-line-types';
import { formatDateTimeCompact } from '@/lib/utils/format-date';
import { BackLink, PageTitle } from '@/components/ui';
import { SubmitButton } from '@/components/SubmitButton';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { RaiseForm } from '@/components/purchase-requests/RaiseForm';
import { card, input, money, plain, primary, ProfitText, StatusChip } from '@/components/purchase-requests/ui';

export const metadata = { title: 'Purchases and costs' };

const MESSAGES: Record<string, string> = {
  raised: 'Purchase Request raised. The line’s selling price is now locked.',
  'costs-saved': 'Cost prices saved.',
};

const COST_FROM: Record<string, string> = { PURCHASE: 'from the purchase', ENTERED: 'entered' };

/**
 * A job's Purchases and costs (staff only, never a technician or a
 * customer): each estimate line with its selling price and cost price, a
 * Purchase Request raised from a line the customer approved (cash for a part
 * bought outside or an outside job), and the requests on this job.
 */
export default async function JobPurchasesPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; status?: string }> }) {
  await guardAnyPage(['procurement.epr.request', 'procurement.epr.disburse', 'procurement.epr.approve', 'workshop.cost.view'], '/workshop');
  const { id } = await params;
  const sp = await searchParams;
  const jobCard = await getJobCard(id);
  if (!jobCard) notFound();
  const data = await getJobPurchases(id).catch(() => null);
  if (!data) notFound();
  const message = sp.status ? MESSAGES[sp.status] ?? 'Saved.' : null;
  const { may } = data;
  const costable = data.lines.filter((l) => !l.locked && l.costSource !== 'PURCHASE');

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-8">
      <BackLink href={`/workshop/job-cards/${id}`} label={<>Back to Job Card {jobCard.jobNumber}</>} className="mb-4" />
      <PageTitle icon="file">Purchases and costs</PageTitle>
      <p className="mb-5 mt-1 text-sm text-[var(--ejo-text-muted)]">Job Card {jobCard.jobNumber} · {jobCard.vehicle.plateNumber ?? 'no plate'} · {jobCard.customer.fullName}. Staff only: customers never see cost prices or purchases.</p>

      {sp.error ? <FormFeedbackBanner kind="error" message={sp.error} /> : null}
      {message ? <FormFeedbackBanner kind="success" message={message} /> : null}

      {may.reconcile ? (
        <p className="mb-4"><Link href={`/workshop/job-cards/${id}/reconciliation`} className={plain} data-testid="open-reconciliation">Reconciliation and profit</Link></p>
      ) : null}

      {!data.customerApproved && data.lines.length ? (
        <p className="mb-4 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-warning,#b45309)]/40 bg-[var(--ejo-warning,#b45309)]/10 px-3 py-2 text-sm text-[var(--ejo-text)]" data-testid="purchase-not-approved">
          The customer has not approved the estimate yet. A Purchase Request can be raised once they do{may.override ? '; as the MD you can raise one now, with a reason.' : '. Only the MD can raise one before then.'}
        </p>
      ) : null}

      <section className={`${card} mb-5`} aria-labelledby="lines-h">
        <h2 id="lines-h" className="text-base font-semibold text-[var(--ejo-text)]">Estimate lines</h2>
        {data.lines.length === 0 ? <p className="mt-2 text-sm text-[var(--ejo-text-muted)]">This job has no estimate lines yet.</p> : (
          <ul className="mt-3 divide-y divide-[var(--ejo-border)]">
            {data.lines.map((l) => {
              const req = l.activeRequestId ? data.requests.find((q) => q.id === l.activeRequestId) : null;
              const canRaise = may.raise && data.job.open && !l.locked && l.amount !== null && (data.customerApproved || may.override);
              return (
                <li key={l.id} className="py-3" data-testid="purchase-line" data-line={l.description}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-[var(--ejo-text)]">{l.description}</p>
                      <p className="text-xs text-[var(--ejo-text-muted)]">{lineTypeWord(l.type)}{l.quantity !== 1 ? ` · ${l.quantity}${l.unitOfMeasure ? ` ${l.unitOfMeasure}` : ''}` : ''}{!l.customerLine ? ' · not charged to the customer' : ''}{l.locked ? ' · price locked' : ''}</p>
                    </div>
                    <div className="text-right text-sm">
                      <p className="tabular-nums text-[var(--ejo-text)]">Selling {money(l.amount === null ? null : l.sellingPrice)}</p>
                      {may.seeCost ? (
                        <p className="text-xs tabular-nums text-[var(--ejo-text-muted)]" data-testid="line-cost">Cost {money(l.cost)}{l.costSource ? ` (${COST_FROM[l.costSource] ?? 'entered'})` : ''}</p>
                      ) : null}
                    </div>
                  </div>
                  {req ? (
                    <p className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                      <Link href={`/workshop/purchase-requests/${req.id}`} className="font-medium text-[var(--ejo-primary)] hover:underline" data-testid="line-request-link">Purchase Request {req.referenceNumber}</Link>
                      <StatusChip tone={req.tone}>{req.statusLabel}</StatusChip>
                    </p>
                  ) : canRaise ? (
                    <details className="mt-2" data-testid="purchase-raise">
                      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center rounded-full border border-[var(--ejo-border)] px-4 text-sm font-semibold text-[var(--ejo-text)]">Raise a Purchase Request</summary>
                      <RaiseForm jobCardId={id} lineItemId={l.id} defaultType={defaultPurchaseType(l.type)} sellingPrice={may.seeCost ? l.sellingPrice : null} needsReason={!data.customerApproved} />
                    </details>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {may.seeCost && costable.length ? (
        <form action={saveLineCostsFormAction} className={`${card} mb-5`} data-testid="cost-form">
          <input type="hidden" name="jobCardId" value={id} />
          <h2 className="text-base font-semibold text-[var(--ejo-text)]">Cost prices</h2>
          <p className="mt-1 text-sm text-[var(--ejo-text-muted)]">What each line costs the workshop (the whole line). Optional on labour. A line bought through a Purchase Request takes its cost from the purchase.</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {costable.map((l) => (
              <div key={l.id}>
                <label className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]" htmlFor={`cost-${l.id}`}>{l.description} (selling {money(l.sellingPrice)})</label>
                <input id={`cost-${l.id}`} name={`cost-${l.id}`} inputMode="decimal" defaultValue={l.cost === null ? '' : l.cost.toFixed(2)} placeholder={l.type === 'LABOUR' ? 'Optional' : '₦'} className={input} />
              </div>
            ))}
          </div>
          <div className="mt-3"><SubmitButton label="Save cost prices" pendingLabel="Saving…" className={primary} /></div>
        </form>
      ) : null}

      <section className={card} aria-labelledby="requests-h">
        <h2 id="requests-h" className="text-base font-semibold text-[var(--ejo-text)]">Purchase Requests on this job</h2>
        {data.requests.length === 0 ? <p className="mt-2 text-sm text-[var(--ejo-text-muted)]">None yet.</p> : (
          <ul className="mt-3 space-y-3" data-testid="job-purchase-requests">
            {data.requests.map((q) => {
              const expected = q.sellingPrice !== null ? expectedProfit({ sellingPrice: q.sellingPrice, amount: q.cashGiven ?? q.amount }) : null;
              return (
                <li key={q.id} className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] p-3" data-testid="job-purchase-request" data-ref={q.referenceNumber}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <Link href={`/workshop/purchase-requests/${q.id}`} className="text-sm font-semibold text-[var(--ejo-primary)] hover:underline">{q.referenceNumber}</Link>
                      <p className="text-sm text-[var(--ejo-text)]">{purchaseTypeLabel(q.purchaseType)}: {q.description}</p>
                      <p className="text-xs text-[var(--ejo-text-muted)]">Raised by {q.requestedBy}, {formatDateTimeCompact(q.createdAt)}{q.collectedByName ? ` · cash with ${q.collectedByName}` : ''}</p>
                    </div>
                    <div className="text-right">
                      <StatusChip tone={q.tone}>{q.statusLabel}</StatusChip>
                      <p className="mt-1 text-sm tabular-nums text-[var(--ejo-text)]">{money(q.cashGiven ?? q.amount)}</p>
                      {expected ? <p className="text-xs">Expected profit <ProfitText profit={expected.profit} margin={expected.margin} testId="request-expected-profit" /></p> : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
