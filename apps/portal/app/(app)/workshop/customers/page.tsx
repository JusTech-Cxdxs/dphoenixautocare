import { layoutGuardRoute } from '@/lib/authz/layout-guard';
import { ListPager } from '@/components/ListPager';
import { readPaging } from '@/lib/list-paging';
import { PageRedirect } from '@/components/PageRedirect';
import { FormJumpLink } from '@/components/ui/FormJumpLink';
import { ResponsiveTable } from '@/components/ui/ResponsiveTable';
import { allows } from '@/lib/authz/server';
import { OrgTrail } from '@/components/OrgTrail';
import { listCustomers } from '@/lib/actions/workshop';
import { createCustomerFormAction } from '@/lib/actions/workshop-form-handlers';
import { SubmitButton } from '@/components/SubmitButton';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { formatDateTimeCompact } from '@/lib/utils/format-date';
import { LiveSearchInput } from '@/components/LiveSearchInput';
import { PageHeader } from '@/components/ui';
import { WhatsAppSendButton } from '@/components/WhatsAppSendButton';
import { CustomerFields } from '@/components/crm/CustomerFields';
import { canRevealPrivate } from '@/lib/private-customers';
import { customerCanWhatsApp } from '@/lib/whatsapp-messages';
import { hasEmail } from '@/lib/customer-email';

const STATUS_MESSAGES: Record<string, { kind: 'success' | 'warning'; message: string }> = {
  customer_existing: { kind: 'success', message: 'That email already had a customer record — reused it, no duplicate created.' },
  customer_created_emailed: { kind: 'success', message: 'Customer added — a welcome email with a link to set their password has been sent.' },
  customer_created_no_portal: { kind: 'success', message: 'Customer added. They have no email address, so there is no Client Portal account and no welcome email.' },
  customer_created_private: { kind: 'success', message: 'Private customer added. Only the MD and the Administrator see their details.' },
  customer_created_no_email: { kind: 'warning', message: 'Customer added, but the welcome email could not be sent. Send the set-password link again from their customer page once email is working.' },
};

