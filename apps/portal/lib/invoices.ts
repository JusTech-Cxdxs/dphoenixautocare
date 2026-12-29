import { addressee } from '@/lib/addressee';
import { titledName } from '@ejo/utils/customer-name';
import { renderToBuffer } from '@react-pdf/renderer';
import { prisma, type Prisma, vehicleAsKnownBy } from '@ejo/database';
import { lockExisting } from '@/lib/integrity';
import { isUniqueClashOn, retryOnNumberClash } from '@/lib/integrity-core';
import { highestSequence } from '@/lib/recycle-bin/numbers';
import { lagosYear } from '@/lib/utils/format-date';
import { BILLING_SETTINGS_SELECT, jobCardTotals } from '@/lib/estimate-billing';
import { estimateLineOrder } from '@/lib/estimate-sections';
import { invoiceDueDate, isOnCredit } from '@/lib/credit-core';
import { invoiceLinesFrom, invoicePdfProps, letterhead, nairaForPdf, type InvoiceLine } from '@/lib/pdf/document-props';
import { InvoicePdf } from '@/lib/pdf/invoice-pdf';
import { bankDetailsFor, writeAuditLog } from '@/lib/workshop-core';
import { sendEmail } from '@/lib/email';
import { renderCustomerCreditNoteEmail, renderCustomerInvoiceEmail } from '@/lib/email-templates/customer-invoice';
import { portalBaseUrl, websiteBaseUrl } from '@/lib/portal-url';
import { customerLinks } from '@/lib/customer-links-core';
import { logFailure } from '@/lib/log';
import { whatsAppInvoice } from '@/lib/whatsapp/documents';
import { invoiceMoney } from '@/lib/receipt-money';
import { currentTermsVersion, termsForVersion } from '@/lib/document-terms';
import { asksToAgree } from '@ejo/utils/document-terms';
import { priceVerdict } from '@/lib/approved-price-core';
import { toKobo } from '@ejo/utils/billing';
import { AUTO_ISSUE_WORDS, INVOICE_FIRST, INVOICE_FIRST_SWITCHED_OFF, invoiceIssuesItself, invoiceMissing, selfIssuer, type AutoIssue, type GateJob, type SelfIssuer } from '@/lib/invoice-gate-core';
import { allows } from '@/lib/authz/server';
import { INVOICE_ISSUE } from '@/lib/authz/catalogue';
import { isPlainMessage } from '@/lib/errors';

/**
 * Invoices (server only, not a server action: the guarded actions are in
 * lib/actions/invoices.ts). One invoice per Job Card, issued when the work
 * is completed. Its figures and lines are frozen at issue, so a reprint is
 * always the document the customer was given.
 */

/** A Job Card whose work is finished can carry an invoice. */
export const INVOICEABLE_STATUSES = ['COMPLETED', 'READY_FOR_COLLECTION', 'CHECKED_OUT', 'CLOSED'] as const;

const GATE_SELECT = { status: true, reworkOfId: true, reworkCharge: true, invoice: { select: { id: true } }, estimate: { select: { customerApprovedAt: true, customerApprovedVia: true } } } as const;

/** The job as the invoice gate reads it (lib/invoice-gate-core). */
export async function gateJobOf(jobCardId: string, db: Pick<Prisma.TransactionClient, 'jobCard'> = prisma): Promise<GateJob | null> {
  const j = await db.jobCard.findUnique({ where: { id: jobCardId }, select: GATE_SELECT });
  return j ? { status: String(j.status), reworkOfId: j.reworkOfId, reworkCharge: j.reworkCharge ? String(j.reworkCharge) : null, invoiced: Boolean(j.invoice), estimate: j.estimate } : null;
}

/**
 * Stage 5: before a release, close or check-out. Issues the invoice where it issues itself (lib/invoice-gate-core)
 * and says what stops the vehicle leaving otherwise (null: nothing). Never lets a charged job leave with no invoice.
 */
