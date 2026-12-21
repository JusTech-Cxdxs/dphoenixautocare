import { layoutGuard } from '@/lib/authz/layout-guard';
import { listAudienceOptions, canBroadcast, canMessageStaff } from '@/lib/actions/notifications';
import { featureOn } from '@/lib/modules';
import { createBroadcastFormAction } from '@/lib/actions/notification-form-handlers';
import { BroadcastForm } from '@/components/BroadcastForm';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { PageHeader } from '@/components/ui';
import { getCustomerNames } from '@/lib/actions/crm';

export default async function NewBroadcastPage({ searchParams }: { searchParams: Promise<{ error?: string; for?: string; customerId?: string }> }) {
  const refused = await layoutGuard('notifications.broadcast.send', '/notifications/broadcasts');
  if (refused) return refused;
  const { error, for: forWhom, customerId } = await searchParams;
  const [options, allowed, staffAllowed] = await Promise.all([listAudienceOptions(), canBroadcast(), canMessageStaff()]);
  // Opened from the Customers pages: start with customers (one, or all) already chosen.
  const initialCustomers = allowed && forWhom === 'customers' && customerId ? await getCustomerNames([customerId]) : [];
  // "Message all staff" (or one department): an announcement, emailed, to every staff member with a login.
  const staff = staffAllowed && (forWhom === 'staff' || forWhom === 'department');
  const initialAudience = forWhom === 'customers' ? (initialCustomers.length ? 'CUSTOMERS_SELECTED' : 'CUSTOMERS_ALL') : staff ? (forWhom === 'department' ? 'DEPARTMENT' : 'ALL') : undefined;
  return (
    <div className="w-full p-4 sm:p-8">
      <PageHeader
        icon="megaphone"
        back={{ href: "/notifications/broadcasts", label: "Back to Broadcasts" }}
        title={staff ? 'Message staff' : 'New broadcast'}
        description={staff ? 'An announcement to all staff or one department, e.g. payroll or a holiday. It is emailed to everyone with a login and shown in the portal.' : undefined}
      />
      {error ? <div className="mb-6 max-w-2xl"><FormFeedbackBanner kind="error" message={error} /></div> : null}
      {!allowed ? <p className="text-sm text-[var(--ejo-text-muted)]">Only a Broadcaster or an administrator can publish broadcasts.</p> : (
        <div className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-6">
          <BroadcastForm options={options} action={createBroadcastFormAction} initialAudience={initialAudience} initialCustomers={initialCustomers} initialCategory={staff ? 'ANNOUNCEMENT' : undefined} initialEmail={staff ? 'yes' : undefined} staffAllowed={staffAllowed} multiBranch={featureOn('multiBranch')} />
        </div>
      )}
    </div>
  );
}
