import { layoutGuard } from '@/lib/authz/layout-guard';
import { ListPager } from '@/components/ListPager';
import { readPaging } from '@/lib/list-paging';
import { PageRedirect } from '@/components/PageRedirect';
import { listUsersForAdmin, staffPlacementOptions } from '@/lib/actions/users-admin';
import { assignRoleFormAction, removeRoleFormAction, setStaffActiveFormAction, resendWelcomeFormAction, assignMissingEmployeeIdsFormAction, deleteStaffFormAction, setCompanyEmailFormAction, giveStaffLoginFormAction, setStaffDepartmentFormAction, setAccessGrantsFormAction, setStaffDetailsFormAction } from '@/lib/actions/users-admin-form-handlers';
import { ACCESS_GRANTS, ACCESS_GRANT_KEYS } from '@/lib/authz/catalogue';
import { featureOn } from '@/lib/modules';
import { LiveSearchInput } from '@/components/LiveSearchInput';
import { SubmitButton } from '@/components/SubmitButton';
import { FilterSelect } from '@/components/FilterSelect';
import { Avatar } from '@/components/Avatar';
import { PageTitle } from '@/components/ui';
import { ExportAction } from '@/components/ExportAction';
import { StaffLinkButton } from '@/components/StaffLinkButton';
import { ROLE_NOT_SET } from '@/lib/staff-roles';
import { WhatsAppSendButton } from '@/components/WhatsAppSendButton';

const chip = 'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium';
const field = 'w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
const labelCls = 'mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]';
const ghost = 'rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-2.5 py-1 text-xs font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]';
const smallField = 'min-w-0 w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-2 py-1.5 text-xs';

type Notice = { kind: 'success' | 'warning' | 'error'; title: string; text?: React.ReactNode };

function NoticeBox({ n }: { n: Notice }) {
  const tone = n.kind === 'success' ? 'var(--ejo-success)' : n.kind === 'warning' ? 'var(--ejo-warning)' : 'var(--ejo-error)';
  return (
    <div role={n.kind === 'error' ? 'alert' : 'status'} className="mt-4 flex items-start gap-3 rounded-[var(--ejo-radius-lg)] border bg-[var(--ejo-surface)] px-4 py-3" style={{ borderColor: `color-mix(in oklab, ${tone} 40%, transparent)` }}>
      <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-sm font-bold text-white" style={{ background: tone }} aria-hidden="true">{n.kind === 'success' ? '✓' : '!'}</span>
      <div className="min-w-0 text-sm">
        <p className="font-semibold text-[var(--ejo-text)]">{n.title}</p>
        {n.text ? <p className="mt-0.5 text-[var(--ejo-text-muted)]">{n.text}</p> : null}
      </div>
    </div>
  );
}

/** A figure at the top of the page: tapping it lists exactly the people it counts. */
function Stat({ label, value, tone, href }: { label: string; value: number; tone?: string; href: string }) {
  return (
    <a href={href} data-testid="users-stat" className="block rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] px-4 py-3 transition hover:border-[var(--ejo-primary)]">
      <p className="text-2xl font-bold" style={{ color: tone ?? 'var(--ejo-text)' }}>{value}</p>
      <p className="text-[11px] font-medium uppercase tracking-wide text-[var(--ejo-text-muted)]">{label}</p>
    </a>
  );
}

