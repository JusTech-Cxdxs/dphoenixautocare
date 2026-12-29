import { cleanVehiclePrefix } from '@ejo/utils/vehicle-ref';
import { organisationCode } from '@/lib/employee-id';
import { layoutGuard } from '@/lib/authz/layout-guard';
import { allows, getPrincipal } from '@/lib/authz/server';
import { DEFAULT_WARRANTY_TEXT } from '@/lib/invoices';
import { prisma } from '@ejo/database';
import { getOrganisation } from '@/lib/actions/organisation';
import { updateBillingSettingsFormAction, updateOrganisationFormAction, updateVehiclePrefixFormAction, updateWorkshopRulesFormAction } from '@/lib/actions/organisation-form-handlers';
import { SubmitButton } from '@/components/SubmitButton';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { HotlineListInput } from '@/components/HotlineListInput';
import { LoadingLink } from '@/components/LoadingLink';
import { EditIcon, BuildingIcon } from '@/components/icons';
import { EmptyState, PageTitle, SubNav } from '@/components/ui';
import { organisationTabsFor } from './tabs';
import { OwnerMdCard } from './owner-card';
import { branchDetailsPath } from '@/lib/branch-links';
import { featureOn } from '@/lib/modules';

/**
 * The organisation's printed identity (name, legal name, hotlines, address,
 * RC number, email). Every printed document takes its header from here.
 * Read-only by default; `?edit=true` shows the form.
 */
