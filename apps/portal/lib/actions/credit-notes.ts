'use server';

import { revalidatePath } from 'next/cache';
import { prisma } from '@ejo/database';
import { visibleText } from '@ejo/utils/customer-name';
import { allows, authorize, refuse, refuseDuringAssist, seeJobCard, NOT_AVAILABLE } from '@/lib/authz/server';
import { writeAuditLog } from '@/lib/workshop-core';
import { emailColleaguesLater } from '@/lib/workflow-notify';
import { retryOnNumberClash } from '@/lib/integrity-core';
import { highestSequence } from '@/lib/recycle-bin/numbers';
import { lagosYear } from '@/lib/utils/format-date';
import { nairaText } from '@/lib/whatsapp-messages';
import { sendCreditNoteEmail } from '@/lib/invoices';
import { requireUser } from './workshop';

/**
 * Credit notes (Stage 4). An issued invoice is never changed: a correction
 * is a credit note against it. Front Desk or the MD asks for one (amount
 * and reason); only the MD approves it (finance.credit_note.approve). Once
 * approved it is numbered (CN-2026-000001) and lowers what is owed on the
 * invoice, on every copy: the PDF, the printed invoice and the client portal.
 */

class CreditNoteError extends Error {}

const r2 = (n: number) => Math.round(n * 100) / 100;
const net = (rows: { amount: unknown }[]) => rows.reduce((s, r) => s + Number(r.amount ?? 0), 0);

async function invoiceFor(invoiceId: string) {
  return prisma.invoice.findUnique({
    where: { id: String(invoiceId ?? '') },
    select: {
      id: true, invoiceNumber: true, total: true, branchId: true, jobCardId: true, organisationId: true,
      jobCard: { select: { jobNumber: true, createdById: true } },
      creditNotes: { select: { id: true, amount: true, status: true } },
    },
  });
}

/** Who may ask for a credit note: the people who take payments, Front Desk or the MD. */
async function creditNoteAsker(branchId: string, where: string): Promise<{ id: string }> {
  const user = await requireUser();
  if (await allows('workshop.payment.record', { branchId })) return user;
  if (await allows('workshop.customer.notify', { branchId })) return user;
  if (await allows('finance.credit_note.approve', { branchId })) return user;
  return refuse('workshop.payment.record', where, 'Only Front Desk or the MD can ask for a credit note.');
}

export type CreditNoteRow = { id: string; number: string | null; amount: number; reason: string; status: string; requestedAt: Date; requestedByName: string | null; decidedAt: Date | null; decidedByName: string | null; declineNote: string | null };

/** The invoice's credit notes, for the Job Card page. */
export async function listCreditNotes(invoiceId: string): Promise<{ rows: CreditNoteRow[]; mayAsk: boolean; mayApprove: boolean; credited: number }> {
  const inv = await invoiceFor(invoiceId);
  if (!inv) throw new CreditNoteError(NOT_AVAILABLE);
  await seeJobCard(inv.jobCardId, 'listCreditNotes');
  const rows = await prisma.creditNote.findMany({ where: { invoiceId: inv.id }, orderBy: { requestedAt: 'desc' } });
  const ids = [...new Set(rows.flatMap((r) => [r.requestedById, r.decidedById]).filter((x): x is string => Boolean(x)))];
  const names = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
  const mayApprove = await allows('finance.credit_note.approve', { branchId: inv.branchId });
  const mayAsk = mayApprove || (await allows('workshop.payment.record', { branchId: inv.branchId })) || (await allows('workshop.customer.notify', { branchId: inv.branchId }));
  return {
    rows: rows.map((r) => ({ id: r.id, number: r.creditNoteNumber, amount: Number(r.amount), reason: r.reason, status: r.status, requestedAt: r.requestedAt, requestedByName: names.get(r.requestedById) ?? null, decidedAt: r.decidedAt, decidedByName: r.decidedById ? names.get(r.decidedById) ?? null : null, declineNote: r.declineNote })),
    mayAsk, mayApprove,
    credited: r2(net(rows.filter((r) => r.status === 'APPROVED'))),
  };
}

