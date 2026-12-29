import Link from 'next/link';
import type { ServiceItem } from '@/lib/customer-portal/data';
import { goAheadSentence } from '@/lib/customer-portal/status';
import { fmtDate, fmtDateTime, itemKindLabel, naira, COLLECTION_FRIENDLY_NOTICE_DAYS } from '@/lib/customer-portal/format';
import { EstimateAnswerForm } from '@/components/EstimateAnswerForm';
import type { DocumentTerms } from '@ejo/utils/document-terms';
import { shownKobo, shownTermsVersion } from '@ejo/utils/billing';
import { Badge, BackLink, Card, KeyValue, Notice, SectionTitle, Stepper, Timeline, type TimelineEntry } from './ui';
import { PayHow, bankUsable, type BankDetails } from './PayHow';
import { Meter } from './Charts';
import { Icon } from './Icon';
import { moduleOn } from '@/lib/edition';
import { customerGroupOf, orderByCustomerGroup } from '@/lib/customer-portal/estimate-groups';

export type EstimateLine = { id: string; type: string; description: string; quantity: number; unitPrice: number | null; amount: number | null; unit: string | null; discount?: number };
export type BranchInfo = { name: string; address: string | null; hotlines: string[]; email: string | null; bank: BankDetails };
export type LinkedWarranty = { id: string; number: string; subject: string; endsAt: Date; status: string };

// The customer's three groups only, in one order (lib/customer-portal/estimate-groups).
const groupOf = customerGroupOf;

/** How long after an approval that started the work at once the thanks stays on the visit page. */
const JUST_APPROVED_MS = 30 * 60 * 1000;
/** The work is under way (not yet ready for collection): the only time the "we have started" thanks shows. */
const WORK_UNDER_WAY: readonly string[] = ['IN_PROGRESS', 'AWAITING_PARTS', 'QUALITY_CHECK'];

const METHOD: Record<string, string> = { BANK_TRANSFER: 'Bank transfer', CASH: 'Cash', CUSTOMER_CREDIT: 'Your credit from another job' };

function timelineFor(i: ServiceItem): TimelineEntry[] {
  const e: TimelineEntry[] = [];
  const current = (on: boolean): 'current' | undefined => (on ? 'current' : undefined);
  if (i.kind === 'vs') e.push({ label: 'Booked', at: i.createdAt, icon: 'calendarCheck', text: 'Your service was booked.' });
  if (i.direct) {
    // Phase 5: a direct invoice: no visit, only the invoice and its money.
    if (i.invoice) e.push({ label: `Invoice ${i.invoice.number}`, at: i.invoice.issuedAt, icon: 'receipt', text: `Total ${naira(i.invoice.total)}.` });
    for (const p of i.payments) e.push({ label: `Payment received — ${naira(p.amount)}`, at: p.recordedAt, icon: 'wallet', text: METHOD[p.method] ?? undefined });
    for (const r of i.refunds) e.push({ label: `Refund recorded — ${naira(r.amount)}`, at: r.recordedAt, icon: 'refund', text: `Reference ${r.reference}` });
    return inTimeOrder(e);
  }
  e.push({ label: 'Checked in', at: i.kind === 'jc' ? i.createdAt : i.checkedInAt, icon: 'car', text: 'Your vehicle arrived at the workshop.' });
  if (i.estimateNotifiedAt) e.push({ label: 'Estimate sent to you', at: i.estimateNotifiedAt, icon: 'receipt', text: i.estimateSent ? `Total ${naira(i.estimateSent.total)}.` : undefined, tone: current(i.awaitingApproval) });
  for (const p of i.payments) e.push({ label: `Payment received — ${naira(p.amount)}`, at: p.recordedAt, icon: 'wallet', text: METHOD[p.method] ?? undefined });
  if (i.phase === 'cancelled') {
    e.push({ label: 'Cancelled', at: i.cancelledAt, icon: 'ban', tone: 'danger', text: i.info.explain });
    for (const r of i.refunds) e.push({ label: `Refund recorded — ${naira(r.amount)}`, at: r.recordedAt, icon: 'refund', text: `Reference ${r.reference}` });
    return inTimeOrder(e);
  }
  if (i.linked?.relation === 'continued-as') {
    e.push({ label: `Moved to job card ${i.linked.number}`, at: i.escalatedAt, icon: 'route', text: 'We found something that needs a fuller repair, so the work continues on a job card.' });
    return inTimeOrder(e);
  }
  const working = i.status === 'IN_PROGRESS' || i.status === 'AWAITING_PARTS' || i.status === 'QUALITY_CHECK' || i.status === 'IN_SERVICE';
  e.push({ label: 'Work started', at: i.workStartedAt, icon: 'wrench', tone: current(working && !i.completedAt) });
  e.push({ label: 'Work completed', at: i.completedAt, icon: 'checkCircle', tone: current(i.status === 'COMPLETED') });
  e.push({ label: 'Ready for collection', at: i.readyAt, icon: 'parking', tone: current(i.waitingForCollection && !i.closedAt) });
  if (i.closedAt) e.push({ label: 'Settled, ready to leave', at: i.closedAt, icon: 'checkCircle', tone: current(i.waitingForCollection) });
  e.push({ label: 'Collected', at: i.collectedAt, icon: 'thumb' });
  for (const r of i.refunds) e.push({ label: `Refund recorded — ${naira(r.amount)}`, at: r.recordedAt, icon: 'refund', text: `Reference ${r.reference}` });
  return inTimeOrder(e);
}

