/**
 * What the customer pays on a Job Card estimate, worked out once for every
 * screen, document, email and payment check in both apps (the staff portal
 * and the customer portal). Pure, with no imports, so either app and the
 * tests can load it on its own.
 *
 *   customer lines → each line's discount → subtotal → the whole-estimate
 *   discount → VAT on what is left (when the organisation charges VAT) → total
 *
 * Every step is in whole kobo (integer minor units), so the figures always
 * add up exactly however they are shown. Lines billed to warranty, goodwill
 * or the business are free to the customer: they count for nothing here and
 * their discounts are ignored. A discount never exceeds what it discounts.
 */

export type BillingLine = { amount: unknown; discountAmount?: unknown; billTo?: string | null };

/** The organisation's VAT switch and rate (7.5 = 7.5%). */
export type VatSetting = { vatEnabled: boolean; vatRate: unknown };

export type BillingLineFigures = {
  /** The line's own amount (quantity × unit price). */
  amount: number;
  /** Taken off this line (0 on a line the customer does not pay for). */
  discount: number;
  /** What the customer pays for the line before the estimate's discount and VAT. */
  net: number;
  /** false for warranty, goodwill and internal lines. */
  charged: boolean;
};

export type BillingTotals = {
  /** Customer lines at their full amounts. */
  gross: number;
  lineDiscounts: number;
  /** Customer lines after their own discounts. */
  subtotal: number;
  /** The whole-estimate discount, as applied (never above the subtotal). */
  discountAmount: number;
  /** subtotal − discountAmount: what VAT is charged on. */
  afterDiscount: number;
  /** The VAT rate applied: 0 when VAT is off. */
  vatRate: number;
  vatAmount: number;
  total: number;
  lines: BillingLineFigures[];
};

