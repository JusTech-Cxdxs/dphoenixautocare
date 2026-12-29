import { layoutGuardRoute } from '@/lib/authz/layout-guard';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { canRevealPrivate } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { notFound } from 'next/navigation';
import { allows } from '@/lib/authz/server';
import { getJobCard } from '@/lib/actions/workshop';
import { feedbackWhatsApp, getReleaseView, mayReleaseAsGiven } from '@/lib/actions/release';
import { WhatsAppLink } from '@/components/WhatsAppLink';
import { releaseVehicleFormAction, signReleaseFormAction } from '@/lib/actions/stage3-form-handlers';
import { SignaturePad } from '@/components/SignaturePad';
import { SubmitButton } from '@/components/SubmitButton';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { BackLink, PageTitle } from '@/components/ui';
import { nextServiceText, RELEASE_STATEMENT } from '@/lib/workshop/examination';
import { SaveForm } from '@/components/SaveForm';
import { issuePreparedInvoiceFormAction } from '@/lib/actions/prepare-invoice-form-handlers';
import { shownKobo } from '@ejo/utils/billing';
import { prisma } from '@ejo/database';
import { loadPrepareJob } from '@/lib/prepare-original';
import { preparedStateOf, preparedVersion } from '@/lib/prepare-invoice-core';
const naira = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const input = 'min-h-11 w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
const card = 'rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-5';
const lbl = 'mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]';
const stamp = (d: Date) => d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' });
const ymd = (d: Date | null) => (d ? new Date(d.getTime() + 3600_000).toISOString().slice(0, 10) : '');

/** Row 16: exactly what was not checked and what is Not OK; never "passed" unless it did. */
function qcExceptionsText(notChecked: string[], notOk: string[]): string {
  const parts = [notChecked.length ? `Not checked: ${notChecked.join(', ')}` : '', notOk.length ? `Not OK: ${notOk.join(', ')}` : ''].filter(Boolean);
  return parts.length ? `Not passed. ${parts.join('. ')}.` : 'Not passed';
}

function Row({ k, v, bad = false }: { k: string; v: React.ReactNode; bad?: boolean }) {
  return (
    <div className="flex flex-col gap-0.5 py-2 sm:flex-row sm:justify-between sm:gap-4">
      <dt className="text-sm text-[var(--ejo-text-muted)]">{k}</dt>
      <dd className={`text-sm font-medium sm:text-right ${bad ? 'text-[var(--ejo-error)]' : 'text-[var(--ejo-text)]'}`}>{v}</dd>
    </div>
  );
}

/**
 * Releasing the vehicle: the MD's alone. Shows what the Authority to Release
 * shows (job, QC, payment, inventory) and what still blocks the release; the
 * customer can sign on the screen; the next-service reminder is given here.
 */
