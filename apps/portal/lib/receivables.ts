import 'server-only';
import { prisma, type Prisma, vehicleAsKnownBy } from '@ejo/database';
import { sendEmail } from '@/lib/email';
import { logFailure } from '@/lib/log';
import { websiteBaseUrl } from '@/lib/portal-url';
import { customerLinks } from '@/lib/customer-links-core';
import { nairaForPdf } from '@/lib/pdf/document-props';
import { bankDetailsFor } from '@/lib/workshop-core';
import { invoiceDate } from '@/lib/invoices';
import { whatsAppToCustomer } from '@/lib/whatsapp/send';
import { jobRecord } from '@/lib/whatsapp/words';
import { renderCustomerPaymentReminderEmail, paymentReminderWhen } from '@/lib/email-templates/customer-payment-reminder';
import { ageBand, daysOverdue, reminderEmailable, reminderStage } from '@/lib/money-rules';
import { customerName, isHidden } from '@ejo/utils/customer-name';
import { addressee } from '@/lib/addressee';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { invoiceMoney } from '@/lib/receipt-money';
import { unpaidInvoiceBalances, type UnpaidScope } from '@/lib/unpaid-invoices';

/**
 * Stage 5: what customers owe on their invoices, how late it is, and the
 * payment reminders sent (email by the daily run or the MD, WhatsApp by one
 * tap), each one logged on the invoice so no customer can say they were not
 * told. Server only, not actions: the Owed and overdue page reads it through
 * lib/actions/receivables (MD only) and the daily run calls it directly.
 */

const r2 = (n: number) => Math.round(n * 100) / 100;

const ROW_SELECT = {
  id: true, invoiceNumber: true, issuedAt: true, dueDate: true, total: true, branchId: true,
  creditNotes: { where: { status: 'APPROVED' }, select: { amount: true } },
  jobCard: {
    select: {
      id: true, jobNumber: true, status: true,
      payments: { select: { amount: true } }, refunds: { select: { amount: true } },
      vehicle: { select: { id: true, make: true, model: true, plateNumber: true, workshopNumber: true, isPrivate: true } },
      release: { select: { paymentRule: true, releasedAt: true } },
    },
  },
  customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, privateReminders: true, fullName: true, customerType: true, email: true, phone: true, altPhone: true, customerCompany: { select: { companyName: true, paymentTermsDays: true } } } },
  reminders: { orderBy: { sentAt: 'desc' }, take: 20, select: { id: true, stage: true, channel: true, sentAt: true, sentTo: true, sentById: true } },
} satisfies Prisma.InvoiceSelect;

type Row = Prisma.InvoiceGetPayload<{ select: typeof ROW_SELECT }>;

/** Extra A: an unpaid invoice names a car the customer has since sold as they knew it (never its new owner's plate). */
async function asKnownRows(rows: Row[]): Promise<Row[]> {
  if (!rows.length) return rows;
  // One read: only cars that changed owner are looked at again.
  const sold = new Set((await prisma.vehicleOwnerChange.findMany({ where: { vehicleId: { in: [...new Set(rows.map((r) => r.jobCard.vehicle.id))] } }, select: { vehicleId: true } })).map((c) => c.vehicleId));
  if (!sold.size) return rows;
  const out: Row[] = [];
  for (const r of rows) out.push(sold.has(r.jobCard.vehicle.id) ? { ...r, jobCard: { ...r.jobCard, vehicle: await vehicleAsKnownBy(prisma, r.customer.id, r.jobCard.vehicle) } } : r);
  return out;
}

export type ReceivableReminder = { id: string; stage: string; channel: string; sentAt: Date; sentTo: string | null; sentBy: string | null };

export type Receivable = {
  invoiceId: string; invoiceNumber: string; issuedAt: Date; dueDate: Date | null; branchId: string;
  total: number; credited: number; paid: number; balance: number;
  /** Days past the due date (negative: still to go); null with no due date (pays before collection). */
  daysOverdue: number | null; overdue: boolean; band: ReturnType<typeof ageBand> | 'Before collection';
  /** The reminder stage reached today (BEFORE, DUE, AFTER_n), or null. */
  stage: string | null;
  jobCardId: string; jobNumber: string; jobStatus: string; vehicle: string; plate: string | null;
  /** How the vehicle left: CREDIT, CREDIT_OVER_LIMIT, MIN_PAID, MD_OVERRIDE (or FULL); null while it is still here. */
  releasedAs: string | null;
  /** customerName: as this viewer may see it (a private client's label unless they may see private customers). */
  customerId: string; customerName: string; companyName: string | null; organisation: boolean; email: string | null; phone: string | null; altPhone: string | null; paymentTermsDays: number | null;
  /** A private (VIP) customer; remindersOn: the daily run may write to them (the MD switched reminders on for them). */
  isPrivate: boolean; remindersOn: boolean;
  /** A private client's references, the only things a search may match for someone who may not find private customers: P-number and workshop number. */
  privateRef: { privateNumber: number | null; workshopNumber: string | null } | null;
  reminders: ReceivableReminder[];
};