/** Money in whole kobo. Anything that is not a number counts as 0. */
export function toKobo(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

const naira = (kobo: number): number => kobo / 100;

/** A line the customer pays for (no bill-to on older data means the customer). */
export function isCustomerBilled(line: { billTo?: string | null }): boolean {
  return !line.billTo || line.billTo === 'CUSTOMER';
}

/** The one totals calculation (see the top of this file). */
export function billingTotals(input: { lines: readonly BillingLine[]; discountAmount?: unknown; vat?: VatSetting | null }): BillingTotals {
  let gross = 0;
  let lineDiscounts = 0;
  const lines = input.lines.map((l): BillingLineFigures => {
    const amount = Math.max(0, toKobo(l.amount));
    if (!isCustomerBilled(l)) return { amount: naira(amount), discount: 0, net: 0, charged: false };
    const discount = Math.min(amount, Math.max(0, toKobo(l.discountAmount)));
    gross += amount;
    lineDiscounts += discount;
    return { amount: naira(amount), discount: naira(discount), net: naira(amount - discount), charged: true };
  });
  const subtotal = gross - lineDiscounts;
  const discountAmount = Math.min(subtotal, Math.max(0, toKobo(input.discountAmount)));
  const afterDiscount = subtotal - discountAmount;
  // The rate in hundredths of a percent (7.5% = 750), so VAT is whole-number maths rounded once.
  const rateHundredths = input.vat?.vatEnabled ? Math.max(0, Math.round(Number(input.vat.vatRate ?? 0) * 100)) : 0;
  const vatAmount = Math.round((afterDiscount * rateHundredths) / 10000);
  return {
    gross: naira(gross),
    lineDiscounts: naira(lineDiscounts),
    subtotal: naira(subtotal),
    discountAmount: naira(discountAmount),
    afterDiscount: naira(afterDiscount),
    vatRate: rateHundredths / 100,
    vatAmount: naira(vatAmount),
    total: naira(afterDiscount + vatAmount),
    lines,
  };
}

/**
 * The VAT an estimate is priced with: the rate fixed on it when the Manager
 * approved it (0 = no VAT), so what the customer agreed to never changes if
 * VAT is switched on or off or the rate changes later; until then (an
 * estimate still being written), the organisation's current setting.
 */
export function vatSettingFor(estimate: { vatRate?: unknown } | null | undefined, live: VatSetting | null | undefined): VatSetting | null {
  const frozen = estimate?.vatRate;
  if (frozen !== null && frozen !== undefined) return { vatEnabled: Number(frozen) > 0, vatRate: frozen };
  return live ?? null;
}

/** Has this estimate's VAT rate been fixed (at the Manager's approval)? */
export function vatIsFixed(estimate: { vatRate?: unknown } | null | undefined): boolean {
  return estimate?.vatRate !== null && estimate?.vatRate !== undefined;
}

/**
 * An estimate's total now, in naira: the invoice's figure (the customer's
 * lines, the discount, the VAT fixed on it or else the organisation's).
 * What the customer agrees to when they approve (Stage 5).
 */
export function estimatePrice(e: { discountAmount?: unknown; vatRate?: unknown; lineItems: readonly BillingLine[]; jobCard: { branch: { businessUnit: { organisation: VatSetting } } } }): number {
  return billingTotals({ lines: e.lineItems, discountAmount: e.discountAmount, vat: vatSettingFor(e, e.jobCard.branch.businessUnit.organisation) }).total;
}

/** The whole-estimate discount as a percentage of the customer subtotal (two decimals). */
export function discountPercent(t: Pick<BillingTotals, 'subtotal' | 'discountAmount'>): number {
  const sub = toKobo(t.subtotal);
  return sub > 0 ? Math.round((toKobo(t.discountAmount) * 10000) / sub) / 100 : 0;
}

/**
 * Does this whole-estimate discount need the Manager's approval? Above
 * `approvalPercent` % of the customer subtotal; with no threshold set,
 * every discount does. No discount needs nothing.
 */
export function discountNeedsManager(t: Pick<BillingTotals, 'subtotal' | 'discountAmount'>, approvalPercent: number | null | undefined): boolean {
  const discount = toKobo(t.discountAmount);
  if (discount <= 0) return false;
  if (approvalPercent === null || approvalPercent === undefined) return true;
  return discount * 100 > toKobo(t.subtotal) * approvalPercent;
}

/** The deposit on a total (its fraction from depositFractionFor), to the kobo. */
export function depositOf(total: number, fraction: number): number {
  return naira(Math.round(toKobo(total) * fraction));
}

/** Has `paid` covered `total`? Compared in whole kobo. */
/**
 * What has been paid on a Job Card (or a Vehicle Service): its payments less
 * its refunds, never below ₦0, to the kobo. The one rule behind every "paid"
 * figure (the Job Card, the payment check, the close, the release, the
 * invoice, the receipts and the client portal), so a refund always shows as
 * money that is owed again.
 */
export function paidNet(payments: readonly { amount: unknown }[], refunds: readonly { amount: unknown }[] = []): number {
  const sum = (rows: readonly { amount: unknown }[]) => rows.reduce((s, r) => s + Math.max(0, toKobo(r.amount)), 0);
  return naira(Math.max(0, sum(payments) - sum(refunds)));
}

export function paidInFull(paid: number, total: number): boolean {
  return toKobo(paid) >= toKobo(total);
}

/** What is still owed (never negative), to the kobo. */
export function balanceDue(total: number, paid: number): number {
  return naira(Math.max(0, toKobo(total) - toKobo(paid)));
}

/** The organisation's deposit switch (Organisation → Billing & tax). */
export type DepositSetting = { depositRequired?: boolean | null; depositPercent?: number | null };

/**
 * The one deposit rule, for every screen, document, email and payment
 * check in both apps: the share of the total the customer pays before work
 * starts. 0 (no deposit) unless the organisation has switched the deposit
 * on, and always 0 for an organisation (company or fleet) customer, on
 * credit or not. Otherwise the organisation's percentage (1–100).
 */
export function depositFractionFor(setting: DepositSetting | null | undefined, customerType: string | null | undefined): number {
  if (!setting?.depositRequired || customerType === 'ORGANIZATION') return 0;
  const percent = Math.round(Number(setting.depositPercent ?? 0));
  if (!Number.isFinite(percent) || percent <= 0) return 0;
  return Math.min(100, percent) / 100;
}

/** The deposit as a whole percentage (0 when none applies), for wording. */
export function depositPercentOf(fraction: number): number {
  return Math.round(fraction * 100);
}

/**
 * Does this payment count as the customer's go-ahead at the counter? When a
 * deposit applies: the payment that first reaches it. With no deposit: the
 * first money in. Either way, the payment that clears the whole total.
 */
export function paymentApproves(o: { total: number; deposit: number; paidBefore: number; paidAfter: number }): boolean {
  const clears = !paidInFull(o.paidBefore, o.total) && paidInFull(o.paidAfter, o.total) && toKobo(o.total) > 0;
  if (toKobo(o.deposit) <= 0) return clears || (toKobo(o.paidBefore) <= 0 && toKobo(o.paidAfter) > 0);
  return clears || (!paidInFull(o.paidBefore, o.deposit) && paidInFull(o.paidAfter, o.deposit));
}

/**
 * May work start? Only once the customer has approved the estimate and, when
 * a deposit applies, it has been paid. With no deposit, approval alone.
 */
export function workMayStart(o: { approved: boolean; deposit: number; paid: number }): boolean {
  if (!o.approved) return false;
  return toKobo(o.deposit) <= 0 || paidInFull(o.paid, o.deposit);
}

/** The smallest and largest quantity on an estimate line, and its decimal places. */
export const QUANTITY_MIN = 0.01;
export const QUANTITY_MAX = 9_999.99;
export const QUANTITY_DECIMALS = 2;

/**
 * An estimate line's quantity as entered: the exact figure (4.5) when the
 * line has one, else the whole number older lines were saved with.
 */
export function lineQuantity(line: { quantity: unknown; exactQuantity?: unknown }): number {
  const exact = line.exactQuantity;
  if (exact !== null && exact !== undefined && exact !== '') {
    const n = Number(exact);
    if (Number.isFinite(n)) return n;
  }
  const whole = Number(line.quantity);
  return Number.isFinite(whole) ? whole : 0;
}

/** The whole number of units a quantity needs (4.5 litres → 5), at least 1: what the Store counts. */
export function wholeQuantity(quantity: number): number {
  return Math.max(1, Math.ceil(Math.round(quantity * 100) / 100));
}

/**
 * Reads a typed quantity: up to two decimal places, 0.01 or more ("4.5",
 * "1,5" and "4.50" all read as 4.5). Null when it is not one.
 */
export function parseQuantity(text: string): number | null {
  const t = text.trim().replace(/\s+/g, '').replace(/^(\d+),(\d{1,2})$/, '$1.$2');
  if (!/^(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(t)) return null;
  const n = Math.round(Number(t) * 100) / 100;
  return isLineQuantity(n) ? n : null;
}

/** True for a quantity an estimate line may have: 0.01 to 9,999.99, at most two decimal places. */
export function isLineQuantity(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= QUANTITY_MIN && n <= QUANTITY_MAX && Math.abs(Math.round(n * 100) - n * 100) < 1e-6;
}

/** A quantity for people to read: 4.5, 1.25, 3 (never 4.50 or 3.00). */
export function quantityText(quantity: unknown): string {
  const n = Math.round(Number(quantity) * 100) / 100;
  if (!Number.isFinite(n)) return '';
  return n.toLocaleString('en-GB', { maximumFractionDigits: QUANTITY_DECIMALS });
}

// ── Stage 4: what a receipt (and the customer's money picture) shows ─────

type When = Date | string | number;
const timeOf = (d: When): number => new Date(d).getTime();

/**
 * The job's total as it stood at a moment: the invoice's (frozen at issue)
 * when it had been issued by then; otherwise the estimate as it was, i.e.
 * the lines from just before the first revision the customer approved
 * after that moment (each approved revision keeps them in `before`), or the
 * estimate as it is now when no revision came later. Lines the customer
 * does not pay for count for nothing, as everywhere.
 */
export function jobTotalAt(o: {
  at: When;
  estimate: { lineItems: readonly BillingLine[]; discountAmount?: unknown; vatRate?: unknown } | null | undefined;
  /** The organisation's live VAT setting (the estimate's own frozen rate wins, as in vatSettingFor). */
  vat?: VatSetting | null;
  /** The estimate's revisions the customer approved, each with the lines it replaced. */
  revisions?: readonly { customerApprovedAt: When | null; before: unknown }[];
  invoice?: { total: unknown; issuedAt: When } | null;
}): number {
  const at = timeOf(o.at);
  if (o.invoice && timeOf(o.invoice.issuedAt) <= at) return naira(toKobo(o.invoice.total));
  if (!o.estimate) return 0;
  const later = (o.revisions ?? [])
    .filter((r) => r.customerApprovedAt && timeOf(r.customerApprovedAt) > at && Array.isArray(r.before))
    .sort((a, b) => timeOf(a.customerApprovedAt!) - timeOf(b.customerApprovedAt!))[0];
  const lines = later ? (later.before as BillingLine[]) : o.estimate.lineItems;
  return billingTotals({ lines, discountAmount: o.estimate.discountAmount, vat: vatSettingFor(o.estimate, o.vat ?? null) }).total;
}

export type ReceiptFigures = {
  /** The job's total then (the invoice total, or the estimate total before an invoice). */
  total: number;
  /** Credit notes approved by then. */
  credited: number;
  /** total − credited: what was to be paid. */
  owed: number;
  /** Payments up to and including this moment, less refunds by then (never below 0). */
  paidToDate: number;
  /** What was left to pay then (never below 0). */
  balance: number;
  paidInFull: boolean;
};

/**
 * The one reading of a receipt, for every copy (the PDF, the printed
 * receipt, the email, the WhatsApp message and the client portal): a
 * receipt is a record of one moment, so it shows the money as it stood when
 * the payment was recorded. Later payments, refunds and credit notes are not
 * on it; a credit note approved before it is. With `at` = now it is the job's
 * money picture today.
 */
export function receiptFigures(o: {
  at: When;
  total: number;
  payments: readonly { amount: unknown; recordedAt: When }[];
  refunds?: readonly { amount: unknown; recordedAt: When }[];
  /** Approved credit notes (a pending or declined one never counts). */
  creditNotes?: readonly { amount: unknown; decidedAt: When | null }[];
}): ReceiptFigures {
  const at = timeOf(o.at);
  const by = <T extends { amount: unknown }>(rows: readonly T[] | undefined, when: (r: T) => When | null) => (rows ?? []).reduce((s, r) => {
    const w = when(r);
    return w !== null && timeOf(w) <= at ? s + Math.max(0, toKobo(r.amount)) : s;
  }, 0);
  return owedFigures(toKobo(o.total), by(o.creditNotes, (c) => c.decidedAt), by(o.payments, (p) => p.recordedAt) - by(o.refunds, (r) => r.recordedAt));
}

/** total − credit notes − paid, in whole kobo: the one rule under receiptFigures and invoiceFigures. */
function owedFigures(totalKobo: number, creditedKobo: number, paidKobo: number): ReceiptFigures {
  const total = Math.max(0, totalKobo);
  const credited = Math.min(total, Math.max(0, creditedKobo));
  const owed = total - credited;
  const paidToDate = Math.max(0, paidKobo);
  const balance = Math.max(0, owed - paidToDate);
  return { total: naira(total), credited: naira(credited), owed: naira(owed), paidToDate: naira(paidToDate), balance: naira(balance), paidInFull: balance === 0 };
}

/**
 * The invoice as it stands today, for every copy of it (the PDF, the
 * printed invoice, the email, the WhatsApp message and the client portal):
 * its frozen total, less the approved credit notes, less what has been paid
 * on the Job Card (payments less refunds). The same rule as a receipt read
 * at "now", without needing the dates.
 */
export function invoiceFigures(o: {
  total: unknown;
  /** Approved credit notes only (the callers select status APPROVED). */
  creditNotes?: readonly { amount: unknown }[];
  payments: readonly { amount: unknown }[];
  refunds?: readonly { amount: unknown }[];
}): ReceiptFigures {
  const sum = (rows: readonly { amount: unknown }[] | undefined) => (rows ?? []).reduce((s, r) => s + Math.max(0, toKobo(r.amount)), 0);
  return owedFigures(toKobo(o.total), sum(o.creditNotes), sum(o.payments) - sum(o.refunds));
}

/**
 * Stage 5: an approval counts only for the figures on the screen of the person approving. Every approval form
 * carries what it showed, in whole kobo as digits (`shownKobo`), and the server compares it, under the Job Card's
 * lock, with the figure as it stands. A missing, malformed or different figure is refused: nothing is stored and
 * the page is shown again with the new price (an old page from before this check carries no figure, so it is
 * asked to look again too).
 */
export const ESTIMATE_CHANGED = 'The estimate has changed since you opened this page. Please check the new total.';

/** The figure an approval form carries: whole kobo, as digits (a credit or a change may be negative). */
export function shownKobo(naira: number): string {
  return String(toKobo(naira));
}

/** Does the figure the form carried match this one, to the kobo? Anything but digits is no match. */
export function shownMatches(shown: unknown, naira: number): boolean {
  if (typeof shown !== 'string' || !/^-?\d{1,15}$/.test(shown)) return false;
  return Number(shown) === toKobo(naira);
}

/** The Terms version an approval form carries: its number as digits, or '' when the page showed none. */
export function shownTermsVersion(version: number | null | undefined): string {
  return version == null ? '' : String(version);
}

/** Were the Terms on the page the version that applies now? A missing field is no match. */
export function shownTermsMatch(shown: unknown, version: number | null | undefined): boolean {
  if (typeof shown !== 'string') return false;
  return shown === shownTermsVersion(version);
}

/**
 * Stage 5, "Prepare the invoice": the "Original estimate" kept the first time the invoice of a job continued without
 * the customer's approval is changed (what the customer was last sent), as stored on the estimate's snapshot.
 */
export type KeptOriginal = { kind?: string | null; lines: unknown; discountAmount?: unknown; vatRate?: unknown };
/** One line of the kept original, in the shape of an estimate line (its id made up from its place). */
export type KeptLine = {
  id: string; type: string; description: string; quantity: number; exactQuantity: number; unitOfMeasure: string | null;
  unitPrice: number | null; amount: number | null; billTo: string; discountAmount: number | null; section: string | null; position: number | null;
};

const numOrNull = (v: unknown): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * Until the invoice is issued, the estimate the customer is shown: what they were last sent (the kept original,
 * when the invoice is being prepared) and never the half-prepared lines; once it is issued, the invoice speaks.
 * Every customer-facing reader uses this (the Client Portal and Enyo, receipts, the estimate PDF, emails, shared
 * links). `customerOnly` keeps the lines the customer pays for, as those readers select them.
 */
export function shownToCustomer<E extends { lineItems: readonly unknown[]; discountAmount?: unknown; vatRate?: unknown }>(
  estimate: E,
  o: { snapshots?: readonly KeptOriginal[] | null; invoiced: boolean; customerOnly?: boolean },
): E & { kept: boolean } {
  const kept = o.invoiced ? undefined : (o.snapshots ?? []).find((s) => (s.kind ?? 'ORIGINAL') === 'ORIGINAL' && Array.isArray(s.lines));
  if (!kept) return { ...estimate, kept: false };
  const lines: KeptLine[] = (kept.lines as Record<string, unknown>[]).map((l, i) => {
    const q = numOrNull(l.quantity) ?? 0;
    return {
      id: `original-${i}`, type: String(l.type ?? 'PART'), description: String(l.description ?? ''), quantity: q, exactQuantity: q,
      unitOfMeasure: typeof l.unitOfMeasure === 'string' ? l.unitOfMeasure : null, unitPrice: numOrNull(l.unitPrice), amount: numOrNull(l.amount),
      billTo: typeof l.billTo === 'string' ? l.billTo : 'CUSTOMER', discountAmount: numOrNull(l.discountAmount),
      section: typeof l.section === 'string' ? l.section : null, position: numOrNull(l.position),
    };
  }).filter((l) => !o.customerOnly || l.billTo === 'CUSTOMER');
  return { ...estimate, lineItems: lines as unknown as E['lineItems'], discountAmount: kept.discountAmount ?? null, vatRate: kept.vatRate ?? estimate.vatRate, kept: true };
}

/** Row 18: the payment method of the customer's credit moved from one job to another (not cash, not a transfer). */
export const CUSTOMER_CREDIT_METHOD = 'CUSTOMER_CREDIT' as const;

/** How a payment or refund method is written on screens, papers and messages. */
export function paymentMethodLabel(method: string | null | undefined, lower = false): string {
  const words = method === 'CASH' ? 'Cash' : method === CUSTOMER_CREDIT_METHOD ? 'Customer’s credit' : 'Bank Transfer';
  return lower ? words.toLowerCase().replace('customer’s', 'customer’s') : words;
}
