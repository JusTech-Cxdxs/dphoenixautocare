import { layoutGuardRoute } from '@/lib/authz/layout-guard';
import { FormJumpLink } from '@/components/ui/FormJumpLink';
import { SOURCE_PARAMS } from '@/lib/source-filter';
import { SourceFilterBar } from '@/components/SourceFilterBar';
import { ResponsiveTable } from '@/components/ui/ResponsiveTable';
import { allows } from '@/lib/authz/server';
import { OrgTrail } from '@/components/OrgTrail';
import { LoadingLink } from '@/components/LoadingLink';
import { listVehiclePage } from '@/lib/actions/workshop';
import { ListPager } from '@/components/ListPager';
import { readPaging } from '@/lib/list-paging';
import { createVehicleFormAction } from '@/lib/actions/workshop-form-handlers';
import { SubmitButton } from '@/components/SubmitButton';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { BinnedNotice } from '@/components/RecycleBinPanel';
import { SegmentedCodeInput } from '@/components/SegmentedCodeInput';
import { CustomerSearchField } from '@/components/CustomerSearchField';
import { VehicleMakeModelPicker } from '@/components/VehicleMakeModelPicker';
import { VehicleColourField } from '@/components/VehicleColourField';
import { CategoryFilterTabs } from '@/components/CategoryFilterTabs';
import { formatDateTimeCompact } from '@/lib/utils/format-date';
import { LiveSearchInput } from '@/components/LiveSearchInput';
import { PageHeader } from '@/components/ui';
import { CustomerLink } from '@/components/CustomerLink';
import { ExportAction } from '@/components/ExportAction';
import { customerName } from '@ejo/utils/customer-name';
import { vehicleRef } from '@ejo/utils/vehicle-ref';
import { canRevealPrivate } from '@/lib/private-customers';

