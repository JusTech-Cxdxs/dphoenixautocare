import 'server-only';
import { prisma, Prisma } from '@ejo/database';
import { paidNet } from '@ejo/utils/billing';
import { wentAhead } from '@ejo/utils/go-ahead';
import { BILLING_SETTINGS_SELECT, ESTIMATE_TOTALS_SELECT, billingOf, jobCardTotals } from '@/lib/estimate-billing';

/**
 * Row 18 (flexible but documented): money held for customers.
 *
 * - The customer's credit: paid (less refunds) over what is owed on a job whose price is settled: its estimate went
 *   ahead (the customer's approval, recorded, imported, started on a payment, a free rework), the job went on without
 *   the customer, it is a direct invoice, or its invoice is issued. It can be used on another job of the same customer
 *   (lib/actions/customer-credit.ts) or refunded under today's rules (lib/actions/refunds.ts), never both: both read it
 *   under the job's lock.
 * - An advance held for a job: money paid on a job whose price is not settled yet (no estimate, or one not gone ahead).
 *   It counts towards that job's deposit and total, is held for the customer, and is never offered for another job
 *   (refused on the server too). It can be refunded as before.
 *
 * Neither is sales or profit. A cancelled job's money is owed back as a refund, as before (neither of these).
 *
 * The figures are never cut short: the database finds every job that could hold either (paid more than nothing,
 * and either not settled or paid more than the job's total less approved credit notes, worked out in kobo exactly as
 * billingTotals does), and only those are loaded and worked out here. A fully paid job is never loaded.
 */
const r2 = (n: number) => Math.round(n * 100) / 100;

export const CREDIT_JOB_SELECT = {
  id: true, jobNumber: true, status: true, customerId: true, directInvoice: true, continuedWithoutCustomerAt: true,
  invoice: { select: { id: true } },
  estimate: { select: { ...ESTIMATE_TOTALS_SELECT, customerApprovedAt: true, customerApprovedVia: true } },
  branch: { select: { businessUnit: { select: { organisation: { select: BILLING_SETTINGS_SELECT } } } } },
  payments: { select: { amount: true } },
  refunds: { select: { amount: true } },
} satisfies Prisma.JobCardSelect;

type CreditJob = Prisma.JobCardGetPayload<{ select: typeof CREDIT_JOB_SELECT }>;
type Db = Prisma.TransactionClient | typeof prisma;

/** The job's price is settled: money over it is the customer's credit (else money on it is an advance held for it). */
export function priceSettled(j: Pick<CreditJob, 'directInvoice' | 'continuedWithoutCustomerAt' | 'invoice' | 'estimate'>): boolean {
  return Boolean(j.directInvoice || j.continuedWithoutCustomerAt || j.invoice || wentAhead(j.estimate));
}

async function creditedOn(db: Db, jobCardId: string): Promise<number> {
  const notes = await db.creditNote.findMany({ where: { status: 'APPROVED', invoice: { jobCardId } }, select: { amount: true } });
  return r2(notes.reduce((s, n) => s + Number(n.amount), 0));
}

/** One job's money held for the customer: `credit` (movable) or `advance` (held for this job). */
export async function heldOnJob(db: Db, j: CreditJob, credited?: number): Promise<{ credit: number; advance: number }> {
  if (j.status === 'CANCELLED') return { credit: 0, advance: 0 };
  const paid = paidNet(j.payments, j.refunds);
  if (paid <= 0) return { credit: 0, advance: 0 };
  if (!priceSettled(j)) return { credit: 0, advance: r2(paid) };
  const owes = Math.max(0, r2(jobCardTotals(j.estimate, billingOf(j)).total - (credited ?? (await creditedOn(db, j.id)))));
  return { credit: Math.max(0, r2(paid - owes)), advance: 0 };
}

/** The customer's credit on one job (0 when none, and always 0 for an advance): what may be used elsewhere. */
export async function creditOnJob(db: Db, j: CreditJob, credited?: number): Promise<number> {
  return (await heldOnJob(db, j, credited)).credit;
}

/** What a job still owes (0 when paid or cancelled). */
export async function owedOnJob(db: Db, j: CreditJob): Promise<number> {
  if (j.status === 'CANCELLED') return 0;
  const owes = Math.max(0, r2(jobCardTotals(j.estimate, billingOf(j)).total - (await creditedOn(db, j.id))));
  return Math.max(0, r2(owes - paidNet(j.payments, j.refunds)));
}

/**
 * Every job (of one customer, or of an organisation) that could hold money for the customer, found by the database:
 * not cancelled, more than nothing paid, and either the price is not settled (an advance) or what was paid reaches
 * the job's total less approved credit notes (credit). The total is worked out here as billingTotals does, in kobo
 * (customer lines less line discounts, less the estimate's discount, plus VAT at the estimate's fixed rate or the
 * organisation's), so only those jobs are loaded and worked out exactly. Not capped.
 */
