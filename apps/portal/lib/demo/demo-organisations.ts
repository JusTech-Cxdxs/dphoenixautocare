import { prisma, currentAuditActor } from '@ejo/database';
import { REAL_ORG_SLUG } from './organisation';

/**
 * The demo organisation(s), detected as the IT control room's demo console
 * does: marked isDemo, and never the real organisation's slug. Remembered
 * for a minute per server instance. No '@/…' imports: scripts run this too.
 */
const MEMO_MS = 60_000;
let memo: { at: number; ids: Promise<string[]> } | null = null;

export function demoOrganisationIds(): Promise<string[]> {
  if (memo && Date.now() - memo.at < MEMO_MS) return memo.ids;
  const ids = prisma.organisation
    .findMany({ where: { isDemo: true, NOT: { slug: REAL_ORG_SLUG } }, select: { id: true }, take: 20 })
    .then((rows: { id: string }[]) => rows.map((r) => r.id));
  memo = { at: Date.now(), ids };
  ids.catch(() => { memo = null; });
  return ids;
}

export function forgetDemoOrganisations(): void {
  memo = null;
}

export async function isDemoOrganisation(organisationId: string | null | undefined): Promise<boolean> {
  if (!organisationId) return false;
  return (await demoOrganisationIds()).includes(organisationId);
}

/** Whether the demo organisation is the one acting now (its pulse; a demo person signed in). */
export async function demoIsActing(): Promise<boolean> {
  const actor = await currentAuditActor().catch(() => null);
  return isDemoOrganisation(actor?.organisationId ?? null);
}

/** Of these addresses (lower case), the ones of the demo organisation's people and customers. */
export async function demoAddresses(emails: string[]): Promise<Set<string>> {
  const ids = await demoOrganisationIds();
  if (!ids.length || !emails.length) return new Set();
  const where = { email: { in: emails, mode: 'insensitive' as const }, organisationId: { in: ids } };
  const [users, customers] = await Promise.all([
    prisma.user.findMany({ where, select: { email: true }, take: 50 }),
    prisma.customer.findMany({ where, select: { email: true }, take: 50 }),
  ]);
  return new Set([...users, ...customers].map((r: { email: string | null }) => (r.email ?? '').toLowerCase()).filter(Boolean));
}
