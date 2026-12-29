import type { ReactNode } from 'react';
import { layoutGuard } from '@/lib/authz/layout-guard';
import { listContinueWithoutApprovalRoles, listDirectInvoiceRoles, listInvoiceRoles, listRolesForEditor, type ContinueRole } from '@/lib/actions/roles';
import { allows } from '@/lib/authz/server';
import { setContinueWithoutApprovalFormAction, setDirectInvoiceFormAction, setInvoiceRoleFormAction, setRoleInUseFormAction } from '@/lib/actions/roles-form-handlers';
import { SubmitButton } from '@/components/SubmitButton';
import { APPROVAL_PERMISSIONS, ROLE_DESCRIPTIONS } from '@/lib/authz/catalogue';
import { LoadingLink } from '@/components/LoadingLink';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { Icon, PageHeader, StatusChip } from '@/components/ui';
import { pluralize } from '@/lib/utils/pluralize';
import { moduleIsOn } from '@/lib/modules';
import { permissionShown } from '@/lib/edition';

export const metadata = { title: 'Roles' };

/** Where each role belongs, so the list reads like the organisation. */
const GROUPS: { title: string; slugs: string[] }[] = [
  { title: 'This workshop', slugs: ['owner', 'front-desk-admin'] },
  { title: 'Leadership and headquarters', slugs: ['executive', 'administrator', 'it-administrator', 'branch-administrator'] },
  { title: 'Workshop', slugs: ['workshop-manager', 'workshop-supervisor', 'technician', 'receptionist'] },
  // Named for what this edition has (lib/modules.ts); the Store and Warranty roles are listed only where their modules are on.
  { title: ['Money', moduleIsOn('inventory') ? 'store' : '', moduleIsOn('warranty') ? 'warranty' : ''].filter(Boolean).join(', ').replace(/, ([^,]*)$/, ' and $1'), slugs: ['finance-officer', 'store-manager', 'store-officer', 'warranty-hod', 'warranty-officer'] },
  { title: 'Customers and support', slugs: ['customer-care-lead', 'customer-care'] },
  { title: 'Security, departments and everyday tools', slugs: ['chief-security-officer', 'security-officer', 'department-head', 'scheduling-admin', 'calendar-user', 'broadcaster', 'branch-assistant'] },
];

/**
 * Roles, read first: every role grouped by where it works, what it is for,
 * how many people hold it and how much it can do. Each opens its own page,
 * where its permissions are listed and changed on purpose.
 */
