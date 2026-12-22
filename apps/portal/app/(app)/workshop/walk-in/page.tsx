import { guardPage, myOrganisationId } from '@/lib/authz/server';
import { tickBoxesFor } from '@/lib/check-in/ticks';
import { OrgTrail } from '@/components/OrgTrail';
import { PageHeader } from '@/components/ui';
import { actsForAnyRole, listStaffForNewJobCard } from '@/lib/actions/workshop';
import { getWorkshopBranchId } from '@/lib/workshop-core';
import { VehicleColourField } from '@/components/VehicleColourField';
import { canRevealPrivate } from '@/lib/private-customers';
import { WalkInForm } from '@/components/WalkInForm';

export const metadata = { title: 'Quick check-in' };

/** Quick check-in for walk-ins: the customer, the vehicle (or "no plate") and the complaints on one screen, then the Job Card. */
export default async function WalkInPage() {
  await guardPage('workshop.customer.manage', '/workshop/walk-in');
  await guardPage('workshop.job_card.create', '/workshop/walk-in');
  const [canPrivate, runsAlone, staff, ticks] = await Promise.all([
    canRevealPrivate(),
    actsForAnyRole(await getWorkshopBranchId().catch(() => null)),
    listStaffForNewJobCard().catch(() => []),
    // Phase 3: the check-in tick boxes as they stand now.
    myOrganisationId().then((org) => tickBoxesFor(null, org)).then((t) => t.boxes.map((b) => ({ position: b.position, text: b.text, required: b.required }))).catch(() => []),
  ]);
  return (
    <div className="mx-auto w-full max-w-3xl p-4 sm:p-8">
      <PageHeader
        icon="clipboard"
        back={{ href: '/workshop', label: 'Back to Workshop' }}
        title="Quick check-in"
        description={<>A walk-in on one screen: the customer, the vehicle and what is wrong. <span className="block text-xs"><OrgTrail area="Workshop" /></span></>}
      />
      <WalkInForm canPrivate={canPrivate} runsAlone={runsAlone} staff={staff} ticks={ticks} colour={<VehicleColourField id="walk-in-colour" />} />
    </div>
  );
}