export async function invoiceBeforeLeaving(jobCardId: string, issuedById: string): Promise<string | null> {
  const j = await gateJobOf(jobCardId);
  if (!j) return null;
  const missing = invoiceMissing(j);
  if (!missing || missing !== INVOICE_FIRST || !invoiceIssuesItself(j)) return missing;
  // Stage 5: issued here by the person moving the vehicle on, so only if the MD has invoices switched on for them
  // (the MD always: a release by the MD never waits for anyone else).
  if (!(await allows(INVOICE_ISSUE))) return INVOICE_FIRST_SWITCHED_OFF;
  try {
    const issued = await ensureInvoice(jobCardId, issuedById);
    if (issued?.created) await sendInvoiceEmail(issued.invoice.id);
    return issued ? null : INVOICE_FIRST;
  } catch (err) {
    const m = err instanceof Error ? err.message : '';
    // A price refusal is said in plain words (lib/approved-price-core); anything else is logged, and the vehicle waits.
    if (m && isPlainMessage(m)) return m;
    logFailure('The invoice could not be issued before the vehicle left', jobCardId, err);
    return INVOICE_FIRST;
  }
}


/**
 * Stage 5 (N3): the invoice a step issues by itself (completing the work on an agreed price, the rework decision on
 * finished work), by the MD's invoice switch (lib/invoice-gate-core selfIssuer). "wait": nothing is issued or emailed;
 * the job shows "Invoice waiting" and so does the to-do list of the MD and of those who issue invoices.
 */
export async function issueAfterStep(jobCardId: string, userId: string, step: AutoIssue): Promise<SelfIssuer> {
  const [issues, records, closes] = await Promise.all([allows(INVOICE_ISSUE), allows('workshop.payment.record'), allows('workshop.close.approve')]);
  const who = selfIssuer({ issuesInvoices: issues, handlesMoney: records || closes });
  if (who === 'wait') {
    await writeAuditLog({ userId, action: 'invoice.waiting', entityType: 'JobCard', entityId: jobCardId, metadata: { reason: 'Preparing and issuing invoices is switched off for this role' } });
    return who;
  }
  const issued = await ensureInvoice(jobCardId, userId, undefined, who === 'automatic' ? step : undefined);
  if (issued?.created) await sendInvoiceEmail(issued.invoice.id);
  return who;
}

/** INV-2026-000001 */
async function nextInvoiceNumber(db: Pick<typeof prisma, 'invoice'>): Promise<string> {
  const prefix = `INV-${lagosYear()}-`;
  const latest = await db.invoice.findFirst({ where: { invoiceNumber: { startsWith: prefix } }, orderBy: { invoiceNumber: 'desc' }, select: { invoiceNumber: true } });
  return `${prefix}${String(highestSequence(prefix, [latest?.invoiceNumber]) + 1).padStart(6, '0')}`;
}

