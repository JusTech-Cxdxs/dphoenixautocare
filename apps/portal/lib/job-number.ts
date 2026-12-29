import 'server-only';
import { prisma, type Prisma } from '@ejo/database';
import { highestBinnedReference, highestSequence } from '@/lib/recycle-bin/numbers';
import { lagosYear } from '@/lib/utils/format-date';

/**
 * JC-<year>-<sequence>, e.g. "JC-2026-000042".
 *
 * The next number comes from the highest jobNumber this year, not a row
 * count: a count undercounts once any Job Card is deleted and then repeats
 * the same number on every retry. The sequence is zero-padded to 6 digits,
 * so a descending string sort matches numeric order. Concurrent creates can
 * still collide; the callers retry on that (retryOnNumberClash).
 */
export async function generateJobNumber(db: Pick<Prisma.TransactionClient, 'jobCard'> = prisma): Promise<string> {
  const year = lagosYear();
  const prefix = `JC-${year}-`;
  const latest = await db.jobCard.findFirst({
    where: { jobNumber: { startsWith: prefix } },
    orderBy: { jobNumber: 'desc' },
    select: { jobNumber: true },
  });
  // A binned number stays reserved (lib/recycle-bin/numbers.ts).
  const binned = await highestBinnedReference('JobCard', prefix);
  const nextSequence = highestSequence(prefix, [latest?.jobNumber, binned]) + 1;
  return `${prefix}${String(nextSequence).padStart(6, '0')}`;
}
