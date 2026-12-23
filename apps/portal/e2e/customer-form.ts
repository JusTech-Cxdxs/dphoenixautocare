import type { Locator } from '@playwright/test';

/**
 * Fills the one customer form (Individual or Fleet first), whichever page it is on:
 * the CRM's "Register a customer", the Workshop's Customers page or the quick check-in.
 * Only what is given is typed; email and address are optional on the form.
 */
export async function fillCustomer(
  form: Locator,
  c: { kind?: 'individual' | 'fleet'; title?: string; name: string; contactTitle?: string; contactName?: string; phone: string; email?: string; address?: string; isPrivate?: boolean },
): Promise<void> {
  await form.getByTestId(c.kind === 'fleet' ? 'customer-kind-fleet' : 'customer-kind-individual').check({ force: true });
  if (c.kind === 'fleet') {
    await form.locator('input[name="fullName"]').fill(c.name);
    if (c.contactTitle) await form.locator('input[name="contactTitle"]').fill(c.contactTitle);
    await form.locator('input[name="contactName"]').fill(c.contactName ?? 'Contact Person');
  } else {
    if (c.title) await form.locator('input[name="title"]').fill(c.title);
    await form.locator('input[name="fullName"]').fill(c.name);
  }
  await form.locator('input[name="phone"]').fill(c.phone);
  if (c.email) await form.locator('input[name="email"]').fill(c.email);
  if (c.address) {
    const more = form.locator('details').filter({ hasText: 'More details' });
    if (!(await more.evaluate((d) => (d as HTMLDetailsElement).open))) await more.locator('summary').click();
    await form.locator('input[name="address"]').fill(c.address);
  }
  if (c.isPrivate) await form.getByTestId('private-customer').check();
}
