'use server';

import { revalidatePath } from 'next/cache';
import { throwIfRefused } from '@/lib/private-customers';
import { redirect } from 'next/navigation';
import { friendlyError } from '@/lib/errors';
import { findOrCreateCustomer } from './workshop';
import { customerFormValues, customerInputFrom } from './customer-form-input';
import { NeedsConfirmation, confirmedKinds, type StepWarning } from '@/lib/skips-core';
import {
  updateCustomer, setCustomerPortalAccess, sendCustomerSetPasswordLink, addCustomerAddress, updateCustomerAddress, removeCustomerAddress,
  addCustomerContact, updateCustomerContact, removeCustomerContact, addCustomerNote, setCustomerNotePinned, deleteCustomerNote, setCustomerCreditTerms, setCustomerPrivate, setPrivateReminders,
} from './crm';

/** <form action> wrappers for the Customers (CRM) pages. */

const str = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
const page = (id: string) => `/crm/customers/${encodeURIComponent(id)}`;

function back(path: string, err: unknown, fallback: string): never {
  redirect(`${path}${path.includes('?') ? '&' : '?'}error=${encodeURIComponent(friendlyError(err, fallback, 'crm-form-handlers'))}`);
}
function done(path: string, status: string): never {
  revalidatePath(path.split('?')[0]!);
  redirect(`${path}${path.includes('?') ? '&' : '?'}status=${status}`);
}

export type CustomerFormState = { error: string | null; values: Record<string, string>; warning?: StepWarning | null; confirmed?: string[] };

/** Register a customer — what was typed stays when something is wrong, and a warning is one tap ("Continue"). */
export async function registerCustomerAction(_prev: CustomerFormState, f: FormData): Promise<CustomerFormState> {
  const values = customerFormValues(f);
  const confirmed = confirmedKinds(f);
  let target = '';
  try {
    const r = await findOrCreateCustomer(customerInputFrom(values, confirmed));
    const status = r.wasExisting ? 'existing' : r.portal === 'no_email' ? 'registered_no_portal' : r.welcomeEmailSent ? 'registered' : 'registered_no_email';
    target = `${page(r.customer.id)}?status=${status}`;
  } catch (err) {
    if (err instanceof NeedsConfirmation) return { error: null, values, warning: err.warning, confirmed };
    return { error: friendlyError(err, 'Could not register the customer.', 'crm-form-handlers'), values, confirmed };
  }
  revalidatePath('/crm');
  revalidatePath('/workshop/customers');
  redirect(target);
}

/** Edit a customer — what was typed stays when something is wrong. */
export async function updateCustomerAction(_prev: CustomerFormState, f: FormData): Promise<CustomerFormState> {
  const id = str(f, 'customerId');
  const values = { title: str(f, 'title'), fullName: str(f, 'fullName'), customerType: str(f, 'customerType'), email: str(f, 'email'), phone: str(f, 'phone'), altPhone: str(f, 'altPhone'), address: str(f, 'address'), tags: str(f, 'tags'), notifyByEmail: str(f, 'notifyByEmail'), whatsappOptIn: str(f, 'whatsappOptIn'), companyName: str(f, 'companyName'), taxId: str(f, 'taxId') };
  let changed = 0;
  try {
    changed = (await updateCustomer({
      customerId: id, title: values.title, fullName: values.fullName, customerType: values.customerType === 'ORGANIZATION' ? 'ORGANIZATION' : 'INDIVIDUAL', email: values.email,
      phone: values.phone, altPhone: values.altPhone, address: values.address, tags: values.tags, notifyByEmail: values.notifyByEmail === 'yes',
      whatsappOptIn: values.whatsappOptIn === 'yes',
      companyName: values.companyName, taxId: values.taxId,
    })).changed;
  } catch (err) {
    return { error: friendlyError(err, 'Could not save the changes.', 'crm-form-handlers'), values };
  }
  revalidatePath(page(id));
  redirect(`${page(id)}?status=${changed ? 'saved' : 'unchanged'}`);
}

export async function setCustomerPortalAccessFormAction(f: FormData) {
  const id = str(f, 'customerId');
  const active = str(f, 'active') === 'true';
  try {
    await setCustomerPortalAccess(id, active, str(f, 'reason'));
  } catch (err) {
    back(page(id), err, 'Could not change their portal access.');
  }
  done(page(id), active ? 'access_on' : 'access_off');
}

export async function sendCustomerSetPasswordLinkFormAction(f: FormData) {
  const id = str(f, 'customerId');
  let status = 'link_sent';
  try {
    const r = throwIfRefused(await sendCustomerSetPasswordLink(id));
    if (!r.sent) status = 'link_failed';
  } catch (err) {
    back(page(id), err, 'Could not send the link.');
  }
  done(page(id), status);
}

