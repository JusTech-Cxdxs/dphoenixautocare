'use server';

import { ownCustomerDecides } from '@/lib/private-mask';
import { goAheadHow, wentAhead } from '@ejo/utils/go-ahead';
import { presentPrivate, privateContactRefusalJobCard, type ContactRefused } from '@/lib/private-customers';
import { prisma, vehicleAsKnownBy } from '@ejo/database';
import { allows, authorize, seeJobCard } from '@/lib/authz/server';
import { INVOICE_ISSUE } from '@/lib/authz/catalogue';
import { ensureInvoice, sendInvoiceEmail, INVOICEABLE_STATUSES, INVOICE_DOCUMENT_SELECT, invoiceAsKnown } from '@/lib/invoices';
import { writeAuditLog } from '@/lib/workshop-core';
import { BILLING_SETTINGS_SELECT } from '@/lib/estimate-billing';
import { ESTIMATE_RECEIPT_SELECT, INVOICE_RECEIPT_SELECT } from '@/lib/receipt-money';
import { requireUser } from './workshop';
import { prepareRefusal } from '@/lib/continue-without-approval-core';

class InvoiceActionError extends Error {}

/**
 * Who may issue or resend an invoice at the Job Card's branch: Finance
 * (workshop.payment.record — they bill and take the money) or the branch
 * Manager (workshop.close.approve — they sign off finished jobs). Anyone who
 * can see the Job Card can view and print it.
 */
async function requireBiller(branchId: string, where: string): Promise<{ id: string }> {
  const user = await requireUser();
  if (!(await allows('workshop.payment.record', { branchId, homeBranch: true }))) {
    await authorize('workshop.close.approve', { branchId, homeBranch: true }, where, 'Only Finance or a Manager for this branch can issue invoices.');
  }
  // Stage 5: and only while the MD has it switched on for one of their roles (the MD always: lib/authz/catalogue issuesInvoices).
  await authorize(INVOICE_ISSUE, undefined, where, 'Preparing and issuing invoices is switched off for your role. The MD can switch it on (Roles), or issue the invoice.');
  return user;
}

/** Can the viewer issue / resend this Job Card's invoice? (The same rule as the actions, for showing the buttons.) */
export async function canIssueInvoices(branchId: string): Promise<boolean> {
  if (!(await allows(INVOICE_ISSUE))) return false;
  return (await allows('workshop.payment.record', { branchId, homeBranch: true })) || allows('workshop.close.approve', { branchId, homeBranch: true });
}

/**
 * "Issue invoice" for a finished Job Card that has none (one completed
 * before invoices existed, or whose automatic issue failed). Idempotent: an
 * invoice already issued is returned as it is.
 */
export async function issueInvoice(jobCardId: string): Promise<{ id: string; invoiceNumber: string }> {
  const jc = await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: { branchId: true, status: true, workStartedAt: true, reworkOfId: true, reworkCharge: true, estimate: { select: { status: true, customerApprovedAt: true, customerApprovedVia: true } } } });
  if (!jc) throw new InvoiceActionError('Job Card not found.');
  await seeJobCard(jobCardId, 'issueInvoice');
  const user = await requireBiller(jc.branchId, 'issueInvoice');
  // Stage 5: no price agreed with the customer: the invoice is prepared from the work done (or the estimate used as it is, one tap).
  if (prepareRefusal({ status: String(jc.status), workStartedAt: jc.workStartedAt, reworkOfId: jc.reworkOfId, reworkCharge: jc.reworkCharge ? String(jc.reworkCharge) : null, invoiced: false, approved: wentAhead(jc.estimate), how: goAheadHow(jc.estimate) }) === null) {
    throw new InvoiceActionError('No price was agreed with the customer for this job: open “Prepare the invoice” on the job, or use the estimate as it is.');
  }
  if (!(INVOICEABLE_STATUSES as readonly string[]).includes(jc.status)) throw new InvoiceActionError('An invoice is issued once the work is completed.');
  if (jc.estimate?.status !== 'MANAGER_APPROVED') throw new InvoiceActionError('This Job Card has no Manager-approved estimate to invoice.');
  // Stage 5: a rework the MD has not yet decided (free or charged) is never invoiced: say so, rather than "try again".
  if (jc.reworkOfId && !jc.reworkCharge) throw new InvoiceActionError('This is a rework: the MD decides first whether it is free or charged (Rework, on this job). The invoice is issued after that.');
  const issued = await ensureInvoice(jobCardId, user.id);
  if (!issued) throw new InvoiceActionError('This Job Card could not be invoiced — refresh the page and try again.');
  if (issued.created) await sendInvoiceEmail(issued.invoice.id);
  return issued.invoice;
}

