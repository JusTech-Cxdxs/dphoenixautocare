import 'server-only';
import { prisma, type Prisma } from '@ejo/database';
import { paidNet } from '@ejo/utils/billing';
import { BILLING_SETTINGS_SELECT, ESTIMATE_TOTALS_SELECT, billingOf, jobCardTotals } from '@/lib/estimate-billing';

/**
 * Row 18 (flexible but documented): money paid over a job's balance stays the customer's credit. It is shown on the
 * job, the customer, the Client Portal and the MD's figures as money owed to the customer, never as sales or profit.
 * It can be used on another job of the same customer (lib/actions/customer-credit.ts) or refunded under today's
 * rules (lib/actions/refunds.ts), never both: both read it under the job's lock.
 *
 * A job's credit = paid (less refunds) − what the customer owes on it (its total less approved credit notes), when
 * more than zero, on a job that is not cancelled (a cancelled job's money is owed back as a refund, as before).
 */
const r2 = (n: number) => Math.round(n * 100) / 100;

export const CREDIT_JOB_SELECT = {
  id: true, jobNumber: true, status: true, customerId: true,
  estimate: { select: ESTIMATE_TOTALS_SELECT },
  branch: { select: { businessUnit: { select: { organisation: { select: BILLING_SETTINGS_SELECT } } } } },
  payments: { select: { amount: true } },
  refunds: { select: { amount: true } },
} satisfies Prisma.JobCardSelect;

type CreditJob = Prisma.JobCardGetPayload<{ select: typeof CREDIT_JOB_SELECT }>;

async function creditedOn(db: Prisma.TransactionClient | typeof prisma, jobCardId: string): Promise<number> {
  const notes = await db.creditNote.findMany({ where: { status: 'APPROVED', invoice: { jobCardId } }, select: { amount: true } });
  return r2(notes.reduce((s, n) => s + Number(n.amount), 0));
}

/** The customer's credit on one job (0 when none), read with `db` (a transaction under the job's lock, or prisma). */
export async function creditOnJob(db: Prisma.TransactionClient | typeof prisma, j: CreditJob, credited?: number): Promise<number> {
  if (j.status === 'CANCELLED') return 0;
  const paid = paidNet(j.payments, j.refunds);
  if (paid <= 0) return 0;
  const owes = Math.max(0, r2(jobCardTotals(j.estimate, billingOf(j)).total - (credited ?? (await creditedOn(db, j.id)))));
  return Math.max(0, r2(paid - owes));
}

/** What a job still owes (0 when paid or cancelled). */
export async function owedOnJob(db: Prisma.TransactionClient | typeof prisma, j: CreditJob): Promise<number> {
  if (j.status === 'CANCELLED') return 0;
  const owes = Math.max(0, r2(jobCardTotals(j.estimate, billingOf(j)).total - (await creditedOn(db, j.id))));
  return Math.max(0, r2(owes - paidNet(j.payments, j.refunds)));
}

/** Approved credit notes per job, for many jobs in one read. */
async function creditedOnJobs(db: Prisma.TransactionClient | typeof prisma, ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!ids.length) return out;
  const rows = await db.creditNote.findMany({ where: { status: 'APPROVED', invoice: { jobCardId: { in: ids } } }, select: { amount: true, invoice: { select: { jobCardId: true } } } });
  for (const r of rows) if (r.invoice?.jobCardId) out.set(r.invoice.jobCardId, r2((out.get(r.invoice.jobCardId) ?? 0) + Number(r.amount)));
  return out;
}

/** Every job of a customer with credit on it, oldest first, and the total. */
export async function customerCredit(customerId: string, db: Prisma.TransactionClient | typeof prisma = prisma): Promise<{ total: number; jobs: { jobCardId: string; jobNumber: string; amount: number }[] }> {
  const jobs = await db.jobCard.findMany({
    where: { customerId, status: { not: 'CANCELLED' }, payments: { some: {} } },
    orderBy: { createdAt: 'asc' },
    select: CREDIT_JOB_SELECT,
    take: 200,
  });
  const out: { jobCardId: string; jobNumber: string; amount: number }[] = [];
  const credited = await creditedOnJobs(db, jobs.map((j) => j.id));
  for (const j of jobs) {
    const amount = await creditOnJob(db, j, credited.get(j.id) ?? 0);
    if (amount > 0) out.push({ jobCardId: j.id, jobNumber: j.jobNumber, amount });
  }
  return { total: r2(out.reduce((s, x) => s + x.amount, 0)), jobs: out };
}

/** The MD's figures: everything owed to customers as credit in an organisation (never sales, never profit). */
export async function owedToCustomers(organisationId: string): Promise<number> {
  const jobs = await prisma.jobCard.findMany({
    where: { branch: { businessUnit: { organisationId } }, status: { not: 'CANCELLED' }, payments: { some: {} } },
    select: CREDIT_JOB_SELECT,
    take: 5000,
  });
  let total = 0;
  const credited = await creditedOnJobs(prisma, jobs.map((j) => j.id));
  for (const j of jobs) total += await creditOnJob(prisma, j, credited.get(j.id) ?? 0);
  return r2(total);
}
