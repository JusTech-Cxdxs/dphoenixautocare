import { layoutGuard } from '@/lib/authz/layout-guard';
import { PageRedirect } from '@/components/PageRedirect';
import { notFound } from 'next/navigation';
import { featureOn } from '@/lib/modules';
import { getBranch } from '@/lib/actions/branches';
import { updateWorkshopDetailsFormAction } from '@/lib/actions/branches-form-handlers';
import { SubmitButton } from '@/components/SubmitButton';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { HotlineListInput } from '@/components/HotlineListInput';
import { LoadingLink } from '@/components/LoadingLink';
import { BackLink, PageTitle } from '@/components/ui';

export const metadata = { title: 'Workshop details' };

const input = 'w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
const label = 'mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]';

/**
 * The one-workshop edition's screen for what customers see of the workshop
 * (Branches is switched off there): its name, address, hotlines, email and
 * the bank account customers pay into, printed on every estimate, invoice
 * and payment request. Opened from Organisation → Where customers pay. The
 * same permission as a branch's own page (admin.structure.manage), on top of
 * Organisation's own (its layout), and the same guarded save (updateBranch).
 */
export default async function WorkshopDetailsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const refused = await layoutGuard('admin.structure.manage', '/organisation');
  if (refused) return refused;
  const { id } = await params;
  // With several branches, each branch keeps its own page.
  if (featureOn('multiBranch')) return <PageRedirect to={`/branches/${encodeURIComponent(id)}?edit=true`} />;
  const { error } = await searchParams;
  const branch = await getBranch(id);
  if (!branch) notFound();

  return (
    <div className="p-4 sm:p-8">
      <BackLink href="/organisation#where-customers-pay" label="Back to Organisation" className="mb-4" />
      <PageTitle icon="building" className="mb-1">Workshop details</PageTitle>
      <p className="mb-6 max-w-2xl text-sm text-[var(--ejo-text-muted)]">
        What customers see of {branch.name}: printed on every estimate, invoice, receipt and payment request, and in the client portal.
      </p>
      {error ? (
        <div className="mb-6 max-w-xl">
          <FormFeedbackBanner kind="error" message={error} />
        </div>
      ) : null}
      <form action={updateWorkshopDetailsFormAction} className="max-w-xl space-y-4 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-6" data-testid="workshop-details-form">
        <FormPendingOverlay />
        <input type="hidden" name="branchId" value={branch.id} />
        <div>
          <label htmlFor="workshop-name" className={label}>Workshop name</label>
          <input id="workshop-name" name="name" defaultValue={branch.name} required className={input} />
        </div>
        <div>
          <label htmlFor="workshop-address" className={label}>Address</label>
          <textarea id="workshop-address" name="address" defaultValue={branch.address ?? ''} rows={2} placeholder="e.g. 12 Example Road, Victoria Island, Lagos" className={input} />
        </div>
        <div>
          <label htmlFor="workshop-email" className={label}>Email</label>
          <input id="workshop-email" name="email" type="email" defaultValue={branch.email ?? ''} placeholder="e.g. workshop@example.com" className={input} />
        </div>
        <div>
          <span className={label}>Hotlines</span>
          <HotlineListInput initialValues={branch.hotlines} />
        </div>
        <fieldset className="space-y-3 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] p-4">
          <legend className="px-1 text-sm font-medium text-[var(--ejo-text)]">Bank account customers pay into</legend>
          <p className="text-xs text-[var(--ejo-text-muted)]">Printed on every estimate, invoice and payment request while something is still to pay. Fill in all three, or leave all three empty. A change is written to the history and the MD is told.</p>
          <div>
            <label htmlFor="bankName" className={label}>Bank name</label>
            <input id="bankName" name="bankName" defaultValue={branch.bankName ?? ''} placeholder="e.g. Example Bank" className={input} />
          </div>
          <div>
            <label htmlFor="bankAccountName" className={label}>Account name</label>
            <input id="bankAccountName" name="bankAccountName" defaultValue={branch.bankAccountName ?? ''} placeholder="e.g. Example Autocare Ltd" className={input} />
          </div>
          <div>
            <label htmlFor="bankAccountNumber" className={label}>Account number (10 digits)</label>
            <input id="bankAccountNumber" name="bankAccountNumber" defaultValue={branch.bankAccountNumber ?? ''} inputMode="numeric" pattern="[0-9]{10}" maxLength={10} placeholder="0123456789" className={input} />
          </div>
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <SubmitButton label="Save Workshop Details" pendingLabel="Saving…" className="rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90" />
          <LoadingLink href="/organisation#where-customers-pay" className="inline-flex items-center rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-4 py-2 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]">
            Cancel
          </LoadingLink>
        </div>
      </form>
    </div>
  );
}
