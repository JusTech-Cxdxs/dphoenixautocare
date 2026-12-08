'use server';

import { redirect } from 'next/navigation';
import { friendlyError } from '@/lib/errors';
import { assignRole, removeRole, createStaffMember, setStaffActive, resendWelcomeEmail, assignMissingEmployeeIds, deleteStaffToBin, setCompanyEmail, giveStaffLogin, setStaffDepartment, setAccessGrants, setStaffDetails, issueStaffSetPasswordLink } from './users-admin';

function back(formData: FormData, error: string, status = 'saved') {
  const q = String(formData.get('q') ?? '');
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  params.set(error ? 'error' : 'status', error || status);
  redirect(`/users?${params.toString()}`);
}

export async function assignRoleFormAction(formData: FormData): Promise<void> {
  let error = '';
  try { await assignRole(String(formData.get('userId') ?? ''), String(formData.get('roleId') ?? '')); } catch (err) { error = friendlyError(err, 'Could not give the role.', 'users-admin-form-handlers'); }
  back(formData, error);
}

export async function removeRoleFormAction(formData: FormData): Promise<void> {
  let error = '';
  try { await removeRole(String(formData.get('userId') ?? ''), String(formData.get('roleId') ?? '')); } catch (err) { error = friendlyError(err, 'Could not remove the role.', 'users-admin-form-handlers'); }
  back(formData, error);
}

export async function createStaffMemberFormAction(formData: FormData): Promise<void> {
  const v = (k: string) => String(formData.get(k) ?? '').trim();
  let error = '';
  let sent = true;
  let employeeId = '';
  try {
    const r = await createStaffMember({ fullName: v('fullName'), email: v('email') || undefined, companyEmail: v('companyEmail') || undefined, phone: v('phone') || undefined, secondPhone: v('secondPhone') || undefined, address: v('address') || undefined, jobTitle: v('jobTitle') || undefined, branchId: v('branchId') || undefined, departmentId: v('departmentId') || undefined, roleId: v('roleId') || undefined, giveLogin: formData.get('giveLogin') !== 'off' && Boolean(v('email')) });
    sent = r.emailSent;
    employeeId = r.employeeId;
  } catch (err) {
    error = friendlyError(err, 'Could not add the person.', 'users-admin-form-handlers');
  }
  if (error) back(formData, error);
  redirect(`/users?q=${encodeURIComponent(v('email'))}&status=${sent ? 'added' : 'added_no_email'}&id=${encodeURIComponent(employeeId)}`);
}

export async function setStaffActiveFormAction(formData: FormData): Promise<void> {
  let error = '';
  try {
    await setStaffActive(String(formData.get('userId') ?? ''), formData.get('active') === 'true', String(formData.get('reason') ?? ''));
  } catch (err) {
    error = friendlyError(err, 'Could not change the account.', 'users-admin-form-handlers');
  }
  back(formData, error);
}

export async function resendWelcomeFormAction(formData: FormData): Promise<void> {
  let error = '';
  let sent = false;
  try { sent = await resendWelcomeEmail(String(formData.get('userId') ?? '')); } catch (err) { error = friendlyError(err, 'Could not send the welcome email.', 'users-admin-form-handlers'); }
  back(formData, error, sent ? 'welcome_sent' : 'welcome_failed');
}

export async function assignMissingEmployeeIdsFormAction(formData: FormData): Promise<void> {
  let error = '';
  let n = 0;
  try { n = await assignMissingEmployeeIds(); } catch (err) { error = friendlyError(err, 'Could not issue the employee IDs.', 'users-admin-form-handlers'); }
  back(formData, error, `ids_${n}`);
}

/** `link` only right after adding a person with "Show me a set-password link now": shown once, never put in the address or stored. */
export type AddStaffState = { error: string | null; values: Record<string, string>; link?: string; hours?: number; name?: string; employeeId?: string };

