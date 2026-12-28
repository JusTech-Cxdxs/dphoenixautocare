'use server';

import { redirect } from 'next/navigation';
import { friendlyError } from '@/lib/errors';
import { grantRolePermission, revokeRolePermission, setContinueWithoutApproval, setDirectInvoice, setInvoiceRole, setRoleInUse } from './roles';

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

/** Stage 5: "Continue a job without the customer" switched for one role. */
export async function setContinueWithoutApprovalFormAction(formData: FormData): Promise<void> {
  const on = String(formData.get('on') ?? '') === 'true';
  let error = '';
  try { await setContinueWithoutApproval(String(formData.get('roleId') ?? ''), on); } catch (err) { error = friendlyError(err, 'Could not change it for this role.', 'roles-form-handlers'); }
  redirect(error ? `/roles?error=${encodeURIComponent(error)}#continue-without-approval` : `/roles?status=${on ? 'continue-on' : 'continue-off'}#continue-without-approval`);
}

/** Phase 5: "Direct invoice" switched for one role (the MD's). */
export async function setDirectInvoiceFormAction(formData: FormData): Promise<void> {
  const on = String(formData.get('on') ?? '') === 'true';
  let error = '';
  try { await setDirectInvoice(String(formData.get('roleId') ?? ''), on); } catch (err) { error = friendlyError(err, 'Could not change it for this role.', 'roles-form-handlers'); }
  redirect(error ? `/roles?error=${encodeURIComponent(error)}#direct-invoice` : `/roles?status=${on ? 'direct-on' : 'direct-off'}#direct-invoice`);
}

/** Stage 5: "Prepare and issue invoices" switched for one role. */
export async function setInvoiceRoleFormAction(formData: FormData): Promise<void> {
  const on = String(formData.get('on') ?? '') === 'true';
  let error = '';
  try { await setInvoiceRole(String(formData.get('roleId') ?? ''), on); } catch (err) { error = friendlyError(err, 'Could not change it for this role.', 'roles-form-handlers'); }
  redirect(error ? `/roles?error=${encodeURIComponent(error)}#invoice-roles` : `/roles?status=${on ? 'invoice-on' : 'invoice-off'}#invoice-roles`);
}