function toReceivable(r: Row, names: Map<string, string>, now: Date, reveal: boolean): Receivable | null {
  if (r.jobCard.status === 'CANCELLED') return null;
  // The one invoice reading (lib/receipt-money), the same sum the database picked the row by (lib/unpaid-invoices).
  const { credited, paidToDate: paid, balance } = invoiceMoney(r);
  if (balance <= 0) return null;
  const late = r.dueDate ? daysOverdue(r.dueDate, now) : null;
  const c = r.customer;
  const v = r.jobCard.vehicle;
  // Phase 2: a private client reads as "Private client P-0007" with no contact details for a viewer who may not see them.
  const hidden = isHidden(c, reveal);
  return {
    invoiceId: r.id, invoiceNumber: r.invoiceNumber, issuedAt: r.issuedAt, dueDate: r.dueDate, branchId: r.branchId,
    total: Number(r.total), credited, paid, balance,
    daysOverdue: late, overdue: late !== null && late > 0, band: late === null ? 'Before collection' : ageBand(late),
    stage: r.dueDate ? reminderStage(r.dueDate, now) : null,
    jobCardId: r.jobCard.id, jobNumber: r.jobCard.jobNumber, jobStatus: String(r.jobCard.status),
    vehicle: [v.make, v.model].filter(Boolean).join(' ') || 'Vehicle', plate: vehicleTag(v, reveal),
    releasedAs: r.jobCard.release?.paymentRule ?? (r.jobCard.release ? 'FULL' : null),
    customerId: c.id, customerName: customerName(c, reveal),
    companyName: hidden ? null : c.customerCompany?.companyName ?? null, organisation: String(c.customerType) === 'ORGANIZATION',
    email: hidden ? null : c.email, phone: hidden ? null : c.phone, altPhone: hidden ? null : c.altPhone, paymentTermsDays: c.customerCompany?.paymentTermsDays ?? null,
    isPrivate: c.isPrivate, remindersOn: !c.isPrivate || c.privateReminders,
    privateRef: c.isPrivate ? { privateNumber: c.privateNumber ?? null, workshopNumber: v.workshopNumber ?? null } : null,
    reminders: r.reminders.map((m) => ({ id: m.id, stage: m.stage, channel: m.channel, sentAt: m.sentAt, sentTo: m.sentTo, sentBy: m.sentById ? names.get(m.sentById) ?? 'Former staff member' : null })),
  };
}


/** The part of `where` the database can narrow the unpaid invoices by before reading them (the rest is applied after, to the unpaid ones only). */
function unpaidScope(where: Prisma.InvoiceWhereInput, dueBy?: Date): UnpaidScope {
  const str = (v: unknown) => (typeof v === 'string' ? v : null);
  return { organisationId: str(where.organisationId), customerId: str(where.customerId), invoiceId: str(where.id), dueBy: dueBy ?? null };
}

/**
 * Every invoice with a balance within `where`, most overdue first. `reveal`: the viewer may see private customers
 * (the daily run and the senders do). The database picks the invoices that still have a balance first, with no
 * limit, so paid history never crowds out an unpaid invoice: the totals and counts cover every unpaid one.
 */
export async function receivables(where: Prisma.InvoiceWhereInput, now = new Date(), reveal = true, dueBy?: Date): Promise<Receivable[]> {
  const unpaid = await unpaidInvoiceBalances(unpaidScope(where, dueBy));
  if (unpaid.size === 0) return [];
  const rows = await asKnownRows(await prisma.invoice.findMany({ where: { AND: [where, { id: { in: [...unpaid.keys()] } }, { jobCard: { status: { not: 'CANCELLED' } } }] }, orderBy: { issuedAt: 'asc' }, select: ROW_SELECT }));
  const ids = [...new Set(rows.flatMap((r) => r.reminders.map((m) => m.sentById)).filter((x): x is string => Boolean(x)))];
  const people = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true } }) : [];
  const names = new Map(people.map((p) => [p.id, p.fullName] as const));
  return rows
    .map((r) => toReceivable(r, names, now, reveal))
    .filter((r): r is Receivable => r !== null)
    .sort((a, b) => (b.daysOverdue ?? -1e6) - (a.daysOverdue ?? -1e6) || b.balance - a.balance);
}

