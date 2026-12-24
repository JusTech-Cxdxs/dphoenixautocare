'use client';

import { useActionState, useState } from 'react';
import { addStaffRecordAction, type StaffRecordState } from '@/lib/actions/staff-records-form-handlers';
import { SubmitButton } from '@/components/SubmitButton';

const field = 'min-h-11 w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
const lbl = 'mb-1 block text-sm font-medium text-[var(--ejo-text)]';

/**
 * Add a staff record: a name and the role, picked from the organisation's
 * switched-on roles (never typed; the job title is free text). The role
 * decides which pickers they appear in (Technician: the technician pickers).
 * What was typed stays when something is wrong.
 */
export function StaffRecordForm({ departments, roles, loginRoles }: { departments: { id: string; name: string }[]; roles: { id: string; name: string; slug: string }[]; loginRoles: string[] | null }) {
  const [state, action] = useActionState<StaffRecordState, FormData>(addStaffRecordAction, { error: null, values: {} });
  const val = (k: string) => state.values[k] ?? '';
  // With an email (a login), someone who does not manage people gives the Technician role only; the server checks it too.
  const [email, setEmail] = useState(val('email'));
  const before = val('roleIds').split(',').filter(Boolean);
  const [roleId, setRoleId] = useState(before[0] ?? '');
  // A person who does more than one job: the other roles they hold too (they may do what any of them allows).
  const [also, setAlso] = useState<string[]>(before.slice(1));
  const wantsLogin = email.trim() !== '';
  const loginOk = (slug: string) => !wantsLogin || loginRoles === null || loginRoles.includes(slug);
  const chosen = [roleId, ...also].map((id) => roles.find((r) => r.id === id)).find((r) => r && !loginOk(r.slug));
  return (
    <form action={action} autoComplete="off" className="grid gap-4 sm:grid-cols-2" data-testid="add-staff-record">
      <div><label className={lbl} htmlFor="sr-name">Full name <span className="text-[var(--ejo-error)]" aria-hidden="true">*</span></label><input id="sr-name" name="fullName" required minLength={2} maxLength={120} defaultValue={val('fullName')} key={`n-${val('fullName')}`} placeholder="First and last name" className={field} /></div>
      <div>
        <label className={lbl} htmlFor="sr-role">Role{roles.length ? <span className="text-[var(--ejo-error)]" aria-hidden="true"> *</span> : null}</label>
        <select id="sr-role" name="roleId" required={roles.length > 0} value={roleId} onChange={(e) => setRoleId(e.target.value)} className={field} data-testid="staff-record-role">
          <option value="">{roles.length ? 'Choose the role…' : 'No role to choose yet'}</option>
          {roles.map((r) => <option key={r.id} value={r.id} disabled={!loginOk(r.slug)}>{r.name}{loginOk(r.slug) ? '' : ' (no login: leave the email empty)'}</option>)}
        </select>
        <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">{roles.some((r) => r.slug === 'technician') ? 'Technician: offered as the technician on job cards.' : 'Technician not in the list? The MD switches it on: Roles → Other roles.'}</p>
      </div>
      {roles.length > 1 ? (
        <fieldset className="sm:col-span-2" data-testid="staff-record-also">
          <legend className={lbl}>Also does <span className="font-normal text-[var(--ejo-text-muted)]">(optional: tick every other job they do)</span></legend>
          <div className="flex flex-wrap gap-2">
            {roles.filter((r) => r.id !== roleId).map((r) => (
              <label key={r.id} className="inline-flex min-h-11 items-center gap-2 rounded-full border border-[var(--ejo-border)] px-3 text-sm has-[:checked]:border-[var(--ejo-primary)] has-[:checked]:bg-[var(--ejo-primary)]/10">
                <input type="checkbox" name="roleIds" value={r.id} checked={also.includes(r.id)} disabled={!loginOk(r.slug)} onChange={(e) => setAlso((xs) => (e.target.checked ? [...xs, r.id] : xs.filter((x) => x !== r.id)))} className="h-5 w-5" />
                {r.name}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      <div><label className={lbl} htmlFor="sr-title">Job title</label><input id="sr-title" name="jobTitle" maxLength={120} defaultValue={val('jobTitle')} key={`t-${val('jobTitle')}`} placeholder="e.g. Panel beater, Auto electrician" className={field} /></div>
      <div><label className={lbl} htmlFor="sr-phone">Phone</label><input id="sr-phone" name="phone" type="tel" maxLength={40} defaultValue={val('phone')} key={`p-${val('phone')}`} placeholder="e.g. 0803 000 0000" className={field} /></div>
      <div><label className={lbl} htmlFor="sr-phone2">Second phone</label><input id="sr-phone2" name="secondPhone" type="tel" maxLength={40} defaultValue={val('secondPhone')} key={`p2-${val('secondPhone')}`} placeholder="Optional" className={field} /></div>
      <div className="sm:col-span-2"><label className={lbl} htmlFor="sr-address">Address</label><input id="sr-address" name="address" maxLength={300} defaultValue={val('address')} key={`a-${val('address')}`} placeholder="Optional" className={field} /></div>
      <div>
        <label className={lbl} htmlFor="sr-dept">Department</label>
        <select id="sr-dept" name="departmentId" defaultValue={val('departmentId')} key={`d-${val('departmentId')}`} className={field}>
          <option value="">None</option>
          {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </div>
      <div>
        <label className={lbl} htmlFor="sr-email">Email <span className="font-normal text-[var(--ejo-text-muted)]">(optional)</span></label>
        <input id="sr-email" name="email" type="email" maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Leave blank for no login" className={field} />
        <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">Without an email: Not verified, no login, no emails. With one, they get an invitation, with the same role{loginRoles ? ' (a login: Technician only; the MD gives other roles a login under Users)' : ''}.</p>
        {chosen ? <p className="mt-1 text-xs font-medium text-[var(--ejo-warning-text)]" data-testid="staff-record-login-md-only">Only the MD can give a login with the {chosen.name} role — leave the email empty, or ask the MD to do it under Users.</p> : null}
      </div>
      {state.error ? <p role="alert" className="text-sm font-medium text-[var(--ejo-error)] sm:col-span-2">{state.error}</p> : null}
      <div className="sm:col-span-2"><SubmitButton label="Add the staff record" pendingLabel="Adding…" className="min-h-11 w-full rounded-full bg-[var(--ejo-primary)] px-5 text-sm font-semibold text-white sm:w-auto" /></div>
    </form>
  );
}