const addressOf = (f: FormData) => ({ label: str(f, 'label'), line1: str(f, 'line1'), line2: str(f, 'line2'), city: str(f, 'city'), state: str(f, 'state'), country: str(f, 'country') });
const contactOf = (f: FormData) => ({ title: str(f, 'title'), name: str(f, 'name'), role: str(f, 'role'), phone: str(f, 'phone'), email: str(f, 'email') });

export async function customerAddressFormAction(f: FormData) {
  const id = str(f, 'customerId');
  const op = str(f, 'op');
  const path = `${page(id)}?tab=contacts`;
  try {
    if (op === 'add') await addCustomerAddress(id, addressOf(f));
    else if (op === 'update') await updateCustomerAddress(str(f, 'addressId'), addressOf(f));
    else if (op === 'remove') await removeCustomerAddress(str(f, 'addressId'));
    else throw new Error('Unknown action.');
  } catch (err) {
    back(path, err, 'Could not save the address.');
  }
  done(path, `address_${op}`);
}

export async function customerContactFormAction(f: FormData) {
  const id = str(f, 'customerId');
  const op = str(f, 'op');
  const path = `${page(id)}?tab=contacts`;
  try {
    if (op === 'add') await addCustomerContact(id, contactOf(f));
    else if (op === 'update') await updateCustomerContact(str(f, 'contactId'), contactOf(f));
    else if (op === 'remove') await removeCustomerContact(str(f, 'contactId'));
    else throw new Error('Unknown action.');
  } catch (err) {
    back(path, err, 'Could not save the contact person.');
  }
  done(path, `contact_${op}`);
}

export async function customerNoteFormAction(f: FormData) {
  const id = str(f, 'customerId');
  const op = str(f, 'op');
  const path = `${page(id)}?tab=notes`;
  try {
    if (op === 'add') await addCustomerNote(id, String(f.get('body') ?? ''), str(f, 'pinned') === 'yes');
    else if (op === 'pin' || op === 'unpin') await setCustomerNotePinned(str(f, 'noteId'), op === 'pin');
    else if (op === 'delete') await deleteCustomerNote(str(f, 'noteId'));
    else throw new Error('Unknown action.');
  } catch (err) {
    back(path, err, 'Could not save the note.');
  }
  done(path, `note_${op}`);
}

/**
 * Credit terms for an organisation customer: the MD alone (finance.credit_terms.set, an owner-only permission
 * no other role can be given; setCustomerCreditTerms refuses everyone else, Accounts, the Administrator and the
 * Manager included). The form is on the customer page and the fleet page, shown to the MD only.
 */
export async function customerCreditTermsFormAction(f: FormData): Promise<void> {
  const id = str(f, 'customerId');
  const remove = str(f, 'remove') === 'true';
  const days = str(f, 'paymentTermsDays');
  const limit = str(f, 'creditLimit').replace(/[,\s₦]/g, '');
  // Digits only: "1e2" or "0x1F" is not a number of days (Number() would read 100 and 31).
  const daysNumber = /^\d{1,3}$/.test(days) ? Number(days) : days === '' ? null : Number.NaN;
  const limitNumber = /^\d{1,12}(\.\d{1,2})?$/.test(limit) ? Number(limit) : limit === '' ? null : Number.NaN;
  // Saved from the customer page or the fleet page: back to whichever it was.
  const to = str(f, 'returnTo') === 'fleet' ? `/fleet/${encodeURIComponent(id)}` : page(id);
  try {
    await setCustomerCreditTerms(id, { paymentTermsDays: daysNumber, creditLimit: limitNumber, remove });
  } catch (err) {
    back(to, err, 'Could not save the credit terms.');
  }
  done(to, remove ? 'credit_removed' : 'credit_saved');
}

export async function setCustomerPrivateFormAction(f: FormData) {
  const id = str(f, 'customerId');
  const on = str(f, 'private') === 'true';
  try {
    await setCustomerPrivate(id, on);
  } catch (err) {
    back(page(id), err, 'Could not change this customer’s privacy.');
  }
  done(page(id), on ? 'made_private' : 'made_ordinary');
}

export async function setPrivateRemindersFormAction(f: FormData) {
  const id = str(f, 'customerId');
  const on = str(f, 'on') === 'true';
  try {
    await setPrivateReminders(id, on);
  } catch (err) {
    back(page(id), err, 'Could not change the service reminders.');
  }
  done(page(id), on ? 'reminders_on' : 'reminders_off');
}
