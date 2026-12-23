import { layoutGuardRoute } from '@/lib/authz/layout-guard';
import { listStaffRecords } from '@/lib/actions/users-admin';
import { inviteStaffRecordFormAction, setStaffRecordDetailsFormAction } from '@/lib/actions/staff-records-form-handlers';
import { StaffRecordForm } from '@/components/StaffRecordForm';
import { LOGIN_ROLES_WITHOUT_PEOPLE_MANAGEMENT } from '@/lib/staff-roles';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { SubmitButton } from '@/components/SubmitButton';
import { LiveSearchInput } from '@/components/LiveSearchInput';
import { PageHeader } from '@/components/ui';
import { ListPager } from '@/components/ListPager';
import { readPaging } from '@/lib/list-paging';
import { ROLE_NOT_SET } from '@/lib/staff-roles';
import { WhatsAppSendButton } from '@/components/WhatsAppSendButton';

export const metadata = { title: 'Staff records' };

const card = 'rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-5';
const small = 'min-h-10 min-w-0 w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-2 py-1.5 text-sm';
const chip = 'inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold';

const STATUS: Record<string, { kind: 'success' | 'warning'; text: string }> = {
  record_added: { kind: 'success', text: 'Staff record added. Not verified: no login and no emails. They can be chosen on any job now.' },
  record_invited: { kind: 'success', text: 'Invitation sent. Once they set their password they are Verified. To send the same link on WhatsApp, use “Send the link on WhatsApp” on their card.' },
  record_invite_failed: { kind: 'warning', text: 'Saved, but the invitation email was not sent. The MD can send it again from Users.' },
  record_saved: { kind: 'success', text: 'Details saved.' },
};

/**
 * Workshop → Staff records, for the Front Desk (and the MD): the workshop's
 * people, a record added with only a name, details corrected, and an email
 * added later to send the invitation. Roles, switching off and deleting stay
 * with the MD on Users.
 */