/** Dated events in time order; steps without a date yet keep their natural order at the end. */
function inTimeOrder(e: TimelineEntry[]): TimelineEntry[] {
  return e
    .map((x, idx) => ({ x, idx }))
    .sort((a, b) => (a.x.at ? a.x.at.getTime() : Number.MAX_SAFE_INTEGER) - (b.x.at ? b.x.at.getTime() : Number.MAX_SAFE_INTEGER) || a.idx - b.idx)
    .map(({ x }) => x);
}

/**
 * The full, customer-friendly picture of one Job Card or Vehicle Service:
 * status with a plain explanation, progress, timeline, what was reported,
 * the estimate (once sent to the customer), payments and balance, how to
 * pay, collection details and who to call.
 */
export function ServiceDetail({ item, complaints, lines, branch, mileage, warranties, mayPay = false, terms = null }: {
  item: ServiceItem;
  /** Phase 3: the Terms the customer agrees to by approving the estimate (its version). */
  terms?: DocumentTerms | null;
  /** "Approve and pay" for individual customers (fleet customers approve without paying). */
  mayPay?: boolean;
  complaints: string[];
  lines: EstimateLine[] | null;
  branch: BranchInfo | null;
  mileage: number | null;
  warranties: LinkedWarranty[];
}) {
  const m = item.money;
  const owe = item.phase === 'cancelled' || item.status === 'ESCALATED' ? 0 : (m.balance ?? 0);
  // "call the branch on 0800 …": the branch's number when it has one (no bank account to pay into).
  const branchPhone = branch?.hotlines.map((h) => h.trim()).find(Boolean) ?? null;
  const callBranch = `call the branch${branchPhone ? ` on ${branchPhone}` : ''}`;
  const reference = `${item.number} — ${item.vehicle.label}${item.vehicle.plate ? ` — ${item.vehicle.plate}` : ''}`;
  // The lines under their headings, Parts & Services first, then Labour, then Sundry: a heading shows once.
  const orderedLines = lines ? orderByCustomerGroup(lines) : null;
  const groups = new Map<string, number>();
  for (const l of orderedLines ?? []) groups.set(groupOf(l.type), (groups.get(groupOf(l.type)) ?? 0) + (l.amount ?? 0));
  const waiting = item.waitingDays ?? 0;

  return (
    <div className="space-y-6">
      <BackLink href="/customer-portal/dashboard/services">All services</BackLink>

      {/* Header */}
      <section className="ejo-roadmap-hero ejo-rise relative overflow-hidden rounded-[var(--ejo-radius-xl)] border border-[var(--ejo-border)] p-5 sm:p-8">
        <div className="ejo-orb pointer-events-none absolute -right-16 -top-24 h-64 w-64 rounded-full bg-[var(--ejo-primary)]/15 blur-3xl" aria-hidden="true" />
        <div className="relative flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--ejo-primary)]">{itemKindLabel(item)}</p>
            <h1 className="mt-1 break-words text-xl font-bold tracking-tight text-[var(--ejo-text)] min-[360px]:text-2xl sm:text-3xl">{item.number}</h1>
            <p className="mt-1 flex items-center gap-1.5 text-sm text-[var(--ejo-text-muted)]"><span className="shrink-0"><Icon name="car" size={15} /></span><span>{item.vehicle.label}{item.vehicle.plate ? <> · <span className="whitespace-nowrap">{item.vehicle.plate}</span></> : null}</span></p>
          </div>
          <Badge tone={item.info.tone}>{item.info.label}</Badge>
        </div>
        <p className="relative mt-4 max-w-2xl text-sm leading-relaxed text-[var(--ejo-text)]">{item.info.explain}</p>
        {item.qcNote ? <p className="relative mt-2 max-w-2xl text-sm leading-relaxed text-[var(--ejo-text)]" data-testid="portal-qc-note">{item.qcNote}</p> : null}
        {item.phase === 'active' ? <div className="relative mt-6"><Stepper steps={item.steps} current={item.step} /></div> : null}
      </section>

      {/* What needs doing now */}
      {/* The approval and its confirmation: one Notice, the form always its only
          child, so the answer given here (and, after "Approve and pay", the
          amount and bank details) stays on screen when the page refreshes,
          even when the work starts at once. The form shows the page's own
          words only until it has an answer of its own: one message, never two. */}
      {item.awaitingApproval && item.kind === 'jc' ? (
        <Notice tone="attention" icon="receipt">
          <EstimateAnswerForm
            jobCardId={item.id} declined={Boolean(item.answer?.declinedAt)} answered={Boolean(item.answer?.approvedAt)} mayPay={mayPay} className="mt-4" terms={terms}
            shown={{ totalKobo: shownKobo(m.estimateTotal ?? 0), termsVersion: shownTermsVersion(terms?.version) }}
            note={item.answer?.approvedAt ? (
              <><strong>{goAheadSentence(item.answer.via, fmtDate(item.answer.approvedAt))}</strong> Work starts as soon as the deposit of <strong>{naira(m.depositDue ?? 0)}</strong> ({m.depositPercent}% of the estimate) is received. {bankUsable(branch?.bank) ? 'Details on how to pay are below.' : `Please ${callBranch} for how to pay it.`}</>
            ) : (
              <>
                <strong>Your approval is needed.</strong> Please look over the estimate below and approve it{item.approvalDeadline ? <> by <strong>{fmtDate(item.approvalDeadline)}</strong></> : null}
                {(m.depositDue ?? 0) > 0 ? <>, and pay the deposit of <strong>{naira(m.depositDue ?? 0)}</strong> ({m.depositPercent}% of the estimate){bankUsable(branch?.bank) ? ' — details on how to pay are below' : ` — please ${callBranch} for how to pay it`}. We start as soon as both are in.</> : <> and we’ll start straight away.</>}
              </>
            )}
          />
        </Notice>
      ) : item.kind === 'jc' && item.answer?.approvedAt && WORK_UNDER_WAY.includes(item.status) && Date.now() - new Date(item.answer.approvedAt).getTime() < JUST_APPROVED_MS ? (
        /* Approved with nothing to wait for: the work started at once. Shown
           only while the work is under way (never once the vehicle is ready
           or collected). */
        <Notice tone="success" icon="receipt">
          <EstimateAnswerForm
            jobCardId={item.id} answered mayPay={mayPay} className="mt-4"
            note={<><strong data-testid="estimate-just-approved">{goAheadSentence(item.answer.via, fmtDate(item.answer.approvedAt))}</strong> We have started the work.{owe > 0 ? <> {bankUsable(branch?.bank) ? 'Details on how to pay are below.' : <>To pay the <strong>{naira(owe)}</strong>, please {callBranch} for how to pay it.</>}</> : null}</>}
          />
        </Notice>
      ) : item.awaitingApproval ? (
        <Notice tone="attention" icon="receipt">
          <strong>Your approval is needed.</strong>{(m.depositDue ?? 0) > 0 ? <> Pay the deposit of <strong>{naira(m.depositDue ?? 0)}</strong> ({m.depositPercent}% of the estimate)</> : <> Pay towards the estimate, or call us to approve it,</>}{item.approvalDeadline ? <> by <strong>{fmtDate(item.approvalDeadline)}</strong></> : null} and we’ll start straight away. Details on how to pay are below.
        </Notice>
      ) : null}
      {item.waitingForCollection ? (
        <Notice tone={waiting >= COLLECTION_FRIENDLY_NOTICE_DAYS ? 'attention' : 'success'} icon="parking">
          <strong>{waiting === 0 ? 'Ready for collection today.' : `Ready for collection for ${waiting} day${waiting === 1 ? '' : 's'}.`}</strong>{' '}
          {item.collectBy ? <>Please collect by <strong>{fmtDate(item.collectBy)}</strong>{waiting >= COLLECTION_FRIENDLY_NOTICE_DAYS ? ' — after that, storage charges may apply.' : '.'}</> : null}
          {owe > 0 ? <> Please settle the balance of <strong>{naira(owe)}</strong> before collection.</> : null}
        </Notice>
      ) : null}
      {item.phase === 'cancelled' ? (
        <Notice tone="danger" icon="ban">
          <strong>This visit was cancelled{item.cancelledAt ? ` on ${fmtDate(item.cancelledAt)}` : ''}.</strong>{' '}
          {m.paid > 0
            ? m.refunded >= m.paid ? <>Your refund of {naira(m.refunded)} has been recorded.</> : <>You paid {naira(m.paid)}{m.refunded > 0 ? <> and {naira(m.refunded)} has been refunded so far</> : null}. Our team will contact you about the refund.</>
            : 'No payment was taken.'}
          {item.inCustody ? ' Your vehicle is still with us — please arrange to collect it.' : ''}
        </Notice>
      ) : null}
      {item.linked ? (
        <Notice tone="info" icon="route">
          {item.linked.relation === 'continued-as' ? <>This service continues as <Link className="font-semibold text-[var(--ejo-primary)] underline" href={`/customer-portal/dashboard/services/jc/${item.linked.id}`}>job card {item.linked.number}</Link> — all work, payments and collection happen there.</>
            : <>This job card started as <Link className="font-semibold text-[var(--ejo-primary)] underline" href={`/customer-portal/dashboard/services/vs/${item.linked.id}`}>service {item.linked.number}</Link>.</>}
        </Notice>
      ) : null}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-6">
          {/* Timeline */}
          <Card className="p-5 sm:p-6">
            <SectionTitle icon="route" title="Timeline" />
            <div className="pl-3"><Timeline entries={timelineFor(item)} /></div>
          </Card>

          {/* What you told us */}
          <Card className="p-5 sm:p-6" delay={60}>
            <SectionTitle icon="chat" title="What you asked us to look at" />
            {complaints.length ? (
              <ol className="space-y-2">
                {complaints.map((c, i) => (
                  <li key={i} className="flex gap-3 text-sm text-[var(--ejo-text)]">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--ejo-primary)]/10 text-xs font-semibold text-[var(--ejo-primary)]">{i + 1}</span>
                    <span className="pt-0.5">{c}</span>
                  </li>
                ))}
              </ol>
            ) : <p className="text-sm text-[var(--ejo-text-muted)]">Nothing recorded yet.</p>}
          </Card>

          {/* Estimate */}
          <Card id="estimate" className="scroll-mt-24 p-5 sm:p-6" delay={120}>
            <SectionTitle icon="receipt" title={item.direct ? 'Items' : 'Estimate'} />
            {lines && m.estimateTotal !== null ? (
              <div data-testid="customer-estimate" className="@container">
                {/* Cards on a phone or a narrow column; a four-column table once the card is wide enough. */}
                <div className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)]">
                  <div className="hidden border-b border-[var(--ejo-border)] px-4 py-2 text-xs font-medium text-[var(--ejo-text-muted)] @lg:grid @lg:grid-cols-[minmax(0,1fr)_5.5rem_7.5rem_8.5rem] @lg:gap-3" aria-hidden="true">
                    <span>Item</span><span className="text-right">Qty</span><span className="text-right">Unit price</span><span className="text-right">Amount</span>
                  </div>
                  <ul className="divide-y divide-[var(--ejo-border)]">
                    {(orderedLines ?? lines).map((l, index) => {
                      const group = groupOf(l.type);
                      const firstInGroup = index === 0 || groupOf((orderedLines ?? lines)[index - 1]!.type) !== group;
                      const qty = `${l.quantity.toLocaleString('en-NG')}${l.unit ? ` ${l.unit}` : ''}`;
                      const unitPrice = l.unitPrice ?? (l.amount !== null && l.quantity ? l.amount / l.quantity : null);
                      return (
                        <li key={l.id} data-testid="estimate-line" className="px-4 py-3 text-sm @lg:grid @lg:grid-cols-[minmax(0,1fr)_5.5rem_7.5rem_8.5rem] @lg:items-baseline @lg:gap-3">
                          <div className="min-w-0">
                            {firstInGroup ? <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-[var(--ejo-text-muted)]">{group}</p> : null}
                            <p className="break-words font-medium leading-snug text-[var(--ejo-text)]">{l.description}</p>
                          </div>
                          <div className="mt-2 flex items-baseline justify-between gap-3 @lg:contents">
                            <span className="min-w-0 text-xs text-[var(--ejo-text-muted)] @lg:hidden">Qty {qty}{unitPrice !== null ? ` × ${naira(unitPrice)}` : ''}</span>
                            <span className="hidden text-right tabular-nums text-[var(--ejo-text)] @lg:block">{qty}</span>
                            <span className="hidden text-right tabular-nums text-[var(--ejo-text-muted)] @lg:block">{unitPrice !== null ? naira(unitPrice) : '—'}</span>
                            <span className="shrink-0 text-right font-semibold tabular-nums text-[var(--ejo-text)]">{l.amount !== null ? naira(l.amount) : '—'}</span>
                          </div>
                          {l.discount ? <p className="mt-1 text-right text-xs font-medium text-[var(--ejo-success)] @lg:col-span-4">Discount −{naira(l.discount)}</p> : null}
                        </li>
                      );
                    })}
                  </ul>
                </div>
                <dl className="mt-4 space-y-1.5 text-sm">
                  {[...groups.entries()].map(([g, v]) => (
                    <div key={g} className="flex justify-between gap-3 text-[var(--ejo-text-muted)]"><dt>{g}</dt><dd className="shrink-0 tabular-nums">{naira(v)}</dd></div>
                  ))}
                  {m.discount > 0 ? <div className="flex justify-between gap-3 text-[var(--ejo-success)]"><dt>Discount</dt><dd className="shrink-0 tabular-nums">−{naira(m.discount)}</dd></div> : null}
                  {m.vatRate > 0 ? <div className="flex justify-between gap-3 text-[var(--ejo-text-muted)]"><dt>VAT ({m.vatRate}%)</dt><dd className="shrink-0 tabular-nums">{naira(m.vatAmount)}</dd></div> : null}
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 border-t border-[var(--ejo-border)] pt-2.5 text-base font-bold text-[var(--ejo-text)]"><dt>{item.direct ? 'Total' : 'Total estimate'}</dt><dd className="tabular-nums">{naira(m.estimateTotal)}</dd></div>
                </dl>
                {item.kind === 'jc' ? <p className="mt-2 text-xs text-[var(--ejo-text-muted)]">Only the items you pay for are shown. Anything covered by a warranty or by us is not included.</p> : null}
              </div>
            ) : (
              <p className="text-sm text-[var(--ejo-text-muted)]">{item.phase === 'cancelled' ? 'No estimate was sent for this visit.' : 'Your estimate will appear here as soon as it’s ready — we’ll let you know.'}</p>
            )}
          </Card>
        </div>

        <aside className="grid min-w-0 grid-cols-1 content-start gap-6 md:grid-cols-2 xl:grid-cols-1">
          {/* Money */}
          <Card className="p-5" delay={80}>
            <SectionTitle icon="wallet" title="Payments" />
            {m.estimateTotal !== null ? (
              <>
                <div className="flex items-baseline justify-between">
                  <span className="text-sm text-[var(--ejo-text-muted)]">Paid so far</span>
                  <span className="text-lg font-bold text-[var(--ejo-text)]">{naira(m.netPaid)}</span>
                </div>
                <div className="mt-2"><Meter value={m.netPaid} max={Math.max(0, m.estimateTotal - m.credited)} label="Share of the estimate paid" /></div>
                <dl className="mt-3 space-y-1.5 text-sm">
                  <div className="flex justify-between gap-3"><dt className="text-[var(--ejo-text-muted)]">{item.invoice ? 'Invoice total' : 'Estimate'}</dt><dd className="shrink-0 text-right tabular-nums text-[var(--ejo-text)]">{naira(item.invoice ? item.invoice.total : m.estimateTotal)}</dd></div>
                  {m.credited > 0 ? <div className="flex justify-between gap-3" data-testid="payments-credit-note"><dt className="text-[var(--ejo-text-muted)]">Credit note{item.invoice && item.invoice.credits.length > 1 ? 's' : ''}{item.invoice?.credits.length ? ` (${item.invoice.credits.map((c) => c.number).join(', ')})` : ''}</dt><dd className="shrink-0 text-right tabular-nums text-[var(--ejo-text)]">−{naira(m.credited)}</dd></div> : null}
                  {item.phase === 'active' && (m.depositDue ?? 0) > 0 ? <div className="flex justify-between gap-3"><dt className="text-[var(--ejo-text-muted)]">Deposit before work starts ({m.depositPercent}%)</dt><dd className="shrink-0 text-right tabular-nums text-[var(--ejo-text)]">{naira(m.minDeposit ?? 0)}</dd></div> : null}
                  {m.refunded > 0 ? <div className="flex justify-between gap-3"><dt className="text-[var(--ejo-text-muted)]">Refunded</dt><dd className="shrink-0 text-right tabular-nums text-[var(--ejo-text)]">{naira(m.refunded)}</dd></div> : null}
                  <div className="flex justify-between gap-3 border-t border-[var(--ejo-border)] pt-1.5 font-semibold"><dt className="text-[var(--ejo-text)]">Balance</dt><dd className={owe > 0 ? 'text-[var(--ejo-warning-text)]' : 'text-[var(--ejo-success)]'}>{owe > 0 ? naira(owe) : 'Nothing to pay'}</dd></div>
                  {item.phase !== 'cancelled' && m.overpaid > 0 ? <div className="flex justify-between gap-3" data-testid="portal-credit-detail"><dt className="text-[var(--ejo-text-muted)]">Your credit (paid over the balance)</dt><dd className="text-[var(--ejo-text)]">{naira(m.overpaid)}: used on your next job, or refunded on request</dd></div> : null}
                </dl>
              </>
            ) : (
              <p className="text-sm text-[var(--ejo-text-muted)]">{m.netPaid > 0 ? `You’ve paid ${naira(m.netPaid)}.` : 'Nothing to pay yet.'}</p>
            )}
            {item.payments.length || item.refunds.length ? (
              <ul className="mt-4 space-y-2 border-t border-[var(--ejo-border)] pt-3">
                {item.payments.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="flex items-center gap-2 text-[var(--ejo-text)]"><span className="text-[var(--ejo-success)]"><Icon name="checkCircle" size={15} /></span>{METHOD[p.method] ?? p.method}</span>
                    <span className="text-right"><span className="block font-medium text-[var(--ejo-text)]">{naira(p.amount)}</span><span className="block text-xs text-[var(--ejo-text-muted)]">{p.receipt && item.kind === 'jc' ? <><Link href={`/customer-portal/dashboard/services/jc/${item.id}/receipt/${p.id}`} className="font-semibold text-[var(--ejo-primary)] underline" data-testid="customer-receipt-link">Receipt {p.receipt}</Link>{' · '}</> : p.receipt ? `Receipt ${p.receipt} · ` : ''}{fmtDateTime(p.recordedAt)}</span></span>
                  </li>
                ))}
                {item.refunds.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="flex items-center gap-2 text-[var(--ejo-text)]"><span className="text-[var(--ejo-info)]"><Icon name="refund" size={15} /></span>Refund {r.reference}</span>
                    <span className="text-right"><span className="block font-medium text-[var(--ejo-text)]">−{naira(r.amount)}</span><span className="block text-xs text-[var(--ejo-text-muted)]">{fmtDateTime(r.recordedAt)}</span></span>
                  </li>
                ))}
              </ul>
            ) : null}
          </Card>

          {item.invoice ? (
            <Card className="p-5" delay={100}>
              <SectionTitle icon="receipt" title="Invoice" />
              <div data-testid="customer-invoice" className="flex items-baseline justify-between gap-3">
                <span className="font-mono text-sm font-semibold text-[var(--ejo-text)]">{item.invoice.number}</span>
                <span className="tabular-nums text-sm font-semibold text-[var(--ejo-text)]">{naira(item.invoice.total)}</span>
              </div>
              <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">Issued {fmtDate(item.invoice.issuedAt)}</p>
              <Link href={`/customer-portal/dashboard/services/jc/${item.id}/invoice`} className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--ejo-primary)] underline">
                View, print or save as PDF
              </Link>
            </Card>
          ) : null}

          {owe > 0 && (item.phase === 'active' || item.direct) ? <PayHow branchBank={branch?.bank} reference={reference} /> : null}

          {/* Details */}
          <Card className="p-5" delay={140}>
            <SectionTitle icon="info" title="Details" />
            <dl className="grid grid-cols-2 gap-4">
              <KeyValue label="Opened">{fmtDate(item.createdAt)}</KeyValue>
              <KeyValue label="Branch">{item.branchName ?? '—'}</KeyValue>
              {mileage ? <KeyValue label={item.kind === 'jc' ? 'Mileage at check-in' : 'Odometer'}>{mileage.toLocaleString('en-NG')} km</KeyValue> : null}
              {item.nextServiceDueDate || item.nextServiceDueOdometer ? (
                <KeyValue label="Next service due">{[item.nextServiceDueDate ? fmtDate(item.nextServiceDueDate) : null, item.nextServiceDueOdometer ? `${item.nextServiceDueOdometer.toLocaleString('en-NG')} km` : null].filter(Boolean).join(' or ')}</KeyValue>
              ) : null}
            </dl>
            {/* Warranties from the visit show only while the warranty module is on (lib/edition.ts). */}
            {moduleOn('warranty') && warranties.length ? (
              <div className="mt-4 border-t border-[var(--ejo-border)] pt-3">
                <p className="text-xs font-medium text-[var(--ejo-text-muted)]">Warranties from this visit</p>
                <ul className="mt-2 space-y-1.5">
                  {warranties.map((w) => (
                    <li key={w.id}><Link href={`/customer-portal/dashboard/warranties/${w.id}`} className="flex items-start justify-between gap-2 text-sm text-[var(--ejo-text)] hover:text-[var(--ejo-primary)]"><span className="flex min-w-0 items-start gap-2"><span className="mt-0.5 shrink-0 text-[var(--ejo-primary)]"><Icon name="shield" size={14} /></span><span className="line-clamp-2 break-words">{w.subject}</span></span><span className="mt-0.5 shrink-0 whitespace-nowrap text-xs text-[var(--ejo-text-muted)]">to {fmtDate(w.endsAt)}</span></Link></li>
                  ))}
                </ul>
              </div>
            ) : null}
          </Card>

          {branch ? <BranchCard branch={branch} /> : null}
        </aside>
      </div>
    </div>
  );
}

