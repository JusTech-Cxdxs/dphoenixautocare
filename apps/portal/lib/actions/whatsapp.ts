'use server';

import { addressee } from '@/lib/addressee';
import { prisma } from '@ejo/database';
import { allows, authorize, refuseDuringAssist, seeJobCard } from '@/lib/authz/server';
import { writeAuditLog, workshopContactFor } from '@/lib/workshop-core';
import { issueDocumentLink } from '@/lib/document-links';
import { isDocumentKind, type DocumentKind } from '@/lib/document-links-core';
import { customerWhatsAppUrl } from '@/lib/whatsapp-messages';
import { INVOICE_WHATSAPP_SELECT, RECEIPT_WHATSAPP_SELECT, invoiceWhatsAppText, receiptWhatsAppText } from '@/lib/whatsapp/document-texts';
import { customerLinks } from '@/lib/customer-links-core';
import { websiteBaseUrl } from '@/lib/portal-url';
import { whatsAppShareUrlFor } from '@ejo/utils/whatsapp';
import { friendlyError } from '@/lib/errors';
import { requireEligibleFinanceOfficer, requireUser } from './workshop';
import { prepareEstimateWhatsApp, sendEstimateOnWhatsAppNow } from './customer-approval';
import { customerWhatsAppRefusal } from '@/lib/whatsapp/send';
import { whatsAppInvoice, whatsAppPaymentReceipt } from '@/lib/whatsapp/documents';
import { sendCustomerAccessOnWhatsApp } from './crm';
import { assertMayContactCustomer, assertMayContactJobCard, isContactRefused } from '@/lib/private-customers';

/**
 * "Send on WhatsApp" for a customer document — the estimate, the invoice, a
 * payment receipt — and for the portal welcome / set-password link. Each
 * makes the drafted message (the same words as the matching email) and
 * hands back the wa.me address; the colleague opens it and sends the
 * message from their own phone or computer. The server sends nothing.
 *
 * A document goes as a secure link to its PDF (/d/<token>, 30 days), made
 * here: a WhatsApp message cannot attach a file. Allowed for exactly the
 * people who may send the matching email; never during an assisted session;
 * audited as 'whatsapp.prepared' with the kind and the document's number —
 * never a link or a token.
 *
 *   ESTIMATE  id = the Job Card (lib/actions/customer-approval prepareEstimateWhatsApp)
 *   INVOICE   id = the invoice: Finance or the branch Manager, as "Email invoice"
 *   RECEIPT   id = the payment: the branch's Finance Officer, who records it (and its email)
 *
 * With automatic sending set up (Meta's WhatsApp Business Platform),
 * "Send now on WhatsApp" (sendWhatsAppNow) sits beside "Open WhatsApp": the
 * server sends the document's template with its PDF, for the same people,
 * only to a customer who agreed to WhatsApp messages.
 */

export type WhatsAppPrepared = { ok: true; url: string; note: string } | { ok: false; message: string };

class WhatsAppError extends Error {}

const NO_PHONE = 'There is no mobile number WhatsApp can take on file for this customer.';
const STAFF_NOTE = 'The message is ready. Press “Open WhatsApp” and send it from your phone — nothing has been sent yet.';
const DOCUMENT_NOTE = 'The message is ready — nothing has been sent yet. On a phone, “Share PDF on WhatsApp” sends the PDF itself; “Open WhatsApp” sends the message with a link to the PDF.';

/** Finance (workshop.payment.record) or the branch Manager (workshop.close.approve): who may email an invoice. */
async function requireBiller(branchId: string, where: string): Promise<{ id: string }> {
  const user = await requireUser();
  if (await allows('workshop.payment.record', { branchId, homeBranch: true })) return user;
  await authorize('workshop.close.approve', { branchId, homeBranch: true }, where, 'Only Finance or a Manager for this branch can send invoices.');
  return user;
}

async function invoiceWhatsApp(invoiceId: string): Promise<string> {
  const inv = await prisma.invoice.findUnique({ where: { id: invoiceId }, select: INVOICE_WHATSAPP_SELECT });
  if (!inv) throw new WhatsAppError('Invoice not found.');
  await seeJobCard(inv.jobCardId, 'makeWhatsAppMessage');
  const user = await requireBiller(inv.branchId, 'makeWhatsAppMessage');
  await assertMayContactJobCard(inv.jobCardId);
  if (!whatsAppShareUrlFor([inv.customer.phone, inv.customer.altPhone], 'x')) throw new WhatsAppError(NO_PHONE);
  const pdf = await issueDocumentLink({ organisationId: inv.organisationId, kind: 'INVOICE', recordId: inv.id, createdById: user.id });
  // What every copy of the invoice says: the total, less approved credit notes, less what was paid (lib/receipt-money).
  const url = customerWhatsAppUrl(inv.customer, invoiceWhatsAppText(inv, {
    to: await addressee(inv.customer),
    portalUrl: customerLinks(websiteBaseUrl()).invoice(inv.jobCardId),
    pdfUrl: pdf.url,
    workshop: await workshopContactFor(inv.branchId),
  }));
  if (!url) throw new WhatsAppError(NO_PHONE);
  await writeAuditLog({ userId: user.id, organisationId: inv.organisationId, action: 'whatsapp.prepared', entityType: 'JobCard', entityId: inv.jobCardId, metadata: { kind: 'INVOICE', invoiceNumber: inv.invoiceNumber, expiresAt: pdf.expiresAt.toISOString() } });
  return url;
}