export default async function OrganisationPage({ searchParams }: { searchParams: Promise<{ error?: string; status?: string; edit?: string; editBilling?: string }> }) {
  const refused = await layoutGuard('admin.organisation.manage', '/organisation');
  if (refused) return refused;
  const { error, status, edit, editBilling } = await searchParams;
  const organisation = await getOrganisation();
  const isEditing = edit === 'true';
  const isEditingBilling = editBilling === 'true';
  const principal = await getPrincipal();
  const mayChangeRules = principal.isSuperAdmin || principal.roleSlugs.includes('owner');
  // The share an individual pays before release: the MD's alone (owner-only); everyone else reads it as text.
  const maySetReleaseShare = await allows('finance.release_rule.set');
  // The platform account's own card: appointing the first Owner / MD (PLATFORM_ONLY_KEYS).
  const isPlatform = principal.isSuperAdmin;

  return (
    <div className="p-4 sm:p-8">
      <div className="mb-2 flex items-center gap-2">
        <BuildingIcon className="h-6 w-6 text-[var(--ejo-primary)]" />
        <PageTitle icon="building">Organisation</PageTitle>
      </div>
      <p className="mb-6 max-w-2xl text-sm text-[var(--ejo-text-muted)]">
        The organisation&apos;s name, legal name, contact and registration details. These appear in the header of
        every printed document (Job Cards, parts requests, external procurement, receipts).
      </p>
      <SubNav tabs={organisationTabsFor(principal)} active="/organisation" label="Organisation" />

      {/* The platform account's job here first: the Owner / MD (near the top, so it is easy to find). */}
      {isPlatform ? <OwnerMdCard /> : null}

      {error ? (
        <div className="mb-6 max-w-3xl">
          <FormFeedbackBanner kind="error" message={error} />
        </div>
      ) : null}
      {status === 'updated' ? (
        <div className="mb-6 max-w-3xl">
          <FormFeedbackBanner kind="success" message="Organisation details updated." />
        </div>
      ) : null}
      {status === 'billing-updated' ? (
        <div className="mb-6 max-w-3xl">
          <FormFeedbackBanner kind="success" message="Billing and tax settings updated." />
        </div>
      ) : null}
      {status === 'workshop-updated' ? (
        <div className="mb-6 max-w-3xl">
          <FormFeedbackBanner kind="success" message="Workshop details saved. Estimates, invoices and payment requests show them from now on." />
        </div>
      ) : null}
      {status === 'prefix-updated' ? (
        <div className="mb-6 max-w-3xl">
          <FormFeedbackBanner kind="success" message="Saved. New plate-less vehicles are numbered with this prefix; numbers already given do not change." />
        </div>
      ) : null}
      {status === 'rules-updated' ? (
        <div className="mb-6 max-w-3xl">
          <FormFeedbackBanner kind="success" message="Saved. The new rules apply from now on." />
        </div>
      ) : null}

      {!organisation ? (
        <div className="rounded-[var(--ejo-radius-lg)] border border-dashed border-[var(--ejo-border)]"><EmptyState compact icon="building" title="No organisation record found yet." /></div>
      ) : isEditing ? (
        <form action={updateOrganisationFormAction} className="max-w-3xl space-y-4 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-6">
          <FormPendingOverlay />
          <input type="hidden" name="organisationId" value={organisation.id} />

          <div>
            <label htmlFor="app-organisation-name" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Organisation Name</label>
            <input id="app-organisation-name"
              name="name"
              defaultValue={organisation.name}
              required
              className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
            />
          </div>
          <div>
            <label htmlFor="app-organisation-legalName" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Legal Name</label>
            <input id="app-organisation-legalName"
              name="legalName"
              defaultValue={organisation.legalName ?? ''}
              placeholder="e.g. Example Holdings Limited"
              className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="app-organisation-website" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Website</label>
              <input id="app-organisation-website"
                name="website"
                defaultValue={organisation.website ?? ''}
                placeholder="e.g. www.example.com"
                className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
              />
            </div>
            <div>
              <label htmlFor="app-organisation-email" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Email</label>
              <input id="app-organisation-email"
                name="email"
                type="email"
                defaultValue={organisation.email ?? ''}
                placeholder="e.g. info@example.com"
                className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Hotlines</label>
            <HotlineListInput initialValues={organisation.hotlines} />
          </div>
          <div>
            <label htmlFor="app-organisation-hqAddress" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">HQ Address</label>
            <input id="app-organisation-hqAddress"
              name="hqAddress"
              defaultValue={organisation.hqAddress ?? ''}
              placeholder="e.g. 12 Example Road, Ikeja, Lagos"
              className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="app-organisation-poBox" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">PO Box</label>
              <input id="app-organisation-poBox"
                name="poBox"
                defaultValue={organisation.poBox ?? ''}
                placeholder="e.g. PO Box 1234"
                className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
              />
            </div>
            <div>
              <label htmlFor="app-organisation-rcNumber" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">RC Number</label>
              <input id="app-organisation-rcNumber"
                name="rcNumber"
                defaultValue={organisation.rcNumber ?? ''}
                placeholder="e.g. RC 123456"
                className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
              />
            </div>
          </div>

          <div className="flex gap-2">
            <SubmitButton
              label="Save Organisation Details"
              pendingLabel="Saving…"
              className="rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90"
            />
            <LoadingLink
              href="/organisation"
              className="inline-flex items-center rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-4 py-2 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]"
            >
              Cancel
            </LoadingLink>
          </div>
        </form>
      ) : (
        <div className="max-w-3xl rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-6">
          <dl className="grid gap-4 sm:grid-cols-2 [&>div]:min-w-0 [&_dd]:break-words">
            <div className="sm:col-span-2">
              <dt className="text-xs font-medium text-[var(--ejo-text-muted)]">Organisation Name</dt>
              <dd className="mt-0.5 text-sm text-[var(--ejo-text)]">{organisation.name}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs font-medium text-[var(--ejo-text-muted)]">Legal Name</dt>
              <dd className="mt-0.5 text-sm text-[var(--ejo-text)]">{organisation.legalName ?? '—'}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs font-medium text-[var(--ejo-text-muted)]">Organisation ID for the website</dt>
              <dd className="mt-0.5 font-mono text-sm text-[var(--ejo-text)]">{organisation.slug}</dd>
              <dd className="mt-0.5 text-xs text-[var(--ejo-text-muted)]">The value for WEBSITE_ORGANISATION_SLUG in the website&apos;s hosting settings.</dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-[var(--ejo-text-muted)]">Website</dt>
              <dd className="mt-0.5 text-sm text-[var(--ejo-text)]">{organisation.website ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-[var(--ejo-text-muted)]">Email</dt>
              <dd className="mt-0.5 text-sm text-[var(--ejo-text)]">{organisation.email ?? '—'}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs font-medium text-[var(--ejo-text-muted)]">Hotlines</dt>
              <dd className="mt-0.5 text-sm text-[var(--ejo-text)]">{organisation.hotlines.length > 0 ? organisation.hotlines.join(', ') : '—'}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs font-medium text-[var(--ejo-text-muted)]">HQ Address</dt>
              <dd className="mt-0.5 text-sm text-[var(--ejo-text)]">{organisation.hqAddress ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-[var(--ejo-text-muted)]">PO Box</dt>
              <dd className="mt-0.5 text-sm text-[var(--ejo-text)]">{organisation.poBox ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-[var(--ejo-text-muted)]">RC Number</dt>
              <dd className="mt-0.5 text-sm text-[var(--ejo-text)]">{organisation.rcNumber ?? '—'}</dd>
            </div>
          </dl>

          <LoadingLink
            href="/organisation?edit=true"
            className="mt-6 inline-flex items-center gap-1.5 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-4 py-2 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]"
          >
            <EditIcon className="h-4 w-4" />
            Edit Details
          </LoadingLink>
        </div>
      )}

      {organisation ? <BillingAndTax organisation={organisation} isEditing={isEditingBilling} maySetReleaseShare={maySetReleaseShare} /> : null}
      {organisation ? <HowTheWorkshopRuns organisation={organisation} mayChange={mayChangeRules} /> : null}
      {organisation ? <VehicleNumbers organisation={organisation} mayChange={mayChangeRules} /> : null}
      {organisation ? <WhereCustomersPay organisationId={organisation.id} /> : null}
    </div>
  );
}

const inputClass = 'w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';

/**
 * Billing & tax: whether VAT is charged (and at what rate), the Tax ID (TIN)
 * printed on invoices, and when a discount on an estimate needs the Manager.
 * Saved on its own, so changing a rate never touches the printed identity.
 */
function BillingAndTax({ organisation, isEditing, maySetReleaseShare }: { organisation: { id: string; vatEnabled: boolean; vatRate: unknown; vatNumber: string | null; discountApprovalPercent: number | null; depositRequired: boolean; depositPercent: number; invoiceWarrantyOn: boolean; invoiceWarrantyText: string | null; releaseMinPaidPercent: number }; isEditing: boolean; maySetReleaseShare: boolean }) {
  const rate = Number(organisation.vatRate);
  return (
    <section className="mt-8 max-w-3xl" aria-labelledby="billing-and-tax">
      <h2 id="billing-and-tax" className="text-base font-semibold text-[var(--ejo-text)]">Billing &amp; tax</h2>
      <p className="mb-3 mt-1 text-sm text-[var(--ejo-text-muted)]">
        How estimates, invoices and receipts work out what the customer pays. VAT is added after any discount.
      </p>
      {isEditing ? (
        <form action={updateBillingSettingsFormAction} className="space-y-4 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-6">
          <FormPendingOverlay />
          <input type="hidden" name="organisationId" value={organisation.id} />
          <label className="flex items-center gap-2 text-sm text-[var(--ejo-text)]">
            <input type="checkbox" name="vatEnabled" defaultChecked={organisation.vatEnabled} />
            Charge VAT
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="vatRate" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">VAT rate (%)</label>
              <input id="vatRate" name="vatRate" type="number" min="0" max="100" step="0.01" defaultValue={rate.toFixed(2)} className={inputClass} />
            </div>
            <div>
              <label htmlFor="vatNumber" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Tax ID (TIN) on invoices</label>
              <input id="vatNumber" name="vatNumber" defaultValue={organisation.vatNumber ?? ''} placeholder="e.g. 12345678-0001" className={inputClass} />
            </div>
          </div>
          <div>
            <label htmlFor="discountApprovalPercent" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Discounts above this % need the Manager</label>
            <input id="discountApprovalPercent" name="discountApprovalPercent" type="number" min="0" max="100" step="1" defaultValue={organisation.discountApprovalPercent ?? ''} placeholder="Blank: every discount needs the Manager" className={inputClass} />
            <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">A percentage of the customer&apos;s subtotal. Leave it blank and the Manager approves every discount on an estimate.</p>
          </div>
          <div className="space-y-2 border-t border-[var(--ejo-border)] pt-4">
            <label className="flex items-center gap-2 text-sm text-[var(--ejo-text)]">
              <input type="checkbox" name="depositRequired" defaultChecked={organisation.depositRequired} />
              Require a deposit before work starts (individual customers only)
            </label>
            <div className="max-w-[12rem]">
              <label htmlFor="depositPercent" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Deposit (%)</label>
              <input id="depositPercent" name="depositPercent" type="number" min="1" max="100" step="1" defaultValue={organisation.depositPercent} className={inputClass} />
            </div>
            <p className="text-xs text-[var(--ejo-text-muted)]">Off: the customer&apos;s approval (by link, in the portal or by phone) starts the work; a payment is recorded only. On: an individual customer also pays this share of the estimate first, and payments that cover it in full start the work by themselves. Organisations (company and fleet customers) never pay a deposit.</p>
          </div>
          <div className="space-y-2 border-t border-[var(--ejo-border)] pt-4">
            <div className="max-w-[16rem]">
              {maySetReleaseShare ? (
                <>
                  <label htmlFor="releaseMinPaidPercent" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Paid before release, individual customers (%)</label>
                  <input id="releaseMinPaidPercent" name="releaseMinPaidPercent" type="number" min="1" max="100" step="1" defaultValue={organisation.releaseMinPaidPercent} className={inputClass} />
                </>
              ) : (
                <>
                  <p className="mb-1 text-xs font-medium text-[var(--ejo-text-muted)]">Paid before release, individual customers</p>
                  <p className="text-sm font-semibold text-[var(--ejo-text)]" data-testid="release-share-text">{organisation.releaseMinPaidPercent}% (set by the MD)</p>
                </>
              )}
            </div>
            <p className="text-xs text-[var(--ejo-text-muted)]">An individual customer pays at least this share of the invoice before the vehicle leaves; the rest stays owed on the invoice. 100 means in full. The MD can release with less, giving a reason. Fleet customers on credit follow their payment days and credit limit.</p>
          </div>
          <div className="space-y-2 border-t border-[var(--ejo-border)] pt-4">
            <label className="flex items-center gap-2 text-sm text-[var(--ejo-text)]">
              <input type="checkbox" name="invoiceWarrantyOn" defaultChecked={organisation.invoiceWarrantyOn} />
              Print a workmanship warranty line on invoices
            </label>
            <div>
              <label htmlFor="invoiceWarrantyText" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Warranty wording</label>
              <textarea id="invoiceWarrantyText" name="invoiceWarrantyText" rows={2} maxLength={400} defaultValue={organisation.invoiceWarrantyText ?? ''} placeholder={DEFAULT_WARRANTY_TEXT} className={inputClass} />
              <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">Leave it blank to use the wording shown.</p>
            </div>
          </div>
          <div className="flex gap-2">
            <SubmitButton label="Save Billing & Tax" pendingLabel="Saving…" className="rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90" />
            <LoadingLink href="/organisation" className="inline-flex items-center rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-4 py-2 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]">
              Cancel
            </LoadingLink>
          </div>
        </form>
      ) : (
        <div className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-6">
          <dl className="grid grid-cols-2 gap-4">
            <div>
              <dt className="text-xs font-medium text-[var(--ejo-text-muted)]">Charge VAT</dt>
              <dd className="mt-0.5 text-sm text-[var(--ejo-text)]">{organisation.vatEnabled ? `Yes, at ${rate.toFixed(2)}%` : 'No'}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-[var(--ejo-text-muted)]">Tax ID (TIN) on invoices</dt>
              <dd className="mt-0.5 text-sm text-[var(--ejo-text)]">{organisation.vatNumber ?? '—'}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs font-medium text-[var(--ejo-text-muted)]">Discounts above this % need the Manager</dt>
              <dd className="mt-0.5 text-sm text-[var(--ejo-text)]">{organisation.discountApprovalPercent != null ? `${organisation.discountApprovalPercent}% of the customer's subtotal` : 'Every discount needs the Manager'}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs font-medium text-[var(--ejo-text-muted)]">Require a deposit before work starts (individual customers only)</dt>
              <dd className="mt-0.5 text-sm text-[var(--ejo-text)]">{organisation.depositRequired ? `Yes, ${organisation.depositPercent}% of the estimate` : 'No — the customer’s approval starts the work'}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs font-medium text-[var(--ejo-text-muted)]">Paid before release, individual customers</dt>
              <dd className="mt-0.5 text-sm text-[var(--ejo-text)]" data-testid="release-rule-setting">{organisation.releaseMinPaidPercent >= 100 ? 'In full' : `At least ${organisation.releaseMinPaidPercent}% of the invoice`}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs font-medium text-[var(--ejo-text-muted)]">Workmanship warranty line on invoices</dt>
              <dd className="mt-0.5 text-sm text-[var(--ejo-text)]" data-testid="warranty-setting">{organisation.invoiceWarrantyOn ? `Yes: “${organisation.invoiceWarrantyText || DEFAULT_WARRANTY_TEXT}”` : 'No'}</dd>
            </div>
          </dl>
          <LoadingLink
            href="/organisation?editBilling=true"
            className="mt-6 inline-flex items-center gap-1.5 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-4 py-2 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]"
          >
            <EditIcon className="h-4 w-4" />
            Edit Billing &amp; Tax
          </LoadingLink>
        </div>
      )}
    </section>
  );
}

/**
 * Where customers pay: the bank account each branch prints on estimates,
 * invoices and payment requests. Kept on the branch (each branch can bank
 * separately); shown here so it is found where billing is set.
 */
async function WhereCustomersPay({ organisationId }: { organisationId: string }) {
  const branches = await prisma.branch.findMany({
    where: { businessUnit: { organisationId }, isActive: true },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, address: true, hotlines: true, email: true, bankName: true, bankAccountName: true, bankAccountNumber: true },
  });
  if (!branches.length) return null;
  const oneWorkshop = !featureOn('multiBranch');
  return (
    <section className="mt-8 max-w-3xl" aria-labelledby="where-customers-pay">
      <h2 id="where-customers-pay" className="text-base font-semibold text-[var(--ejo-text)]">Where customers pay</h2>
      <p className="mb-3 mt-1 text-sm text-[var(--ejo-text-muted)]">
        {oneWorkshop
          ? 'The workshop’s address, hotlines, email and the bank account printed on estimates, invoices and payment requests.'
          : 'The bank account printed on estimates, invoices and payment requests, set for each branch.'}
      </p>
      <ul className="divide-y divide-[var(--ejo-border)] rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)]">
        {branches.map((b) => {
          const set = Boolean(b.bankName && b.bankAccountName && b.bankAccountNumber);
          return (
            <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4" data-testid="branch-bank">
              <div className="min-w-0">
                <p className="text-sm font-medium text-[var(--ejo-text)]">{b.name}</p>
                <p className="mt-0.5 break-words text-sm text-[var(--ejo-text-muted)]">
                  {set ? `${b.bankName} · ${b.bankAccountName} · ${b.bankAccountNumber}` : 'Not set yet: customers will not see where to pay.'}
                </p>
                {oneWorkshop ? (
                  <p className="mt-0.5 break-words text-xs text-[var(--ejo-text-muted)]">
                    {[b.address, b.hotlines.join(', '), b.email].filter(Boolean).join(' · ') || 'No address, hotline or email yet.'}
                  </p>
                ) : null}
              </div>
              <LoadingLink href={branchDetailsPath(b.id, { edit: true })} className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--ejo-primary)] hover:underline" data-testid="branch-bank-edit">
                {set ? (oneWorkshop ? 'Edit workshop details' : 'Edit') : 'Add bank details'}
              </LoadingLink>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * How the workshop runs, for a business where one Front Desk person does the
 * whole job: whether an estimate waits for the MD, and whether the Front
 * Desk sees the money totals. The Owner / MD changes these; everyone else
 * with this page reads them.
 */
function HowTheWorkshopRuns({ organisation, mayChange }: { organisation: { id: string; estimateNeedsMdApproval: boolean; frontDeskSeesMoney: boolean; frontDeskActsAsSupervisor: boolean; qcBy?: string | null; customerHearsInternalSteps?: boolean }; mayChange: boolean }) {
  const rows = [
    {
      name: 'estimateNeedsMdApproval', on: organisation.estimateNeedsMdApproval, label: 'The MD approves every estimate',
      off: 'Off: the Front Desk writes the estimate, approves it and sends it to the customer.',
      onText: 'On: the Front Desk writes the estimate and sends it to the MD; it goes to the customer after the MD approves it.',
    },
    {
      name: 'frontDeskSeesMoney', on: organisation.frontDeskSeesMoney, label: 'Front Desk sees money totals',
      off: 'Off: the Front Desk still writes estimates, invoices and receipts, but not the business totals (sales, profit, cash, what each fleet has spent).',
      onText: 'On: the Front Desk sees the business totals: sales, profit, cash and what each fleet has spent.',
    },
    {
      name: 'frontDeskActsAsSupervisor', on: organisation.frontDeskActsAsSupervisor, label: 'Front Desk acts as the workshop supervisor',
      off: 'Off: on new jobs, only the MD assigns technicians, accepts or declines for them and records their steps. A job opened while this was on keeps the Front Desk as its supervisor.',
      onText: 'On: the Front Desk assigns technicians, accepts or declines for them in one tap, and records their steps. Releasing a vehicle stays with the MD.',
    },
    {
      name: 'customerHearsInternalSteps', on: organisation.customerHearsInternalSteps === true, label: 'Tell customers about internal steps',
      off: 'Off: customers hear about check-in, the estimate, extra work, work started, ready for collection, the invoice and receipts, and collection. The quality check, road test, rework, parts arriving and closing the job card stay inside the workshop.',
      onText: 'On: customers are also told when the vehicle goes into the quality check (with its road test), passes it, goes back for more work, work resumes after parts arrive, or the job card is closed.',
    },
  ];
  return (
    <section id="how-the-workshop-runs" className="mt-8 max-w-3xl scroll-mt-24" aria-labelledby="how-the-workshop-runs-title">
      <h2 id="how-the-workshop-runs-title" className="text-base font-semibold text-[var(--ejo-text)]">How the workshop runs</h2>
      <p className="mb-3 mt-1 text-sm text-[var(--ejo-text-muted)]">
        One Front Desk person can run a whole job alone, from check-in to closing. These switches decide what waits for the MD.
      </p>
      <form action={updateWorkshopRulesFormAction} className="space-y-4 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-6">
        <FormPendingOverlay />
        <input type="hidden" name="organisationId" value={organisation.id} />
        {rows.map((r) => (
          <div key={r.name}>
            <label className="flex items-center gap-2 text-sm font-medium text-[var(--ejo-text)]">
              <input type="checkbox" name={r.name} defaultChecked={r.on} disabled={!mayChange} className="h-4 w-4" />
              {r.label}
            </label>
            <p className="mt-1 pl-6 text-xs text-[var(--ejo-text-muted)]">{r.on ? r.onText : r.off}</p>
          </div>
        ))}
        <fieldset data-testid="qc-by-setting">
          <legend className="text-sm font-medium text-[var(--ejo-text)]">Who does the quality check (QC)</legend>
          <div className="mt-1 flex flex-col gap-1 pl-1 sm:flex-row sm:gap-6">
            <label className="flex min-h-11 items-center gap-2 text-sm text-[var(--ejo-text)]">
              <input type="radio" name="qcBy" value="MD" defaultChecked={organisation.qcBy !== 'FRONT_DESK'} disabled={!mayChange} className="h-4 w-4" /> The MD
            </label>
            <label className="flex min-h-11 items-center gap-2 text-sm text-[var(--ejo-text)]">
              <input type="radio" name="qcBy" value="FRONT_DESK" defaultChecked={organisation.qcBy === 'FRONT_DESK'} disabled={!mayChange} className="h-4 w-4" /> Front Desk or the MD
            </label>
          </div>
          <p className="mt-1 pl-1 text-xs text-[var(--ejo-text-muted)]">Jobs with the work done go to the QC queue, and these people are told. Releasing the vehicle stays with the MD.</p>
        </fieldset>
        {mayChange ? (
          <SubmitButton label="Save" pendingLabel="Saving…" className="rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90" />
        ) : (
          <p className="text-xs text-[var(--ejo-text-muted)]">Only the Owner / MD can change these.</p>
        )}
      </form>
    </section>
  );
}

/**
 * The workshop's own vehicle numbers, for vehicles registered without a plate (and every private customer's vehicle):
 * "DPX-V-0012". The Owner / MD sets the prefix; set it before the first one is given, because a number keeps the
 * prefix it was given with.
 */
function VehicleNumbers({ organisation, mayChange }: { organisation: { id: string; name: string; vehicleNumberPrefix?: string | null }; mayChange: boolean }) {
  const initials = organisationCode(organisation.name);
  const current = cleanVehiclePrefix(organisation.vehicleNumberPrefix) ?? initials;
  return (
    <section id="vehicle-numbers" className="mt-8 max-w-3xl scroll-mt-24" aria-labelledby="vehicle-numbers-title">
      <h2 id="vehicle-numbers-title" className="text-base font-semibold text-[var(--ejo-text)]">Vehicle numbers</h2>
      <p className="mb-3 mt-1 text-sm text-[var(--ejo-text-muted)]">
        A vehicle with no plate gets the workshop&rsquo;s own number, such as <span className="font-medium">{current}-V-0001</span>, shown wherever the plate would be. The plate can be added later; the number stays.
      </p>
      <form action={updateVehiclePrefixFormAction} className="space-y-3 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-6">
        <input type="hidden" name="organisationId" value={organisation.id} />
        <div>
          <label htmlFor="vehicle-prefix" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Prefix (2 to 6 letters or digits)</label>
          <input id="vehicle-prefix" name="vehicleNumberPrefix" defaultValue={organisation.vehicleNumberPrefix ?? ''} placeholder={initials} maxLength={6} disabled={!mayChange} data-testid="vehicle-prefix" className="w-40 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm uppercase text-[var(--ejo-text)]" />
          <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">Leave it empty to use the initials of the organisation ({initials}). Set it before the first plate-less vehicle is registered: a number keeps the prefix it was given with.</p>
        </div>
        {mayChange ? (
          <SubmitButton label="Save" pendingLabel="Saving…" className="rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-medium text-white" />
        ) : (
          <p className="text-xs text-[var(--ejo-text-muted)]">Only the Owner / MD can change this.</p>
        )}
      </form>
    </section>
  );
}