/** "21 November 2026", in Lagos. */
export const invoiceDate = (d: Date) => d.toLocaleDateString('en-NG', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Lagos' });

const net = (rows: { amount: unknown }[]) => rows.reduce((s, r) => s + Number(r.amount ?? 0), 0);

/**
 * The Job Card's invoice: the one already issued, or a new one now. Called
 * when the Job Card moves to COMPLETED and by "Issue invoice" (older Job
 * Cards). Idempotent: a second call, or two at the same instant, hand back
 * the same invoice (`created: false`). Null when there is nothing to invoice
 * yet (no Manager-approved estimate, or the work is not finished).
 */
export type IssuedInvoice = { invoice: { id: string; invoiceNumber: string }; created: boolean };

export async function ensureInvoice(jobCardId: string, issuedById: string, expect?: { totalKobo: number; changed: string }, automatic?: AutoIssue): Promise<IssuedInvoice | null> {
  const existing = await prisma.invoice.findUnique({ where: { jobCardId }, select: { id: true, invoiceNumber: true } });
  if (existing) return { invoice: existing, created: false };
  try {
    const made = await retryOnNumberClash('invoiceNumber', () => prisma.$transaction(async (tx) => issueInvoiceIn(tx, jobCardId, issuedById, expect, automatic)));
    if (made?.created) {
      // Stage 5: issued by the step itself is never recorded as the person's act (they are named as whose step it followed).
      await writeAuditLog(automatic
        ? { userId: null, action: 'invoice.issued', entityType: 'JobCard', entityId: jobCardId, metadata: { invoiceNumber: made.invoice.invoiceNumber, invoiceId: made.invoice.id, automatic: AUTO_ISSUE_WORDS[automatic], stepBy: issuedById } }
        : { userId: issuedById, action: 'invoice.issued', entityType: 'JobCard', entityId: jobCardId, metadata: { invoiceNumber: made.invoice.invoiceNumber, invoiceId: made.invoice.id } });
    }
    return made;
  } catch (err) {
    // Two issues at the same instant: the other one won; hand back its invoice.
    if (isUniqueClashOn(err, 'jobCardId')) {
      const won = await prisma.invoice.findUnique({ where: { jobCardId }, select: { id: true, invoiceNumber: true } });
      if (won) return { invoice: won, created: false };
    }
    throw err;
  }
}

/**
 * The invoice issued inside the caller's transaction (the Job Card locked first). Phase 5: the direct invoice creates
 * its Job Card and issues its invoice in one transaction through this; Stage 5: "Prepare the invoice" saves the
 * lines on the screen and issues the invoice in one transaction through it too.
 */
export async function issueInvoiceIn(tx: Prisma.TransactionClient, jobCardId: string, issuedById: string, expect?: { totalKobo: number; changed: string }, automatic?: AutoIssue): Promise<IssuedInvoice | null> {
  // Under the Job Card's lock, like a payment: the figures are read and frozen in one step.
  await lockExisting(tx, 'jobCard', [jobCardId], 'This Job Card no longer exists — refresh the page.');
  const already = await tx.invoice.findUnique({ where: { jobCardId }, select: { id: true, invoiceNumber: true } });
  if (already) return { invoice: already, created: false };
  // Stage 5: a rework is invoiced only once the MD has decided free or charged; free means every line is covered by us.
  const rw = await tx.jobCard.findUnique({ where: { id: jobCardId }, select: { reworkOfId: true, reworkCharge: true, reworkOf: { select: { jobNumber: true } } } });
  if (rw?.reworkOfId && !rw.reworkCharge) return null;
  if (rw?.reworkOfId && rw.reworkCharge === 'FREE') {
    await tx.estimateLineItem.updateMany({ where: { estimate: { jobCardId }, billTo: 'CUSTOMER' }, data: { billTo: 'INTERNAL', billToNote: reworkFreeNote(rw.reworkOf?.jobNumber) } });
  }
  const jc = await tx.jobCard.findUnique({
    where: { id: jobCardId },
    select: {
      status: true, workStartedAt: true, branchId: true, customerId: true, continuedWithoutCustomerHow: true, directInvoice: true,
      customer: { select: { customerType: true, customerCompany: { select: { paymentTermsDays: true, creditLimit: true, creditApprovedAt: true } } } },
      branch: { select: { businessUnit: { select: { organisationId: true, organisation: { select: { ...BILLING_SETTINGS_SELECT, invoiceWarrantyOn: true, invoiceWarrantyText: true } } } } } },
      payments: { select: { amount: true } },
      refunds: { select: { amount: true } },
      estimate: {
        select: {
          status: true, discountAmount: true, discountReason: true, vatRate: true, customerApprovedAt: true, customerApprovedVia: true, customerApprovedTotal: true,
          lineItems: { orderBy: estimateLineOrder(), select: { type: true, description: true, quantity: true, exactQuantity: true, unitPrice: true, amount: true, unitOfMeasure: true, billTo: true, discountAmount: true } },
        },
      },
    },
  });
  if (!jc || !(INVOICEABLE_STATUSES as readonly string[]).includes(jc.status) || jc.estimate?.status !== 'MANAGER_APPROVED') return null;
  const settings = jc.branch.businessUnit.organisation;
  const t = jobCardTotals(jc.estimate, settings);
  // Where money leaves: a rework's invoice never charges more than the customer agreed to (lib/approved-price-core),
  // however its work started: no approval, or one given while it was free, counts as ₦0.
  const verdict = priceVerdict(
    { rework: Boolean(rw?.reworkOfId), mdInstruction: jc.continuedWithoutCustomerHow === 'MD_INSTRUCTION', status: jc.status, workStartedAt: jc.workStartedAt, approvedAt: jc.estimate.customerApprovedAt, approvedVia: jc.estimate.customerApprovedVia, approvedTotal: jc.estimate.customerApprovedTotal },
    { beforeKobo: toKobo(t.total), afterKobo: toKobo(t.total), change: 'invoice' },
  );
  if (!verdict.ok) throw new Error(verdict.reason);
  // Stage 5: "Prepare the invoice" issues exactly the figures on the colleague's screen (checked under the same lock).
  if (expect && toKobo(t.total) !== expect.totalKobo) throw new Error(expect.changed);
  // An organisation on credit pays by the due date (its payment terms); otherwise before collection.
  const issuedAt = new Date();
  const company = jc.customer.customerCompany;
  // Phase 5: a direct invoice has no collection to pay before: anyone not on credit is due on the day it is issued,
  // so an unpaid one is on Owed and in the reminders with a date.
  const dueDate = isOnCredit(String(jc.customer.customerType), company) ? invoiceDueDate(issuedAt, company!.paymentTermsDays!) : jc.directInvoice ? issuedAt : null;
  const invoice = await tx.invoice.create({
    data: {
      invoiceNumber: await nextInvoiceNumber(tx),
      organisationId: jc.branch.businessUnit.organisationId,
      branchId: jc.branchId,
      jobCardId,
      customerId: jc.customerId,
      subtotal: t.subtotal,
      lineDiscounts: t.lineDiscounts,
      discountAmount: t.discountAmount,
      discountReason: t.discountAmount > 0 ? jc.estimate.discountReason : null,
      vatRate: t.vatRate,
      vatAmount: t.vatAmount,
      vatNumber: t.vatRate > 0 ? settings.vatNumber : null,
      total: t.total,
      amountPaidAtIssue: Math.max(0, Math.round((net(jc.payments) - net(jc.refunds)) * 100) / 100),
      lines: invoiceLinesFrom(jc.estimate.lineItems) as unknown as Prisma.InputJsonValue,
      issuedAt,
      dueDate,
      // The warranty wording is frozen at issue: an issued invoice is locked.
      warrantyText: warrantyLineOf(settings),
      // Phase 3: the Terms in force now are the invoice's for good (a reprint shows this version).
      termsVersion: await currentTermsVersion(jc.branch.businessUnit.organisationId, tx),
      issuedById,
      issuedAutomatically: automatic ?? null,
    },
    select: { id: true, invoiceNumber: true },
  });
  return { invoice, created: true };
}

/**
 * A Job Card leaving on credit: its invoice carries the due date. An invoice
 * issued before the customer's credit terms were set gets it now (issued
 * date + the terms); one that already has a date keeps it.
 */
export async function setInvoiceDueDate(invoiceId: string, paymentTermsDays: number): Promise<void> {
  const inv = await prisma.invoice.findUnique({ where: { id: invoiceId }, select: { issuedAt: true, dueDate: true } });
  if (!inv || inv.dueDate || paymentTermsDays <= 0) return;
  await prisma.invoice.updateMany({ where: { id: invoiceId, dueDate: null }, data: { dueDate: invoiceDueDate(inv.issuedAt, paymentTermsDays) } });
}

/** An organisation customer on credit now, whose invoice has no due date yet: it gets one (issued date + its terms). */
async function dueDateIfOnCredit(invoiceId: string): Promise<void> {
  const inv = await prisma.invoice.findUnique({ where: { id: invoiceId }, select: { dueDate: true, customer: { select: { customerType: true, customerCompany: { select: { paymentTermsDays: true, creditLimit: true, creditApprovedAt: true } } } } } });
  if (!inv || inv.dueDate) return;
  const company = inv.customer.customerCompany;
  if (isOnCredit(String(inv.customer.customerType), company)) await setInvoiceDueDate(invoiceId, company!.paymentTermsDays!);
}

/** Stage 5: an individual released with a balance owes it at once: the invoice is due on the day of release. */
export async function setInvoiceDueNow(invoiceId: string): Promise<void> {
  await prisma.invoice.updateMany({ where: { id: invoiceId, dueDate: null }, data: { dueDate: new Date() } });
}

/** Everything a printed or PDF invoice shows. */
export const INVOICE_DOCUMENT_SELECT = {
  id: true, invoiceNumber: true, issuedAt: true, dueDate: true, subtotal: true, lineDiscounts: true, discountAmount: true, discountReason: true,
  vatRate: true, vatAmount: true, vatNumber: true, total: true, amountPaidAtIssue: true, lines: true, warrantyText: true,
  // Phase 3: the Terms of the version the invoice was issued with (lib/document-terms).
  organisationId: true, termsVersion: true,
  // Issued by a step (completing the job), not by a person: every copy says so (issuedByWords).
  issuedAutomatically: true,
  issuedBy: { select: { fullName: true } },
  jobCard: {
    select: {
      id: true, jobNumber: true, branchId: true, mileageAtCheckIn: true,
      // Stage 5: done on the MD's instruction: its invoice never says "By approving you agree".
      continuedWithoutCustomerHow: true,
      payments: { select: { amount: true } },
      refunds: { select: { amount: true } },
      vehicle: { select: { id: true, workshopNumber: true, isPrivate: true, make: true, model: true, year: true, plateNumber: true, chassisNumber: true } },
    },
  },
  customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, fullName: true, phone: true, email: true, address: true, customerType: true, customerCompany: { select: { companyName: true } } } },
  branch: { select: { id: true, name: true, address: true, hotlines: true, email: true } },
  organisation: { select: { name: true, legalName: true, hqAddress: true, poBox: true, rcNumber: true, hotlines: true, website: true, email: true } },
  // Stage 4: approved credit notes lower what is owed on the invoice (the invoice itself never changes).
  creditNotes: { where: { status: 'APPROVED' }, orderBy: { decidedAt: 'asc' }, select: { creditNoteNumber: true, amount: true, reason: true, decidedAt: true } },
} satisfies Prisma.InvoiceSelect;

