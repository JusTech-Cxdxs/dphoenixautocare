import 'server-only';
import { AsyncLocalStorage } from 'node:async_hooks';
import { prisma } from '@ejo/database';

/**
 * Stage 5: one company's credit, decided one release at a time.
 *
 * What a company owes is read from its invoices, and a release (or a close,
 * or a check-out) issues this job's invoice after reading it. Two vehicles
 * of the same company released at the same moment could each read what was
 * owed before the other's invoice existed, and both go over the limit. So
 * the company's row (customer_companies) is locked before what it owes is
 * read, and held until this job's invoice exists and the release, close or
 * check-out is saved: the second one then reads the first one's invoice.
 *
 * Lock order, everywhere: the company first, then the Job Card. The lock is
 * taken at the start of each step, before any Job Card lock, and never while
 * one is held. The MD's change of credit terms (setCustomerCreditTerms) and
 * a customer edit (updateCustomer) lock the same row, so they wait for a
 * release in progress, and a release waits for them.
 *
 * The lock is held by its own transaction for the length of the step; the
 * step's own writes run as they always have. Waiting is done by trying again
 * (NOWAIT) rather than by holding a database connection while blocked, so a
 * busy company never starves the connection pool. Within one step the lock
 * is taken once: a nested close or check-out inside a release finds it held.
 */

const held = new AsyncLocalStorage<ReadonlySet<string>>();

/** How long a step waits for another release of the same company before it gives up (it then asks to try again). */
const WAIT_MS = 60_000;
/** The longest one step may hold the lock. */
const HOLD_MS = 120_000;

export class CreditLockBusy extends Error {
  constructor() {
    super('Another release for this company is being saved right now. Wait a moment, then try again.');
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function lockNotAvailable(err: unknown): boolean {
  const e = err as { code?: string; meta?: { code?: string }; message?: string } | null;
  return e?.code === '55P03' || e?.meta?.code === '55P03' || /55P03|could not obtain lock/i.test(String(e?.message ?? ''));
}

/** Runs `fn` with the company's row locked (customers with no company row: no lock, there is no credit to share). */
export async function withCompanyCreditLock<T>(customerId: string | null | undefined, fn: () => Promise<T>): Promise<T> {
  if (!customerId) return fn();
  const mine = held.getStore();
  if (mine?.has(customerId)) return fn();
  const company = await prisma.customerCompany.findUnique({ where: { customerId }, select: { id: true } });
  if (!company) return fn();
  const until = Date.now() + WAIT_MS;
  for (let attempt = 0; ; attempt += 1) {
    let locked = false;
    try {
      return await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "customer_companies" WHERE "id" = ${company.id} FOR UPDATE NOWAIT`;
        locked = true;
        return held.run(new Set([...(mine ?? []), customerId]), fn);
      }, { maxWait: 10_000, timeout: HOLD_MS });
    } catch (err) {
      if (locked || !lockNotAvailable(err)) throw err;
      if (Date.now() >= until) throw new CreditLockBusy();
      await sleep(Math.min(400, 50 + attempt * 25) + Math.floor(Math.random() * 50));
    }
  }
}

/** The same lock, found from a Job Card (its customer's company). */
export async function withJobCreditLock<T>(jobCardId: string, fn: () => Promise<T>): Promise<T> {
  const jc = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { customerId: true } });
  return withCompanyCreditLock(jc?.customerId, fn);
}
