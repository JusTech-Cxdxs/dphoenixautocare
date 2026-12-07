import { OrgTrail } from '@/components/OrgTrail';
import { allows } from '@/lib/authz/server';
import { PageHeader, NavCard, type IconName } from '@/components/ui';
import { PURCHASE_REQUEST_KEYS } from '@/lib/authz/catalogue';
import { featureOn, moduleIsOn } from '@/lib/modules';
import { separateVehicleServiceOn } from '@/lib/service-entry';

const allSections: { name: string; href: string; desc: string; icon: IconName }[] = [
  { name: 'Customers', href: '/workshop/customers', icon: 'users', desc: 'Customer records and vehicle ownership history.' },
  { name: 'Vehicles', href: '/workshop/vehicles', icon: 'car', desc: 'Vehicle registry, chassis/VIN, and service history.' },
  // With the separate Vehicle Service off, services are opened as a Job Card with Service ticked.
  { name: 'Job Cards', href: '/workshop/job-cards', icon: 'clipboard', desc: separateVehicleServiceOn() ? 'Repair jobs, open and past.' : 'Repairs and routine services, open and past.' },
  { name: 'Vehicle Service', href: '/workshop/vehicle-service', icon: 'droplet', desc: 'Routine maintenance and minor requests. Repairs are escalated to a Job Card.' },
  { name: 'QC queue', href: '/workshop/qc', icon: 'shield-check', desc: 'Jobs with the work done, waiting for the quality check.' },
  { name: 'Vehicles In Custody — Job Card', href: '/workshop/custody', icon: 'garage', desc: 'Vehicles in the workshop under a Job Card, grouped by what needs attention.' },
  { name: 'Vehicles In Custody — Vehicle Service', href: '/workshop/vehicle-service-custody', icon: 'key', desc: 'Vehicles in for service, awaiting collection, or due and overdue for their next service.' },
  { name: 'Staff records', href: '/workshop/staff', icon: 'users', desc: 'The workshop\'s people: add someone with just a name, correct details, send an invitation.' },
  { name: 'Refunds', href: '/workshop/refunds', icon: 'refund', desc: 'Refunds paid to customers, with printable receipts.' },
  { name: 'Service Tracker', href: '/workshop/service-tracker', icon: 'gauge', desc: 'Next service due for each vehicle after it leaves, and reminders sent.' },
  { name: 'Parts Requests', href: '/workshop/parts-requests', icon: 'package', desc: 'Parts requested from the Store, from approval to release.' },
  { name: 'Purchase Requests', href: '/workshop/purchase-requests', icon: 'cart', desc: 'Cash for parts bought outside and outside jobs: approval, cash given, receipts and change.' },
];
const sections = allSections.filter(
  // Parts requests need the Store; Purchase Requests their feature (lib/modules.ts). Off: no tile.
  (s) => (s.href !== '/workshop/parts-requests' || moduleIsOn('inventory')) && (s.href !== '/workshop/purchase-requests' || featureOn('externalProcurement'))
    // No separate Vehicle Service in this edition: no tile for it or its custody list (old records stay reachable by link and search).
    && ((s.href !== '/workshop/vehicle-service' && s.href !== '/workshop/vehicle-service-custody') || separateVehicleServiceOn()),
);

/** Workshop landing page: links to each workshop area. */
export default async function WorkshopPage() {
  // Customers live in the Customers (CRM) hub for anyone who can open it; link there directly.
  const canCrm = await allows('crm.view');
  const canStaff = await allows('staff.records.manage');
  // Purchase Requests: only for those who work them (Front Desk, the MD).
  const canPurchases = (await Promise.all(PURCHASE_REQUEST_KEYS.map((k) => allows(k)))).some(Boolean);
  const cards = sections.filter((s) => (s.href !== '/workshop/staff' || canStaff) && (s.href !== '/workshop/purchase-requests' || canPurchases)).map((s) => (s.href === '/workshop/customers' && canCrm ? { ...s, href: '/crm' } : s));
  // Stage 5: what customers owe and what is overdue, with the reminders sent (the MD alone).
  if (await allows('finance.receivables.view')) cards.splice(3, 0, { name: 'Owed and overdue', href: '/workshop/owed', icon: 'money', desc: 'What each customer owes, invoice by invoice, days overdue, and the payment reminders sent.' });
  // Stage 6: profit per job, vehicle, customer and month, the daily cash and cash still out (the MD alone).
  if (await allows('finance.profit.view')) cards.splice(4, 0, { name: 'Profit and cash', href: '/workshop/profit', icon: 'chart', desc: 'Profit per job, vehicle, customer and month, the daily cash summary, and cash still out per person.' });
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

      <div className="ejo-stagger grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map((s) => (
          <NavCard key={s.href} href={s.href} icon={s.icon} title={s.name} description={s.desc} />
        ))}
      </div>
    </div>
  );
}
