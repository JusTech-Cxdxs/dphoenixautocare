'use server';

import { redirect } from 'next/navigation';
import { friendlyError } from '@/lib/errors';
import { addStaffRecord, inviteStaffRecord, setStaffRecordDetails } from './users-admin';

function back(formData: FormData, error: string, status: string) {
  const params = new URLSearchParams();
  const q = String(formData.get('q') ?? '');
  if (q) params.set('q', q);
  params.set(error ? 'error' : 'status', error || status);
  redirect(`/workshop/staff?${params.toString()}`);
}

export type StaffRecordState = { error: string | null; values: Record<string, string> };

/** Workshop → Staff records: add a person. What was typed stays when something is wrong. */
export async function addStaffRecordAction(_prev: StaffRecordState, formData: FormData): Promise<StaffRecordState> {
  const v = (k: string) => String(formData.get(k) ?? '').trim();
  // Every role ticked (a person may do more than one job); the older single "roleId" still works.
  const roleIds = [formData.get('roleId'), ...formData.getAll('roleIds')].map((x) => String(x ?? '').trim()).filter(Boolean);
  const values = { fullName: v('fullName'), phone: v('phone'), secondPhone: v('secondPhone'), address: v('address'), jobTitle: v('jobTitle'), departmentId: v('departmentId'), email: v('email'), roleIds: roleIds.join(',') };
  let r: { emailSent: boolean; login: boolean };
  try {
    r = await addStaffRecord({ fullName: values.fullName, phone: values.phone || undefined, secondPhone: values.secondPhone || undefined, address: values.address || undefined, jobTitle: values.jobTitle || undefined, departmentId: values.departmentId || undefined, email: values.email || undefined, roleIds });
  } catch (err) {
    return { error: friendlyError(err, 'Could not add the staff record.', 'staff-records-form-handlers'), values };
  }
  const status = !r.login ? 'record_added' : r.emailSent ? 'record_invited' : 'record_invite_failed';
  redirect(`/workshop/staff?q=${encodeURIComponent(values.fullName)}&status=${status}`);
}

export async function setStaffRecordDetailsFormAction(formData: FormData): Promise<void> {
  const v = (k: string) => String(formData.get(k) ?? '');
  let error = '';
  try {
    await setStaffRecordDetails(v('userId'), { fullName: v('fullName'), phone: v('phone'), secondPhone: v('secondPhone'), address: v('address'), jobTitle: v('jobTitle'), departmentId: v('departmentId') || null, roleIds: [formData.get('roleId'), ...formData.getAll('roleIds')].map((x) => String(x ?? '').trim()).filter(Boolean) });
  } catch (err) {
    error = friendlyError(err, 'Could not save the details.', 'staff-records-form-handlers');
  }
  back(formData, error, 'record_saved');
}

export async function inviteStaffRecordFormAction(formData: FormData): Promise<void> {
  let error = '';
  let sent = false;
  try { sent = (await inviteStaffRecord(String(formData.get('userId') ?? ''), String(formData.get('email') ?? ''))).emailSent; } catch (err) { error = friendlyError(err, 'Could not send the invitation.', 'staff-records-form-handlers'); }
  back(formData, error, sent ? 'record_invited' : 'record_invite_failed');
}
