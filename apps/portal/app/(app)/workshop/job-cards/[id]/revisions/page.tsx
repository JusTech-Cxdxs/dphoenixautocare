import { layoutGuardRoute } from '@/lib/authz/layout-guard';
import { customerApproved, type GoAheadHow } from '@ejo/utils/go-ahead';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { canRevealPrivate } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { notFound } from 'next/navigation';
import { getJobCard } from '@/lib/actions/workshop';
import { getEstimateRevisions, type RevisionView } from '@/lib/actions/estimate-revisions';
import {
  addEstimateRevisionLineFormAction, approveEstimateRevisionFormAction, askToRemoveApprovedLineFormAction, keepApprovedLineFormAction,
  recordEstimateRevisionAnswerFormAction, removeEstimateRevisionLineFormAction, sendEstimateRevisionBackFormAction, startEstimateRevisionFormAction,
  submitEstimateRevisionFormAction, withdrawEstimateRevisionFormAction,
} from '@/lib/actions/estimate-revisions-form-handlers';
import { RevisionSendPanel } from '@/components/RevisionSendPanel';
import { SubmitButton } from '@/components/SubmitButton';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { BackLink, PageTitle } from '@/components/ui';
import { nairaText } from '@/lib/whatsapp-messages';
import { shownKobo } from '@ejo/utils/billing';
import { SaveForm } from '@/components/SaveForm';
import { ENTRY_TYPES, ENTRY_TYPE_LABEL } from '@/lib/estimate-entry';
import { revisionName } from '@/lib/workshop/revisions';

const input = 'min-h-11 w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
const card = 'rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-5';
const lbl = 'mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]';
const pill = 'inline-flex min-h-11 items-center justify-center rounded-full px-4 text-sm font-semibold';
const primary = `${pill} bg-[var(--ejo-primary)] text-white`;
const plain = `${pill} border border-[var(--ejo-border)] text-[var(--ejo-text)]`;
const stamp = (d: Date) => d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' });

const MESSAGES: Record<string, string> = {
  'revision-started': 'Revision opened. Add the extra work below, then send it to the MD.',
  'line-added': 'Line added.',
  'line-removed': 'Line removed.',
  'removal-asked': 'Marked to come off. It comes off only if the MD and the customer approve.',
  'line-kept': 'The line stays on the estimate.',
  submitted: 'Sent to the MD for approval.',
  'md-approved': 'Approved. Now send it to the customer.',
  'sent-back': 'Sent back to be changed.',
  withdrawn: 'Revision withdrawn. Nothing on the estimate changed.',
  'customer-approved': 'Saved: the customer approved the extra work. The new lines are on the estimate.',
  'customer-declined': 'Saved: the customer declined the extra work. Do only the work already approved.',
};

// The staff words of the estimate editor (lib/estimate-entry), so a kind reads the same on every staff screen.
const TYPE_OPTIONS = ENTRY_TYPES.map((code) => ({ code, label: ENTRY_TYPE_LABEL[code] }));
const TYPE_WORD: Record<string, string> = Object.fromEntries(TYPE_OPTIONS.map((t) => [t.code, t.label]));

const STATUS_TONE: Record<string, string> = {
  DRAFT: 'bg-[var(--ejo-bg)] text-[var(--ejo-text)]',
  SUBMITTED: 'bg-[var(--ejo-warning,#b45309)]/15 text-[var(--ejo-warning,#b45309)]',
  MD_APPROVED: 'bg-[var(--ejo-warning,#b45309)]/15 text-[var(--ejo-warning,#b45309)]',
  APPROVED: 'bg-[var(--ejo-success)]/15 text-[var(--ejo-success)]',
  DECLINED: 'bg-[var(--ejo-error)]/10 text-[var(--ejo-error)]',
  WITHDRAWN: 'bg-[var(--ejo-bg)] text-[var(--ejo-text-muted)]',
};

const VIA: Record<string, string> = { LINK: 'by the link', PORTAL: 'in the client portal', PHONE: 'by phone', WHATSAPP: 'on WhatsApp' };
/** Stage 5: the current lines' heading and note say how the work went ahead (@ejo/utils/go-ahead), never "approved by the customer" unless they did. */
const CURRENT_TITLE: Record<GoAheadHow, string> = { own: 'The approved estimate', recorded: 'The approved estimate', imported: 'The approved estimate', payment: 'The estimate the work started on', free: 'The rework estimate', none: 'The estimate' };
const CURRENT_NOTE: Record<GoAheadHow, string> = {
  own: 'These lines were approved by the customer and never change.',
  recorded: 'These lines were approved by the customer (recorded by the workshop) and never change.',
  imported: 'These lines were approved before EJO and never change.',
  payment: 'The work started on the customer’s payment against these lines (not their approval). They never change, and nothing is charged above them without the customer’s approval.',
  free: 'A free rework: no customer approval was needed. These lines never change.',
  none: 'These lines are the estimate.',
};