/** One invoice's receivable (null when paid, cancelled or not found). */
export async function receivable(invoiceId: string, now = new Date()): Promise<Receivable | null> {
  return (await receivables({ id: invoiceId }, now))[0] ?? null;
}

export type CompanyOwed = { customerId: string; name: string; organisation: boolean; paymentTermsDays: number | null; invoices: number; owed: number; overdue: number; oldestDays: number | null };

/** Owed per customer (company or person), the most overdue first. */
export function byCustomer(rows: Receivable[]): CompanyOwed[] {
  const m = new Map<string, CompanyOwed>();
  for (const r of rows) {
    const k = m.get(r.customerId) ?? { customerId: r.customerId, name: r.companyName ?? r.customerName, organisation: r.organisation, paymentTermsDays: r.paymentTermsDays, invoices: 0, owed: 0, overdue: 0, oldestDays: null };
    k.invoices += 1;
    k.owed = r2(k.owed + r.balance);
    if (r.overdue) k.overdue = r2(k.overdue + r.balance);
    if (r.daysOverdue !== null && (k.oldestDays === null || r.daysOverdue > k.oldestDays)) k.oldestDays = r.daysOverdue;
    m.set(r.customerId, k);
  }
  return [...m.values()].sort((a, b) => b.overdue - a.overdue || (b.oldestDays ?? -1e6) - (a.oldestDays ?? -1e6) || b.owed - a.owed);
}

/** A reminder emailed by staff within this long of another on the same invoice is the same press, sent again. */
const SAME_REMINDER_MS = 60_000;

export type ReminderSent = { ok: true; to: string } | { ok: false; reason: string };

/**
 * Emails a payment reminder for one invoice and logs it on the invoice.
 * The daily run passes `autoKey` ("<invoiceId>:<stage>"): the log row is
 * written first and is unique, so each stage goes once even if two runs
 * overlap; a failed send removes it so the next run tries again.
 */
