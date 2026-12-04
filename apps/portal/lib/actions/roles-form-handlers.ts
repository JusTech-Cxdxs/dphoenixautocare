'use server';

import { redirect } from 'next/navigation';
import { friendlyError } from '@/lib/errors';
import { grantRolePermission, revokeRolePermission, setRoleInUse } from './roles';

/** Back to the role's own page (a role id is a cuid; anything else goes to the list). */
function back(formData: FormData, error: string): string {
  const id = String(formData.get('roleId') ?? '');
  const base = /^[a-z0-9]{8,40}$/i.test(id) ? `/roles/${id}` : '/roles';
  return `${base}${error ? `?edit=perms&error=${encodeURIComponent(error)}#perms` : '?status=saved#perms'}`;
}

export async function grantRolePermissionFormAction(formData: FormData): Promise<void> {
  let error = '';
  try { await grantRolePermission(String(formData.get('roleId') ?? ''), String(formData.get('key') ?? '')); } catch (err) { error = friendlyError(err, 'Could not add the permission.', 'roles-form-handlers'); }
  redirect(back(formData, error));
}

export async function revokeRolePermissionFormAction(formData: FormData): Promise<void> {
  let error = '';
  try { await revokeRolePermission(String(formData.get('roleId') ?? ''), String(formData.get('key') ?? '')); } catch (err) { error = friendlyError(err, 'Could not remove the permission.', 'roles-form-handlers'); }
  redirect(back(formData, error));
}

export async function setRoleInUseFormAction(formData: FormData): Promise<void> {
  const on = String(formData.get('on') ?? '') === 'true';
  let error = '';
  try { await setRoleInUse(String(formData.get('roleId') ?? ''), on); } catch (err) { error = friendlyError(err, on ? 'Could not switch the role on.' : 'Could not switch the role off.', 'roles-form-handlers'); }
  redirect(error ? `/roles?error=${encodeURIComponent(error)}#other-roles` : `/roles?status=${on ? 'role-on' : 'role-off'}#other-roles`);
}
