'use server';

import { prisma } from '@ejo/database';
import { authorize, jobReach, orgWhere, reachWhere, refuseDuringAssist, seeJobCard, seeOrNull } from '@/lib/authz/server';
import { writeAuditLog, workshopContactFor, bankDetailsFor } from '@/lib/workshop-core';
import { friendlyError } from '@/lib/errors';
import { websiteBaseUrl } from '@/lib/portal-url';
import { customerLinks } from '@/lib/customer-links-core';
import { customerWhatsAppUrl, paymentReminderMessage } from '@/lib/whatsapp-messages';
import { byCustomer, emailPaymentReminder, receivable, receivables, type Receivable } from '@/lib/receivables';
import { requireUser } from './workshop';

/**
 * Stage 5: Owed and overdue (the MD alone: finance.receivables.view). What
 * each customer owes, invoice by invoice, how many days late, and every
 * reminder sent. The MD can email a reminder now or send it by one tap on
 * WhatsApp; both are logged on the invoice and in the activity history.
 */

const KEY = 'finance.receivables.view' as const;

export async function getOwedAndOverdue(opts: { customerId?: string } = {}) {
  await authorize(KEY, undefined, 'getOwedAndOverdue', 'Only the MD sees what is owed and overdue.');
  // The invoices in reach, and only on Job Cards this person may see (jobReach: a technician's own jobs, were the list ever switched on for one).
  const [org, reach, jobs] = await Promise.all([orgWhere(), reachWhere(KEY), jobReach()]);
  const rows = await receivables({ ...org, ...reach, jobCard: jobs, ...(opts.customerId ? { customerId: opts.customerId } : {}) });
  const total = (f: (r: Receivable) => boolean) => Math.round(rows.filter(f).reduce((s, r) => s + r.balance, 0) * 100) / 100;
  return {
    rows,
    companies: byCustomer(rows),
    totals: {
      owed: total(() => true),
      overdue: total((r) => r.overdue),
      dueSoon: total((r) => r.daysOverdue !== null && r.daysOverdue <= 0 && r.daysOverdue >= -7),
      beforeCollection: total((r) => r.daysOverdue === null),
      invoices: rows.length,
      overdueInvoices: rows.filter((r) => r.overdue).length,
    },
  };
}

/** The invoice, if this person may act on it (in their organisation and reach). */
async function invoiceInReach(invoiceId: string, where: string) {
  const inv = await prisma.invoice.findUnique({ where: { id: String(invoiceId ?? '') }, select: { id: true, branchId: true, organisationId: true, invoiceNumber: true, jobCardId: true } });
  const org = await orgWhere();
  if (!inv || (org.organisationId && inv.organisationId !== org.organisationId)) return null;
  // Its Job Card must be one this person may open, as on the list.
  if (!(await seeJobCard(inv.jobCardId, where).then(() => true, () => false))) return null;
  return seeOrNull(KEY, inv, where);
}

export type ReminderActionState = { ok: boolean; message: string; whatsAppUrl?: string; at: number } | null;

/** "Email a reminder now": sends today's reminder (or "sent by staff" when none is due yet) and logs it. */
export async function emailPaymentReminderNow(invoiceId: string): Promise<ReminderActionState> {
  try {
    await refuseDuringAssist('emailPaymentReminderNow');
    await authorize(KEY, undefined, 'emailPaymentReminderNow', 'Only the MD sends payment reminders from this list.');
    const inv = await invoiceInReach(invoiceId, 'emailPaymentReminderNow');
    if (!inv) return { ok: false, message: 'Invoice not found.', at: Date.now() };
    const me = await requireUser();
    const r = await receivable(inv.id);
    if (!r) return { ok: false, message: 'Nothing is owed on this invoice now.', at: Date.now() };
    const res = await emailPaymentReminder(inv.id, { stage: r.stage ?? 'MANUAL', sentById: me.id });
    if (!res.ok) return { ok: false, message: res.reason, at: Date.now() };
    await writeAuditLog({ userId: me.id, action: 'invoice.payment_reminder_sent', entityType: 'JobCard', entityId: inv.jobCardId, metadata: { invoiceNumber: inv.invoiceNumber, channel: 'EMAIL', stage: r.stage ?? 'MANUAL', balance: r.balance, to: res.to } });
    return { ok: true, message: `Reminder emailed to ${res.to} and logged.`, at: Date.now() };
  } catch (err) {
    return { ok: false, message: friendlyError(err, 'Could not send the reminder.', 'receivables'), at: Date.now() };
  }
}