export async function emailPaymentReminder(invoiceId: string, opts: { stage: string; sentById: string | null; auto?: boolean; now?: Date }): Promise<ReminderSent> {
  const now = opts.now ?? new Date();
  const r = await receivable(invoiceId, now);
  if (!r) return { ok: false, reason: 'Nothing is owed on this invoice.' };
  if (!r.dueDate) return { ok: false, reason: 'This invoice has no due date yet: it is paid before the vehicle is collected.' };
  // A reserved placeholder (".invalid") is never sent to, so it must never be logged as sent.
  if (!reminderEmailable(r.email)) return { ok: false, reason: 'The customer has no email address. Use WhatsApp.' };
  const org = await prisma.invoice.findUnique({ where: { id: invoiceId }, select: { organisationId: true, organisation: { select: { name: true } }, branch: { select: { name: true } }, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, fullName: true, customerType: true } } } });
  if (!org) return { ok: false, reason: 'Invoice not found.' };
  let logId: string | null = null;
  try {
    // The log row first, with the invoice locked: two presses (or two posts) at the same moment send one email.
    // An automatic one is once per stage (its unique autoKey); one sent by staff is once a minute.
    const log = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "invoices" WHERE "id" = ${invoiceId} FOR UPDATE`;
      if (!opts.auto && (await tx.invoiceReminder.findFirst({ where: { invoiceId, channel: 'EMAIL', sentAt: { gte: new Date(Date.now() - SAME_REMINDER_MS) } }, select: { id: true } }))) return null;
      return tx.invoiceReminder.create({
        data: { organisationId: org.organisationId, invoiceId, stage: opts.stage, channel: 'EMAIL', sentById: opts.sentById, sentTo: r.email, balance: r.balance, dueDate: r.dueDate!, sentAt: now, autoKey: opts.auto ? `${invoiceId}:${opts.stage}` : null },
        select: { id: true },
      });
    });
    if (!log) return { ok: false, reason: 'A reminder was emailed for this invoice a moment ago. Check its reminder history before sending another.' };
    logId = log.id;
  } catch (err) {
    if (opts.auto && (err as { code?: string }).code === 'P2002') return { ok: false, reason: 'Already sent at this stage.' };
    throw err;
  }
  try {
    const website = websiteBaseUrl();
    const late = r.daysOverdue ?? 0;
    const due = invoiceDate(r.dueDate);
    await sendEmail(
      r.email!,
      `Payment reminder: invoice ${r.invoiceNumber}, ${paymentReminderWhen(late, due).title.toLowerCase()}`,
      renderCustomerPaymentReminderEmail({
        // The customer's own name and title (or the fleet's contact person): the message goes to them.
        ...(await addressee(org.customer)),
        invoiceNumber: r.invoiceNumber, jobNumber: r.jobNumber, vehicleDescription: r.vehicle,
        issuedOn: invoiceDate(r.issuedAt), dueOn: due, daysOverdue: late,
        totalAmount: nairaForPdf(r2(r.total - r.credited)), balanceDue: nairaForPdf(r.balance),
        ...(await bankDetailsFor(r.branchId)),
        dashboardUrl: customerLinks(website).jobCard(r.jobCardId),
        logoUrl: `${website}/images/logo/email-logo.png`,
        companyName: org.organisation.name, branchName: org.branch.name,
      }),
    );
    // With automatic WhatsApp set up (Meta's platform), the approved template goes too; with the free one-tap only, nothing more happens here.
    if (opts.auto) {
      await whatsAppToCustomer({
        customerId: r.customerId, key: 'payment_reminder', related: { type: 'JobCard', id: r.jobCardId },
        values: { invoiceNumber: r.invoiceNumber, record: jobRecord(r.jobNumber), when: paymentReminderWhen(late, due).line, balance: nairaForPdf(r.balance), bank: await bankLine(r.branchId) },
      }).catch(() => null);
    }
    return { ok: true, to: r.email! };
  } catch (err) {
    if (logId) await prisma.invoiceReminder.delete({ where: { id: logId } }).catch(() => null);
    logFailure('Failed to send the payment reminder for invoice', r.invoiceNumber, err);
    return { ok: false, reason: 'The email could not be sent. Try again shortly.' };
  }
}

/** "Bank, account name, account 0123…" for the WhatsApp texts; empty when the branch has none set. */
export async function bankLine(branchId: string): Promise<string> {
  const b = await bankDetailsFor(branchId);
  return /^\d/.test(b.accountNumber) ? `${b.bankName}, ${b.accountName}, account ${b.accountNumber}` : 'the account on your invoice';
}

/** How long the daily run may spend on reminders (the cron has 60 seconds for all its jobs). */
const REMINDER_RUN_MS = 35_000;
/** Reminders sent at once, a batch at a time. */
const REMINDER_BATCH = 10;

/**
 * The daily run: for every invoice with a balance and a due date, emails the
 * reminder stage reached (3 days before, on the day, 3 days after, then every
 * 7 days), once per stage. The stage stays reached until the next one, so an
 * invoice not reached on one run (the run did not run that day, or ran out of
 * time) is sent on the next, still once per stage. Every invoice due is
 * worked through in batches: none is dropped by a cap. If time runs out the
 * rest wait for the next run, and that is logged and counted (`left`).
 */
export async function sendDuePaymentReminders(now = new Date(), budgetMs = REMINDER_RUN_MS): Promise<{ checked: number; sent: number; skipped: number; failed: number; left: number }> {
  const started = Date.now();
  const from = new Date(now.getTime() + 4 * 86_400_000);
  const rows = await receivables({ dueDate: { not: null, lte: from } }, now, true, from);
  let sent = 0;
  let failed = 0;
  // Only the invoices with a stage due today, an address to send to, and not yet emailed at that stage,
  // so a long list of ones already done (or with no email) never crowds out today's.
  // Phase 2: a private client is written to automatically only when the MD switched reminders on for them.
  const due = rows.filter((r) => r.stage && r.remindersOn && reminderEmailable(r.email) && !r.reminders.some((m) => m.channel === 'EMAIL' && m.stage === r.stage));
  let skipped = rows.length - due.length;
  let done = 0;
  // Most overdue first (receivables' order): if time runs out, the newest wait a day, the longest owed do not.
  while (done < due.length) {
    if (Date.now() - started > budgetMs) break;
    const batch = due.slice(done, done + REMINDER_BATCH);
    const results = await Promise.all(batch.map((r) =>
      emailPaymentReminder(r.invoiceId, { stage: r.stage!, sentById: null, auto: true, now }).catch((err) => { logFailure('Payment reminder failed', r.invoiceNumber, err); return { ok: false as const, reason: 'error' }; })));
    for (const res of results) {
      if (res.ok) sent++;
      else if (res.reason === 'error' || res.reason.startsWith('The email could not')) failed++;
      else skipped++;
    }
    done += batch.length;
  }
  const left = due.length - done;
  if (left > 0) logFailure('Payment reminders stopped for time; the rest go on the next run', `${left} of ${due.length} left`);
  return { checked: rows.length, sent, skipped, failed, left };
}
