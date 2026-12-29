import { notFound } from 'next/navigation';
import { layoutGuard, layoutGuardRoute } from '@/lib/authz/layout-guard';
import { INVOICE_ISSUE } from '@/lib/authz/catalogue';
import { getJobCard, getJobCardEstimate } from '@/lib/actions/workshop';
import { getPrepareView } from '@/lib/actions/prepare-invoice';
import { issuePreparedLinesAction, savePreparedLinesAction } from '@/lib/actions/prepare-invoice-form-handlers';
import { loadPrepareJob } from '@/lib/prepare-original';
import { preparedStateOf, preparedVersion } from '@/lib/prepare-invoice-core';
import { BILL_TO_LABEL, type BillTo } from '@/lib/estimate-billing';
import { prisma } from '@ejo/database';
import { EstimateEditor } from '@/components/estimate/EstimateEditor';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { BackLink, PageTitle } from '@/components/ui';
import { COMMON_ESTIMATE_LINE_DESCRIPTIONS } from '@/lib/workshop-constants';
import { ENTRY_TYPES, isEntryType, type EntryType } from '@/lib/estimate-entry';
import { lineQuantity } from '@ejo/utils/billing';
import { billingOf, jobCardTotals } from '@/lib/estimate-billing';

export const metadata = { title: 'Prepare the invoice' };

const naira = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const card = 'rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-5';

/**
 * Stage 5 (the owner's decision): the invoice of a job whose work went ahead without a price the customer agreed
 * to, prepared from the work actually done. The lines start from the estimate; nothing is issued until "Issue the
 * invoice" (or "Use the estimate as it is"). The original estimate stays viewable and printable.
 */
export default async function PrepareInvoicePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const refused = await layoutGuardRoute('/workshop/job-cards/[id]/invoice');
  if (refused) return refused;
  // Stage 5: only while the MD has preparing and issuing invoices switched on for one of this person's roles.
  const switchedOff = await layoutGuard(INVOICE_ISSUE, '/workshop/job-cards/[id]/invoice');
  if (switchedOff) return switchedOff;
  const { id } = await params;
  const { error } = await searchParams;
  const view = await getPrepareView(id).catch(() => null);
  if (!view) notFound();
  const [jobCard, estimate] = await Promise.all([getJobCard(id), getJobCardEstimate(id)]);
  if (!jobCard) notFound();
  const settings = billingOf(jobCard);
  const lines = estimate?.lineItems ?? [];
  const totals = estimate ? jobCardTotals(estimate, settings) : { total: 0, subtotal: 0, discountAmount: 0, vatAmount: 0, vatRate: 0, lineDiscounts: 0 };
  const over = view.paid - totals.total;
  // The version of the invoice this page shows: a save or an issue from it is refused once someone else changes it.
  const version = preparedVersion(preparedStateOf((await loadPrepareJob(prisma, id))?.estimate));
  const notCharged = Object.fromEntries(lines.filter((li) => li.billTo && li.billTo !== 'CUSTOMER').map((li) => [li.id, `Paid by ${BILL_TO_LABEL[li.billTo as BillTo] ?? 'someone else'}`]));

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 sm:px-8" data-testid="prepare-invoice">
      <BackLink href={`/workshop/job-cards/${id}`} label={<>Back to Job Card {view.jobNumber}</>} className="mb-4" />
      <PageTitle icon="receipt">Prepare the invoice</PageTitle>
      <p className="mb-5 mt-1 max-w-3xl text-sm text-[var(--ejo-text-muted)]">
        Change the lines, quantities and prices to the work actually done, then issue the invoice. Nothing is issued until you press Issue; the invoice number is given then.
        After that, a change goes through a credit note. Who pays for a line is set on the job page.
      </p>
      {error ? <div className="mb-4"><FormFeedbackBanner kind="error" message={error} /></div> : null}
      {view.refusal ? (
        <div className="mb-4"><FormFeedbackBanner kind="warning" message={view.refusal} /></div>
      ) : (
        <>
          {view.original ? (
            <p className="mb-4 text-sm text-[var(--ejo-text-muted)]" data-testid="original-estimate">
              Original estimate: {naira(view.original.total)}, kept {view.original.by ? `by ${view.original.by} ` : ''}when it was first changed here.{' '}
              <a href={`/print/job-cards/${id}/estimate?version=original`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center font-medium text-[var(--ejo-primary)] underline">View or print the original estimate</a>
            </p>
          ) : null}
          <section className={`${card} mb-5`}>
            <h2 className="text-base font-semibold text-[var(--ejo-text)]">The invoice lines</h2>
            <EstimateEditor
              key={estimate?.status ?? 'DRAFT'}
              jobCardId={id}
              lines={lines.filter((li) => isEntryType(li.type)).map((li) => ({
                id: li.id, type: li.type as EntryType, description: li.description, quantity: lineQuantity(li),
                unitPrice: li.unitPrice === null ? null : Number(li.unitPrice), unitOfMeasure: li.unitOfMeasure, section: li.section,
              }))}
              discountAmount={estimate?.discountAmount != null ? Number(estimate.discountAmount) : 0}
              discountReason={estimate?.discountReason ?? ''}
              vat={{ enabled: Boolean(settings.vatEnabled), rate: Number(settings.vatRate ?? 0) }}
              vatOn={!estimate?.vatExempt}
              mileage={null}
              canAdd
              canPrice={[...ENTRY_TYPES]}
              discountNote={settings.discountApprovalPercent != null ? `A discount above ${settings.discountApprovalPercent}% of the subtotal needs the MD's approval.` : undefined}
              suggestions={COMMON_ESTIMATE_LINE_DESCRIPTIONS}
              save={savePreparedLinesAction}
              saveLabel="Save the lines"
              version={version}
              notCharged={notCharged}
              issue={{ action: issuePreparedLinesAction, ready: view.mayIssueNow }}
              // Stage 5: lines from the Store stay as they are here, shown and counted, so Issue issues the total on the screen.
              fixedLines={lines.filter((li) => !isEntryType(li.type)).map((li) => ({ id: li.id, description: li.description, amount: Number(li.amount ?? 0), charged: !li.billTo || li.billTo === 'CUSTOMER' }))}
            />
          </section>

          <section className={card} data-testid="prepare-saved">
            <h2 className="text-base font-semibold text-[var(--ejo-text)]">As saved</h2>
            <p className="mt-1 text-sm text-[var(--ejo-text)]">Total as saved: <span className="font-semibold" data-testid="prepare-total">{naira(totals.total)}</span>{view.paid > 0 ? ` · paid so far ${naira(view.paid)}` : ''}</p>
            {over > 0 ? <p className="mt-1 text-sm text-[var(--ejo-warning)]" data-testid="prepare-overpaid">The customer has paid {naira(over)} more than this invoice. Once it is issued, refund the difference under Refunds on the job.</p> : null}
            <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">Until the invoice is issued, the customer sees only the estimate they were sent and what they have paid.</p>
          </section>
        </>
      )}
    </div>
  );
}
