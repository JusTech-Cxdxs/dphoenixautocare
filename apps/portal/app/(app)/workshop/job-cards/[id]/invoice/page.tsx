import { notFound } from 'next/navigation';
import { layoutGuardRoute } from '@/lib/authz/layout-guard';
import { getJobCard, getJobCardEstimate } from '@/lib/actions/workshop';
import { getPrepareView } from '@/lib/actions/prepare-invoice';
import { issuePreparedInvoiceFormAction, savePreparedLinesAction } from '@/lib/actions/prepare-invoice-form-handlers';
import { EstimateEditor } from '@/components/estimate/EstimateEditor';
import { SaveForm } from '@/components/SaveForm';
import { SubmitButton } from '@/components/SubmitButton';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { BackLink, PageTitle } from '@/components/ui';
import { COMMON_ESTIMATE_LINE_DESCRIPTIONS } from '@/lib/workshop-constants';
import { ENTRY_TYPES, isEntryType, type EntryType } from '@/lib/estimate-entry';
import { lineQuantity, shownKobo } from '@ejo/utils/billing';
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
              key={`${lines.length}-${estimate?.status ?? 'none'}`}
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
            />
          </section>

          <section className={card} data-testid="prepare-issue">
            <h2 className="text-base font-semibold text-[var(--ejo-text)]">Issue the invoice</h2>
            <p className="mt-1 text-sm text-[var(--ejo-text)]">Total as saved: <span className="font-semibold" data-testid="prepare-total">{naira(totals.total)}</span>{view.paid > 0 ? ` · paid so far ${naira(view.paid)}` : ''}</p>
            {over > 0 ? <p className="mt-1 text-sm text-[var(--ejo-warning)]" data-testid="prepare-overpaid">The customer has paid {naira(over)} more than this invoice. Once it is issued, refund the difference under Refunds on the job.</p> : null}
            {!view.mayIssueNow ? <p className="mt-2 text-sm text-[var(--ejo-text-muted)]">The invoice is issued once the work is finished (QC passed and the job completed). Save the lines now; issue it then.</p> : (
              <SaveForm action={issuePreparedInvoiceFormAction} className="mt-3 space-y-3">
                <FormPendingOverlay />
                <input type="hidden" name="jobCardId" value={id} />
                <input type="hidden" name="shownTotalKobo" value={shownKobo(totals.total)} />
                {lines.length === 0 || totals.total === 0 ? (
                  <label className="flex min-h-11 items-center gap-2 text-sm text-[var(--ejo-text)]"><input type="checkbox" name="confirmZero" className="h-5 w-5" /> Issue it at ₦0.00</label>
                ) : null}
                <p className="text-xs text-[var(--ejo-text-muted)]">Save your changes first: the invoice is issued exactly as saved, at the total above.</p>
                <SubmitButton label="Issue the invoice" pendingLabel="Issuing…" className="min-h-11 w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-semibold text-white hover:opacity-90 sm:w-auto" />
              </SaveForm>
            )}
          </section>
        </>
      )}
    </div>
  );
}
