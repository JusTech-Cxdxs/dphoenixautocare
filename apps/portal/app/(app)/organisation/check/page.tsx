import { layoutGuard } from '@/lib/authz/layout-guard';
import { AccessDeniedView } from '@/components/AccessDenied';
import { getPrincipal } from '@/lib/authz/server';
import { getOrganisationCheck, type CheckRow } from '@/lib/actions/first-owner';
import { PageTitle, SubNav } from '@/components/ui';
import { organisationTabs } from '../tabs';

export const metadata = { title: 'Organisation check' };

const card = 'rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-5';
const chip = 'inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold';
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Lagos' });
const dayTime = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' }) : 'Never');

function TestHint() {
  return <span className={`${chip} bg-[var(--ejo-warning)]/15 text-[var(--ejo-warning-text)]`} data-testid="test-leftover">Looks like a test leftover</span>;
}

function Recent({ title, rows, testId }: { title: string; rows: CheckRow[]; testId: string }) {
  return (
    <section className={card} data-testid={testId} aria-labelledby={`${testId}-title`}>
      <h2 id={`${testId}-title`} className="text-base font-semibold text-[var(--ejo-text)]">{title}</h2>
      {rows.length === 0 ? <p className="mt-2 text-sm text-[var(--ejo-text-muted)]">None that look like test leftovers.</p> : (
        <ul className="mt-2 divide-y divide-[var(--ejo-border)]">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-2 text-sm">
              <span className="min-w-0"><span className="font-medium text-[var(--ejo-text)]">{r.label}</span>{r.detail ? <span className="block break-words text-xs text-[var(--ejo-text-muted)]">{r.detail}</span> : null}</span>
              <span className="flex flex-wrap items-center gap-2 text-xs text-[var(--ejo-text-muted)]">{r.testHint ? <TestHint /> : null}Created {day(r.createdAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Organisation check, for the platform account: a read-only look at what is
 * in its organisation — every account, how many records there are, and the
 * newest customers, vehicles and job cards — so the owner can see the live
 * data without database access. Rows that look like test leftovers carry a
 * hint only. Nothing here changes or deletes anything; a clean-up is decided
 * separately. Opening it is recorded in the audit trail.
 */
export default async function OrganisationCheckPage() {
  const refused = await layoutGuard('audit.view', '/organisation/check');
  if (refused) return refused;
  const principal = await getPrincipal();
  if (!principal.isSuperAdmin) return <AccessDeniedView area="Organisation check (the platform account)" />;
  const check = await getOrganisationCheck();
  const leftovers = check.accounts.filter((a) => a.testHint).length;
  return (
    <div className="p-4 sm:p-8">
      <PageTitle icon="search">Organisation check</PageTitle>
      <p className="mb-6 mt-1 max-w-2xl text-sm text-[var(--ejo-text-muted)]">Read-only: what is in {check.organisation.name} now. Nothing here changes or deletes anything. Customers, vehicles and job cards are counted only: their details are the business’s, so only rows that are clearly test data (an @e2e.test address, or the word test, demo or e2e in the name; up to 20 of the newest) are listed; an example.com address alone is only counted. “Looks like a test leftover” is a hint only; a clean-up is decided separately.</p>
      <SubNav tabs={organisationTabs(true, (href) => href !== '/organisation/documents')} active="/organisation/check" label="Organisation" />

      <div className="max-w-5xl space-y-6">
        <section className={card} data-testid="check-counts" aria-labelledby="check-counts-title">
          <h2 id="check-counts-title" className="text-base font-semibold text-[var(--ejo-text)]">How many records</h2>
          <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {check.counts.map((c) => (
              <div key={c.label} className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2" data-testid="check-count">
                <dt className="text-[11px] font-medium uppercase tracking-wide text-[var(--ejo-text-muted)]">{c.label}</dt>
                <dd className="text-xl font-bold text-[var(--ejo-text)]">{c.value}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className={card} data-testid="check-accounts" aria-labelledby="check-accounts-title">
          <h2 id="check-accounts-title" className="text-base font-semibold text-[var(--ejo-text)]">Accounts ({check.accounts.length})</h2>
          <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">Every person of the organisation, with or without a login{leftovers ? `; ${leftovers} look${leftovers === 1 ? 's' : ''} like test leftovers` : ''}. The platform account itself is not listed. Passwords are never shown anywhere.</p>
          {check.accounts.length === 0 ? <p className="mt-2 text-sm text-[var(--ejo-text-muted)]">No accounts yet.</p> : (
            <ul className="mt-3 divide-y divide-[var(--ejo-border)]">
              {check.accounts.map((a) => (
                <li key={a.id} className="py-3 text-sm" data-testid="check-account">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <span className="min-w-0">
                      <span className="font-medium text-[var(--ejo-text)]">{a.fullName}</span>
                      <span className="block break-all text-xs text-[var(--ejo-text-muted)]">{a.email || (a.hasLogin ? '' : 'No email (staff record)')}</span>
                    </span>
                    <span className="flex flex-wrap gap-1.5">
                      {a.testHint ? <TestHint /> : null}
                      <span className={`${chip} ${a.isActive ? 'bg-[var(--ejo-success)]/15 text-[var(--ejo-success-text)]' : 'bg-[var(--ejo-text-muted)]/10 text-[var(--ejo-text-muted)]'}`}>{a.isActive ? 'Active' : 'Inactive'}</span>
                      <span className={`${chip} bg-[var(--ejo-bg)] text-[var(--ejo-text-muted)]`}>{a.hasLogin ? 'Has a login' : 'No login'}</span>
                      {a.inBin ? <span className={`${chip} bg-[var(--ejo-bg)] text-[var(--ejo-text-muted)]`}>In the Recycle bin</span> : null}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">Role: {a.roles.length ? a.roles.join(', ') : 'none'} · Last sign-in: {dayTime(a.lastLoginAt)} · Created {day(a.createdAt)}</p>
                </li>
              ))}
            </ul>
          )}
        </section>

        <Recent title="Customers that look like test leftovers" rows={check.customers} testId="check-customers" />
        {check.exampleAddressCustomers ? <p className="text-sm text-[var(--ejo-text-muted)] lg:col-span-full" data-testid="check-example-customers">{check.exampleAddressCustomers} {check.exampleAddressCustomers === 1 ? 'customer has' : 'customers have'} an example.com address — not listed (it may stand in for a real customer).</p> : null}
        <Recent title="Vehicles that look like test leftovers" rows={check.vehicles} testId="check-vehicles" />
        <Recent title="Job cards that look like test leftovers" rows={check.jobCards} testId="check-job-cards" />
      </div>
    </div>
  );
}