export type InvoiceDocument = Prisma.InvoiceGetPayload<{ select: typeof INVOICE_DOCUMENT_SELECT }>;

/** Extra A: an invoice names a car the customer has since sold as they knew it (never its new owner's plate). Before any masking. */
export async function invoiceAsKnown<T extends { customer: { id: string }; jobCard: { vehicle: { id: string } } } | null>(inv: T): Promise<T> {
  if (!inv) return inv;
  return { ...inv, jobCard: { ...inv.jobCard, vehicle: await vehicleAsKnownBy(prisma, inv.customer.id, inv.jobCard.vehicle) } };
}

/** What the customer has paid towards the invoice now (payments less refunds): lib/receipt-money invoiceMoney. */
export const paidTowards = (inv: InvoiceDocument) => invoiceMoney(inv).paidToDate;

/** Stage 5: the reason on each line of a free rework. */
export const reworkFreeNote = (original: string | null | undefined) => `Rework of job card ${original ?? 'an earlier job'}: free (our workmanship, the MD's decision)`;

/** Stage 4: approved credit notes on a Job Card's invoice, added up (0 when none): what payments may not go beyond. Server only, not an action. */
export async function creditedOnJobCard(jobCardId: string): Promise<number> {
  const rows = await prisma.creditNote.findMany({ where: { status: 'APPROVED', invoice: { jobCardId } }, select: { amount: true } });
  return Math.round(net(rows) * 100) / 100;
}

