import type { BranchContact } from '../email-templates/layout';

/**
 * The contact line for emails whose template has none of its own: the
 * organisation's address, phones and email from Settings → Organisation,
 * filled in from its first workshop where the organisation's own fields are
 * blank. Which organisation: WEBSITE_ORGANISATION_SLUG (or
 * NEXT_PUBLIC_ACTIVE_ORGANISATION_SLUG) when set, else the oldest active
 * organisation that is not the demo. Remembered for five minutes, so a
 * Settings change shows within minutes and a busy day costs one query.
 */
let memo: { at: number; value: BranchContact | null } | null = null;
const MEMO_MS = 5 * 60_000;

export function forgetOrganisationContact(): void {
  memo = null;
}

export async function organisationContact(): Promise<BranchContact | null> {
  if (memo && Date.now() - memo.at < MEMO_MS) return memo.value;
  try {
    const { prisma } = await import('@ejo/database');
    const slug = (process.env.WEBSITE_ORGANISATION_SLUG || process.env.NEXT_PUBLIC_ACTIVE_ORGANISATION_SLUG || '').trim();
    const select = {
      hqAddress: true, hotlines: true, email: true,
      businessUnits: { select: { branches: { where: { isActive: true }, orderBy: { createdAt: 'asc' as const }, take: 1, select: { address: true, hotlines: true, email: true } } }, take: 1, orderBy: { createdAt: 'asc' as const } },
    } as const;
    const org = (slug ? await prisma.organisation.findFirst({ where: { slug, isActive: true }, select }) : null)
      ?? await prisma.organisation.findFirst({ where: { isActive: true, isDemo: false }, orderBy: { createdAt: 'asc' }, select });
    const branch = org?.businessUnits[0]?.branches[0];
    const value: BranchContact | null = org
      ? {
          address: org.hqAddress?.trim() || branch?.address?.trim() || null,
          phones: org.hotlines.length ? org.hotlines : branch?.hotlines ?? [],
          email: org.email?.trim() || branch?.email?.trim() || null,
        }
      : null;
    memo = { at: Date.now(), value };
    return value;
  } catch {
    return null;
  }
}
