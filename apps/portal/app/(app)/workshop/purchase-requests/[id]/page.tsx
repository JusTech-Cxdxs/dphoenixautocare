import Link from 'next/link';
import { notFound } from 'next/navigation';
import { layoutGuardRoute } from '@/lib/authz/layout-guard';
import { getPurchaseRequest } from '@/lib/actions/purchase-requests';
import {
  approvePurchaseRequestFormAction, decidePurchaseExcessFormAction, givePurchaseCashFormAction, recordPurchaseChangeFormAction, rejectPurchaseRequestFormAction, reviewPurchaseRequestFormAction,
} from '@/lib/actions/purchase-requests-form-handlers';
import { givenMethodOf, PURCHASE_PAY_METHODS, purchaseTypeLabel } from '@/lib/purchase-requests/rules';
import { formatDateTime, formatDateTimeCompact } from '@/lib/utils/format-date';
import { BackLink, PageTitle } from '@/components/ui';
import { SubmitButton } from '@/components/SubmitButton';
import { SaveForm } from '@/components/SaveForm';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { RetireForm } from '@/components/purchase-requests/RetireForm';
import { card, danger, Fact, input, lbl, money, plain, primary, ProfitText, StatusChip } from '@/components/purchase-requests/ui';

export const metadata = { title: 'Purchase Request' };

const MESSAGES: Record<string, string> = {
  reviewed: 'Reviewed. It now waits for the MD.',
  approved: 'Approved. Front Desk can give the cash.',
  rejected: 'Turned down. The line’s price is free to change again.',
  'cash-given': 'Cash given. Print the Purchase Slip for signatures.',
  retired: 'Retired. The line’s cost price is filled from the purchase.',
  'retired-excess': 'Retired. It cost more than the cash given, so it waits for the MD.',
  'change-recorded': 'Change recorded.',
  'excess-approved': 'The extra cost is approved and recorded as paid to the collector.',
  'excess-declined': 'The extra cost is declined. The line costs the cash given.',
};

const KIND: Record<string, string> = { CASH_GIVEN: 'Cash given', CHANGE_RETURNED: 'Change brought back', EXTRA_PAID: 'Extra paid (cost above the cash)' };
const HOW: Record<string, string> = { CASH: 'cash', TRANSFER: 'transfer' };

/**
 * One Purchase Request (staff only): what is bought and for which job, the
 * MD's approval, the cash given and who collected it, the Purchase Slip,
 * the retirement (what was spent, the change, the receipt) and any cost
 * above the cash waiting for the MD.
 */
