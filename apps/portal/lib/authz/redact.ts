/**
 * What a person who may not see money or contact details is given: the data is cut where it is read,
 * so a page, a PDF or a message cannot show what the query never returned (the rule in
 * docs/ROLES_AND_ACCESS.md: if a person cannot see it, it is not sent).
 *
 * Pure functions, no database: the callers look up the two permissions
 * (`workshop.job_card.money`, `workshop.customer.contact`) and pass them in.
 */

type Priced = { unitPrice?: unknown; amount?: unknown; discountAmount?: unknown; [key: string]: unknown };

/** An estimate line without its figures. */
export function withoutLinePrices<T extends Priced>(line: T): T {
  const cut: Priced = { ...line, unitPrice: null, amount: null, discountAmount: null };
  // A matched Store part carries its selling price.
  if (cut.matchedPart && typeof cut.matchedPart === 'object') cut.matchedPart = { ...(cut.matchedPart as object), sellingPrice: null };
  return cut as T;
}

type EstimateLike = { discountAmount?: unknown; discountReason?: unknown; vatRate?: unknown; lineItems?: Priced[]; [key: string]: unknown };

/** An estimate with every price, the discount and the VAT cut. The lines stay, so the work can still be read. */
export function withoutEstimatePrices<T extends EstimateLike | null | undefined>(estimate: T): T {
  if (!estimate) return estimate;
  const cut: EstimateLike = { ...estimate, discountAmount: null, discountReason: null, vatRate: null };
  if (estimate.lineItems) cut.lineItems = estimate.lineItems.map(withoutLinePrices);
  return cut as T;
}

type CustomerLike = { phone?: unknown; altPhone?: unknown; email?: unknown; address?: unknown; [key: string]: unknown };

/** A customer with the phone numbers, email and address cut. */
export function withoutContact<T extends CustomerLike | null | undefined>(customer: T): T {
  if (!customer) return customer;
  return { ...customer, phone: null, altPhone: null, email: null, address: null } as T;
}

/** History entries that are about money alone: someone who may not see money is not shown they happened. */
const MONEY_ACTIONS = /^(payment\.|refund\.|invoice\.|credit\.|credit_note\.|estimate\.discount|estimate\.line_discount|estimate\.vat|estimate\.billed_to|job_card\.release_payment_override|job_card\.release_over_credit_limit)/;

/** The names under which a history entry keeps a figure. */
const MONEY_KEYS = new Set([
  'amount', 'total', 'totalPaid', 'unitPrice', 'price', 'estimatedAmount', 'disbursedAmount', 'balance', 'discount', 'discountAmount',
  'vat', 'vatAmount', 'subtotal', 'percentOfSubtotal', 'paid', 'owed', 'refunded', 'deposit', 'percentPaid', 'owedIncludingThis',
]);

/** A history entry's detail with every figure taken out, however deep it sits. */
export function withoutMoneyKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutMoneyKeys);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (!MONEY_KEYS.has(k)) out[k] = withoutMoneyKeys(v);
    return out;
  }
  return value;
}

/** A job's history for someone who may not see money: the money-only entries leave, the others lose their figures. */
export function historyWithoutMoney<T extends { action: string; metadata: unknown }>(entries: T[]): T[] {
  return entries.filter((e) => !MONEY_ACTIONS.test(e.action)).map((e) => ({ ...e, metadata: withoutMoneyKeys(e.metadata) }));
}