/** Sends the invoice (with its PDF) to the customer again. */
export async function emailInvoice(invoiceId: string): Promise<void | ContactRefused> {
  const inv = await prisma.invoice.findUnique({ where: { id: invoiceId }, select: { id: true, invoiceNumber: true, branchId: true, jobCardId: true, customer: { select: { email: true } } } });
  if (!inv) throw new InvoiceActionError('Invoice not found.');
  await seeJobCard(inv.jobCardId, 'emailInvoice');
  const user = await requireBiller(inv.branchId, 'emailInvoice');
  const refused = await privateContactRefusalJobCard(inv.jobCardId);
  if (refused) return refused;
  if (!inv.customer.email) throw new InvoiceActionError('This customer has no email address on file — print the invoice instead.');
  if (!(await sendInvoiceEmail(inv.id))) throw new InvoiceActionError('The invoice email could not be sent just now — try again in a moment.');
  await writeAuditLog({ userId: user.id, action: 'invoice.emailed', entityType: 'JobCard', entityId: inv.jobCardId, metadata: { invoiceNumber: inv.invoiceNumber } });
}

/** The Job Card's invoice, if one has been issued (for the Job Card page). */
export async function getJobCardInvoice(jobCardId: string) {
  await requireUser();
  await seeJobCard(jobCardId, 'getJobCardInvoice');
  if (!(await allows('workshop.job_card.money'))) return null;
  return prisma.invoice.findUnique({ where: { jobCardId }, select: { id: true, invoiceNumber: true, issuedAt: true, total: true, dueDate: true } });
}

/** One invoice, everything its print page shows. Whoever can see its Job Card. */
/** getInvoice: a private customer's contact details and a private vehicle's plate and VIN are blank for a person who may not see them. */
export async function getInvoice(invoiceId: string) {
  // Extra A: on the customer's own invoice the car is private exactly when they are (lib/private-mask).
  return presentPrivate(ownCustomerDecides(await getInvoiceRaw(invoiceId)));
}

async function getInvoiceRaw(invoiceId: string) {
  await requireUser();
  const inv = await invoiceAsKnown(await prisma.invoice.findUnique({ where: { id: invoiceId }, select: INVOICE_DOCUMENT_SELECT }));
  if (!inv) return null;
  await seeJobCard(inv.jobCard.id, 'getInvoice');
  return inv;
}

/** One payment's receipt: the payment, its Job Card and what was paid up to and including it. */
/** getReceipt: a private customer's contact details and a private vehicle's plate and VIN are blank for a person who may not see them. */
export async function getReceipt(paymentId: string) {
  return presentPrivate(ownCustomerDecides(await getReceiptRaw(paymentId)));
}

async function getReceiptRaw(paymentId: string) {
  await requireUser();
  const p = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: {
      id: true, receiptNumber: true, amount: true, method: true, notes: true, recordedAt: true,
      recordedBy: { select: { fullName: true } },
      jobCard: {
        select: {
          id: true, jobNumber: true, branchId: true,
          branch: { select: { name: true, address: true, hotlines: true, email: true, businessUnit: { select: { organisation: { select: BILLING_SETTINGS_SELECT } } } } },
          estimate: { select: ESTIMATE_RECEIPT_SELECT },
          invoice: { select: INVOICE_RECEIPT_SELECT },
          customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, fullName: true, phone: true, customerType: true, customerCompany: { select: { companyName: true } } } },
          vehicle: { select: { id: true, workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true } },
          payments: { select: { id: true, amount: true, recordedAt: true } },
          refunds: { select: { amount: true, recordedAt: true } },
        },
      },
    },
  });
  if (!p?.jobCard || !p.receiptNumber) return null;
  await seeJobCard(p.jobCard.id, 'getReceipt');
  // Extra A: a car the customer has since sold, as they knew it.
  return { ...p, jobCard: { ...p.jobCard, vehicle: await vehicleAsKnownBy(prisma, p.jobCard.customer.id, p.jobCard.vehicle) } };
}