/**
 * "Remind on WhatsApp": writes the reminder (the same words as the email),
 * logs it on the invoice with who sent it, and returns the WhatsApp link
 * for the MD to tap and send from their own phone.
 */
export async function preparePaymentReminderWhatsApp(invoiceId: string): Promise<ReminderActionState> {
  try {
    await refuseDuringAssist('preparePaymentReminderWhatsApp');
    await authorize(KEY, undefined, 'preparePaymentReminderWhatsApp', 'Only the MD sends payment reminders from this list.');
    const inv = await invoiceInReach(invoiceId, 'preparePaymentReminderWhatsApp');
    if (!inv) return { ok: false, message: 'Invoice not found.', at: Date.now() };
    const me = await requireUser();
    const r = await receivable(inv.id);
    if (!r) return { ok: false, message: 'Nothing is owed on this invoice now.', at: Date.now() };
    if (!r.dueDate) return { ok: false, message: 'This invoice has no due date yet: it is paid before the vehicle is collected.', at: Date.now() };
    const bank = await bankDetailsFor(r.branchId);
    const text = paymentReminderMessage({
      customerName: r.organisation && r.companyName ? r.companyName : r.customerName, organisation: r.organisation,
      invoiceNumber: r.invoiceNumber, jobNumber: r.jobNumber, balance: r.balance, dueOn: r.dueDate, daysOverdue: r.daysOverdue ?? 0,
      bank: /^\d/.test(bank.accountNumber) ? bank : null,
      portalUrl: customerLinks(websiteBaseUrl()).jobCard(r.jobCardId),
      workshop: await workshopContactFor(r.branchId),
    });
    const url = customerWhatsAppUrl({ phone: r.phone, altPhone: r.altPhone }, text);
    if (!url) return { ok: false, message: 'The customer has no phone number WhatsApp can use. Email the reminder instead.', at: Date.now() };
    const stage = r.stage ?? 'MANUAL';
    await prisma.invoiceReminder.create({ data: { organisationId: inv.organisationId, invoiceId: inv.id, stage, channel: 'WHATSAPP', sentById: me.id, sentTo: r.phone ?? r.altPhone, balance: r.balance, dueDate: r.dueDate } });
    await writeAuditLog({ userId: me.id, action: 'invoice.payment_reminder_sent', entityType: 'JobCard', entityId: inv.jobCardId, metadata: { invoiceNumber: inv.invoiceNumber, channel: 'WHATSAPP', stage, balance: r.balance } });
    return { ok: true, message: 'Logged. Tap “Open WhatsApp” and send it from your phone.', whatsAppUrl: url, at: Date.now() };
  } catch (err) {
    return { ok: false, message: friendlyError(err, 'Could not prepare the WhatsApp reminder.', 'receivables'), at: Date.now() };
  }
}

/** Form wrappers for useActionState. */
export async function emailPaymentReminderAction(_prev: ReminderActionState, f: FormData): Promise<ReminderActionState> {
  return emailPaymentReminderNow(String(f.get('invoiceId') ?? ''));
}
export async function whatsAppPaymentReminderAction(_prev: ReminderActionState, f: FormData): Promise<ReminderActionState> {
  return preparePaymentReminderWhatsApp(String(f.get('invoiceId') ?? ''));
}
