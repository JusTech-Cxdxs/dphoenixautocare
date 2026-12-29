import { OrgTrail } from '@/components/OrgTrail';
import { getPrincipal, jobsAssignedOnly } from '@/lib/authz/server';
import { decide } from '@/lib/authz/catalogue';
import { pageOpens } from '@/lib/authz/page-areas';
import { PageHeader, NavCard, type IconName } from '@/components/ui';
import { featureOn, moduleIsOn } from '@/lib/modules';
import { separateVehicleServiceOn } from '@/lib/service-entry';
import { listQcQueue } from '@/lib/actions/quality-check';
import type { PermissionKey } from '@/lib/authz/catalogue';

const allSections: { name: string; href: string; desc: string; icon: IconName }[] = [
  { name: 'Quick check-in', href: '/workshop/walk-in', icon: 'bolt', desc: 'A walk-in on one screen: the customer, the vehicle (or no plate) and the complaints, then the Job Card.' },
  // Phase 5: an invoice without the job card steps.
  { name: 'Direct invoice', href: '/workshop/invoices/new', icon: 'receipt', desc: 'Choose the customer and the vehicle, add the items and issue the invoice, without the job card steps.' },
  { name: 'Customers', href: '/workshop/customers', icon: 'users', desc: 'Customer records and vehicle ownership history.' },
  { name: 'Vehicles', href: '/workshop/vehicles', icon: 'car', desc: 'Vehicle registry, chassis/VIN, and service history.' },
  { name: 'Job Cards', href: '/workshop/job-cards', icon: 'clipboard', desc: separateVehicleServiceOn() ? 'Repair jobs, open and past.' : 'Repairs and routine services, open and past.' },
  // Stage 5: what customers owe and what is overdue, with the reminders sent (the MD's).
  // Flexible but documented: everything skipped, by whom and when (the MD's).
  { name: 'Skipped steps', href: '/workshop/skipped', icon: 'clipboard', desc: 'Every warning gone past, every job gone ahead without the customer, and what you did alone: who and when.' },
  { name: 'Owed and overdue', href: '/workshop/owed', icon: 'money', desc: 'What each customer owes, invoice by invoice, days overdue, and the payment reminders sent.' },
  // Stage 6: profit per job, vehicle, customer and month, the daily cash and cash still out (the MD alone).
  { name: 'Profit and cash', href: '/workshop/profit', icon: 'chart', desc: 'Profit per job, vehicle, customer and month, the daily cash summary, and cash still out per person.' },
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
  (s) => (s.href !== '/workshop/parts-requests' || moduleIsOn('inventory')) &&
    (s.href !== '/workshop/purchase-requests' || featureOn('externalProcurement')) &&
    ((s.href !== '/workshop/vehicle-service' && s.href !== '/workshop/vehicle-service-custody') || separateVehicleServiceOn()),
);

export default async function WorkshopPage() {
  const [principal, ownJobsOnly, qc] = await Promise.all([
    getPrincipal(),
    jobsAssignedOnly(),
    listQcQueue().catch(() => ({ mayDo: false })),
  ]);
  const allowed = (key: PermissionKey) => decide(principal, key).allowed;
  // Every card uses the rule of the page it opens (lib/authz/page-areas), so the hub never offers a page that refuses.
  const cards = sections.map((s) => {
    if (!pageOpens(s.href, allowed, principal)) return null;
    if (s.href === '/workshop/qc' && !qc.mayDo) return null;
    // A person who works only their own jobs sees them as "My jobs".
    if (ownJobsOnly && s.href === '/workshop/job-cards') return { ...s, name: 'My jobs', desc: 'The jobs assigned to you, open and past.' };
    // Someone who can open Customers (CRM) goes straight there, not through the old workshop address.
    return s.href === '/workshop/customers' && allowed('crm.view') ? { ...s, href: '/crm' } : s;
  });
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