export default async function PurchaseRequestPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; status?: string }> }) {
  const refused = await layoutGuardRoute('/workshop/purchase-requests/[id]');
  if (refused) return refused;
  const { id } = await params;
  const sp = await searchParams;
  const data = await getPurchaseRequest(id).catch(() => null);
  if (!data) notFound();
  const { r, may, expected, profit } = data;
  const here = `/workshop/purchase-requests/${r.id}`;
  const message = sp.status ? MESSAGES[sp.status] ?? 'Saved.' : null;
  // A direct invoice is closed from the start, yet its purchases are paid as on any job (as the server allows).
  const openJob = r.job.direct || !['CANCELLED', 'CLOSED', 'CHECKED_OUT'].includes(r.job.status);

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-8">
      <BackLink href="/workshop/purchase-requests" label="Back to Purchase Requests" className="mb-4" />
      <div className="flex flex-wrap items-center gap-3">
        <PageTitle icon="file">Purchase Request {r.referenceNumber}</PageTitle>
        <StatusChip tone={r.tone}>{r.statusLabel}</StatusChip>
      </div>
      <p className="mb-5 mt-1 text-sm text-[var(--ejo-text-muted)]">
        <Link href={`/workshop/job-cards/${r.job.id}/purchases`} className="text-[var(--ejo-primary)] hover:underline">{r.job.label}</Link> · {r.job.plate ?? 'no plate'}{r.job.vehicle ? ` · ${r.job.vehicle}` : ''} · {r.job.customer}
      </p>

      {sp.error ? <FormFeedbackBanner kind="error" message={sp.error} /> : null}
      {message ? <FormFeedbackBanner kind="success" message={message} /> : null}

      <section className={`${card} mb-5`} data-testid="purchase-facts">
        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Fact label="What">{purchaseTypeLabel(r.purchaseType)}: {r.description}</Fact>
          <Fact label="Cash asked for" testId="purchase-amount">{money(r.amount)}</Fact>
          {r.sellingPrice !== null ? <Fact label="Selling price (locked)" testId="purchase-selling">{money(r.sellingPrice)}</Fact> : null}
          {/* Profit and margin: the MD's alone (the server sends none to anyone else). */}
          {profit?.kind === 'actual' ? <Fact label="Profit"><ProfitText profit={profit.profit} margin={profit.margin} testId="purchase-profit" /></Fact> : null}
          {expected && r.status !== 'REJECTED' ? <Fact label={r.retiredAt ? 'Expected profit (when raised)' : 'Expected profit'}><ProfitText profit={expected.profit} margin={expected.margin} testId="purchase-expected" /></Fact> : null}
          <Fact label="Raised">{r.requestedBy}, {formatDateTime(r.createdAt)}</Fact>
          {r.overrideAt ? <Fact label="Raised before the customer’s go-ahead" testId="purchase-override">{r.overrideReason ?? 'No reason given'}</Fact> : null}
          {r.financeReviewedAt ? <Fact label="Reviewed by Finance">{r.financeReviewedBy}, {formatDateTime(r.financeReviewedAt)}</Fact> : null}
          {r.approvedAt ? <Fact label="Approved by the MD" testId="purchase-approved-by">{r.approvedBy}, {formatDateTime(r.approvedAt)}{r.approvalNote ? ` (${r.approvalNote})` : ''}</Fact> : null}
          {r.rejectedAt ? <Fact label="Turned down">{r.rejectedBy}, {formatDateTime(r.rejectedAt)}: {r.rejectionReason}</Fact> : null}
          {r.givenAt ? <Fact label="Cash given" testId="purchase-given">{money(r.cashGiven)} by {r.method ?? 'cash'}{r.reference ? ` (${r.reference})` : ''}, {formatDateTime(r.givenAt)}, by {r.givenBy}</Fact> : null}
          {r.collectedByName ? <Fact label="Collected by" testId="purchase-collector">{r.collectedByName}</Fact> : null}
          {r.retiredAt ? <Fact label="Actually spent" testId="purchase-actual">{money(r.actualCost)}</Fact> : null}
          {r.retiredAt ? <Fact label="Change brought back" testId="purchase-change">{money(r.changeReturned ?? 0)}</Fact> : null}
          {r.cashGiven !== null ? <Fact label="Still out with the collector" testId="purchase-outstanding">{money(r.outstanding)}</Fact> : null}
          {r.retiredAt ? <Fact label="Retired">{r.retiredBy}, {formatDateTime(r.retiredAt)}{r.retirementNote ? `: ${r.retirementNote}` : ''}</Fact> : null}
          {r.excessStatus ? <Fact label="Cost above the cash" testId="purchase-excess">{money(r.excess)}: {r.excessStatus === 'PENDING' ? 'waiting for the MD' : r.excessStatus === 'APPROVED' ? 'approved and paid to the collector' : 'declined'}{r.excessNote ? ` (${r.excessNote})` : ''}</Fact> : null}
          {r.receiptPhotoId ? (
            <Fact label="Receipt">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <a href={`/api/job-cards/${r.job.id}/photos/${r.receiptPhotoId}`} target="_blank" rel="noopener" data-testid="purchase-receipt"><img src={`/api/job-cards/${r.job.id}/photos/${r.receiptPhotoId}`} alt={`Receipt for ${r.referenceNumber}`} className="mt-1 max-h-48 rounded border border-[var(--ejo-border)]" /></a>
            </Fact>
          ) : null}
        </dl>
        {r.status === 'DISBURSED' ? (
          <p className="mt-4"><a href={`/print/purchase-requests/${r.id}`} target="_blank" rel="noopener" className={plain} data-testid="print-purchase-slip">Print the Purchase Slip</a></p>
        ) : null}
      </section>

      {/* Finance's review: only where that setting is switched on. */}
      {r.status === 'PENDING_FINANCE_REVIEW' && data.financeReview && may.review ? (
        <SaveForm action={reviewPurchaseRequestFormAction} className={`${card} mb-5`}>
          <input type="hidden" name="requestId" value={r.id} /><input type="hidden" name="back" value={here} />
          <p className="mb-3 text-sm text-[var(--ejo-text)]">Finance reviews the request, then the MD approves it.</p>
          <SubmitButton label="Reviewed: send to the MD" pendingLabel="Sending…" className={primary} />
        </SaveForm>
      ) : null}

      {r.status === 'PENDING_MANAGER_APPROVAL' ? (
        may.approve ? (
          <div className={`${card} mb-5 grid gap-4`} data-testid="purchase-approve">
            <SaveForm action={approvePurchaseRequestFormAction} className="grid gap-3">
              <input type="hidden" name="requestId" value={r.id} /><input type="hidden" name="back" value={here} />
              <div><label className={lbl} htmlFor="approve-note">Note (optional)</label><input id="approve-note" name="note" maxLength={300} className={input} /></div>
              <div><SubmitButton label="Approve" pendingLabel="Approving…" className={primary} /></div>
            </SaveForm>
            <RejectForm id={r.id} here={here} />
          </div>
        ) : <p className="mb-5 text-sm text-[var(--ejo-text-muted)]" data-testid="purchase-waiting-md">Waiting for the MD to approve.</p>
      ) : null}

      {r.status === 'APPROVED' ? (
        may.give && openJob ? (
          <div className={`${card} mb-5 grid gap-4`}>
            <SaveForm action={givePurchaseCashFormAction} className="grid gap-3" data-testid="purchase-give-cash">
              <input type="hidden" name="requestId" value={r.id} /><input type="hidden" name="back" value={here} />
              <h2 className="text-base font-semibold text-[var(--ejo-text)]">Give the cash: {money(r.amount)}</h2>
              <fieldset>
                <legend className={lbl}>How</legend>
                <div className="flex flex-wrap gap-2">
                  {PURCHASE_PAY_METHODS.map(([v, l]) => (
                    <label key={v} className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-[var(--ejo-border)] px-4 text-sm text-[var(--ejo-text)] has-[:checked]:border-[var(--ejo-primary)] has-[:checked]:bg-[var(--ejo-primary)]/10">
                      <input type="radio" name="method" value={v} defaultChecked={v === 'CASH'} className="h-4 w-4" /> {l}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div>
                <label className={lbl} htmlFor="collector">Who collected it</label>
                <select data-search="person" id="collector" name="collectorId" required defaultValue="" className={input}>
                  <option value="" disabled>Choose a member of staff</option>
                  {data.staff.map((s) => <option key={s.id} value={s.id}>{s.fullName}</option>)}
                </select>
              </div>
              <div><label className={lbl} htmlFor="reference">Transfer reference (optional)</label><input id="reference" name="reference" maxLength={80} className={input} /></div>
              <div><SubmitButton label="Cash given" pendingLabel="Saving…" className={primary} /></div>
            </SaveForm>
            {may.approve ? <RejectForm id={r.id} here={here} /> : null}
          </div>
        ) : <p className="mb-5 text-sm text-[var(--ejo-text-muted)]">Approved. Front Desk gives the cash.</p>
      ) : null}

      {r.status === 'DISBURSED' && !r.retiredAt && may.give ? (
        <section className={`${card} mb-5`}>
          <h2 className="mb-1 text-base font-semibold text-[var(--ejo-text)]">Retire the purchase</h2>
          <p className="mb-3 text-sm text-[var(--ejo-text-muted)]">{r.collectedByName ?? 'The collector'} has {money(r.cashGiven)}. Record what was spent and the change brought back.</p>
          <RetireForm requestId={r.id} cashGiven={r.cashGiven ?? 0} />
        </section>
      ) : null}

      {r.excessStatus === 'PENDING' ? (
        may.excess ? (
          <SaveForm action={decidePurchaseExcessFormAction} className={`${card} mb-5 grid gap-3`} data-testid="purchase-excess-decide">
            <input type="hidden" name="requestId" value={r.id} /><input type="hidden" name="back" value={here} />
            <h2 className="text-base font-semibold text-[var(--ejo-text)]">It cost {money(r.excess)} more than the cash given</h2>
            <p className="text-sm text-[var(--ejo-text-muted)]">Approve: the extra is paid to {r.collectedByName ?? 'the collector'} and the line costs {money(r.actualCost)}. Decline: the line costs {money(r.cashGiven)} and the extra is not paid.</p>
            <fieldset>
              <legend className={lbl}>If approved, how the extra is paid to {r.collectedByName ?? 'the collector'}</legend>
              <div className="flex flex-wrap gap-2">
                {PURCHASE_PAY_METHODS.map(([v, l]) => (
                  <label key={v} className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-[var(--ejo-border)] px-4 text-sm text-[var(--ejo-text)] has-[:checked]:border-[var(--ejo-primary)] has-[:checked]:bg-[var(--ejo-primary)]/10">
                    <input type="radio" name="method" value={v} defaultChecked={v === givenMethodOf(r)} className="h-4 w-4" /> {l}
                  </label>
                ))}
              </div>
            </fieldset>
            <div><label className={lbl} htmlFor="excess-note">Note (optional)</label><input id="excess-note" name="note" maxLength={300} className={input} /></div>
            <div className="flex flex-wrap gap-2">
              <SubmitButton label="Approve the extra" pendingLabel="Saving…" className={primary} name="decision" value="APPROVE" />
              <SubmitButton label="Decline the extra" pendingLabel="Saving…" className={danger} name="decision" value="DECLINE" />
            </div>
          </SaveForm>
        ) : <p className="mb-5 text-sm text-[var(--ejo-text-muted)]" data-testid="purchase-excess-waiting">The cost above the cash waits for the MD.</p>
      ) : null}

      {r.retiredAt && r.outstanding > 0 && may.give ? (
        <SaveForm action={recordPurchaseChangeFormAction} className={`${card} mb-5 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end`} data-testid="purchase-change-form">
          <input type="hidden" name="requestId" value={r.id} /><input type="hidden" name="back" value={here} />
          <div><label className={lbl} htmlFor="change-amount">More change brought back (₦), {money(r.outstanding)} still out</label><input id="change-amount" name="amount" inputMode="decimal" required className={input} /></div>
          <SubmitButton label="Record the change" pendingLabel="Saving…" className={primary} />
        </SaveForm>
      ) : null}

      {r.movements.length ? (
        <section className={card}>
          <h2 className="text-base font-semibold text-[var(--ejo-text)]">Cash movements</h2>
          <ul className="mt-2 divide-y divide-[var(--ejo-border)]" data-testid="purchase-movements">
            {r.movements.map((m) => (
              <li key={m.id} className="flex flex-wrap items-start justify-between gap-2 py-2 text-sm">
                <span className="text-[var(--ejo-text)]">{KIND[m.kind] ?? m.kind}{m.personName ? ` · ${m.personName}` : ''}<span className="block text-xs text-[var(--ejo-text-muted)]">{formatDateTimeCompact(m.at)}{m.method && HOW[m.method] ? ` · ${HOW[m.method]}` : ''}{m.note ? ` · ${m.note}` : ''}</span></span>
                <span className="font-medium tabular-nums text-[var(--ejo-text)]">{money(m.amount)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function RejectForm({ id, here }: { id: string; here: string }) {
  return (
    <details>
      <summary className={`${plain} cursor-pointer list-none`}>Turn it down</summary>
      <SaveForm action={rejectPurchaseRequestFormAction} className="mt-3 grid gap-3">
        <input type="hidden" name="requestId" value={id} /><input type="hidden" name="back" value={here} />
        <div><label className={lbl} htmlFor="reject-reason">Reason</label><input id="reject-reason" name="reason" required minLength={3} maxLength={300} className={input} /></div>
        <div><SubmitButton label="Turn it down" pendingLabel="Saving…" className={danger} /></div>
      </SaveForm>
    </details>
  );
}
