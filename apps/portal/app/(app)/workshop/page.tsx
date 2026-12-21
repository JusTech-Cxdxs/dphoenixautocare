import { OrgTrail } from '@/components/OrgTrail';
import { allows } from '@/lib/authz/server';
import { PageHeader, NavCard, type IconName } from '@/components/ui';
import { featureOn, moduleIsOn } from '@/lib/modules';
import { separateVehicleServiceOn } from '@/lib/service-entry';
import { listQcQueue } from '@/lib/actions/quality-check';
import type { PermissionKey } from '@/lib/authz/catalogue';

const allSections: { name: string; href: string; desc: string; icon: IconName; needs: PermissionKey[]; alsoNeeds?: PermissionKey[] }[] = [
  { name: 'Customers', href: '/workshop/customers', icon: 'users', desc: 'Customer records and vehicle ownership history.', needs: ['crm.view', 'crm.manage', 'workshop.customer.manage'] },
  { name: 'Vehicles', href: '/workshop/vehicles', icon: 'car', desc: 'Vehicle registry, chassis/VIN, and service history.', needs: ['crm.view', 'crm.manage', 'workshop.customer.manage'] },
  { name: 'Job Cards', href: '/workshop/job-cards', icon: 'clipboard', desc: separateVehicleServiceOn() ? 'Repair jobs, open and past.' : 'Repairs and routine services, open and past.', needs: ['workshop.job_card.view'] },
  { name: 'Vehicle Service', href: '/workshop/vehicle-service', icon: 'droplet', desc: 'Routine maintenance and minor requests. Repairs are escalated to a Job Card.', needs: ['workshop.job_card.view'] },
  { name: 'QC queue', href: '/workshop/qc', icon: 'shield-check', desc: 'Jobs with the work done, waiting for the quality check.', needs: [] },
  { name: 'Vehicles In Custody — Job Card', href: '/workshop/custody', icon: 'garage', desc: 'Vehicles in the workshop under a Job Card, grouped by what needs attention.', needs: ['workshop.job_card.view'] },
  { name: 'Vehicles In Custody — Vehicle Service', href: '/workshop/vehicle-service-custody', icon: 'key', desc: 'Vehicles in for service, awaiting collection, or due and overdue for their next service.', needs: ['crm.view', 'crm.manage', 'workshop.customer.manage'], alsoNeeds: ['workshop.job_card.view'] },
  { name: 'Staff records', href: '/workshop/staff', icon: 'users', desc: 'The workshop\'s people: add someone with just a name, correct details, send an invitation.', needs: ['staff.records.manage'] },
  { name: 'Refunds', href: '/workshop/refunds', icon: 'refund', desc: 'Refunds paid to customers, with printable receipts.', needs: ['workshop.refund.record'] },
  { name: 'Service Tracker', href: '/workshop/service-tracker', icon: 'gauge', desc: 'Next service due for each vehicle after it leaves, and reminders sent.', needs: ['crm.view', 'crm.manage', 'workshop.customer.manage'], alsoNeeds: ['workshop.job_card.view'] },
  { name: 'Parts Requests', href: '/workshop/parts-requests', icon: 'package', desc: 'Parts requested from the Store, from approval to release.', needs: ['store.view'] },
  { name: 'External Procurement', href: '/workshop/external-procurement', icon: 'cart', desc: 'Cash advance requests for externally-sourced parts and jobs.', needs: ['procurement.epr.review', 'procurement.epr.approve', 'procurement.epr.disburse'] },
];

const sections = allSections.filter(
  (s) => (s.href !== '/workshop/parts-requests' || moduleIsOn('inventory')) &&
    (s.href !== '/workshop/external-procurement' || (moduleIsOn('inventory') && featureOn('externalProcurement'))) &&
    ((s.href !== '/workshop/vehicle-service' && s.href !== '/workshop/vehicle-service-custody') || separateVehicleServiceOn()),
);

export default async function WorkshopPage() {
  const [canCrm, qc] = await Promise.all([
    allows('crm.view'),
    listQcQueue().catch(() => ({ mayDo: false })),
  ]);
  const cards = await Promise.all(sections.map(async (s) => {
    const allowed = s.href === '/workshop/qc'
      ? qc.mayDo
      : (await Promise.all(s.needs.map((key) => allows(key)))).some(Boolean) &&
        (await Promise.all((s.alsoNeeds ?? []).map((key) => allows(key)))).every(Boolean);
    if (!allowed) return null;
    return s.href === '/workshop/customers' && canCrm ? { ...s, href: '/crm' } : s;
  }));
  const visible = cards.filter((s): s is NonNullable<typeof s> => Boolean(s));
  return (
    <div className="w-full p-4 sm:p-8">
      <PageHeader
        hero
        live
        icon="wrench"
        eyebrow="Module"
        title="Workshop"
        description={<>Vehicles from check-in to collection: Job Cards, services, parts, refunds and aftercare. <span className="block text-xs"><OrgTrail /></span></>}
      />
      {visible.length ? (
        <div className="ejo-stagger grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {visible.map((s) => (
            <NavCard key={s.href} href={s.href} icon={s.icon} title={s.name} description={s.desc} />
          ))}
        </div>
      ) : (
        <p className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5 text-sm text-[var(--ejo-text-muted)]">
          No Workshop areas have been assigned to your role yet.
        </p>
      )}
    </div>
  );
}
