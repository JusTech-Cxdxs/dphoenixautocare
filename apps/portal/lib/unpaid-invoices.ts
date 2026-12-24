import 'server-only';
import { prisma, Prisma } from '@ejo/database';

/**
 * The invoices that still have a balance, picked by the database before any
 * limit, so a long history of paid invoices can never push an unpaid one out
 * of a capped page (Owed and overdue, the credit limit, the daily reminders).
 *
 * The balance is the same sum as invoiceMoney (lib/receipt-money, through
 * @ejo/utils/billing invoiceFigures), in whole kobo: the total, less the
 * approved credit notes (never more than the total), less what was paid on
 * the Job Card (payments less refunds, never below 0). Nothing is stored:
 * it is read from the payments every time, so it cannot drift from them.
 * Invoices on cancelled Job Cards are left out, as everywhere else.
 */

export type UnpaidScope = {
  organisationId?: string | null;
  customerId?: string | null;
  invoiceId?: string | null;
  /** Only invoices with a due date on or before this. */
  dueBy?: Date | null;
};

// Each amount in whole kobo, never below 0 (toKobo, then Math.max(0, …) as invoiceFigures does).
const kobo = (col: Prisma.Sql) => Prisma.sql`GREATEST(ROUND(${col} * 100), 0)`;

/** The balance of invoice `i` in whole kobo, as SQL (the same rule as invoiceMoney). */
export const BALANCE_KOBO_SQL = Prisma.sql`(
  ${kobo(Prisma.sql`i."total"`)}
  - LEAST(${kobo(Prisma.sql`i."total"`)}, COALESCE((SELECT SUM(${kobo(Prisma.sql`c."amount"`)}) FROM "credit_notes" c WHERE c."invoiceId" = i."id" AND c."status" = 'APPROVED'), 0))
  - GREATEST(
      COALESCE((SELECT SUM(${kobo(Prisma.sql`p."amount"`)}) FROM "payments" p WHERE p."jobCardId" = i."jobCardId"), 0)
      - COALESCE((SELECT SUM(${kobo(Prisma.sql`r."amount"`)}) FROM "refunds" r WHERE r."jobCardId" = i."jobCardId"), 0),
      0)
)`;

function scopeSql(s: UnpaidScope): Prisma.Sql {
  const parts: Prisma.Sql[] = [Prisma.sql`j."status" <> 'CANCELLED'`];
  if (s.organisationId) parts.push(Prisma.sql`i."organisationId" = ${s.organisationId}`);
  if (s.customerId) parts.push(Prisma.sql`i."customerId" = ${s.customerId}`);
  if (s.invoiceId) parts.push(Prisma.sql`i."id" = ${s.invoiceId}`);
  if (s.dueBy) parts.push(Prisma.sql`i."dueDate" IS NOT NULL AND i."dueDate" <= ${s.dueBy}`);
  return Prisma.join(parts, ' AND ');
}

/** Every invoice in `scope` with a balance above ₦0, with that balance in kobo. No limit. */
export async function unpaidInvoiceBalances(scope: UnpaidScope = {}): Promise<Map<string, number>> {
  const rows = await prisma.$queryRaw<{ id: string; balance: bigint | number }[]>`
    SELECT i."id", ${BALANCE_KOBO_SQL} AS "balance"
    FROM "invoices" i JOIN "job_cards" j ON j."id" = i."jobCardId"
    WHERE ${scopeSql(scope)} AND ${BALANCE_KOBO_SQL} > 0`;
  return new Map(rows.map((r) => [r.id, Number(r.balance)] as const));
}

/** The balance in kobo of each of these invoices as the database reads it (0 when paid); for checking it against invoiceMoney. */
export async function invoiceBalancesKobo(ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.$queryRaw<{ id: string; balance: bigint | number }[]>`
    SELECT i."id", GREATEST(${BALANCE_KOBO_SQL}, 0) AS "balance" FROM "invoices" i WHERE i."id" IN (${Prisma.join(ids)})`;
  return new Map(rows.map((r) => [r.id, Number(r.balance)] as const));
}