export default async function WorkshopVehiclesPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; size?: string; q?: string; type?: string; status?: string; error?: string; binned?: string } & Partial<Record<(typeof SOURCE_PARAMS)[number], string>>>;
}) {
  const refused = await layoutGuardRoute('/workshop/vehicles');
  if (refused) return refused;
  const canRegisterVehicle = await allows('workshop.customer.manage');
  const sp = await searchParams;
  const { q, type, status, error, binned } = sp;
  // Customer names link to their Customers (CRM) page for those who may open it.
  const canSeeCustomers = await allows('crm.view');
  const vehicleType = type === 'PASSENGER' || type === 'COMMERCIAL' ? type : undefined;
  // Deleting a vehicle is done from its own page (Danger zone).
  // One page at a time (25 or 50 rows); the page and the search stay in the address.
  const paging = readPaging(sp);
  const list = await listVehiclePage(q, vehicleType, sp, paging);
  const vehicles = list.rows;
  const reveal = await canRevealPrivate();

  return (
    <div className="p-8">
      <PageHeader
        icon="car"
        back={{ href: "/workshop", label: "Back to Workshop" }}
        title="Vehicles"
        description={<><OrgTrail area="Workshop" /></>}
        actions={<ExportAction kind="vehicles" params={sp} />}
      />

      {status === 'vehicle_created' ? (
        <FormFeedbackBanner kind="success" message="Vehicle registered successfully." />
      ) : null}
      {status === 'vehicle_updated' ? (
        <FormFeedbackBanner kind="success" message="Vehicle updated." />
      ) : null}
      <BinnedNotice reference={binned} />
      {error ? <FormFeedbackBanner kind="error" message={error} /> : null}

      <CategoryFilterTabs basePath="/workshop/vehicles" currentType={vehicleType} preserveParams={{ q }} />

      <form className="mb-6 flex gap-2" action="/workshop/vehicles">
        {vehicleType ? <input type="hidden" name="type" value={vehicleType} /> : null}
        <LiveSearchInput
          type="search" name="q"
          defaultValue={q ?? ''}
          placeholder="Search by plate, chassis/VIN, make, or model…"
          className="w-full max-w-sm rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
        />
        <button
          type="submit"
          className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-4 py-2 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-surface)]"
        >
          Search
        </button>
      </form>
      <div className="mb-6"><SourceFilterBar action="/workshop/vehicles" values={sp} keep={{ q, type: vehicleType }} /></div>

      {canRegisterVehicle ? <FormJumpLink target="register-vehicle" startOpen={Boolean(error)}>Register a new vehicle</FormJumpLink> : null}
      <div className={canRegisterVehicle ? 'grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]' : 'grid gap-6'}>
        <div className="min-w-0">
        <ResponsiveTable className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)]">
          {vehicles.length === 0 ? (
            <div className="p-8 text-center text-sm text-[var(--ejo-text-muted)]">
              {q || vehicleType
                ? 'No vehicles match this filter.'
                : 'No vehicles registered yet.'}
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--ejo-border)] text-left text-[var(--ejo-text-muted)]">
                  <th className="px-4 py-3 font-medium">Plate / workshop no.</th>
                  <th className="px-4 py-3 font-medium">Chassis / VIN</th>
                  <th className="px-4 py-3 font-medium">Vehicle</th>
                  <th className="px-4 py-3 font-medium">Type</th>
                  <th className="px-4 py-3 font-medium">Owner</th>
                  <th className="px-4 py-3 font-medium">Mileage</th>
                  <th className="px-4 py-3 font-medium">Registered</th>
                  <th className="px-4 py-3 font-medium"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {vehicles.map((v: (typeof vehicles)[number]) => (
                  <tr key={v.id} className="border-b border-[var(--ejo-border)] last:border-0">
                    <td className="px-4 py-3 font-medium text-[var(--ejo-text)]">
                      {vehicleRef(v, reveal)}
                      {v.plateNumber && v.workshopNumber ? <span className="block text-xs font-normal text-[var(--ejo-text-muted)]">{v.workshopNumber}</span> : null}
                    </td>
                    <td data-label="Chassis / VIN" className="px-4 py-3 font-mono text-xs text-[var(--ejo-text-muted)]">
                      {v.chassisNumber || '—'}
                    </td>
                    <td data-label="Vehicle" className="px-4 py-3 text-[var(--ejo-text-muted)]">
                      <LoadingLink href={`/workshop/vehicles/${v.id}/edit`} className="hover:underline hover:text-[var(--ejo-text)]">
                        {[v.year, v.make, v.model].filter(Boolean).join(' ') || '—'}
                      </LoadingLink>
                      {v.colour ? <span className="block text-xs">{v.colour}</span> : null}
                    </td>
                    <td data-label="Type" className="px-4 py-3 text-[var(--ejo-text-muted)]">
                      {v.vehicleType === 'PASSENGER' ? 'Passenger' : v.vehicleType === 'COMMERCIAL' ? 'Commercial' : '—'}
                    </td>
                    <td data-label="Owner" className="px-4 py-3 text-[var(--ejo-text-muted)]"><CustomerLink id={v.customerId} name={customerName(v.customer, reveal)} canView={canSeeCustomers} /></td>
                    <td data-label="Mileage" className="px-4 py-3 text-[var(--ejo-text-muted)]">
                      {v.mileage != null ? `${v.mileage.toLocaleString('en-NG')} km` : '—'}
                    </td>
                    <td data-label="Registered" className="px-4 py-3 text-xs text-[var(--ejo-text-muted)]">
                      {formatDateTimeCompact(v.createdAt)}
                      {v.createdBy ? <><br />by {v.createdBy.fullName}</> : null}
                    </td>
                    <td data-actions className="px-4 py-3">
                      <LoadingLink href={`/workshop/vehicles/${v.id}/edit`} className="text-xs font-medium text-[var(--ejo-primary)] hover:underline">
                        View
                      </LoadingLink>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </ResponsiveTable>
        <ListPager basePath="/workshop/vehicles" params={sp as Record<string, string | undefined>} paging={{ page: list.page, size: list.size, skip: (list.page - 1) * list.size, take: list.size }} total={list.total} noun="vehicles" testId="vehicles-pager" />
        </div>

        {canRegisterVehicle ? (
        <div id="register-vehicle" data-panel=""{...(error ? { "data-open": "" } : {})} className="h-fit rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5 ejo-side-panel scroll-mt-20">
          <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Register vehicle</h2>
          <form action={createVehicleFormAction} className="mt-4 space-y-4">
              <FormPendingOverlay />
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Owner</label>
                <CustomerSearchField required />
              </div>
              <VehicleMakeModelPicker colour={<VehicleColourField id="workshop-vehicles-colour" />} />
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="workshop-vehicles-year" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Year</label>
                  <input id="workshop-vehicles-year" name="year" type="number" className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]" />
                </div>
                <div>
                  <label htmlFor="workshop-vehicles-mileage" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Mileage (km)</label>
                  <input id="workshop-vehicles-mileage" name="mileage" type="number" className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]" />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">
                  Plate number{' '}
                  <span className="text-[var(--ejo-text-muted)] font-normal">(AAA 000 AA, optional)</span>
                </label>
                <SegmentedCodeInput label="Plate number" name="plateNumber" length={8} groups={[3, 3, 2]} placeholder="LAGXXXAA" />
                <p className="mt-1 text-[11px] text-[var(--ejo-text-muted)]">
                  Leave it empty if the vehicle has no plate: it gets the workshop&rsquo;s own number instead, and the plate can be added later. No two vehicles can share a plate.
                </p>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">
                  Chassis / VIN{' '}
                  <span className="text-[var(--ejo-text-muted)] font-normal">(17 characters, optional)</span>
                </label>
                <SegmentedCodeInput label="Chassis number" name="chassisNumber" length={17} groups={[9, 8]} />
              </div>

              <div>
                <label htmlFor="workshop-vehicles-engineNumber" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Engine number</label>
                <input id="workshop-vehicles-engineNumber" name="engineNumber" className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]" />
              </div>

              <SubmitButton
                label="Register vehicle"
                pendingLabel="Registering…"
                className="w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90"
              />
            </form>
        </div>
        ) : null}
      </div>
    </div>
  );
}