async function receiptWhatsApp(paymentId: string): Promise<string> {
  const p = await prisma.payment.findUnique({ where: { id: paymentId }, select: RECEIPT_WHATSAPP_SELECT });
  if (!p?.jobCard || !p.receiptNumber) throw new WhatsAppError('This payment has no receipt.');
  const jc = p.jobCard;
  await seeJobCard(jc.id, 'makeWhatsAppMessage');
  const user = await requireEligibleFinanceOfficer(jc.branchId, 'workshop.payment.record');
  await assertMayContactJobCard(jc.id);
  if (!whatsAppShareUrlFor([jc.customer.phone, jc.customer.altPhone], 'x')) throw new WhatsAppError(NO_PHONE);
  const organisationId = jc.branch.businessUnit.organisationId;
  const pdf = await issueDocumentLink({ organisationId, kind: 'RECEIPT', recordId: paymentId, createdById: user.id });
  // The balance as the receipt reads it: as it stood when the payment was recorded (lib/receipt-money).
  const url = customerWhatsAppUrl(jc.customer, receiptWhatsAppText({ ...p, receiptNumber: p.receiptNumber, jobCard: jc }, {
    to: await addressee(jc.customer),
    pdfUrl: pdf.url,
    workshop: await workshopContactFor(jc.branchId),
  }));
  if (!url) throw new WhatsAppError(NO_PHONE);
  await writeAuditLog({ userId: user.id, organisationId, action: 'whatsapp.prepared', entityType: 'JobCard', entityId: jc.id, metadata: { kind: 'RECEIPT', receiptNumber: p.receiptNumber, expiresAt: pdf.expiresAt.toISOString() } });
  return url;
}

/** The drafted message for one document, as a wa.me address. */
export async function makeWhatsAppMessage(input: { kind: DocumentKind; id: string }): Promise<WhatsAppPrepared> {
  try {
    await refuseDuringAssist('makeWhatsAppMessage');
    const id = typeof input?.id === 'string' ? input.id.trim() : '';
    if (!isDocumentKind(input?.kind) || !id) throw new WhatsAppError('Nothing to send.');
    // A (separate) Vehicle Service's estimate goes automatically only (lib/whatsapp/send).
    if (input.kind === 'SERVICE_ESTIMATE') throw new WhatsAppError('Nothing to send.');
    // These messages carry prices and balances and go to the customer's phone: both permissions are needed.
    await authorize('workshop.job_card.money', undefined, 'makeWhatsAppMessage', 'You are not allowed to send prices or payments to a customer.');
    await authorize('workshop.customer.contact', undefined, 'makeWhatsAppMessage', 'You are not allowed to use the customer’s contact details.');
    if (input.kind === 'ESTIMATE') {
      const made = await prepareEstimateWhatsApp(id);
      if (isContactRefused(made) || ('ok' in made && made.ok === false)) return made as { ok: false; message: string };
      return { ok: true, url: made.whatsAppUrl, note: `${DOCUMENT_NOTE} The approval link in it replaces the one we emailed: only the newest link works.` };
    }
    const url = input.kind === 'INVOICE' ? await invoiceWhatsApp(id) : await receiptWhatsApp(id);
    return { ok: true, url, note: DOCUMENT_NOTE };
  } catch (err) {
    return { ok: false, message: friendlyError(err, 'Could not prepare the WhatsApp message.', 'whatsapp') };
  }
}

/**
 * The portal welcome (just registered) or the set-password link again, on
 * WhatsApp: a fresh set-password link, the same as the email's, which
 * replaces the link we emailed (lib/actions/crm sendCustomerAccessOnWhatsApp).
 */
