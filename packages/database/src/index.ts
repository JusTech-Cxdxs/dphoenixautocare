/**
 * @ejo/database
 *
 * Single shared Prisma client instance used by apps/api (and, where needed,
 * server-side code in apps/portal / apps/website). Never instantiate
 * PrismaClient anywhere else in the codebase.
 */
import { PrismaClient } from '@prisma/client';
import { installAuditJournal } from './audit-journal';

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

/**
 * The runtime connection, tuned for serverless pages that ask several things
 * at once: unless the address already says otherwise, each server instance
 * keeps up to 10 connections (Prisma's default on a 2-CPU function is 5) and
 * waits up to 20 s for a free one (default 10 s). Override with
 * PRISMA_CONNECTION_LIMIT / PRISMA_POOL_TIMEOUT, or in DATABASE_URL itself.
 * A transaction-pooler address (port 6543) always gets pgbouncer=true.
 */
export function tunedDatabaseUrl(raw: string | undefined): string | undefined {
  if (!raw) return raw;
  try {
    const u = new URL(raw);
    const limit = Number(process.env.PRISMA_CONNECTION_LIMIT) || 10;
    const timeout = Number(process.env.PRISMA_POOL_TIMEOUT) || 20;
    // A transaction pooler (Supabase's port 6543, PgBouncer) cannot keep
    // prepared statements between requests: without pgbouncer=true every
    // query fails with "prepared statement already exists".
    if (u.port === '6543' && !u.searchParams.has('pgbouncer')) u.searchParams.set('pgbouncer', 'true');
    if (!u.searchParams.has('connection_limit')) u.searchParams.set('connection_limit', String(Math.max(1, Math.min(50, limit))));
    if (!u.searchParams.has('pool_timeout')) u.searchParams.set('pool_timeout', String(Math.max(5, Math.min(60, timeout))));
    return u.toString();
  } catch {
    return raw;
  }
}

const url = tunedDatabaseUrl(process.env.DATABASE_URL);

/**
 * Query counting for the speed measurements (scripts/perf): with PRISMA_QUERY_STATS=1 every query is
 * written to stdout as one "[prisma-query] <ms> <sql>" line, which the harness counts per request. Off by
 * default, and never on a hosted deployment (Vercel, Render) whatever the variable says.
 */
export const queryStatsOn = process.env.PRISMA_QUERY_STATS === '1' && !process.env.VERCEL && !process.env.RENDER;

function newClient(): PrismaClient {
  const base = process.env.NODE_ENV === 'development' ? (['warn', 'error'] as const) : (['error'] as const);
  const client = new PrismaClient({
    log: queryStatsOn ? [...base.map((level) => ({ emit: 'stdout' as const, level })), { emit: 'event' as const, level: 'query' as const }] : [...base],
    ...(url ? { datasources: { db: { url } } } : {}),
  });
  if (queryStatsOn) {
    (client as unknown as { $on: (e: 'query', cb: (q: { duration: number; query: string }) => void) => void }).$on('query', (q) => {
      process.stdout.write(`[prisma-query] ${q.duration} ${q.query.replace(/\s+/g, ' ').slice(0, 400)}\n`);
    });
  }
  return client;
}

export const prisma = globalForPrisma.prisma ?? newClient();

// Every create / update / delete through this shared client is written to
// audit_logs (audit-journal.ts). Installed once, here, so nothing bypasses it.
installAuditJournal(prisma);

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

export { answerEstimateRevision, revisionPrices, revisionRemovals, RevisionAnswerRefused, type RevisionAnswerVia, type RevisionPrices, type RevisionRemoval } from './estimate-revision';
export { jobHasOpenPartsRequests, partsStatusReason, partsStatusTarget, settleJobPartsStatus, type PartsStatusMove } from './job-parts';
export { ESTIMATE_PRICE_SELECT, estimateForPrice, keepApprovedPrice, type EstimateForPrice, type PriceOf } from './approved-price';
export { vehicleAsKnownBy, vehiclesAsKnownBy, type KnownVehicleFields } from './vehicle-as-known';
export { setAuditActor, getAuditActor, currentAuditActor, setAuditActorResolver, redactForJournal } from './audit-journal';
export * from '@prisma/client';
