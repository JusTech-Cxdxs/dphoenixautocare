import 'server-only';
import { prisma } from '@ejo/database';
import { creditLimitOf, isOnCredit, isOverdue, withinCreditLimit } from '@/lib/credit-core';
import { invoiceMoney } from '@/lib/receipt-money';
import { unpaidInvoiceBalances } from '@/lib/unpaid-invoices';

/**
 * Credit terms on the server (not a server action: the guarded action is
 * setCustomerCreditTerms in lib/actions/crm.ts). What an organisation owes
 * on its invoices, and whether a Job Card may leave with a balance.
 */

const r2 = (n: number) => Math.round(n * 100) / 100;

export type OwedInvoice = { id: string; invoiceNumber: string; jobCardId: string; jobNumber: string; issuedAt: Date; dueDate: Date | null; total: number; paid: number; balance: number; overdue: boolean };

/**
 * The customer's invoices with a balance, oldest first: what they owe now, and how much of it is overdue.
 * The database picks the unpaid ones first, with no limit, so a long paid history never hides what is owed
 * (the credit limit is checked against this at release).
 */
export async function owedOnInvoices(customerId: string, now = new Date()): Promise<{ owed: number; overdue: number; invoices: OwedInvoice[] }> {
  const unpaid = await unpaidInvoiceBalances({ customerId });
  if (unpaid.size === 0) return { owed: 0, overdue: 0, invoices: [] };
  const rows = await prisma.invoice.findMany({
    where: { customerId, id: { in: [...unpaid.keys()] } },
    orderBy: { issuedAt: 'asc' },
    select: { id: true, invoiceNumber: true, issuedAt: true, dueDate: true, total: true, jobCardId: true, jobCard: { select: { jobNumber: true, status: true, payments: { select: { amount: true } }, refunds: { select: { amount: true } } } }, creditNotes: { where: { status: 'APPROVED' }, select: { amount: true } } },
  });
  const invoices: OwedInvoice[] = [];
  for (const r of rows) {
    if (r.jobCard.status === 'CANCELLED') continue;
    // The one invoice reading (lib/receipt-money): total − approved credit notes − paid.
    const { paidToDate: paid, balance } = invoiceMoney(r);
    if (balance <= 0) continue;
    invoices.push({ id: r.id, invoiceNumber: r.invoiceNumber, jobCardId: r.jobCardId, jobNumber: r.jobCard.jobNumber, issuedAt: r.issuedAt, dueDate: r.dueDate, total: Number(r.total), paid, balance, overdue: isOverdue({ dueDate: r.dueDate, balance }, now) });
  }
  return { owed: r2(invoices.reduce((s, i) => s + i.balance, 0)), overdue: r2(invoices.filter((i) => i.overdue).reduce((s, i) => s + i.balance, 0)), invoices };
}

export type CreditStanding = {
  onCredit: boolean;
  companyName: string | null;
  paymentTermsDays: number | null;
  limit: number | null;
  /** The organisation's unpaid invoices, this Job Card's balance included. */
  owedIncludingThis: number;
  withinLimit: boolean;
};

/**
 * Whether this Job Card's customer is an organisation on credit, and where
 * its unpaid invoices would stand with this Job Card's balance (`balance`)
 * counted once (whether or not its invoice is issued yet).
 */
export async function creditStanding(jobCardId: string, balance: number): Promise<CreditStanding> {
  const jc = await prisma.jobCard.findUnique({
    where: { id: jobCardId },
    select: { customerId: true, customer: { select: { customerType: true, customerCompany: { select: { companyName: true, creditLimit: true, paymentTermsDays: true, creditApprovedAt: true } } } } },
  });
  const company = jc?.customer.customerCompany ?? null;
  const onCredit = Boolean(jc) && isOnCredit(String(jc!.customer.customerType), company);
  const limit = creditLimitOf(company);
  if (!jc || !onCredit) return { onCredit: false, companyName: company?.companyName ?? null, paymentTermsDays: company?.paymentTermsDays ?? null, limit, owedIncludingThis: r2(balance), withinLimit: true };
  const { invoices } = await owedOnInvoices(jc.customerId);
  const others = invoices.filter((i) => i.jobCardId !== jobCardId).reduce((s, i) => s + i.balance, 0);
  const owedIncludingThis = r2(others + Math.max(0, balance));
  return { onCredit, companyName: company?.companyName ?? null, paymentTermsDays: company?.paymentTermsDays ?? null, limit, owedIncludingThis, withinLimit: withinCreditLimit(owedIncludingThis, limit) };
}

/**
 * Phase 5: where a customer's unpaid invoices would stand with a new invoice of `adding` (the direct invoice). A
 * direct invoice records a debt, so it is never refused for this: over the limit is a warning shown before it is
 * issued, and it then counts in the limit at the next release.
 */
export async function creditStandingAdding(customerId: string, adding: number): Promise<CreditStanding> {
  const c = await prisma.customer.findUnique({ where: { id: customerId }, select: { customerType: true, customerCompany: { select: { companyName: true, creditLimit: true, paymentTermsDays: true, creditApprovedAt: true } } } });
  const company = c?.customerCompany ?? null;
  const onCredit = Boolean(c) && isOnCredit(String(c!.customerType), company);
  const limit = creditLimitOf(company);
  if (!c || !onCredit) return { onCredit: false, companyName: company?.companyName ?? null, paymentTermsDays: company?.paymentTermsDays ?? null, limit, owedIncludingThis: r2(adding), withinLimit: true };
  const { owed } = await owedOnInvoices(customerId);
  const owedIncludingThis = r2(owed + Math.max(0, adding));
  return { onCredit, companyName: company?.companyName ?? null, paymentTermsDays: company?.paymentTermsDays ?? null, limit, owedIncludingThis, withinLimit: withinCreditLimit(owedIncludingThis, limit) };
}