/** Asks for a credit note on an issued invoice. Never more than is left on the invoice after earlier credit notes. */
export async function requestCreditNote(invoiceId: string, amountRaw: number, reasonRaw: string): Promise<void> {
  await refuseDuringAssist('requestCreditNote');
  const inv = await invoiceFor(invoiceId);
  if (!inv) throw new CreditNoteError(NOT_AVAILABLE);
  await seeJobCard(inv.jobCardId, 'requestCreditNote');
  const user = await creditNoteAsker(inv.branchId, 'requestCreditNote');
  const amount = r2(Number(amountRaw));
  const reason = visibleText(reasonRaw, 300);
  if (!Number.isFinite(amount) || amount <= 0) throw new CreditNoteError('Enter the amount to credit (more than ₦0).');
  if (reason.length < 3) throw new CreditNoteError('Say why the invoice needs correcting.');
  const already = net(inv.creditNotes.filter((c) => c.status !== 'DECLINED'));
  if (amount > r2(Number(inv.total) - already)) throw new CreditNoteError(`That is more than is left on the invoice. At most ${nairaText(Math.max(0, r2(Number(inv.total) - already)))} can be credited.`);
  await prisma.creditNote.create({ data: { invoiceId: inv.id, amount, reason, requestedById: user.id } });
  await writeAuditLog({ userId: user.id, action: 'credit_note.requested', entityType: 'JobCard', entityId: inv.jobCardId, metadata: { invoiceNumber: inv.invoiceNumber, amount, reason } });
  // The MD, and a role the organisation switched the approval on for (Roles): never a role that cannot approve it.
  const md = await prisma.user.findMany({ where: { organisationId: inv.organisationId, isActive: true, accountType: 'EMPLOYEE', roles: { some: { role: { OR: [{ slug: 'owner' }, { permissions: { some: { permission: { key: 'finance.credit_note.approve' } } } }] } } } }, select: { id: true }, take: 25 });
  emailColleaguesLater({
    branchId: inv.branchId, userIds: md.map((m) => m.id), exceptUserId: user.id, path: `/workshop/job-cards/${inv.jobCardId}#invoice`, where: 'credit_note.requested',
    notice: {
      subject: `Credit note to approve: invoice ${inv.invoiceNumber}`, heading: 'A credit note is waiting for your approval',
      intro: `A credit note of ${nairaText(amount)} is asked for on invoice ${inv.invoiceNumber} (Job Card ${inv.jobCard.jobNumber}).`,
      facts: [['Invoice', inv.invoiceNumber], ['Amount', nairaText(amount)], ['Reason', reason]],
      next: 'Approve or decline it on the Job Card.', status: { label: 'Waiting for the MD', tone: 'warning' }, ctaLabel: 'Open the Job Card',
    },
  });
  revalidatePath(`/workshop/job-cards/${inv.jobCardId}`);
}

/** CN-2026-000001 */
async function nextCreditNoteNumber(): Promise<string> {
  const prefix = `CN-${lagosYear()}-`;
  const latest = await prisma.creditNote.findFirst({ where: { creditNoteNumber: { startsWith: prefix } }, orderBy: { creditNoteNumber: 'desc' }, select: { creditNoteNumber: true } });
  return `${prefix}${String(highestSequence(prefix, [latest?.creditNoteNumber]) + 1).padStart(6, '0')}`;
}

/** The MD approves (numbered, lowers what is owed) or declines (with a note). */
export async function decideCreditNote(creditNoteId: string, decision: 'approve' | 'decline', noteRaw?: string): Promise<void> {
  await refuseDuringAssist('decideCreditNote');
  const cn = await prisma.creditNote.findUnique({ where: { id: String(creditNoteId ?? '') }, select: { id: true, amount: true, status: true, requestedById: true, invoice: { select: { id: true, invoiceNumber: true, total: true, branchId: true, jobCardId: true, creditNotes: { select: { id: true, amount: true, status: true } } } } } });
  if (!cn) throw new CreditNoteError(NOT_AVAILABLE);
  await seeJobCard(cn.invoice.jobCardId, 'decideCreditNote');
  await authorize('finance.credit_note.approve', { branchId: cn.invoice.branchId }, 'decideCreditNote', 'Only the MD approves a credit note.');
  const user = await requireUser();
  if (cn.status !== 'REQUESTED') throw new CreditNoteError('This credit note has already been decided.');
  const note = String(noteRaw ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || null;
  if (decision === 'approve') {
    const approvedBefore = net(cn.invoice.creditNotes.filter((c) => c.status === 'APPROVED' && c.id !== cn.id));
    if (r2(approvedBefore + Number(cn.amount)) > Number(cn.invoice.total)) throw new CreditNoteError('Approving this would credit more than the invoice total.');
    const number = await retryOnNumberClash('creditNoteNumber', async () => {
      const n = await nextCreditNoteNumber();
      const moved = await prisma.creditNote.updateMany({ where: { id: cn.id, status: 'REQUESTED' }, data: { status: 'APPROVED', creditNoteNumber: n, decidedById: user.id, decidedAt: new Date() } });
      if (moved.count !== 1) throw new CreditNoteError('This credit note was decided by someone else just now. Refresh the page.');
      return n;
    });
    await writeAuditLog({ userId: user.id, action: 'credit_note.approved', entityType: 'JobCard', entityId: cn.invoice.jobCardId, metadata: { invoiceNumber: cn.invoice.invoiceNumber, creditNoteNumber: number, amount: Number(cn.amount) } });
    // The customer hears of it: the credit note's number, the amount and the new balance (never throws).
    await sendCreditNoteEmail(cn.id);
  } else {
    if (!note) throw new CreditNoteError('Say why the credit note is declined.');
    const moved = await prisma.creditNote.updateMany({ where: { id: cn.id, status: 'REQUESTED' }, data: { status: 'DECLINED', decidedById: user.id, decidedAt: new Date(), declineNote: note } });
    if (moved.count !== 1) throw new CreditNoteError('This credit note was decided by someone else just now. Refresh the page.');
    await writeAuditLog({ userId: user.id, action: 'credit_note.declined', entityType: 'JobCard', entityId: cn.invoice.jobCardId, metadata: { invoiceNumber: cn.invoice.invoiceNumber, amount: Number(cn.amount), note } });
  }
  revalidatePath(`/workshop/job-cards/${cn.invoice.jobCardId}`);
}
