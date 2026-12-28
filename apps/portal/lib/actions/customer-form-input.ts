import type { CreateCustomerInput } from './workshop';
import type { SkipKind } from '@/lib/skips-core';

/** What a customer form sends: read the same way by the Customers form, the Workshop form and the quick check-in. */
export const CUSTOMER_FORM_KEYS = ['customerType', 'title', 'fullName', 'phone', 'altPhone', 'email', 'address', 'tags', 'contactTitle', 'contactName', 'contactPhone', 'isPrivate', 'whatsappOptIn'] as const;

export function customerFormValues(f: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of CUSTOMER_FORM_KEYS) out[k] = String(f.get(k) ?? '').trim();
  return out;
}

export function customerInputFrom(values: Record<string, string>, confirmed: SkipKind[] = []): CreateCustomerInput {
  const fleet = values.customerType === 'ORGANIZATION';
  return {
    customerType: fleet ? 'ORGANIZATION' : 'INDIVIDUAL',
    title: fleet ? undefined : values.title || undefined,
    fullName: values.fullName ?? '',
    phone: values.phone ?? '',
    altPhone: values.altPhone || undefined,
    email: values.email || undefined,
    address: values.address || undefined,
    tags: values.tags ? values.tags.split(',') : [],
    whatsappOptIn: values.whatsappOptIn === 'yes',
    isPrivate: values.isPrivate === 'yes',
    confirmed,
    contact: fleet ? { title: values.contactTitle || undefined, name: values.contactName || undefined, phone: values.contactPhone || values.phone || undefined } : undefined,
  };
}