/** Stage 4: approved credit notes on the invoice, added up (lib/receipt-money invoiceMoney). */
export const creditedOn = (inv: InvoiceDocument) => invoiceMoney(inv).credited;

/** Stage 4: what is still owed on the invoice: total, less credit notes, less what was paid (never below ₦0). */
export const invoiceBalance = (inv: InvoiceDocument) => invoiceMoney(inv).balance;

/** Stage 4: the workmanship warranty line, when the organisation switched it on (default off). */
export const DEFAULT_WARRANTY_TEXT = 'Workmanship warranty: our labour on this job is guaranteed for 30 days or 1,000 km, whichever comes first. Parts carry the maker’s own warranty.';
export const warrantyLineOf = (org: { invoiceWarrantyOn: boolean; invoiceWarrantyText: string | null }) => (org.invoiceWarrantyOn ? (org.invoiceWarrantyText?.trim() || DEFAULT_WARRANTY_TEXT) : null);

/** The name an invoice is addressed to: the organisation for a company customer, else the person. */
export function billToName(c: InvoiceDocument['customer']): string {
  return c.customerType === 'ORGANIZATION' && c.customerCompany?.companyName ? c.customerCompany.companyName : titledName(c);
}

/** The invoice's frozen lines, read back. */
export const invoiceLines = (inv: { lines: unknown }) => (Array.isArray(inv.lines) ? (inv.lines as InvoiceLine[]) : []);