/** The Add-staff form keeps what was typed when something is wrong (useActionState). */
export async function addStaffMemberAction(_prev: AddStaffState, formData: FormData): Promise<AddStaffState> {
  const v = (k: string) => String(formData.get(k) ?? '').trim();
  // An email means an invitation (a login); without one, a staff record only.
  const giveLogin = Boolean(v('email'));
  // With a login: email the invitation (the default), or show a one-time set-password link now (no email needed).
  const showLink = giveLogin && v('passwordBy') === 'link';
  const values = { fullName: v('fullName'), email: v('email'), companyEmail: v('companyEmail'), phone: v('phone'), secondPhone: v('secondPhone'), address: v('address'), jobTitle: v('jobTitle'), branchId: v('branchId'), departmentId: v('departmentId'), roleId: v('roleId'), passwordBy: showLink ? 'link' : 'email' };
  let sent = true;
  let employeeId = '';
  try {
    const r = await createStaffMember({ fullName: values.fullName, email: values.email || undefined, companyEmail: values.companyEmail || undefined, phone: values.phone || undefined, secondPhone: values.secondPhone || undefined, address: values.address || undefined, jobTitle: values.jobTitle || undefined, branchId: v('branchId') || undefined, departmentId: v('departmentId') || undefined, roleId: v('roleId') || undefined, giveLogin, showLink });
    sent = r.emailSent;
    employeeId = r.employeeId;
    // The link goes back to this screen only (never a redirect address, which would keep it in the history and logs).
    if (r.setPasswordLink) return { error: null, values: {}, link: r.setPasswordLink, hours: r.linkHours, name: values.fullName, employeeId };
  } catch (err) {
    return { error: friendlyError(err, 'Could not add the person.', 'users-admin-form-handlers'), values };
  }
  const status = !giveLogin ? 'added_record' : sent ? 'added' : 'added_no_email';
  redirect(`/users?q=${encodeURIComponent(giveLogin ? values.email.toLowerCase() : values.fullName)}&status=${status}&id=${encodeURIComponent(employeeId)}`);
}

export async function deleteStaffFormAction(formData: FormData): Promise<void> {
  let error = '';
  try {
    await deleteStaffToBin(String(formData.get('userId') ?? ''), String(formData.get('reason') ?? ''));
  } catch (err) {
    error = friendlyError(err, 'Could not delete the account.', 'users-admin-form-handlers');
  }
  back(formData, error, 'deleted');
}

export async function setCompanyEmailFormAction(formData: FormData): Promise<void> {
  let error = '';
  try { await setCompanyEmail(String(formData.get('userId') ?? ''), String(formData.get('companyEmail') ?? '')); } catch (err) { error = friendlyError(err, 'Could not save the company email.', 'users-admin-form-handlers'); }
  back(formData, error, 'company_email_saved');
}

export async function giveStaffLoginFormAction(formData: FormData): Promise<void> {
  let error = '';
  let sent = false;
  try { sent = (await giveStaffLogin(String(formData.get('userId') ?? ''), String(formData.get('email') ?? ''))).emailSent; } catch (err) { error = friendlyError(err, 'Could not give the login.', 'users-admin-form-handlers'); }
  back(formData, error, sent ? 'login_given' : 'login_given_no_email');
}

export async function setStaffDepartmentFormAction(formData: FormData): Promise<void> {
  let error = '';
  try { await setStaffDepartment(String(formData.get('userId') ?? ''), String(formData.get('departmentId') ?? '') || null); } catch (err) { error = friendlyError(err, 'Could not change the department.', 'users-admin-form-handlers'); }
  back(formData, error, 'department_saved');
}

export async function setAccessGrantsFormAction(formData: FormData): Promise<void> {
  let error = '';
  try { await setAccessGrants(String(formData.get('userId') ?? ''), formData.getAll('grant').map(String)); } catch (err) { error = friendlyError(err, 'Could not save the extra access.', 'users-admin-form-handlers'); }
  back(formData, error, 'access_saved');
}

export async function setStaffDetailsFormAction(formData: FormData): Promise<void> {
  const v = (k: string) => String(formData.get(k) ?? '');
  let error = '';
  try {
    await setStaffDetails(v('userId'), { fullName: v('fullName'), phone: v('phone'), secondPhone: v('secondPhone'), address: v('address'), jobTitle: v('jobTitle') });
  } catch (err) {
    error = friendlyError(err, 'Could not save the details.', 'users-admin-form-handlers');
  }
  back(formData, error, 'details_saved');
}

export type StaffLinkState = { error: string | null; link?: string; hours?: number; name?: string };

/** Users → a person's card → "Get a new set-password link" (useActionState): the link comes back to the card once. */
export async function staffSetPasswordLinkAction(_prev: StaffLinkState, formData: FormData): Promise<StaffLinkState> {
  try {
    const r = await issueStaffSetPasswordLink(String(formData.get('userId') ?? ''));
    return { error: null, link: r.link, hours: r.hours, name: r.name };
  } catch (err) {
    return { error: friendlyError(err, 'Could not make a new link.', 'users-admin-form-handlers') };
  }
}