/**
 * Estimate versions: extra work found after the customer approved the
 * estimate. A revision only adds lines (or asks to remove approved ones);
 * the MD approves it, then the customer approves only the new lines. Every
 * version is listed here for the staff.
 */
export default async function RevisionsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; status?: string }> }) {
  const refused = await layoutGuardRoute('/workshop/job-cards/[id]/revisions');
  if (refused) return refused;
  const reveal = await canRevealPrivate();
  const { id } = await params;
  const sp = await searchParams;
  const jobCard = await getJobCard(id);
  if (!jobCard) notFound();
  const data = await getEstimateRevisions(id);
  const message = sp.status ? MESSAGES[sp.status] ?? 'Saved.' : null;
  const open = data?.revisions.find((r) => r.open) ?? null;

  return (
    <div className="mx-auto max-w-4xl px-4 pb-28 pt-6 sm:px-8">
      <BackLink href={`/workshop/job-cards/${id}`} label={<>Back to Job Card {jobCard.jobNumber}</>} className="mb-4" />
      <PageTitle icon="file">Estimate versions and extra work</PageTitle>
      <p className="mb-5 mt-1 text-sm text-[var(--ejo-text-muted)]">Job Card {jobCard.jobNumber} · {vehicleTag(jobCard.vehicle, reveal) ?? 'no plate'} · {customerName(jobCard.customer, reveal)}</p>

      {sp.error ? <FormFeedbackBanner kind="error" message={sp.error} /> : null}
      {message ? <FormFeedbackBanner kind="success" message={message} /> : null}

      {!data ? (
        <p className="text-sm text-[var(--ejo-text-muted)]">This job has no estimate yet.</p>
      ) : (
        <>
          <section className={`${card} mb-5`} data-testid="revision-current">
            <h2 className="text-base font-semibold text-[var(--ejo-text)]">{CURRENT_TITLE[data.goAhead]}{data.revisions.some((r) => r.status === 'APPROVED') ? ', with the extra work approved' : ''}</h2>
            <p className="mt-1 text-sm text-[var(--ejo-text-muted)]" data-testid="revision-current-note">{CURRENT_NOTE[data.goAhead]} Extra work is added as a revision.</p>
            <ul className="mt-3 divide-y divide-[var(--ejo-border)]">
              {data.approvedLines.map((l) => (
                <li key={l.id} className="flex items-start justify-between gap-3 py-2 text-sm">
                  <span className="text-[var(--ejo-text)]">{l.description}{l.revisionNumber > 1 ? <>{' '}<span className="ml-1 text-xs text-[var(--ejo-text-muted)]">(added in {revisionName(l.revisionNumber).toLowerCase()})</span></> : null}</span>
                  <span className="shrink-0 font-medium tabular-nums text-[var(--ejo-text)]">{nairaText(l.amount)}</span>
                </li>
              ))}
            </ul>
          </section>

          {!open ? (
            data.startRefusal ? (
              <p className="mb-5 text-sm text-[var(--ejo-text-muted)]" data-testid="revision-refusal">{data.startRefusal}</p>
            ) : data.mayWrite ? (
              <form action={startEstimateRevisionFormAction} className={`${card} mb-5 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end`} data-testid="revision-start">
                <input type="hidden" name="jobCardId" value={id} />
                <div>
                  <label className={lbl} htmlFor="revision-reason">Extra work found: what was found?</label>
                  <input id="revision-reason" name="reason" required minLength={3} maxLength={300} placeholder="e.g. Front brake discs worn out" className={input} />
                </div>
                <SubmitButton label="Open a revision" pendingLabel="Opening…" className={primary} />
              </form>
            ) : null
          ) : null}

          {open ? <OpenRevision rev={open} jobCardId={id} data={data} /> : null}

          <h2 className="mb-2 mt-6 text-base font-semibold text-[var(--ejo-text)]">All versions</h2>
          {data.revisions.length === 0 ? <p className="text-sm text-[var(--ejo-text-muted)]">No revisions yet. The estimate the customer approved is above; extra work found later is added as Revision 1, Revision 2 and so on.</p> : (
            <ul className="space-y-3">
              {data.revisions.map((r) => (
                <li key={r.id} className={card} data-testid="revision">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold text-[var(--ejo-text)]">{r.name}: {r.reason}</p>
                      <p className="text-xs text-[var(--ejo-text-muted)]">Opened {stamp(r.createdAt)}{r.createdByName ? ` by ${r.createdByName}` : ''}</p>
                    </div>
                    <span className={`rounded-full px-3 py-1 text-xs font-semibold ${STATUS_TONE[r.status] ?? ''}`} data-testid="revision-status">{r.statusLabel}</span>
                  </div>
                  <RevisionLines rev={r} />
                  <ul className="mt-2 space-y-0.5 text-xs text-[var(--ejo-text-muted)]">
                    {r.mdApprovedAt ? <li>Approved by the MD{r.mdApprovedByName ? ` (${r.mdApprovedByName})` : ''}, {stamp(r.mdApprovedAt)}</li> : null}
                    {r.customerNotifiedAt ? <li>Sent to the customer, {stamp(r.customerNotifiedAt)}</li> : null}
                    {customerApproved(r) ? <li data-testid="revision-answer">Customer approved {VIA[r.customerApprovedVia ?? ''] ?? ''}{r.customerAnsweredByName ? `, taken down by ${r.customerAnsweredByName}` : ''}, {stamp(r.customerApprovedAt!)}{r.customerApprovalNote ? `. ${r.customerApprovalNote}` : ''}</li> : null}
                    {r.customerDeclinedAt ? <li data-testid="revision-answer">Customer declined {VIA[r.customerApprovedVia ?? ''] ?? ''}, {stamp(r.customerDeclinedAt)}{r.customerDeclineNote ? `: ${r.customerDeclineNote}` : ''}</li> : null}
                    {r.withdrawnAt ? <li>Withdrawn, {stamp(r.withdrawnAt)}</li> : null}
                  </ul>
                  {r.before ? (
                    <details className="mt-2 text-xs">
                      <summary className="cursor-pointer text-[var(--ejo-text-muted)]">The estimate before this revision ({r.before.length} line{r.before.length === 1 ? '' : 's'})</summary>
                      <ul className="mt-1 space-y-0.5">
                        {r.before.map((b, i) => <li key={i} className="flex justify-between gap-3"><span>{b.description}</span><span className="tabular-nums">{b.amount == null ? '' : nairaText(b.amount)}</span></li>)}
                      </ul>
                    </details>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function RevisionLines({ rev }: { rev: RevisionView }) {
  if (!rev.lines.length && !rev.removals.length) return <p className="mt-2 text-sm text-[var(--ejo-text-muted)]">No lines yet.</p>;
  return (
    <div className="mt-2 text-sm">
      {rev.lines.length ? (
        <ul className="divide-y divide-[var(--ejo-border)]">
          {rev.lines.map((l) => (
            <li key={l.id} className="flex items-start justify-between gap-3 py-1.5" data-testid="revision-line">
              <span className="text-[var(--ejo-text)]">{l.description} <span className="text-xs text-[var(--ejo-text-muted)]">({TYPE_WORD[l.type] ?? l.type}, {l.quantity} × {nairaText(l.unitPrice)})</span></span>
              <span className="shrink-0 tabular-nums">{nairaText(l.amount)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {rev.removals.length ? (
        <ul className="mt-1 space-y-1">
          {rev.removals.map((r) => (
            <li key={r.id} className="flex items-start justify-between gap-3 text-[var(--ejo-error)]" data-testid="revision-removal">
              <span>To remove: {r.description} <span className="text-xs">({r.reason})</span></span>
              <span className="shrink-0 tabular-nums">−{nairaText(r.amount)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="mt-2 text-right text-sm font-semibold text-[var(--ejo-text)]" data-testid="revision-net">Adds {nairaText(rev.added)}{rev.removed ? `, takes off ${nairaText(rev.removed)}` : ''} (before VAT and discounts)</p>
    </div>
  );
}

function OpenRevision({ rev, jobCardId, data }: { rev: RevisionView; jobCardId: string; data: NonNullable<Awaited<ReturnType<typeof getEstimateRevisions>>> }) {
  const hidden = (<><input type="hidden" name="jobCardId" value={jobCardId} /><input type="hidden" name="revisionId" value={rev.id} /></>);
  const removing = new Set(rev.removals.map((r) => r.id));
  return (
    <section className={`${card} mb-5 border-[var(--ejo-primary)]/40`} data-testid="revision-open">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div><h2 className="text-base font-semibold text-[var(--ejo-text)]">{rev.name}: {rev.reason}</h2>{rev.mdReturnReason && rev.status === 'DRAFT' ? <p className="mt-1 text-sm font-medium text-[var(--ejo-warning-text)]" data-testid="revision-return-reason">MD’s reason for sending it back: {rev.mdReturnReason}</p> : null}</div>
        <span className={`rounded-full px-3 py-1 text-xs font-semibold ${STATUS_TONE[rev.status] ?? ''}`}>{rev.statusLabel}</span>
      </div>
      <RevisionLines rev={rev} />

      {rev.status === 'DRAFT' && data.mayWrite ? (
        <>
          <form action={addEstimateRevisionLineFormAction} className="mt-4 grid gap-2 border-t border-[var(--ejo-border)] pt-4 sm:grid-cols-6 sm:items-end" data-testid="revision-add-line">
            {hidden}
            <div className="sm:col-span-2">
              <label className={lbl} htmlFor="rl-description">Extra work or part</label>
              <input id="rl-description" name="description" required minLength={2} maxLength={200} className={input} placeholder="e.g. Front brake discs (pair)" />
            </div>
            <div>
              <label className={lbl} htmlFor="rl-type">Kind</label>
              <select id="rl-type" name="type" className={input} defaultValue="EXTERNAL_PART">
                {TYPE_OPTIONS.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
              </select>
            </div>
            <div>
              <label className={lbl} htmlFor="rl-qty">Quantity</label>
              <input id="rl-qty" name="quantity" type="number" min="0.01" step="0.01" defaultValue="1" required className={input} />
            </div>
            <div>
              <label className={lbl} htmlFor="rl-price">Price for one (₦)</label>
              <input id="rl-price" name="unitPrice" inputMode="decimal" required className={input} placeholder="0.00" />
            </div>
            <SubmitButton label="Add" pendingLabel="Adding…" className={primary} />
          </form>
          {rev.lines.length ? (
            <ul className="mt-2 flex flex-wrap gap-2">
              {rev.lines.map((l) => (
                <li key={l.id}>
                  <form action={removeEstimateRevisionLineFormAction}>{hidden}<input type="hidden" name="lineId" value={l.id} />
                    <SubmitButton label={`Remove "${l.description}"`} pendingLabel="Removing…" className="min-h-10 px-2 text-xs text-[var(--ejo-text-muted)] underline" />
                  </form>
                </li>
              ))}
            </ul>
          ) : null}

          <details className="mt-4 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] p-3" data-testid="revision-removals">
            <summary className="cursor-pointer text-sm font-medium text-[var(--ejo-text)]">Take an approved line off (needs the MD and the customer)</summary>
            <ul className="mt-2 space-y-2">
              {data.approvedLines.map((l) => (
                <li key={l.id} className="text-sm">
                  {removing.has(l.id) ? (
                    <form action={keepApprovedLineFormAction} className="flex flex-wrap items-center justify-between gap-2">{hidden}<input type="hidden" name="lineItemId" value={l.id} />
                      <span className="text-[var(--ejo-error)]">{l.description}: marked to come off</span>
                      <SubmitButton label="Keep it" pendingLabel="Saving…" className={plain} />
                    </form>
                  ) : l.removable ? (
                    <form action={askToRemoveApprovedLineFormAction} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end">{hidden}<input type="hidden" name="lineItemId" value={l.id} />
                      <span className="text-[var(--ejo-text)] sm:self-center">{l.description} ({nairaText(l.amount)})</span>
                      <div>
                        <label className="sr-only" htmlFor={`rm-${l.id}`}>Why remove {l.description}</label>
                        <input id={`rm-${l.id}`} name="reason" required minLength={3} maxLength={200} placeholder="Why it should come off" className={input} />
                      </div>
                      <SubmitButton label="Mark to remove" pendingLabel="Saving…" className={plain} />
                    </form>
                  ) : (
                    <span className="text-[var(--ejo-text-muted)]">{l.description}: a purchase is raised for it, so it cannot be removed here.</span>
                  )}
                </li>
              ))}
            </ul>
          </details>

          <div className="mt-4 flex flex-wrap gap-2">
            <SaveForm action={submitEstimateRevisionFormAction}>{hidden}
              <SubmitButton label={data.mayApprove ? 'Approve the extra work' : 'Send to the MD for approval'} pendingLabel="Sending…" className={primary} />
            </SaveForm>
            <form action={withdrawEstimateRevisionFormAction}>{hidden}
              <SubmitButton label="Withdraw" pendingLabel="Withdrawing…" className={plain} />
            </form>
          </div>
        </>
      ) : null}

      {rev.status === 'SUBMITTED' ? (
        data.mayApprove ? (
          <div className="mt-4 grid gap-3 border-t border-[var(--ejo-border)] pt-4">
            <SaveForm action={approveEstimateRevisionFormAction}>{hidden}
              <SubmitButton label="Approve the extra work" pendingLabel="Approving…" className={primary} />
            </SaveForm>
            <form action={sendEstimateRevisionBackFormAction} className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">{hidden}
              <div>
                <label className={lbl} htmlFor="rv-back">Or send it back: what needs to change?</label>
                <input id="rv-back" name="reason" required minLength={3} maxLength={300} className={input} />
              </div>
              <SubmitButton label="Send back" pendingLabel="Sending…" className={plain} />
            </form>
          </div>
        ) : <p className="mt-3 text-sm text-[var(--ejo-text-muted)]">Waiting for the MD to approve it.</p>
      ) : null}

      {rev.status === 'MD_APPROVED' ? (
        data.mayDesk ? (
          <div className="mt-4 grid gap-4 border-t border-[var(--ejo-border)] pt-4">
            <RevisionSendPanel revisionId={rev.id} sentBefore={Boolean(rev.customerNotifiedAt)} />
            <SaveForm action={recordEstimateRevisionAnswerFormAction} className="grid gap-2 sm:grid-cols-2" data-testid="revision-record-answer">{hidden}
              <p className="text-sm font-medium text-[var(--ejo-text)] sm:col-span-2">The customer answered by phone or WhatsApp</p>
              {/* Stage 5: what the customer is agreeing to, as they are told it; Yes counts only for these figures. */}
              {rev.prices ? (
                <p className="text-sm text-[var(--ejo-text)] sm:col-span-2" data-testid="revision-staff-prices">
                  Change to the customer&apos;s total: <strong>{rev.prices.change < 0 ? '−' : '+'}{nairaText(Math.abs(rev.prices.change))}</strong>. Their new total: <strong data-testid="revision-staff-new-total">{nairaText(rev.prices.newTotal)}</strong> (discount and VAT included).
                </p>
              ) : null}
              <input type="hidden" name="shownChangeKobo" value={rev.prices ? shownKobo(rev.prices.change) : ''} />
              <input type="hidden" name="shownNewTotalKobo" value={rev.prices ? shownKobo(rev.prices.newTotal) : ''} />
              <div>
                <label className={lbl} htmlFor="rv-via">How</label>
                <select id="rv-via" name="via" className={input} defaultValue="PHONE"><option value="PHONE">By phone</option><option value="WHATSAPP">On WhatsApp</option></select>
              </div>
              <div>
                <label className={lbl} htmlFor="rv-who">Who you spoke with</label>
                <input id="rv-who" name="spokeWith" required minLength={2} maxLength={120} className={input} />
              </div>
              <div className="sm:col-span-2">
                <label className={lbl} htmlFor="rv-note">Note (optional)</label>
                <input id="rv-note" name="note" maxLength={400} className={input} />
              </div>
              <div className="flex flex-wrap gap-2 sm:col-span-2">
                <SubmitButton name="answer" value="approve" label="Customer approved" pendingLabel="Saving…" className={primary} testId="revision-customer-approve" />
                <SubmitButton name="answer" value="decline" label="Customer declined" pendingLabel="Saving…" className={plain} testId="revision-customer-decline" />
              </div>
            </SaveForm>
            {data.mayApprove ? (
              <form action={sendEstimateRevisionBackFormAction} className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">{hidden}
                <div>
                  <label className={lbl} htmlFor="rv-back2">Change it before the customer answers: what needs to change?</label>
                  <input id="rv-back2" name="reason" required minLength={3} maxLength={300} className={input} />
                </div>
                <SubmitButton label="Send back" pendingLabel="Sending…" className={plain} />
              </form>
            ) : null}
          </div>
        ) : <p className="mt-3 text-sm text-[var(--ejo-text-muted)]">Waiting for the customer.</p>
      ) : null}

      {rev.status !== 'DRAFT' && data.mayWrite ? (
        <form action={withdrawEstimateRevisionFormAction} className="mt-3">{hidden}
          <SubmitButton label="Withdraw this revision" pendingLabel="Withdrawing…" className="min-h-10 px-2 text-xs text-[var(--ejo-text-muted)] underline" />
        </form>
      ) : null}
    </section>
  );
}
