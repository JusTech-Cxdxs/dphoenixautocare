'use server';

import { friendlyError } from '@/lib/errors';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { updateBillingSettings, updateOrganisation, updateVehicleNumberPrefix, updateWorkshopRules } from './organisation';

function str(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === 'string' ? value.trim() : '';
}

function strList(formData: FormData, key: string): string[] {
  return formData
    .getAll(key)
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim())
    .filter(Boolean);
}

export async function updateOrganisationFormAction(formData: FormData) {
  const organisationId = str(formData, 'organisationId');
  try {
    await updateOrganisation(organisationId, {
      name: str(formData, 'name'),
      legalName: str(formData, 'legalName'),
      website: str(formData, 'website'),
      email: str(formData, 'email'),
      hotlines: strList(formData, 'hotlines'),
      hqAddress: str(formData, 'hqAddress'),
      poBox: str(formData, 'poBox'),
      rcNumber: str(formData, 'rcNumber'),
    });
  } catch (err) {
    const message = friendlyError(err, 'Could not update organisation details.', 'organisation-form-handlers');
    redirect(`/organisation?error=${encodeURIComponent(message)}`);
  }
  revalidatePath('/organisation');
  redirect('/organisation?status=updated');
}

export async function updateBillingSettingsFormAction(formData: FormData) {
  const organisationId = str(formData, 'organisationId');
  const threshold = str(formData, 'discountApprovalPercent');
  try {
    await updateBillingSettings(organisationId, {
      vatEnabled: formData.get('vatEnabled') === 'on',
      vatRate: Number(str(formData, 'vatRate') || '7.5'),
      vatNumber: str(formData, 'vatNumber'),
      discountApprovalPercent: threshold === '' ? null : Number(threshold),
      depositRequired: formData.get('depositRequired') === 'on',
      depositPercent: Number(str(formData, 'depositPercent') || '70'),
      invoiceWarrantyOn: formData.get('invoiceWarrantyOn') === 'on',
      invoiceWarrantyText: str(formData, 'invoiceWarrantyText'),
    });
  } catch (err) {
    const message = friendlyError(err, 'Could not update billing and tax settings.', 'organisation-form-handlers');
    redirect(`/organisation?editBilling=true&error=${encodeURIComponent(message)}`);
  }
  revalidatePath('/organisation');
  redirect('/organisation?status=billing-updated');
}

export async function updateWorkshopRulesFormAction(formData: FormData) {
  try {
    await updateWorkshopRules(str(formData, 'organisationId'), {
      estimateNeedsMdApproval: formData.get('estimateNeedsMdApproval') === 'on',
      frontDeskSeesMoney: formData.get('frontDeskSeesMoney') === 'on',
      frontDeskActsAsSupervisor: formData.get('frontDeskActsAsSupervisor') === 'on',
      qcBy: str(formData, 'qcBy') || undefined,
      customerHearsInternalSteps: formData.get('customerHearsInternalSteps') === 'on',
    });
  } catch (err) {
    const message = friendlyError(err, 'Could not save how the workshop runs.', 'organisation-form-handlers');
    redirect(`/organisation?error=${encodeURIComponent(message)}#how-the-workshop-runs`);
  }
  revalidatePath('/organisation');
  redirect('/organisation?status=rules-updated#how-the-workshop-runs');
}

export async function updateVehiclePrefixFormAction(formData: FormData) {
  try {
    await updateVehicleNumberPrefix(str(formData, 'organisationId'), str(formData, 'vehicleNumberPrefix'));
  } catch (err) {
    const message = friendlyError(err, 'Could not save the vehicle number prefix.', 'organisation-form-handlers');
    redirect(`/organisation?error=${encodeURIComponent(message)}#vehicle-numbers`);
  }
  revalidatePath('/organisation');
  redirect('/organisation?status=prefix-updated#vehicle-numbers');
}
