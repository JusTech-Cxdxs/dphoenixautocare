import { guardPage } from '@/lib/authz/server';
import { listStaffRecords } from '@/lib/actions/users-admin';
import { inviteStaffRecordFormAction, setStaffRecordDetailsFormAction } from '@/lib/actions/staff-records-form-handlers';
import { StaffRecordForm } from '@/components/StaffRecordForm';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { SubmitButton } from '@/components/SubmitButton';
import { PageHeader } from '@/components/ui';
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
export default async function StaffRecordsPage({ searchParams }: { searchParams: Promise<{ q?: string; status?: string; error?: string }> }) {
  await guardPage('staff.records.manage', '/workshop/staff');
  const sp = await searchParams;
  const q = (sp.q ?? '').slice(0, 80);
  const { staff, departments, technicianRole } = await listStaffRecords(q);
  const status = sp.status ? STATUS[sp.status] : undefined;
  return (
    <div className="w-full max-w-5xl p-4 pb-24 sm:p-8">
      <PageHeader icon="users" title="Staff records" back={{ href: '/workshop', label: 'Workshop' }} description="The workshop's people. Add someone with just a name: they can be chosen as technician, examiner or QC on any job. An email is only needed for a login." />
      {sp.error ? <div className="mb-4"><FormFeedbackBanner kind="error" message={sp.error} /></div> : null}
      {status ? <div className="mb-4"><FormFeedbackBanner kind={status.kind} message={status.text} /></div> : null}

      <section className={`${card} mb-6`}>
        <h2 className="mb-3 text-base font-semibold text-[var(--ejo-text)]">Add a staff record</h2>
        <StaffRecordForm departments={departments} technicianRole={technicianRole} />
      </section>

      <form className="mb-4 flex gap-2" role="search">
        <label htmlFor="staff-q" className="sr-only">Search staff</label>
        <input id="staff-q" name="q" defaultValue={q} placeholder="Search by name, phone or job title" className={`${small} min-h-11 flex-1`} />
        <button type="submit" className="min-h-11 rounded-full border border-[var(--ejo-border)] px-4 text-sm font-medium">Search</button>
      </form>

      {staff.length === 0 ? <p className="text-sm text-[var(--ejo-text-muted)]">{q ? 'Nobody matches that search.' : 'No staff yet.'}</p> : (
        <ul className="space-y-3" data-testid="staff-records">
          {staff.map((s) => (
            <li key={s.id} className={card} data-testid="staff-record">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-semibold text-[var(--ejo-text)]">{s.fullName}</p>
                  <p className="text-sm text-[var(--ejo-text-muted)]">{[s.jobTitle, s.department, s.phone].filter(Boolean).join(' · ') || 'No details yet'}</p>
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
                    <label className="block min-w-0 text-[11px] font-medium text-[var(--ejo-text-muted)]">Role / job title<input name="jobTitle" maxLength={120} defaultValue={s.jobTitle ?? ''} aria-label={`Job title of ${s.fullName}`} placeholder="Role / job title" className={small} /></label>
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
                  <form action={inviteStaffRecordFormAction} className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--ejo-border)] pt-3" data-testid="staff-record-invite">
                    <input type="hidden" name="userId" value={s.id} /><input type="hidden" name="q" value={q} />
                    <input name="email" type="email" required maxLength={200} aria-label={`Email for ${s.fullName}`} placeholder="Their email" className={`${small} flex-1`} />
                    <SubmitButton label="Send the invitation" pendingLabel="Sending…" className="min-h-11 rounded-full bg-[var(--ejo-primary)] px-4 text-sm font-semibold text-white" />
                  </form>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