export function BranchCard({ branch }: { branch: Pick<BranchInfo, 'name' | 'address' | 'hotlines' | 'email'> }) {
  return (
    <Card className="p-5" delay={200}>
      <SectionTitle icon="building" title="Your branch" />
      <p className="text-sm font-semibold text-[var(--ejo-text)]">{branch.name}</p>
      {branch.address ? <p className="mt-1 flex gap-2 text-sm text-[var(--ejo-text-muted)]"><span className="mt-0.5 shrink-0"><Icon name="pin" size={14} /></span>{branch.address}</p> : null}
      <ul className="mt-3 space-y-2">
        {branch.hotlines.map((h) => (
          <li key={h}><a href={`tel:${h.replace(/[^\d+]/g, '')}`} className="flex items-center gap-2 text-sm font-medium text-[var(--ejo-primary)] hover:underline"><Icon name="phone" size={14} />{h}</a></li>
        ))}
        {branch.email ? <li><a href={`mailto:${branch.email}`} className="flex items-center gap-2 break-all text-sm font-medium text-[var(--ejo-primary)] hover:underline"><Icon name="mail" size={14} />{branch.email}</a></li> : null}
      </ul>
      {!branch.hotlines.length && !branch.email ? <p className="mt-2 text-sm text-[var(--ejo-text-muted)]">See Help & support for how to reach us.</p> : null}
    </Card>
  );
}