export async function invoicePdfBuffer(inv: InvoiceDocument): Promise<Buffer> {
  const c = inv.customer;
  return renderToBuffer(InvoicePdf(invoicePdfProps({
    letterhead: letterhead(inv.organisation, inv.branch, portalBaseUrl()),
    bank: await bankDetailsFor(inv.branch.id),
    invoiceNumber: inv.invoiceNumber,
    issuedOnLabel: invoiceDate(inv.issuedAt),
    dueOnLabel: inv.dueDate ? invoiceDate(inv.dueDate) : null,
    jobNumber: inv.jobCard.jobNumber,
    customer: { name: billToName(c), contact: [c.customerType === 'ORGANIZATION' ? c.fullName : null, c.phone, c.email].filter(Boolean).join(' · ') || null, address: c.address },
    vehicle: { ...inv.jobCard.vehicle, plateNumber: inv.jobCard.vehicle.plateNumber ?? inv.jobCard.vehicle.workshopNumber, mileage: inv.jobCard.mileageAtCheckIn },
    lines: invoiceLines(inv),
    figures: inv,
    amountPaid: paidTowards(inv),
    credits: inv.creditNotes.map((c) => ({ number: c.creditNoteNumber ?? 'pending', amount: Number(c.amount) })),
    terms: await termsForVersion(inv.organisationId, inv.termsVersion),
    continuedHow: inv.jobCard.continuedWithoutCustomerHow,
    warrantyText: inv.warrantyText,
  })));
}

/**
 * Emails the invoice, with its PDF, to the customer when they have an email
 * address — and sends it on WhatsApp with the same PDF when the customer
 * agreed to WhatsApp (lib/whatsapp/documents; whether or not they have an
 * email). Never throws: a failure is logged and the invoice stands.
 */
