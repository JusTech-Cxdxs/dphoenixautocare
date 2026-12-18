/**
 * The customer's three groups on an estimate, always in this order: Parts &
 * Services, Labour, Sundry. Any other kind of line (or one this edition does not
 * know) is Parts & Services.
 */
export const CUSTOMER_GROUPS = ['Parts & Services', 'Labour', 'Sundry'] as const;
export type CustomerGroupName = (typeof CUSTOMER_GROUPS)[number];

export const customerGroupOf = (type: string): CustomerGroupName => (type === 'LABOUR' ? 'Labour' : type === 'SUNDRY' ? 'Sundry' : 'Parts & Services');

/** The lines grouped in the customer's order, each group keeping the order its lines had (so a heading is never repeated). */
export function orderByCustomerGroup<T extends { type: string }>(lines: readonly T[]): T[] {
  return CUSTOMER_GROUPS.flatMap((g) => lines.filter((l) => customerGroupOf(l.type) === g));
}