export default async function ReleasePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; status?: string }> }) {
  const refused = await layoutGuardRoute('/workshop/job-cards/[id]/release');
  const { id } = await params;
  // Row 27: besides the MD, the staff member the MD gave the right to (read now: taken back, the page is refused at once).
  const delegate = refused ? await mayReleaseAsGiven(id) : false;
  if (refused && !delegate) return refused;
  const reveal = await canRevealPrivate();
  const sp = await searchParams;
  const jobCard = await getJobCard(id);
  if (!jobCard) notFound();
  // The MD's page (and the person given the right): the Front Desk otherwise never sees the release.
  if (!delegate && !(await allows('workshop.vehicle.release', { branchId: jobCard.branchId }))) notFound();
  const v = await getReleaseView(id);
  if (!v) notFound();
  // Stage 5: "Use the estimate as it is" issues exactly the estimate this page shows (refused once someone changes it).
  const preparedVersionShown = v.invoiceFirst && v.money.total > 0 ? preparedVersion(preparedStateOf((await loadPrepareJob(prisma, id))?.estimate)) : '';
  // The free one-tap WhatsApp: the feedback request from the MD's own phone, until the customer has answered.
  const feedback = v.released && !v.released.feedbackRating ? await feedbackWhatsApp(id) : null;
  const askFeedback = typeof feedback === 'string' ? feedback : null;
  const finalYes = (code: string) => (v.qc.final[code] === 'YES' ? 'Yes' : v.qc.final[code] === 'NO' ? 'No' : v.qc.final[code] === 'NA' ? 'N/A' : 'Not answered');

  return (
    <div className="mx-auto max-w-3xl px-4 py-6 sm:px-8">
      <BackLink href={`/workshop/job-cards/${id}`} label={<>Back to Job Card {jobCard.jobNumber}</>} className="mb-4" />
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <PageTitle icon="car">Release the vehicle</PageTitle>
        {v.md ? <a href="/workshop/release-right" className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--ejo-primary)] underline" data-testid="release-right-link">Who may release cars</a> : null}
        <a href={`/print/job-cards/${id}/release`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-[var(--ejo-border)] px-4 text-sm font-medium text-[var(--ejo-text)]" data-testid="release-print">Print the Authority to Release</a>
      </div>
      <p className="mb-5 text-sm text-[var(--ejo-text-muted)]">Job Card {v.jobNumber} · {v.vehicle.description}{vehicleTag(v.vehicle, reveal) ? ` · ${vehicleTag(v.vehicle, reveal)}` : ''} · {customerName(v.customer, reveal)}</p>

      {sp.error ? <div className="mb-4"><FormFeedbackBanner kind="error" message={sp.error} /></div> : null}
      {sp.status === 'release-signed' ? <div className="mb-4"><FormFeedbackBanner kind="success" message="Signature saved." /></div> : null}

      <section className={`${card} mb-5`} data-testid="release-summary">
        <dl className="divide-y divide-[var(--ejo-border)]">
          <Row k="QC" v={v.qc.passed ? `Passed${v.qc.by ? `, by ${v.qc.by}` : ''}${v.qc.at ? `, ${stamp(v.qc.at)}` : ''}${v.qc.rechecks ? ` (${v.qc.rechecks} rechecked)` : ''}` : <span data-testid="release-qc-exceptions">{qcExceptionsText(v.qc.notChecked, v.qc.notOkItems)}</span>} bad={!v.qc.passed} />
          <Row k="Work matches the job card" v={finalYes('f-work-matches')} />
          <Row k="Customer complaint resolved" v={finalYes('f-complaint-resolved')} />
          <Row k="Old parts returned" v={finalYes('f-old-parts-returned')} />
          <Row k="Inventory returned as at check-in" v={!v.inventory.checked ? 'Not checked' : v.inventory.differences.length ? `No: ${v.inventory.differences.join(', ')}` : 'Yes'} bad={v.inventory.differences.length > 0} />
          <Row k="New damage" v={v.newDamage.found === null ? 'Not answered' : v.newDamage.found ? `Yes: ${v.newDamage.note ?? ''}` : 'None'} bad={Boolean(v.newDamage.found)} />
          <Row k="Mileage in / out" v={`${v.mileageIn != null ? v.mileageIn.toLocaleString('en-NG') : '—'} / ${v.mileageOut != null ? v.mileageOut.toLocaleString('en-NG') : '—'} km${v.roadTestKm != null ? ` (road test ${v.roadTestKm} km)` : ''}`} />
          <Row k="Payment" v={v.money.text} bad={!v.money.ruleMet} />
        </dl>
      </section>

      {v.released ? (
        <section className={`${card} mb-5`} data-testid="release-done">
          <h2 className="text-base font-semibold text-[var(--ejo-success)]">Released</h2>
          <p className="mt-1 text-sm text-[var(--ejo-text)]">By {v.released.by}{v.released.byDelegate ? ' (given the right to release by the MD)' : ''}, {stamp(v.released.at)}, {v.released.collectedByOwner ? `collected by the owner, ${v.released.collectedByName}` : `collected by ${v.released.collectedByName}`}.</p>
          {v.released.qcOverrideReason ? (
            <p className="mt-1 text-sm text-[var(--ejo-text)]" data-testid="release-record-qc">
              Released by the MD with the quality check not passed. {qcExceptionsText(v.released.qcExceptions?.notChecked ?? [], v.released.qcExceptions?.notOk ?? [])} Reason: {v.released.qcOverrideReason}
            </p>
          ) : null}
          {v.released.paymentRule === 'MD_OVERRIDE' || v.released.paymentRule === 'CREDIT_OVER_LIMIT' ? (
            <p className="mt-1 text-sm text-[var(--ejo-text)]" data-testid="release-record-money">
              {v.released.paymentRule === 'MD_OVERRIDE' ? 'Released with less paid than the rule asks' : 'Released over the company’s credit limit'}, by {v.released.by}, {stamp(v.released.at)}:
              {' '}paid {naira(v.released.paidAtRelease ?? 0)}, owed {naira(v.released.owedAtRelease ?? 0)}.
              {v.released.overrideReason ? ` Reason: ${v.released.overrideReason}` : ''}
            </p>
          ) : null}
          {nextServiceText({ date: v.released.nextServiceDate, km: v.released.nextServiceKm }) ? <p className="mt-1 text-sm text-[var(--ejo-text-muted)]">{nextServiceText({ date: v.released.nextServiceDate, km: v.released.nextServiceKm })}</p> : null}
          {askFeedback ? <div className="mt-3"><WhatsAppLink href={askFeedback} label="Ask for feedback on WhatsApp" testId="release-feedback-whatsapp" /></div> : null}
          {v.released.feedbackRating ? <p className="mt-1 text-sm text-[var(--ejo-text-muted)]" data-testid="release-feedback">Customer feedback: {'★'.repeat(v.released.feedbackRating)}{'☆'.repeat(5 - v.released.feedbackRating)}{v.released.feedbackComment ? `: “${v.released.feedbackComment}”` : ''}</p> : null}
          {v.released.customerSignature ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={v.released.customerSignature} alt={`Signature of ${v.released.customerSignedName ?? 'the customer'}`} className="mt-3 h-20 w-auto rounded border border-[var(--ejo-border)] bg-white" />
          ) : (
            <SaveForm action={signReleaseFormAction} className="mt-4 space-y-3" data-testid="release-sign-later">
              <input type="hidden" name="jobCardId" value={id} />
              <p className="text-sm text-[var(--ejo-text-muted)]">The customer has not signed on the screen. They can sign here (or on the printed sheet).</p>
              <div>
                <label htmlFor="sign-later-name" className={lbl}>Name of the person signing</label>
                <input id="sign-later-name" name="customerSignedName" required minLength={2} defaultValue={v.released.collectedByName} className={input} />
              </div>
              <SignaturePad name="customerSignature" label="Customer signature" required />
              <SubmitButton label="Save the signature" pendingLabel="Saving…" className="min-h-11 rounded-full border border-[var(--ejo-border)] px-4 text-sm font-semibold" />
            </SaveForm>
          )}
        </section>
      ) : v.blockers.length ? (
        <section className={`${card} mb-5 border-[var(--ejo-error)]/40 bg-[var(--ejo-error)]/5`} data-testid="release-blocked">
          <h2 className="text-base font-semibold text-[var(--ejo-text)]">Not ready to release</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-[var(--ejo-text)]">
            {v.blockers.map((b) => <li key={b}>{b}</li>)}
          </ul>
          {v.qc.notOk || !v.qc.passed ? <a href={`/workshop/job-cards/${id}/qc`} className="mt-3 inline-block text-sm font-medium text-[var(--ejo-primary)] underline">Open the QC checklist</a> : null}
          {v.invoiceFirst ? <a href={`/workshop/job-cards/${id}/invoice`} className="ml-0 mt-3 inline-flex min-h-11 items-center rounded-full bg-[var(--ejo-primary)] px-4 text-sm font-semibold text-white sm:ml-3" data-testid="release-prepare-invoice">Prepare the invoice</a> : null}
          {v.invoiceFirst && v.money.total > 0 ? (
            <SaveForm action={issuePreparedInvoiceFormAction} className="mt-3">
              <input type="hidden" name="jobCardId" value={id} />
              <input type="hidden" name="back" value="job" />
              <input type="hidden" name="shownTotalKobo" value={shownKobo(v.money.total)} />
              <input type="hidden" name="version" value={preparedVersionShown} />
              <SubmitButton label={`Use the estimate as it is (${naira(v.money.total)})`} pendingLabel="Issuing…" className="min-h-11 rounded-full border border-[var(--ejo-border)] px-4 text-sm font-medium" />
            </SaveForm>
          ) : null}
        </section>
      ) : null}

      {!v.released && !v.md && !v.qc.passed ? (
        <p className="mb-5 text-sm font-medium text-[var(--ejo-text)]" data-testid="release-md-only">Only the MD can release this car: the quality check is not passed.</p>
      ) : null}
      {!v.released && (v.mayRelease || v.mayOverridePayment || v.mayOverrideQc) ? (
        <SaveForm action={releaseVehicleFormAction} className={`${card} space-y-4`} data-testid="release-form">
          <input type="hidden" name="jobCardId" value={id} />
          {v.mayOverrideQc ? (
            <div className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-warning)]/50 bg-[var(--ejo-warning)]/10 p-3" data-testid="release-qc-override">
              <p className="text-sm font-semibold text-[var(--ejo-text)]">Release with the quality check not passed</p>
              <p className="mt-1 text-sm text-[var(--ejo-text)]">{qcExceptionsText(v.qc.notChecked, v.qc.notOkItems)} This is printed on the Authority to Release, with your reason.</p>
              <label htmlFor="release-qc-reason" className={`${lbl} mt-2`}>Why is it released now?</label>
              <textarea id="release-qc-reason" name="qcOverrideReason" required minLength={5} maxLength={300} rows={2} className={input} placeholder="e.g. The customer needs the car today; brake pads booked for Monday" />
            </div>
          ) : null}
          <div>
            <label htmlFor="release-collected-by" className={lbl}>Name of the person collecting the vehicle (not needed if the owner collects)</label>
            <input id="release-collected-by" name="collectedByName" minLength={2} maxLength={120} defaultValue={customerName(v.customer, reveal)} className={input} />
          </div>
          <fieldset className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] p-3">
            <legend className="px-1 text-sm font-semibold text-[var(--ejo-text)]">Next service reminder</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="release-next-date" className={lbl}>Date</label>
                <input id="release-next-date" name="nextServiceDate" type="date" defaultValue={ymd(v.suggestedNextService.date)} className={input} />
              </div>
              <div>
                <label htmlFor="release-next-km" className={lbl}>Or at (km)</label>
                <input id="release-next-km" name="nextServiceKm" inputMode="numeric" defaultValue={v.suggestedNextService.km != null ? String(v.suggestedNextService.km) : ''} className={input} />
              </div>
            </div>
            <p className="mt-2 text-xs text-[var(--ejo-text-muted)]">The customer is told now, and reminded when it is due. A day after release they are asked for feedback.</p>
          </fieldset>
          <div>
            <p className="text-sm font-medium text-[var(--ejo-text)]" data-testid="release-statement">{RELEASE_STATEMENT}</p>
            <div className="mt-2">
              <label htmlFor="release-signed-name" className={lbl}>Customer signing (optional: they can sign the printed sheet instead)</label>
              <input id="release-signed-name" name="customerSignedName" maxLength={120} defaultValue={customerName(v.customer, reveal)} className={input} />
            </div>
            <div className="mt-2"><SignaturePad name="customerSignature" label="Customer signature (optional)" /></div>
          </div>
          {v.money.onCredit && !v.money.withinLimit ? (
            <label className="flex items-center gap-2 text-sm" data-testid="release-over-limit"><input type="checkbox" name="overCreditLimit" className="h-5 w-5" /> Let it go over the credit limit: your decision, kept in the job&apos;s history</label>
          ) : v.mayOverridePayment ? (
            <div className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-warning)]/50 bg-[var(--ejo-warning)]/10 p-3" data-testid="release-override">
              <p className="text-sm font-semibold text-[var(--ejo-text)]">Release with less paid</p>
              <p className="mt-1 text-sm text-[var(--ejo-text)]">{v.money.text} The balance stays owed on the invoice, due now. Your reason is kept in the job&apos;s history.</p>
              <label htmlFor="release-override-reason" className={`${lbl} mt-2`}>Why is it released now?</label>
              <textarea id="release-override-reason" name="paymentOverrideReason" required minLength={5} maxLength={300} rows={2} className={input} placeholder="e.g. Long-standing customer; balance promised by Friday" />
            </div>
          ) : v.money.kind === 'MIN_PAID' ? (
            <p className="text-sm text-[var(--ejo-text-muted)]" data-testid="release-min-paid">{v.money.text}. The invoice shows the balance, due now.</p>
          ) : null}
          <div className="flex flex-wrap gap-3">
            <SubmitButton label="Release the vehicle" pendingLabel="Releasing…" className="min-h-12 w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)] px-5 text-sm font-semibold text-white sm:w-auto" />
            {/* Row 27: the owner collects the car himself: one tap, no name to type. */}
            <SubmitButton name="ownerCollected" value="1" testId="release-owner-collected" label="Owner collected" pendingLabel="Releasing…" className="min-h-12 w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-success)] px-5 text-sm font-semibold text-[var(--ejo-success)] sm:w-auto" />
          </div>
        </SaveForm>
      ) : null}
    </div>
  );
}
