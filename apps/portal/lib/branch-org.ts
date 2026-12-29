import { prisma } from '@ejo/database';

/**
 * The organisation a branch belongs to, remembered for the life of the server process: a branch never
 * moves to another organisation (nothing in the app changes a branch's business unit), so the answer
 * cannot go stale. Before this, one Job Card page asked the database the same question a dozen times.
 * A branch that does not exist is not remembered (it may be created a moment later).
 */
const known = new Map<string, string>();

export async function organisationOfBranchId(branchId: string | null | undefined): Promise<string | null> {
  if (!branchId) return null;
  const hit = known.get(branchId);
  if (hit) return hit;
  const b = await prisma.branch.findUnique({ where: { id: branchId }, select: { businessUnit: { select: { organisationId: true } } } });
  const org = b?.businessUnit?.organisationId ?? null;
  if (org) {
    if (known.size > 5000) known.clear();
    known.set(branchId, org);
  }
  return org;
}
