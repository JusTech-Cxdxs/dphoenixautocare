import 'server-only';
import { prisma } from '@ejo/database';
import { organisationOfBranchId } from '@/lib/branch-org';

/**
 * Row 27 (flexible but documented): the release stays the MD's, but the MD may give the right to a named staff member
 * for the days he is not around, and take it back at any time (lib/actions/release-delegation.ts). The server reads
 * it on every call, so taking it back works at once, also on a page already open. It covers an ordinary release
 * only: a release with the quality check not passed, below the payment rule, or over a credit limit stays the MD's
 * (lib/actions/release.ts). It ends by itself when the person is deactivated.
 */
export async function holdsReleaseRight(userId: string, branchId: string | null | undefined): Promise<boolean> {
  const organisationId = await organisationOfBranchId(branchId);
  if (!organisationId) return false;
  const given = await prisma.releaseDelegation.findFirst({
    where: { userId, organisationId, takenBackAt: null },
    select: { id: true },
  });
  if (!given) return false;
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { isActive: true } });
  return Boolean(u?.isActive);
}

/** Who holds the right now, in an organisation (the MD's page shows it). */
export async function releaseRightHolders(organisationId: string): Promise<{ id: string; userId: string; name: string; givenAt: Date; active: boolean }[]> {
  const rows = await prisma.releaseDelegation.findMany({ where: { organisationId, takenBackAt: null }, orderBy: { givenAt: 'asc' }, take: 20 });
  if (!rows.length) return [];
  const users = await prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId) } }, select: { id: true, fullName: true, isActive: true } });
  const by = new Map(users.map((u) => [u.id, u]));
  return rows.map((r) => ({ id: r.id, userId: r.userId, name: by.get(r.userId)?.fullName ?? 'A staff member', givenAt: r.givenAt, active: Boolean(by.get(r.userId)?.isActive) }));
}