export async function makeWelcomeWhatsAppMessage(input: { customerId: string; kind: 'welcome' | 'access' }): Promise<WhatsAppPrepared> {
  try {
    const id = typeof input?.customerId === 'string' ? input.customerId.trim() : '';
    if (!id) throw new WhatsAppError('Nothing to send.');
    await assertMayContactCustomer(id);
    const made = await sendCustomerAccessOnWhatsApp(id, input.kind === 'welcome' ? 'welcome' : 'access');
    if (isContactRefused(made) || ('ok' in made && made.ok === false)) return made as { ok: false; message: string };
    if (made.url === null) return { ok: false, message: made.reason };
    return { ok: true, url: made.url, note: `${STAFF_NOTE} This replaces the link we emailed: only the newest set-password link works.` };
  } catch (err) {
    return { ok: false, message: friendlyError(err, 'Could not prepare the WhatsApp message.', 'whatsapp') };
  }
}

export type WhatsAppSentNow = { ok: true; note: string } | { ok: false; message: string };

/**
 * "Send now on WhatsApp" for a document: the same permission as its email
 * (and as "Send on WhatsApp"), never during an assisted session, only to a
 * customer who agreed to WhatsApp and has a usable number. The server sends
 * the template with the PDF; audited as 'whatsapp.sent' (or
 * 'whatsapp.failed') with the kind and number only.
 */
export async function sendWhatsAppNow(input: { kind: DocumentKind; id: string }): Promise<WhatsAppSentNow> {
  try {
    await refuseDuringAssist('sendWhatsAppNow');
    const id = typeof input?.id === 'string' ? input.id.trim() : '';
    if (!isDocumentKind(input?.kind) || input.kind === 'SERVICE_ESTIMATE' || !id) throw new WhatsAppError('Nothing to send.');
    if (input.kind === 'ESTIMATE') {
      const r = await sendEstimateOnWhatsAppNow(id);
      if (isContactRefused(r)) return r;
      return r.sent ? { ok: true, note: 'Sent on WhatsApp, with the estimate PDF. The approval link in it replaces the one we emailed: only the newest link works.' } : { ok: false, message: r.message };
    }
    if (input.kind === 'INVOICE') {
      const inv = await prisma.invoice.findUnique({ where: { id }, select: { id: true, invoiceNumber: true, organisationId: true, branchId: true, jobCardId: true, customerId: true } });
      if (!inv) throw new WhatsAppError('Invoice not found.');
      await seeJobCard(inv.jobCardId, 'sendWhatsAppNow');
      const user = await requireBiller(inv.branchId, 'sendWhatsAppNow');
      await assertMayContactCustomer(inv.customerId);
      const refusal = await customerWhatsAppRefusal(inv.customerId);
      if (refusal) throw new WhatsAppError(refusal);
      const sent = await whatsAppInvoice(inv.id, user.id);
      await writeAuditLog({ userId: user.id, organisationId: inv.organisationId, action: sent.status === 'SENT' ? 'whatsapp.sent' : 'whatsapp.failed', entityType: 'JobCard', entityId: inv.jobCardId, metadata: { kind: 'INVOICE', invoiceNumber: inv.invoiceNumber, ...(sent.status === 'SENT' ? {} : { reason: sent.message }) } });
      return sent.status === 'SENT' ? { ok: true, note: 'Sent on WhatsApp, with the invoice PDF.' } : { ok: false, message: sent.message };
    }
    const p = await prisma.payment.findUnique({ where: { id }, select: { receiptNumber: true, jobCard: { select: { id: true, branchId: true, customerId: true, branch: { select: { businessUnit: { select: { organisationId: true } } } } } } } });
    if (!p?.jobCard || !p.receiptNumber) throw new WhatsAppError('This payment has no receipt.');
    await seeJobCard(p.jobCard.id, 'sendWhatsAppNow');
    const user = await requireEligibleFinanceOfficer(p.jobCard.branchId, 'workshop.payment.record');
    await assertMayContactCustomer(p.jobCard.customerId);
    const refusal = await customerWhatsAppRefusal(p.jobCard.customerId);
    if (refusal) throw new WhatsAppError(refusal);
    const sent = await whatsAppPaymentReceipt(id, user.id);
    await writeAuditLog({ userId: user.id, organisationId: p.jobCard.branch.businessUnit.organisationId, action: sent.status === 'SENT' ? 'whatsapp.sent' : 'whatsapp.failed', entityType: 'JobCard', entityId: p.jobCard.id, metadata: { kind: 'RECEIPT', receiptNumber: p.receiptNumber, ...(sent.status === 'SENT' ? {} : { reason: sent.message }) } });
    return sent.status === 'SENT' ? { ok: true, note: 'Sent on WhatsApp, with the receipt PDF.' } : { ok: false, message: sent.message };
  } catch (err) {
    return { ok: false, message: friendlyError(err, 'Could not send the WhatsApp message.', 'whatsapp') };
  }
}