export default async function RolesPage({ searchParams }: { searchParams: Promise<{ error?: string; status?: string }> }) {
  const refused = await layoutGuard('admin.roles.manage', '/roles');
  if (refused) return refused;
  const { error, status } = await searchParams;
  // The per-role switches are the MD's alone (the Front Desk, who manages the rest of this screen, does not see them).
  const mdSwitches = await allows('admin.approval_switches.set');
  const [all, continueRoles, invoiceRoles, directRoles] = await Promise.all([listRolesForEditor(), mdSwitches ? listContinueWithoutApprovalRoles() : [], mdSwitches ? listInvoiceRoles() : [], mdSwitches ? listDirectInvoiceRoles() : []]);
  // The roles this organisation uses; the rest are switched off and listed at the foot of the page.
  const roles = all.filter((r) => r.inUse);
  const switchedOff = all.filter((r) => !r.inUse);
  const extraOn = roles.filter((r) => !r.core && !r.isPlatform);
  const placed = new Set(GROUPS.flatMap((g) => g.slugs));
  const groups = [...GROUPS.map((g) => ({ title: g.title, roles: g.slugs.map((s) => roles.find((r) => r.slug === s)).filter((r): r is (typeof roles)[number] => Boolean(r)) })),
    { title: 'Set up by your organisation', roles: roles.filter((r) => !placed.has(r.slug) && !r.isPlatform) },
    { title: 'Platform team', roles: roles.filter((r) => r.isPlatform) }].filter((g) => g.roles.length);
  const people = roles.reduce((n, r) => n + r.users, 0);
  const added = roles.reduce((n, r) => n + r.added.length, 0);

  return (
    <div className="w-full max-w-7xl p-4 sm:p-8">
      <PageHeader
        icon="shield"
        title="Roles"
        description="What each role is for, what it can do and what it can approve. Open a role to see everything it allows and who holds it, and to add permissions for your organisation. Every change is in the audit trail and emailed to the people who hold the role."
      />
      {error ? <FormFeedbackBanner kind="error" message={error} /> : null}
      {status === 'role-on' ? <FormFeedbackBanner kind="success" message="Role switched on. You can now give it to people on the Users page." /> : null}
      {status === 'role-off' ? <FormFeedbackBanner kind="success" message="Role switched off. It is hidden until you switch it on again; nothing was deleted." /> : null}
      {status === 'continue-on' ? <FormFeedbackBanner kind="success" message="Switched on: people with this role can now continue a job without waiting for the customer." /> : null}
      {status === 'continue-off' ? <FormFeedbackBanner kind="success" message="Switched off: people with this role now wait for the customer's answer. Nothing already recorded has changed." /> : null}
      {status === 'invoice-on' ? <FormFeedbackBanner kind="success" message="Switched on: people with this role can now prepare and issue invoices." /> : null}
      {status === 'invoice-off' ? <FormFeedbackBanner kind="success" message="Switched off: people with this role no longer prepare or issue invoices. Invoices already issued have not changed, and the MD can always issue one." /> : null}
      {status === 'direct-on' ? <FormFeedbackBanner kind="success" message="Switched on: people with this role can now issue a direct invoice." /> : null}
      {status === 'direct-off' ? <FormFeedbackBanner kind="success" message="Switched off: people with this role no longer issue direct invoices. Invoices already issued have not changed." /> : null}

      <dl className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          { label: 'Roles', value: roles.filter((r) => !r.isPlatform).length },
          { label: 'Role assignments', value: people },
          { label: 'Permissions added here', value: added },
          { label: 'Approval steps covered', value: APPROVAL_PERMISSIONS.filter((k) => permissionShown(k)).length },
        ].map((s) => (
          <div key={s.label} className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] px-4 py-3">
            <dd className="text-2xl font-bold tabular-nums text-[var(--ejo-text)]">{s.value}</dd>
            <dt className="text-[11px] font-medium uppercase tracking-wide text-[var(--ejo-text-muted)]">{s.label}</dt>
          </div>
        ))}
      </dl>

      <div className="space-y-8">
        {groups.map((g) => (
          <section key={g.title} aria-labelledby={`g-${g.title}`}>
            <h2 id={`g-${g.title}`} className="mb-3 text-xs font-semibold uppercase tracking-wide text-[var(--ejo-text-muted)]">{g.title}</h2>
            <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {g.roles.map((r) => {
                const approves = r.defaults.filter((k) => APPROVAL_PERMISSIONS.includes(k)).length;
                const does = r.defaults.length - approves;
                return (
                  <li key={r.id}>
                    <LoadingLink href={`/roles/${r.id}`} className="flex h-full flex-col rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 transition hover:border-[var(--ejo-primary)]/50 hover:shadow-md" aria-label={`${r.name}: open`}>
                      <section className="flex h-full flex-col">
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="text-sm font-semibold text-[var(--ejo-text)]">{r.name}</h3>
                          <StatusChip tone={r.users ? 'brand' : 'neutral'} label={pluralize(r.users, 'person', 'people')} />
                        </div>
                        <p className="mt-2 line-clamp-3 text-sm text-[var(--ejo-text-muted)]">{r.isPlatform ? 'The platform owner and their support staff. Holds every permission; organisations cannot grant or change it.' : ROLE_DESCRIPTIONS[r.slug] ?? 'A role your organisation set up.'}</p>
                        <p className="mt-auto flex flex-wrap gap-x-3 gap-y-1 pt-3 text-xs text-[var(--ejo-text-muted)]">
                          {r.isPlatform ? <span>Everything</span> : <>
                            <span>{does} can do</span>
                            <span>{approves ? `${approves} can approve` : 'approves nothing'}</span>
                            {r.added.length ? <span className="font-medium text-[var(--ejo-primary)]">+{r.added.length} added here</span> : null}
                          </>}
                          <span className="ml-auto inline-flex items-center gap-1 font-medium text-[var(--ejo-primary)]">Open<Icon name="arrow-right" size={12} /></span>
                        </p>
                      </section>
                    </LoadingLink>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>

      {continueRoles.length ? (
        <RoleSwitches
          id="continue-without-approval" testId="continue-without-approval-roles" rowTestId="continue-role" title="Continue a job without the customer"
          what="continuing without the customer" roles={continueRoles} action={setContinueWithoutApprovalFormAction}
          intro={<>One tap past the customer&apos;s answer: &ldquo;Customer agreed by phone or in person&rdquo; or &ldquo;MD&apos;s instruction&rdquo;. The MD can always do it.
            Switch it on or off for each role here; every change is recorded, and nothing already recorded on a job changes. A role that works on the vehicle never has it.</>}
        />
      ) : null}
      {invoiceRoles.length ? (
        <RoleSwitches
          id="invoice-roles" testId="invoice-roles" rowTestId="invoice-role" title="Prepare and issue invoices"
          what="preparing and issuing invoices" roles={invoiceRoles} action={setInvoiceRoleFormAction}
          intro={<>Who prepares a job&apos;s invoice and issues it, among the roles that handle a job&apos;s money. The MD can always do it, so a release never waits for anyone else.
            Switch it on or off for each role here; every change is recorded, and invoices already issued do not change. A role that works on the vehicle never has it.</>}
        />
      ) : null}
      {directRoles.length ? (
        <RoleSwitches
          id="direct-invoice" testId="direct-invoice-roles" rowTestId="direct-role" title="Direct invoice"
          what="direct invoices" roles={directRoles} action={setDirectInvoiceFormAction}
          intro={<>An invoice for a customer and vehicle, with its items, and none of the job card steps. Same invoice numbers, payments and history. The MD can always do it.
            Switch it on or off for each role here; every change is recorded. It is its own switch: &ldquo;Prepare and issue invoices&rdquo; above does not change it. A role that works on the vehicle never has it.</>}
        />
      ) : null}

      {switchedOff.length || extraOn.length ? (
        <section id="other-roles" className="mt-10 scroll-mt-24" aria-labelledby="other-roles-title">
          <h2 id="other-roles-title" className="text-base font-semibold text-[var(--ejo-text)]">Other roles</h2>
          <p className="mb-3 mt-1 max-w-3xl text-sm text-[var(--ejo-text-muted)]">
            This workshop runs on two roles: Owner / MD and Front Desk (Admin). Every other role is switched off and hidden. Switch one on when you take on someone
            who should do only part of the work (a technician, a cashier, a supervisor); switch it off again when nobody holds it. Nothing is ever deleted.
          </p>
          <ul className="divide-y divide-[var(--ejo-border)] rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)]">
            {[...extraOn, ...switchedOff].map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <div className="min-w-0 flex-1 basis-56">
                  <p className="text-sm font-semibold text-[var(--ejo-text)]">{r.name}</p>
                  <p className="line-clamp-2 text-xs text-[var(--ejo-text-muted)]">{ROLE_DESCRIPTIONS[r.slug] ?? 'A role set up by your organisation.'}</p>
                </div>
                <StatusChip tone={r.inUse ? 'success' : 'neutral'} label={r.inUse ? `On · ${pluralize(r.users, 'person', 'people')}` : 'Switched off'} />
                <form action={setRoleInUseFormAction}>
                  <input type="hidden" name="roleId" value={r.id} />
                  <input type="hidden" name="on" value={r.inUse ? 'false' : 'true'} />
                  <SubmitButton
                    label={r.inUse ? 'Switch off' : 'Switch on'}
                    ariaLabel={`${r.inUse ? 'Switch off' : 'Switch on'} ${r.name}`}
                    pendingLabel="…"
                    className="min-h-9 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 text-xs font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]"
                  />
                </form>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

/** One of the MD's per-role switches (continuing without the customer; preparing and issuing invoices; the direct invoice): each role, on or off, one tap. */
function RoleSwitches({ id, testId, rowTestId, title, what, intro, roles, action }: { id: string; testId: string; rowTestId: string; title: string; what: string; intro: ReactNode; roles: ContinueRole[]; action: (fd: FormData) => Promise<void> }) {
  return (
    <section id={id} className="mt-10 scroll-mt-24" aria-labelledby={`${id}-title`} data-testid={testId}>
      <h2 id={`${id}-title`} className="text-base font-semibold text-[var(--ejo-text)]">{title}</h2>
      <p className="mb-3 mt-1 max-w-3xl text-sm text-[var(--ejo-text-muted)]">{intro}</p>
      <ul className="divide-y divide-[var(--ejo-border)] rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)]">
        {roles.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3" data-testid={rowTestId} data-role={r.slug}>
            <p className="min-w-0 flex-1 basis-56 text-sm font-semibold text-[var(--ejo-text)]">{r.name}</p>
            <StatusChip tone={r.on ? 'success' : 'neutral'} label={r.on ? 'On' : 'Off'} />
            <form action={action}>
              <input type="hidden" name="roleId" value={r.id} />
              <input type="hidden" name="on" value={r.on ? 'false' : 'true'} />
              <SubmitButton
                label={r.on ? 'Switch off' : 'Switch on'}
                ariaLabel={`${r.on ? 'Switch off' : 'Switch on'} ${what} for ${r.name}`}
                pendingLabel="Saving…"
                className="min-h-11 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]"
              />
            </form>
          </li>
        ))}
      </ul>
    </section>
  );
}