export default async function WorkshopCustomersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; error?: string; customer?: string; page?: string; size?: string }>;
}) {
  const refused = await layoutGuardRoute('/workshop/customers');
  if (refused) return refused;
  const sp = await searchParams;
  const { q, status, error, customer: createdId } = sp;
  const justCreated = Boolean(createdId) && (status === 'customer_created_emailed' || status === 'customer_created_no_email' || status === 'customer_created_no_portal' || status === 'customer_created_private');
  const canManageCustomers = (await allows('workshop.customer.manage')) || (await allows('crm.manage'));
  // The Customers (CRM) hub is the home of customers now — this address leads there.
  if (await allows('crm.view')) {
    // Just registered: their customer page, which offers the welcome on WhatsApp too.
    if (justCreated) return <PageRedirect to={`/crm/customers/${encodeURIComponent(createdId!)}?status=${status === 'customer_created_emailed' ? 'registered' : status === 'customer_created_no_portal' ? 'registered_no_portal' : status === 'customer_created_private' ? 'registered_private' : 'registered_no_email'}`} />;
    const qs = new URLSearchParams();
    if (q) qs.set('q', q);
    // The page and the page size go along too (/workshop/customers?page=2 opens page 2 of the hub).
    if (sp.page) qs.set('page', String(sp.page).slice(0, 6));
    if (sp.size) qs.set('size', String(sp.size).slice(0, 3));
    if (status) qs.set('status', status);
    if (error) qs.set('error', error);
    return <PageRedirect to={`/crm${qs.size ? `?${qs.toString()}` : ''}`} />;
  }
  // One page at a time (25 or 50), read from the database with the real total; the page and the search in the address.
  const { rows: customers, paging, total } = await listCustomers(q, readPaging(sp));
  const canPrivate = await canRevealPrivate();
  const statusInfo = status ? STATUS_MESSAGES[status] : undefined;
  // "Send the welcome on WhatsApp" beside the welcome email, when their phone can take it.
  const created = justCreated ? customers.find((c) => c.id === createdId) ?? null : null;
  const offerWelcome = Boolean(created && created.isActive && hasEmail(created.email) && customerCanWhatsApp(created));

  return (
    <div className="p-8">
      <PageHeader
        icon="users"
        back={{ href: "/workshop", label: "Back to Workshop" }}
        title="Customers"
        description={<><OrgTrail area="Workshop" /></>}
      />

      {statusInfo ? <FormFeedbackBanner kind={statusInfo.kind} message={statusInfo.message} /> : null}
      {offerWelcome && created ? (
        <div className="mb-6 flex flex-wrap items-center gap-3 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] px-4 py-3" data-testid="welcome-whatsapp-offer">
          <WhatsAppSendButton prepare={{ access: { customerId: created.id, kind: 'welcome' } }} label="Send the welcome on WhatsApp" testId="welcome-whatsapp" />
          <p className="text-xs text-[var(--ejo-text-muted)]">The welcome for {created.fullName} with a fresh set-password link, ready to send from your phone. It replaces the link we emailed.</p>
        </div>
      ) : null}
      {error ? <FormFeedbackBanner kind="error" message={error} /> : null}

      <form className="mb-6 flex gap-2" action="/workshop/customers">
        <LiveSearchInput
          type="search" name="q"
          defaultValue={q ?? ''}
          placeholder="Search by name, email, or phone…"
          className="w-full max-w-sm rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
        />
        <button
          type="submit"
          className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-4 py-2 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-surface)]"
        >
          Search
        </button>
      </form>

      {canManageCustomers ? <FormJumpLink target="add-customer" startOpen={Boolean(error)}>Add a new customer</FormJumpLink> : null}
      <div className={canManageCustomers ? 'grid gap-6 xl:grid-cols-[minmax(0,1fr)_320px]' : 'grid gap-6'}>
        <div className="min-w-0">
        <ResponsiveTable className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)]">
          {customers.length === 0 ? (
            <div className="p-8 text-center text-sm text-[var(--ejo-text-muted)]">
              No customers yet. Add the first one using the form on the right.
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--ejo-border)] text-left text-[var(--ejo-text-muted)]">
                  <th className="px-4 py-3 font-medium">Name</th>
                  <th className="px-4 py-3 font-medium">Contact</th>
                  <th className="px-4 py-3 font-medium">Vehicles</th>
                  <th className="px-4 py-3 font-medium">Job Cards</th>
                  <th className="px-4 py-3 font-medium">Registered</th>
                </tr>
              </thead>
              <tbody>
                {customers.map((c: (typeof customers)[number]) => (
                  <tr key={c.id} className="border-b border-[var(--ejo-border)] last:border-0">
                    <td className="px-4 py-3 font-medium text-[var(--ejo-text)]">{c.fullName}</td>
                    <td data-label="Contact" className="px-4 py-3 text-[var(--ejo-text-muted)]">
                      {c.email}
                      {c.phone ? <><br />{c.phone}</> : null}
                    </td>
                    <td data-label="Vehicles" className="px-4 py-3 text-[var(--ejo-text-muted)]">{c._count.vehicles}</td>
                    <td data-label="Job Cards" className="px-4 py-3 text-[var(--ejo-text-muted)]">{c._count.jobCards}</td>
                    <td data-label="Registered" className="px-4 py-3 text-xs text-[var(--ejo-text-muted)]">
                      {formatDateTimeCompact(c.createdAt)}
                      {c.createdBy ? <><br />by {c.createdBy.fullName}</> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </ResponsiveTable>
        <ListPager basePath="/workshop/customers" params={{ q }} paging={paging} total={total} noun="customers" testId="customers-pager" />
        </div>

        {canManageCustomers ? (
        <div id="add-customer" data-panel=""{...(error ? { "data-open": "" } : {})} className="h-fit rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5 ejo-side-panel scroll-mt-20">
          <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Add customer</h2>
          <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">
            If this customer is already registered, their existing record is reused — no duplicate is created.
            A new customer with an email receives a welcome email with a link to set their own password.
          </p>
          <form action={createCustomerFormAction} className="mt-4 grid gap-3">
            <FormPendingOverlay />
            <CustomerFields idPrefix="workshop-customers" layout="stack" canPrivate={canPrivate} />
            <SubmitButton
              label="Add customer"
              pendingLabel="Adding…"
              className="w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90"
            />
          </form>
        </div>
        ) : null}
      </div>
    </div>
  );
}