export default async function StaffRecordsPage({ searchParams }: { searchParams: Promise<{ q?: string; status?: string; error?: string; page?: string; size?: string }> }) {
  const refused = await layoutGuardRoute('/workshop/staff');
  if (refused) return refused;
  const sp = await searchParams;
  const q = (sp.q ?? '').slice(0, 80);
  // One page at a time (25 or 50 people), read from the database with the real total; the page and the search stay in the address.
  const { staff, departments, roles, managesPeople, total, paging: pagingOrNull } = await listStaffRecords(q, readPaging(sp));
  const paging = pagingOrNull ?? readPaging(sp);
  const status = sp.status ? STATUS[sp.status] : undefined;
  return (
    <div className="w-full max-w-5xl p-4 pb-24 sm:p-8">
      <PageHeader icon="users" title="Staff records" back={{ href: '/workshop', label: 'Workshop' }} description="The workshop's people. Add someone with a name and their role: a Technician is offered as the technician on job cards, and anyone can be chosen as examiner or QC. An email is only needed for a login." />
      {sp.error ? <div className="mb-4"><FormFeedbackBanner kind="error" message={sp.error} /></div> : null}
      {status ? <div className="mb-4"><FormFeedbackBanner kind={status.kind} message={status.text} /></div> : null}

      <section className={`${card} mb-6`}>
        <h2 className="mb-3 text-base font-semibold text-[var(--ejo-text)]">Add a staff record</h2>
        <StaffRecordForm departments={departments} roles={roles} loginRoles={managesPeople ? null : [...LOGIN_ROLES_WITHOUT_PEOPLE_MANAGEMENT]} />
      </section>

      <form className="mb-4 flex gap-2" role="search">
        <label htmlFor="staff-q" className="sr-only">Search staff</label>
        <LiveSearchInput id="staff-q" name="q" defaultValue={q} placeholder="Search by name, staff ID, phone or job title" className={`${small} min-h-11 flex-1`} />
        <button type="submit" className="min-h-11 rounded-full border border-[var(--ejo-border)] px-4 text-sm font-medium">Search</button>
      </form>

      {staff.length === 0 ? <p className="text-sm text-[var(--ejo-text-muted)]">{q ? 'Nobody matches that search.' : 'No staff yet.'}</p> : (
        <ul className="space-y-3" data-testid="staff-records">
          {staff.map((s) => (
            <li key={s.id} className={card} data-testid="staff-record">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-semibold text-[var(--ejo-text)] [overflow-wrap:anywhere]">{s.fullName}{s.jobTitle ? <span className="font-normal text-[var(--ejo-text-muted)]"> · {s.jobTitle}</span> : null}</p>
                  {s.employeeId ? <p className="text-xs text-[var(--ejo-text-muted)]" data-testid="staff-record-id">Staff ID {s.employeeId}</p> : null}
                  <p className="text-sm text-[var(--ejo-text)]" data-testid="staff-record-role-line">{s.roles.length ? s.roles.map((r) => r.name).join(', ') : <span className="font-medium text-[var(--ejo-warning-text)]">{ROLE_NOT_SET}</span>}</p>
                  <p className="text-sm text-[var(--ejo-text-muted)] [overflow-wrap:anywhere]">{[s.department, s.phone].filter(Boolean).join(' · ') || (s.jobTitle ? '' : 'No details yet')}</p>
                </div>
                <span className={`${chip} ${s.verification.label === 'Verified' ? 'bg-[var(--ejo-success)]/15 text-[var(--ejo-success)]' : 'bg-[var(--ejo-warning)]/15 text-[var(--ejo-warning)]'}`} title={s.verification.hint} data-testid="staff-verification">{s.verification.label}</span>
              </div>
              {s.hasLogin ? (
                <>
                  <p className="mt-2 text-xs text-[var(--ejo-text-muted)]">Has a login{s.email ? ` (${s.email})` : ''}. {s.verification.label === 'Verified' ? '' : `${s.verification.hint} `}The MD changes their details on Users.</p>
                  {/* Stage 7: invited but not set up yet: their set-password link (the same as the email) on WhatsApp. */}
                  {s.verification.label !== 'Verified' && (s.phone || s.secondPhone) ? (
                    <div className="mt-2"><WhatsAppSendButton prepare={{ staff: { userId: s.id } }} label="Send the link on WhatsApp" testId="staff-link-whatsapp" /></div>
                  ) : null}
                </>
              ) : (
                <details className="mt-3">
                  <summary className="cursor-pointer text-sm font-medium text-[var(--ejo-primary)]">Change details or send an invitation</summary>
                  <form action={setStaffRecordDetailsFormAction} className="mt-3 grid gap-2 sm:grid-cols-2" data-testid="staff-record-details">
                    <input type="hidden" name="userId" value={s.id} /><input type="hidden" name="q" value={q} />
                    <label className="block min-w-0 text-[11px] font-medium text-[var(--ejo-text-muted)]">Full name<input name="fullName" required minLength={2} maxLength={120} defaultValue={s.fullName} aria-label={`Full name of ${s.fullName}`} className={small} /></label>
                    {s.roleEditable ? (
                      <>
                      <label className="block min-w-0 text-[11px] font-medium text-[var(--ejo-text-muted)]">Role
                      <select name="roleId" defaultValue={s.roles[0]?.id ?? ''} aria-label={`Role of ${s.fullName}`} className={small}>
                        <option value="">{s.roles.length ? 'Keep as it is' : ROLE_NOT_SET}</option>
                        {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                      </select>
                      </label>
                      {roles.length > 1 ? (
                        <fieldset className="min-w-0 sm:col-span-2" data-testid="staff-record-also-roles">
                          <legend className="text-[11px] font-medium text-[var(--ejo-text-muted)]">Also does (tick every other job they do)</legend>
                          <div className="mt-1 flex flex-wrap gap-2">
                            {roles.map((r) => (
                              <label key={r.id} className="inline-flex min-h-11 items-center gap-2 rounded-full border border-[var(--ejo-border)] px-3 text-sm">
                                <input type="checkbox" name="roleIds" value={r.id} defaultChecked={s.roles.slice(1).some((h) => h.id === r.id)} aria-label={`${s.fullName} also does ${r.name}`} className="h-5 w-5" />
                                {r.name}
                              </label>
                            ))}
                          </div>
                        </fieldset>
                      ) : null}
                      </>
                    ) : <p className="text-[11px] text-[var(--ejo-text-muted)]">Role: {s.roles.map((r) => r.name).join(', ')} (changed by the MD on Users)</p>}
                    <label className="block min-w-0 text-[11px] font-medium text-[var(--ejo-text-muted)]">Job title<input name="jobTitle" maxLength={120} defaultValue={s.jobTitle ?? ''} aria-label={`Job title of ${s.fullName}`} placeholder="e.g. Panel beater" className={small} /></label>
                    <label className="block min-w-0 text-[11px] font-medium text-[var(--ejo-text-muted)]">Phone<input name="phone" type="tel" maxLength={40} defaultValue={s.phone ?? ''} aria-label={`Phone of ${s.fullName}`} placeholder="Phone" className={small} /></label>
                    <label className="block min-w-0 text-[11px] font-medium text-[var(--ejo-text-muted)]">Second phone<input name="secondPhone" type="tel" maxLength={40} defaultValue={s.secondPhone ?? ''} aria-label={`Second phone of ${s.fullName}`} placeholder="Second phone" className={small} /></label>
                    <label className="block min-w-0 text-[11px] font-medium text-[var(--ejo-text-muted)]">Address<input name="address" maxLength={300} defaultValue={s.address ?? ''} aria-label={`Address of ${s.fullName}`} placeholder="Address" className={small} /></label>
                    <label className="block min-w-0 text-[11px] font-medium text-[var(--ejo-text-muted)]">Department
                    <select name="departmentId" defaultValue={s.departmentId ?? ''} aria-label={`Department of ${s.fullName}`} className={small}>
                      <option value="">No department</option>
                      {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                    </select>
                    </label>
                    <div className="sm:col-span-2"><SubmitButton label="Save details" pendingLabel="Saving…" className="min-h-11 rounded-full border border-[var(--ejo-border)] px-4 text-sm font-semibold" /></div>
                  </form>
                  {s.loginRefusal ? (
                    <p className="mt-3 border-t border-[var(--ejo-border)] pt-3 text-xs text-[var(--ejo-text-muted)]" data-testid="staff-record-invite-md-only">{s.loginRefusal}</p>
                  ) : (
                    <form action={inviteStaffRecordFormAction} className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--ejo-border)] pt-3" data-testid="staff-record-invite">
                      <input type="hidden" name="userId" value={s.id} /><input type="hidden" name="q" value={q} />
                      <input name="email" type="email" required maxLength={200} aria-label={`Email for ${s.fullName}`} placeholder="Their email" className={`${small} flex-1`} />
                      <SubmitButton label="Send the invitation" pendingLabel="Sending…" className="min-h-11 rounded-full bg-[var(--ejo-primary)] px-4 text-sm font-semibold text-white" />
                    </form>
                  )}
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
      <ListPager basePath="/workshop/staff" params={{ q: q || undefined }} paging={paging} total={total} noun="people" testId="staff-pager" />
    </div>
  );
}
