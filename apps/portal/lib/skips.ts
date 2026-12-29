import 'server-only';
import { prisma, currentAuditActor, type Prisma } from '@ejo/database';
import { SKIPPED_ACTION, type SkipKind } from './skips-core';

/**
 * The one record of every step continued past (lib/skips-core.ts): what, on which job, customer or vehicle, who,
 * when and the reason if one was given. An audit entry, so it is never edited or deleted (audit_logs is append-only),
 * written in the same transaction as the step it lets through. The MD's page reads them by organisation and action
 * (an indexed column), page by page.
 */
export async function recordSkip(tx: Prisma.TransactionClient, s: {
  kind: SkipKind;
  userId: string;
  organisationId: string | null;
  jobCardId?: string | null;
  customerId?: string | null;
  vehicleId?: string | null;
  fact?: string | null;
  reason?: string | null;
  detail?: Record<string, unknown>;
}): Promise<void> {
  const actor = await currentAuditActor().catch(() => null);
  const assisted = actor?.assistedBy && actor.userId === s.userId ? { assistedBy: actor.assistedBy, assistSessionId: actor.assistSessionId ?? null } : {};
  const [entityType, entityId] = s.jobCardId ? ['JobCard', s.jobCardId] : s.vehicleId ? ['CustomerVehicle', s.vehicleId] : ['Customer', String(s.customerId ?? '')];
  await tx.auditLog.create({
    data: {
      ...(s.organisationId ? { organisationId: s.organisationId } : {}),
      userId: s.userId,
      action: SKIPPED_ACTION,
      entityType,
      entityId,
      metadata: {
        kind: s.kind, fact: s.fact ?? null, reason: s.reason?.trim() || null,
        jobCardId: s.jobCardId ?? null, customerId: s.customerId ?? null, vehicleId: s.vehicleId ?? null,
        ...(s.detail ?? {}), ...assisted,
      } as Prisma.InputJsonValue,
    },
  });
}

/** Was this warning already continued past on this job (by anyone)? Then it is not shown again. */
export async function continuedBefore(db: Prisma.TransactionClient | typeof prisma, jobCardId: string, kind: SkipKind, fact?: string | null): Promise<boolean> {
  const rows = await db.auditLog.findMany({
    where: { action: SKIPPED_ACTION, entityType: 'JobCard', entityId: jobCardId, metadata: { path: ['kind'], equals: kind } },
    select: { metadata: true },
    take: 50,
  });
  return rows.some((r: { metadata: unknown }) => fact == null || (r.metadata as { fact?: string | null } | null)?.fact === fact);
}