export async function sendInvoiceEmail(invoiceId: string): Promise<boolean> {
  // An organisation on credit pays by the due date: an invoice issued before its terms were set gets it now (as at check-out),
  // so the email, the PDF and WhatsApp all carry it.
  await dueDateIfOnCredit(invoiceId).catch((err) => logFailure('Failed to set the invoice due date', invoiceId, err));
  await whatsAppInvoice(invoiceId, null);
  try {
    const inv = await invoiceAsKnown(await prisma.invoice.findUnique({ where: { id: invoiceId }, select: INVOICE_DOCUMENT_SELECT }));
    if (!inv?.customer.email) return false;
    const websiteUrl = websiteBaseUrl();
    const paid = paidTowards(inv);
    const total = Number(inv.total);
    const balance = invoiceBalance(inv);
    const attachments = await invoicePdfBuffer(inv)
      .then((content) => [{ filename: `Invoice-${inv.invoiceNumber}.pdf`, content, contentType: 'application/pdf' }])
      .catch((err) => {
        // A failed PDF never blocks the email.
        logFailure('Failed to make the invoice PDF', inv.invoiceNumber, err);
        return undefined;
      });
    await sendEmail(
      inv.customer.email,
      balance > 0 ? `Your invoice ${inv.invoiceNumber}: job card ${inv.jobCard.jobNumber}` : `Your invoice ${inv.invoiceNumber} (paid): job card ${inv.jobCard.jobNumber}`,
      renderCustomerInvoiceEmail({
        ...(await addressee(inv.customer)),
        invoiceNumber: inv.invoiceNumber,
        jobNumber: inv.jobCard.jobNumber,
        vehicleDescription: [inv.jobCard.vehicle.make, inv.jobCard.vehicle.model].filter(Boolean).join(' ') || 'Vehicle',
        issuedOn: invoiceDate(inv.issuedAt),
        dueOn: inv.dueDate ? invoiceDate(inv.dueDate) : null,
        organisation: inv.customer.customerType === 'ORGANIZATION',
        totalAmount: nairaForPdf(total),
        amountPaid: nairaForPdf(paid),
        credited: creditedOn(inv) > 0 ? nairaForPdf(creditedOn(inv)) : null,
        balanceDue: balance > 0 ? nairaForPdf(balance) : null,
        ...(await bankDetailsFor(inv.branch.id)),
        dashboardUrl: customerLinks(websiteUrl).jobCard(inv.jobCard.id),
        logoUrl: `${websiteUrl}/images/logo/email-logo.png`,
        companyName: inv.organisation.name,
        branchName: inv.branch.name,
        terms: await termsForVersion(inv.organisationId, inv.termsVersion),
        agreeLine: asksToAgree(inv.jobCard.continuedWithoutCustomerHow),
      }),
      attachments,
    );
    return true;
  } catch (err) {
    logFailure('Failed to send the invoice email', invoiceId, err);
    return false;
  }
}

/**
 * Stage 4: tells the customer a credit note against their invoice was
 * approved (its number, the amount, the new balance), by email when they
 * have an address. Never throws: a failure is logged and the credit note stands.
 */
export async function sendCreditNoteEmail(creditNoteId: string): Promise<boolean> {
  try {
    const cn = await prisma.creditNote.findUnique({ where: { id: creditNoteId }, select: { status: true, creditNoteNumber: true, amount: true, invoiceId: true } });
    if (!cn || cn.status !== 'APPROVED' || !cn.creditNoteNumber) return false;
    const inv = await invoiceAsKnown(await prisma.invoice.findUnique({ where: { id: cn.invoiceId }, select: INVOICE_DOCUMENT_SELECT }));
    if (!inv?.customer.email) return false;
    const websiteUrl = websiteBaseUrl();
    const balance = invoiceBalance(inv);
    const m = renderCustomerCreditNoteEmail({
      ...(await addressee(inv.customer)),
      creditNoteNumber: cn.creditNoteNumber,
      invoiceNumber: inv.invoiceNumber,
      jobNumber: inv.jobCard.jobNumber,
      amount: nairaForPdf(Number(cn.amount)),
      balanceDue: balance > 0 ? nairaForPdf(balance) : null,
      dashboardUrl: customerLinks(websiteUrl).invoice(inv.jobCard.id),
      logoUrl: `${websiteUrl}/images/logo/email-logo.png`,
      companyName: inv.organisation.name,
      branchName: inv.branch.name,
    });
    await sendEmail(inv.customer.email, m.subject, m.html);
    return true;
  } catch (err) {
    logFailure('Failed to send the credit note email', creditNoteId, err);
    return false;
  }
}
