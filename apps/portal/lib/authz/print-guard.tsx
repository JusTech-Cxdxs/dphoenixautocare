import type { ReactNode } from 'react';
import { AccessDeniedView } from '@/components/AccessDenied';
import { anyPageRefusal, pageRefusal } from './server';
import type { PermissionKey } from './catalogue';

/**
 * The guard of a printable page (/print/…): a person who may not have the
 * document gets "You don't have access to this page", never the document and
 * never "Page not found". Money documents (estimate, invoice, receipt, refund,
 * collection receipt, release) need `workshop.job_card.money`; a document with
 * the customer's phone or email shows them only with `workshop.customer.contact`.
 * Returns the refusal to render, or null.
 *
 *   const refused = await printGuard({ all: ['workshop.job_card.money'] }, '/print/invoices');
 *   if (refused) return refused;
 */
export async function printGuard(rule: { any?: PermissionKey[]; all?: PermissionKey[] }, where: string): Promise<ReactNode | null> {
  const area = (to: string) => new URL(to, 'https://x.invalid').searchParams.get('area');
  if (rule.any?.length) {
    const to = await anyPageRefusal(rule.any, where);
    if (to) return <AccessDeniedView area={area(to)} />;
  }
  for (const key of rule.all ?? []) {
    const to = await pageRefusal(key, where);
    if (to) return <AccessDeniedView area={area(to)} />;
  }
  return null;
}