export async function heldJobIds(db: Db, scope: { customerId: string } | { organisationId: string }): Promise<string[]> {
  const where = 'customerId' in scope ? Prisma.sql`j."customerId" = ${scope.customerId}` : Prisma.sql`bu."organisationId" = ${scope.organisationId}`;
  const rows = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT j."id" FROM "job_cards" j
    JOIN "branches" b ON b."id" = j."branchId"
    JOIN "business_units" bu ON bu."id" = b."businessUnitId"
    JOIN "organisations" o ON o."id" = bu."organisationId"
    LEFT JOIN "estimates" e ON e."jobCardId" = j."id"
    CROSS JOIN LATERAL (
      SELECT ROUND(COALESCE((SELECT SUM(p."amount") FROM "payments" p WHERE p."jobCardId" = j."id"), 0) * 100)
           - ROUND(COALESCE((SELECT SUM(r."amount") FROM "refunds" r WHERE r."jobCardId" = j."id"), 0) * 100) AS paid,
             ROUND(COALESCE((SELECT SUM(cn."amount") FROM "credit_notes" cn JOIN "invoices" i ON i."id" = cn."invoiceId" WHERE i."jobCardId" = j."id" AND cn."status" = 'APPROVED'), 0) * 100) AS credited,
             COALESCE((SELECT SUM(x.k - LEAST(x.k, x.d)) FROM (
               SELECT GREATEST(0, ROUND(COALESCE(li."amount", 0) * 100)) AS k, GREATEST(0, ROUND(COALESCE(li."discountAmount", 0) * 100)) AS d
               FROM "estimate_line_items" li WHERE li."estimateId" = e."id" AND li."billTo" = 'CUSTOMER') x), 0) AS subtotal,
             GREATEST(0, ROUND(CASE WHEN e."vatRate" IS NOT NULL THEN e."vatRate" WHEN o."vatEnabled" THEN o."vatRate" ELSE 0 END * 100)) AS "rateH"
    ) m
    CROSS JOIN LATERAL (SELECT m.subtotal - LEAST(m.subtotal, GREATEST(0, ROUND(COALESCE(e."discountAmount", 0) * 100))) AS after) a
    WHERE ${where} AND j."status" <> 'CANCELLED' AND m.paid > 0
      AND (
        NOT (j."directInvoice" OR j."continuedWithoutCustomerAt" IS NOT NULL OR e."customerApprovedAt" IS NOT NULL OR EXISTS (SELECT 1 FROM "invoices" i2 WHERE i2."jobCardId" = j."id"))
        OR m.paid + m.credited > a.after + ROUND(a.after * m."rateH" / 10000.0)
      )`);
  return rows.map((r) => r.id);
}

/** Approved credit notes per job, for many jobs in one read. */
async function creditedOnJobs(db: Db, ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!ids.length) return out;
  const rows = await db.creditNote.findMany({ where: { status: 'APPROVED', invoice: { jobCardId: { in: ids } } }, select: { amount: true, invoice: { select: { jobCardId: true } } } });
  for (const r of rows) if (r.invoice?.jobCardId) out.set(r.invoice.jobCardId, r2((out.get(r.invoice.jobCardId) ?? 0) + Number(r.amount)));
  return out;
}

type Held = { jobCardId: string; jobNumber: string; amount: number };

/** Works out the candidates exactly, 1,000 at a time. */
async function held(db: Db, ids: string[]): Promise<{ credit: Held[]; advances: Held[] }> {
  const credit: Held[] = [];
  const advances: Held[] = [];
  for (let i = 0; i < ids.length; i += 1000) {
    const chunk = ids.slice(i, i + 1000);
    const [jobs, credited] = await Promise.all([
      db.jobCard.findMany({ where: { id: { in: chunk } }, orderBy: { createdAt: 'asc' }, select: CREDIT_JOB_SELECT }),
      creditedOnJobs(db, chunk),
    ]);
    for (const j of jobs) {
      const h = await heldOnJob(db, j, credited.get(j.id) ?? 0);
      if (h.credit > 0) credit.push({ jobCardId: j.id, jobNumber: j.jobNumber, amount: h.credit });
      if (h.advance > 0) advances.push({ jobCardId: j.id, jobNumber: j.jobNumber, amount: h.advance });
    }
  }
  return { credit, advances };
}

const sum = (xs: Held[]) => r2(xs.reduce((s, x) => s + x.amount, 0));

/** One customer: their credit (movable, by job) and the advances held for their jobs. */
export async function customerCredit(customerId: string, db: Db = prisma): Promise<{ total: number; jobs: Held[]; advanceTotal: number; advances: Held[] }> {
  const h = await held(db, await heldJobIds(db, { customerId }));
  return { total: sum(h.credit), jobs: h.credit, advanceTotal: sum(h.advances), advances: h.advances };
}

/** The MD's figures: everything held for customers in an organisation (never sales, never profit). */
export async function owedToCustomers(organisationId: string): Promise<{ credit: number; advances: number; total: number }> {
  const h = await held(prisma, await heldJobIds(prisma, { organisationId }));
  const credit = sum(h.credit);
  const advances = sum(h.advances);
  return { credit, advances, total: r2(credit + advances) };
}
