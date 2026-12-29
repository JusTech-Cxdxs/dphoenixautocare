'use server';

import { prisma } from '@ejo/database';
import { customerName } from '@ejo/utils/customer-name';
import { allows, myOrganisationId, refuse } from '@/lib/authz/server';
import { canRevealPrivate } from '@/lib/private-customers';
import { SKIPPED_ACTION, SKIP_KINDS, isSkipKind } from '@/lib/skips-core';
import { STARTED_ON_PAYMENT_ACTION } from '@/lib/started-on-payment-core';
import { clampPaging, type Paging } from '@/lib/list-paging';
import { requireUser } from './workshop';

/** What the MD's page lists: every warning gone past, every job gone ahead without the customer, the MD's own. */
const ACTIONS = [SKIPPED_ACTION, 'job_card.continued_without_customer', STARTED_ON_PAYMENT_ACTION, 'job_card.md_alone'] as const;

export type SkippedRow = { id: string; at: Date; by: string; what: string; detail: string | null; jobCardId: string | null; jobNumber: string | null; customer: string | null };

const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const naira = (n: unknown) => (typeof n === 'number' ? `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : null);

function describe(action: string, m: Record<string, unknown>): { what: string; detail: string | null } {
  if (action === SKIPPED_ACTION) {
    const what = isSkipKind(m.kind) ? SKIP_KINDS[m.kind] : 'Went past a warning';
    const parts = [
      list(m.notChecked).length ? `Not checked: ${list(m.notChecked).join(', ')}` : '',
      list(m.notOk).length ? `Not OK: ${list(m.notOk).join(', ')}` : '',
      m.kind === 'overpayment' && naira(m.extra) ? `${naira(m.extra)} kept as the customer’s credit` : '',
      typeof m.openJobNumber === 'string' ? `Open job ${m.openJobNumber}` : '',
      typeof m.reason === 'string' && m.reason ? `Reason: ${m.reason}` : '',
    ].filter(Boolean);
    return { what, detail: parts.join('. ') || null };
  }
  if (action === 'job_card.continued_without_customer') return { what: 'Went ahead without the customer’s approval', detail: [typeof m.words === 'string' ? m.words : '', typeof m.note === 'string' && m.note ? `Note: ${m.note}` : ''].filter(Boolean).join('. ') || null };
  if (action === STARTED_ON_PAYMENT_ACTION) return { what: 'Started on a payment (not the customer’s approval)', detail: naira(m.amount) ? `${naira(m.amount)} received${typeof m.receiptNumber === 'string' ? `, receipt ${m.receiptNumber}` : ''}` : null };
  return { what: m.what === 'cancel' ? 'Cancelled by the MD alone' : 'Closed by the MD alone', detail: typeof m.reason === 'string' && m.reason ? `Reason: ${m.reason}` : null };
}

/**
 * The MD's one page of everything skipped: by whom, when, on which job. Read only (the history is never edited), the
 * MD only, the MD's own organisation, newest first, one page at a time (audit_logs: organisationId, action, createdAt).
 */
export async function getSkippedSteps(paging: Paging): Promise<{ rows: SkippedRow[]; total: number; paging: Paging }> {
  await requireUser();
  if (!(await allows('workshop.vehicle.release'))) await refuse('workshop.vehicle.release', 'skippedSteps', 'This page is the MD’s.');
  const organisationId = await myOrganisationId();
  if (!organisationId) return { rows: [], total: 0, paging: clampPaging(paging, 0) };
  const where = { organisationId, action: { in: [...ACTIONS] } };
  const total = await prisma.auditLog.count({ where });
  const p = clampPaging(paging, total);
  const logs = await prisma.auditLog.findMany({
    where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: p.skip, take: p.take,
    select: { id: true, createdAt: true, action: true, entityType: true, entityId: true, metadata: true, userId: true },
  });
  const jobIds = [...new Set(logs.filter((l) => l.entityType === 'JobCard' && l.entityId).map((l) => l.entityId!))];
  const userIds = [...new Set(logs.map((l) => l.userId).filter((u): u is string => Boolean(u)))];
  const people = new Map((userIds.length ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } }) : []).map((u) => [u.id, u.fullName]));
  const reveal = await canRevealPrivate();
  const jobs = new Map((jobIds.length ? await prisma.jobCard.findMany({
    where: { id: { in: jobIds }, branch: { businessUnit: { organisationId } } },
    select: { id: true, jobNumber: true, customer: { select: { title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } } },
  }) : []).map((j) => [j.id, j]));
  const rows = logs.map((l) => {
    const m = (l.metadata && typeof l.metadata === 'object' && !Array.isArray(l.metadata) ? l.metadata : {}) as Record<string, unknown>;
    const job = l.entityType === 'JobCard' && l.entityId ? jobs.get(l.entityId) : undefined;
    return { id: l.id, at: l.createdAt, by: (l.userId && people.get(l.userId)) || 'System', ...describe(l.action, m), jobCardId: job?.id ?? null, jobNumber: job?.jobNumber ?? null, customer: job ? customerName(job.customer, reveal) : null };
  });
  return { rows, total, paging: p };
}