export default async function UsersPage({ searchParams }: { searchParams: Promise<{ q?: string; error?: string; status?: string; id?: string; show?: string; branch?: string; role?: string; department?: string; add?: string; page?: string; size?: string }> }) {
  const refused = await layoutGuard('admin.users.manage', '/users');
  if (refused) return refused;
  const sp = await searchParams;
  // Adding a person has its own page (old links still work).
  if (sp.add === '1') return <PageRedirect to="/users/new" />;
  const { q, error, status } = sp;
  // Only something shaped like an employee ID is ever shown back.
  const id = sp.id && /^[A-Z0-9-]{3,24}$/.test(sp.id) ? sp.id : undefined;
  const [{ users: everyone, roles, me, isPlatformTeam, isMd, counts, total, paging: pagingOrNull }, placement] = await Promise.all([
    listUsersForAdmin(q, { status: sp.show, branchId: sp.branch, roleId: sp.role, departmentId: sp.department, paging: readPaging(sp) }),
    staffPlacementOptions(),
  ]);
  // One page at a time (25 or 50 people), read from the database with the real total; the page and every filter stay in the address.
  const users = everyone;
  const paging = pagingOrNull ?? readPaging(sp);
  const idsGiven = status?.startsWith('ids_') ? Number(status.slice(4)) : null;
  const filtered = Boolean(q || sp.show || sp.branch || sp.role || sp.department);

  const notice: Notice | null = error ? { kind: 'error', title: 'That didn’t work', text: error }
    : status === 'saved' ? { kind: 'success', title: 'Saved', text: 'The person has been emailed their updated access.' }
    : status === 'added' ? { kind: 'success', title: `Staff member added${id ? ` — employee ID ${id}` : ''}`, text: 'Their welcome email is on its way: employee ID, role, branch, what they can do, the rules, and a link to set their own password (valid 72 hours). To send the same link on WhatsApp, use “Send the link on WhatsApp” on their card.' }
    : status === 'added_no_email' ? { kind: 'warning', title: `Staff member added${id ? ` — employee ID ${id}` : ''}, but the welcome email was not sent`, text: 'The email could not be sent (Settings → Email delivery says why). No email needed: on their card, open “More actions…” and use “Get a new set-password link”, then open it on their phone or computer. Or use “Send the welcome email again” once mail is working.' }
    : status === 'deleted' ? { kind: 'success', title: 'Staff member deleted', text: 'The account is switched off and in the Recycle bin; it can be restored from there. Their name stays on the work they did.' }
    : status === 'company_email_saved' ? { kind: 'success', title: 'Company email saved' }
    : status === 'added_record' ? { kind: 'success', title: `Staff record added${id ? ` — employee ID ${id}` : ''}`, text: 'Not verified: no login and no emails. They can be chosen on any job now. Add their email from their card when they need a login.' }
    : status === 'login_given' ? { kind: 'success', title: 'Login given', text: 'Their welcome email is on its way, with a link to set their own password (valid 72 hours). To send the same link on WhatsApp, use “Send the link on WhatsApp” on their card.' }
    : status === 'login_given_no_email' ? { kind: 'warning', title: 'Login given, but the welcome email was not sent', text: 'The email could not be sent (Settings → Email delivery says why). No email needed: on their card, open “More actions…” and use “Get a new set-password link”, then open it on their phone or computer. Or use “Send the welcome email again” once mail is working.' }
    : status === 'department_saved' ? { kind: 'success', title: 'Department saved' }
    : status === 'details_saved' ? { kind: 'success', title: 'Details saved' }
    : status === 'access_saved' ? { kind: 'success', title: 'Extra access saved', text: 'It applies from their next page.' }
    : status === 'welcome_sent' ? { kind: 'success', title: 'Welcome email sent again', text: 'With a new set-password link — any earlier link no longer works.' }
    : status === 'welcome_failed' ? { kind: 'warning', title: 'The welcome email could not be sent', text: 'The email could not be sent (Settings → Email delivery says why). No email needed: on their card, open “More actions…” and use “Get a new set-password link”, then open it on their phone or computer.' }
    : idsGiven !== null ? { kind: 'success', title: idsGiven === 0 ? 'Everyone already has an employee ID' : `${idsGiven} employee ${idsGiven === 1 ? 'ID' : 'IDs'} issued` }
    : null;

  return (
    <div className="w-full max-w-7xl p-4 sm:p-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <PageTitle icon="users">Users</PageTitle>
          <p className="mt-1 max-w-3xl text-sm text-[var(--ejo-text-muted)]">Everyone in your organisation{placement.branchLocked ? ' branch' : ''}, the branch and department they work in, and the roles that decide what they can see and do. People are emailed whenever their access changes; every change is in the audit trail.{isPlatformTeam ? ' As the platform team you can also grant the Master Administrator role.' : ''}</p>
        </div>
        <span className="flex flex-wrap items-start gap-2">
          <ExportAction kind="users" params={sp} />
          <a href="/users/new" className="inline-flex items-center gap-2 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-semibold text-white shadow-sm hover:opacity-95">
            <span aria-hidden="true" className="text-base leading-none">+</span> Add staff member
          </a>
        </span>
      </div>

      {notice ? <NoticeBox n={notice} /> : null}

      <div className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="People" value={counts.total} href="/users" />
        <Stat label="Active" value={counts.active} tone="var(--ejo-success-text)" href="/users?show=active" />
        <Stat label="Switched off" value={counts.off} tone={counts.off ? 'var(--ejo-text-muted)' : undefined} href="/users?show=off" />
        <Stat label="Not verified" value={counts.notVerified} tone={counts.notVerified ? 'var(--ejo-warning-text)' : undefined} href="/users?show=not-verified" />
        <Stat label="Without employee ID" value={counts.withoutId} tone={counts.withoutId ? 'var(--ejo-warning-text)' : undefined} href="/users?show=no-id" />
      </div>

      {/* Find people */}
      <form className="mt-6 flex flex-wrap items-end gap-3 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4" role="search">
        <div className="min-w-[14rem] flex-1">
          <label className={labelCls} htmlFor="q">Search</label>
          <LiveSearchInput id="q" name="q" defaultValue={q ?? ''} placeholder="Name, email or employee ID…" className={field} />
        </div>
        <div><label className={labelCls} htmlFor="show">Status</label>
          <select id="show" name="show" defaultValue={sp.show ?? ''} className={field}>
            <option value="">Everyone</option><option value="active">Active</option><option value="off">Switched off</option><option value="no-id">Without employee ID</option><option value="verified">Verified</option><option value="not-verified">Not verified</option>
          </select>
        </div>
        {placement.branchLocked || !featureOn('multiBranch') ? null : (
          <div><label className={labelCls} htmlFor="branch">Branch</label>
            <select id="branch" name="branch" defaultValue={sp.branch ?? ''} className={field}>
              <option value="">All branches</option>
              {placement.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </div>
        )}
        <div><label className={labelCls} htmlFor="department">Department</label>
          <select id="department" name="department" defaultValue={sp.department ?? ''} className={field}>
            <option value="">All departments</option>
            {placement.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </div>
        <div><label className={labelCls} htmlFor="role">Role</label>
          <select id="role" name="role" defaultValue={sp.role ?? ''} className={field}>
            <option value="">All roles</option>
            {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </div>
        <button type="submit" className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-4 py-2 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]">Apply</button>
        {filtered ? <a href="/users" className="px-1 py-2 text-sm text-[var(--ejo-text-muted)] hover:text-[var(--ejo-text)]">Clear</a> : null}
      </form>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-[var(--ejo-text-muted)]">{total} {total === 1 ? 'person' : 'people'}{filtered ? ' match' : ''}{total === 300 ? ' shown — search to narrow' : ''}</p>
        {counts.withoutId > 0 ? (
          <form action={assignMissingEmployeeIdsFormAction}>
            <input type="hidden" name="q" value={q ?? ''} />
            <SubmitButton label={`Issue employee IDs to ${counts.withoutId} ${counts.withoutId === 1 ? 'person' : 'people'} without one`} pendingLabel="Issuing…" className={ghost} />
          </form>
        ) : null}
      </div>

      {users.length === 0 ? (
        <div className="mt-3 rounded-[var(--ejo-radius-lg)] border border-dashed border-[var(--ejo-border)] p-10 text-center">
          <p className="text-sm font-medium text-[var(--ejo-text)]">{filtered ? 'Nobody matches those filters.' : 'No staff yet.'}</p>
          <p className="mt-1 text-sm text-[var(--ejo-text-muted)]">{filtered ? 'Try a different search, or clear the filters.' : <a href="/users/new" className="font-medium text-[var(--ejo-primary)] hover:underline">Add the first staff member</a>}</p>
        </div>
      ) : (
        <ul className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
          {users.map((u) => (
            <li key={u.id} className={`flex min-w-0 flex-col rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 transition-shadow hover:shadow-md ${u.isActive ? '' : 'border-dashed'}`} aria-label={u.fullName}>
              <div className="flex items-start gap-3">
                <Avatar name={u.fullName} size={48} active={u.isActive} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-[var(--ejo-text)]">{u.fullName}{u.id === me ? <span className="ml-1 text-[11px] font-normal text-[var(--ejo-text-muted)]">(you)</span> : null}</p>
                  <p className="truncate text-xs text-[var(--ejo-text-muted)]">{u.hasLogin ? u.email : [u.email, u.phone].filter(Boolean).join(' · ') || 'Staff record'}</p>
                  {u.companyEmail ? <p className="truncate text-xs text-[var(--ejo-text-muted)]" title="Company email">Company email: {u.companyEmail}</p> : null}
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    {u.employeeId ? <span className={`${chip} bg-[var(--ejo-bg)] font-mono text-[var(--ejo-text)]`} title="Employee ID">{u.employeeId}</span> : <span className={`${chip} bg-[var(--ejo-warning)]/15 text-[var(--ejo-warning)]`}>No employee ID</span>}
                    <span className={`${chip} ${u.isActive ? 'bg-[var(--ejo-success)]/15 text-[var(--ejo-success)]' : 'bg-[var(--ejo-text-muted)]/10 text-[var(--ejo-text-muted)]'}`}>{u.isActive ? 'Active' : 'Switched off'}</span>
                    <span className={`${chip} ${u.verification.label === 'Verified' ? 'bg-[var(--ejo-success)]/15 text-[var(--ejo-success)]' : 'bg-[var(--ejo-warning)]/15 text-[var(--ejo-warning)]'}`} title={u.verification.hint} data-testid="staff-verification">{u.verification.label}</span>
                    {u.hasLogin ? null : <span className={`${chip} bg-[var(--ejo-bg)] text-[var(--ejo-text-muted)]`} data-testid="no-login">No login</span>}
                    {u.accessGrants.map((g) => (g in ACCESS_GRANTS ? <span key={g} className={`${chip} bg-[var(--ejo-primary)]/10 text-[var(--ejo-primary)]`}>{ACCESS_GRANTS[g as keyof typeof ACCESS_GRANTS].label}</span> : null))}
                  </div>
                  <p className="mt-1.5 truncate text-xs text-[var(--ejo-text-muted)]">{(featureOn('multiBranch') ? [u.jobTitle, u.branch, u.department] : [u.jobTitle, u.department]).filter(Boolean).join(' · ') || 'No department set'}</p>
                  {u.verification.label === 'Not verified' ? <p className="mt-1 text-[11px] text-[var(--ejo-text-muted)]">{u.verification.hint}</p> : null}
                </div>
              </div>

              <div className="mt-3 border-t border-[var(--ejo-border)] pt-3">
                <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--ejo-text-muted)]">Roles</p>
                <div className="flex flex-wrap items-center gap-1.5">
                  {u.roles.length === 0 ? <span className="text-xs text-[var(--ejo-warning-text)]" data-testid="role-not-set">{ROLE_NOT_SET} below.</span> : null}
                  {u.roles.map((r) => (
                    u.id === me || (r.isPlatform && !isPlatformTeam) ? (
                      <span key={r.id} className={`${chip} ${r.isPlatform ? 'bg-[var(--ejo-primary)] text-white' : 'bg-[var(--ejo-bg)] text-[var(--ejo-text)]'}`}>{r.isPlatform ? `Platform team — ${r.name}` : r.name}</span>
                    ) : (
                      <form key={r.id} action={removeRoleFormAction} className={`${chip} ${r.isPlatform ? 'bg-[var(--ejo-primary)] text-white' : 'bg-[var(--ejo-primary)]/10 text-[var(--ejo-primary)]'}`}>
                        <input type="hidden" name="userId" value={u.id} /><input type="hidden" name="roleId" value={r.id} /><input type="hidden" name="q" value={q ?? ''} />
                        {r.isPlatform ? `Platform team — ${r.name}` : r.name}
                        <SubmitButton label="×" pendingLabel="…" className="ml-0.5 rounded-full px-1 leading-none hover:bg-[var(--ejo-primary)]/20" ariaLabel={`Remove the role ${r.name} from ${u.fullName}`} />
                      </form>
                    )
                  ))}
                </div>
                {u.id !== me ? (
                  <form action={assignRoleFormAction} className="mt-2 flex items-center gap-1.5">
                    <input type="hidden" name="userId" value={u.id} /><input type="hidden" name="q" value={q ?? ''} />
                    <FilterSelect name="roleId" required ariaLabel={`Give ${u.fullName} a role`} placeholder="Give a role…" className="min-w-0 flex-1" options={roles.filter((r) => !u.roles.some((x) => x.id === r.id)).map((r) => ({ value: r.id, label: r.isPlatform ? `${r.name} (platform team)` : r.name }))} />
                    <SubmitButton label="Give" pendingLabel="…" className={ghost} />
                  </form>
                ) : <p className="mt-2 text-[11px] text-[var(--ejo-text-muted)]">Your own roles are changed by another administrator.</p>}
              </div>

              {u.id !== me ? (
                <details className="mt-auto pt-3">
                  <summary className="cursor-pointer text-[11px] font-medium text-[var(--ejo-text-muted)] hover:text-[var(--ejo-text)]">More actions…</summary>
                  <div className="mt-2 space-y-2">
                    {!u.hasLogin ? (
                      <form action={giveStaffLoginFormAction} className="space-y-1.5 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-primary)]/30 p-2">
                        <input type="hidden" name="userId" value={u.id} /><input type="hidden" name="q" value={q ?? ''} />
                        <p className="text-[11px] text-[var(--ejo-text-muted)]">Add their email to send the invitation. Once they set their password they are Verified; their past records stay theirs.</p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <input name="email" type="email" required maxLength={200} autoComplete="off" defaultValue={u.email} aria-label={`Email for ${u.fullName}'s login`} placeholder="Their email" className="min-w-0 flex-1 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-2 py-1 text-xs" />
                          <SubmitButton label="Give this person a login" pendingLabel="…" className={ghost} />
                        </div>
                      </form>
                    ) : null}
                    <form action={setStaffDetailsFormAction} className="grid gap-1.5 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] p-2" data-testid="staff-details">
                      <input type="hidden" name="userId" value={u.id} /><input type="hidden" name="q" value={q ?? ''} />
                      <p className="text-[11px] font-semibold text-[var(--ejo-text)]">Details</p>
                      <label className="block min-w-0 text-[11px] font-medium text-[var(--ejo-text-muted)]">Full name<input name="fullName" required minLength={2} maxLength={120} defaultValue={u.fullName} aria-label={`Full name of ${u.fullName}`} placeholder="Full name" className={smallField} /></label>
                      <label className="block min-w-0 text-[11px] font-medium text-[var(--ejo-text-muted)]">Job title<input name="jobTitle" maxLength={120} defaultValue={u.jobTitle ?? ''} aria-label={`Job title of ${u.fullName}`} placeholder="e.g. Panel beater" className={smallField} /></label>
                      <label className="block min-w-0 text-[11px] font-medium text-[var(--ejo-text-muted)]">Phone<input name="phone" type="tel" maxLength={40} defaultValue={u.phone ?? ''} aria-label={`Phone of ${u.fullName}`} placeholder="Phone" className={smallField} /></label>
                      <label className="block min-w-0 text-[11px] font-medium text-[var(--ejo-text-muted)]">Second phone<input name="secondPhone" type="tel" maxLength={40} defaultValue={u.secondPhone ?? ''} aria-label={`Second phone of ${u.fullName}`} placeholder="Second phone" className={smallField} /></label>
                      <label className="block min-w-0 text-[11px] font-medium text-[var(--ejo-text-muted)]">Address<input name="address" maxLength={300} defaultValue={u.address ?? ''} aria-label={`Address of ${u.fullName}`} placeholder="Address" className={smallField} /></label>
                      <SubmitButton label="Save details" pendingLabel="…" className={ghost} />
                    </form>
                    <form action={setStaffDepartmentFormAction} className="flex flex-wrap items-center gap-1.5">
                      <input type="hidden" name="userId" value={u.id} /><input type="hidden" name="q" value={q ?? ''} />
                      <select name="departmentId" defaultValue={u.departmentId ?? ''} aria-label={`Department for ${u.fullName}`} className="min-w-0 flex-1 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-2 py-1 text-xs">
                        <option value="">No department</option>
                        {placement.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                      </select>
                      <SubmitButton label="Save department" pendingLabel="…" className={ghost} />
                    </form>
                    {isMd ? (
                      <form action={setAccessGrantsFormAction} className="space-y-1 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] p-2" data-testid="extra-access">
                        <input type="hidden" name="userId" value={u.id} /><input type="hidden" name="q" value={q ?? ''} />
                        <p className="text-[11px] font-semibold text-[var(--ejo-text)]">Extra access (the MD grants)</p>
                        {ACCESS_GRANT_KEYS.map((g) => (
                          <label key={g} className="flex items-start gap-2 text-xs text-[var(--ejo-text)]">
                            <input type="checkbox" name="grant" value={g} defaultChecked={u.accessGrants.includes(g)} className="mt-0.5 h-4 w-4 accent-[var(--ejo-primary)]" />
                            <span>{ACCESS_GRANTS[g].label}<span className="block text-[11px] text-[var(--ejo-text-muted)]">{ACCESS_GRANTS[g].hint}</span></span>
                          </label>
                        ))}
                        <SubmitButton label="Save extra access" pendingLabel="…" className={ghost} />
                      </form>
                    ) : null}
                    <form action={setCompanyEmailFormAction} className="flex flex-wrap items-center gap-1.5">
                      <input type="hidden" name="userId" value={u.id} /><input type="hidden" name="q" value={q ?? ''} />
                      <input name="companyEmail" type="email" maxLength={200} autoComplete="off" defaultValue={u.companyEmail ?? ''} aria-label={`Company email for ${u.fullName}`} placeholder="Company email (e.g. frontdesk@company.com)" className="min-w-0 flex-1 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-2 py-1 text-xs" />
                      <SubmitButton label="Save email" pendingLabel="…" className={ghost} />
                    </form>
                    {u.isActive && u.neverSignedIn && !u.roles.some((r) => r.isPlatform) ? <StaffLinkButton userId={u.id} name={u.fullName} className={ghost} /> : null}
                    {u.isActive && u.hasLogin ? (
                      <div className="flex flex-wrap items-start gap-1.5" data-testid="set-password-ways">
                        <form action={resendWelcomeFormAction}>
                          <input type="hidden" name="userId" value={u.id} /><input type="hidden" name="q" value={q ?? ''} />
                          <SubmitButton label="Send the welcome email again" pendingLabel="Sending…" className={ghost} />
                        </form>
                        {/* Stage 7: the same set-password link, on WhatsApp (to the phone on their record). */}
                        {u.phone || u.secondPhone ? <WhatsAppSendButton prepare={{ staff: { userId: u.id } }} label="Send the link on WhatsApp" testId="staff-link-whatsapp" /> : null}
                      </div>
                    ) : null}
                    <form action={setStaffActiveFormAction} className="flex flex-wrap items-center gap-1.5">
                      <input type="hidden" name="userId" value={u.id} /><input type="hidden" name="active" value={u.isActive ? 'false' : 'true'} /><input type="hidden" name="q" value={q ?? ''} />
                      <input name="reason" required={u.isActive} minLength={u.isActive ? 3 : 0} maxLength={200} aria-label={u.isActive ? 'Reason for switching off' : 'Note'} placeholder={u.isActive ? 'Reason (e.g. left the company)' : 'Note (optional)'} className="min-w-0 flex-1 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-2 py-1 text-xs text-[var(--ejo-text)]" />
                      <SubmitButton label={u.isActive ? 'Switch off and sign out' : 'Switch on'} pendingLabel="…" className={`rounded-[var(--ejo-radius-md)] border px-2 py-1 text-xs font-medium ${u.isActive ? 'border-[var(--ejo-error)]/40 text-[var(--ejo-error)]' : 'border-[var(--ejo-success)]/40 text-[var(--ejo-success)]'}`} />
                    </form>
                    {isMd && u.id !== me && !u.roles.some((r) => r.isPlatform) ? (
                      <form action={deleteStaffFormAction} className="mt-1 space-y-1.5 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-error)]/30 p-2">
                        <input type="hidden" name="userId" value={u.id} /><input type="hidden" name="q" value={q ?? ''} />
                        <p className="text-[11px] text-[var(--ejo-text-muted)]">Delete this staff member (the MD only). The account is switched off and goes to the Recycle bin, where it can be restored. Their name stays on the work they did.</p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <input name="reason" required minLength={3} maxLength={300} autoComplete="off" aria-label={`Reason for deleting ${u.fullName}`} placeholder="Reason" className="min-w-0 flex-1 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-2 py-1 text-xs" />
                          <SubmitButton label="Delete" ariaLabel={`Delete ${u.fullName}`} pendingLabel="Deleting…" className="rounded-[var(--ejo-radius-md)] bg-[var(--ejo-error)] px-2 py-1 text-xs font-semibold text-white" />
                        </div>
                      </form>
                    ) : null}
                  </div>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <ListPager basePath="/users" params={{ q, show: sp.show, branch: sp.branch, role: sp.role, department: sp.department }} paging={paging} total={total} noun="people" testId="users-pager" />
    </div>
  );
}
