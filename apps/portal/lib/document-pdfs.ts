import { titledName } from '@ejo/utils/customer-name';
import { goAheadHow, wentAhead } from '@ejo/utils/go-ahead';
import { renderToBuffer } from '@react-pdf/renderer';
import { prisma, vehicleAsKnownBy } from '@ejo/database';
import { EstimatePdf } from '@/lib/pdf/estimate-pdf';
import { ReceiptPdf } from '@/lib/pdf/receipt-pdf';
import { jobEstimatePdfProps, letterhead, receiptPdfProps, serviceEstimatePdfProps } from '@/lib/pdf/document-props';
import { estimateLineOrder } from '@/lib/estimate-sections';
import { BILLING_SETTINGS_SELECT, billingOf, depositFractionFor, jobCardTotals, vatSettingFor } from '@/lib/estimate-billing';
import { invoiceFigures, shownToCustomer } from '@ejo/utils/billing';
import { revisionRemovals } from '@/lib/workshop/revisions';
import { INVOICE_DOCUMENT_SELECT, invoiceAsKnown, invoicePdfBuffer } from '@/lib/invoices';
import { bankDetailsFor } from '@/lib/workshop-core';
import { portalBaseUrl } from '@/lib/portal-url';
import { formatDateTime } from '@/lib/utils/format-date';
import { ESTIMATE_RECEIPT_SELECT, INVOICE_RECEIPT_SELECT, receiptMoney } from '@/lib/receipt-money';
import { maskPrivate, ownCustomerDecides } from '@/lib/private-mask';
import { documentPdfFileName, type DocumentKind } from '@/lib/document-links-core';
import { termsForVersion } from '@/lib/document-terms';

/**
 * The customer documents as PDFs (server only, not a server action: no
 * sign-in check here — the callers check). Each is drawn from the live
 * record by the same builders as the copy emailed to the customer
 * (lib/pdf/document-props), so the PDF a WhatsApp link opens is the
 * document the email carries:
 *
 *   ESTIMATE  the Job Card's Manager-approved estimate (the email to the
 *             customer attaches this same PDF);
 *   INVOICE   the invoice, its figures frozen at issue (lib/invoices);
 *   RECEIPT   one payment's receipt (as app/print/receipts shows it);
 *   SERVICE_ESTIMATE  a (separate) Vehicle Service's Manager-approved
 *             estimate, as its "estimate ready" email attaches it.
 *
 * Who it is drawn for. By default FOR THE CUSTOMER: their own real name, phone, email and plate (the email attachment,
 * the WhatsApp link, the Client Portal copy). A colleague's copy (the staff download route) passes `reveal` as whether
 * that colleague may see private customers (lib/private-customers canRevealPrivate): when they may not, a private
 * customer is "Private client P-0007" with no phone, email or address, and the vehicle shows its workshop number.
 *
 * Each answers null when the record is gone, is not the organisation's, or
 * is no longer that document (an estimate sent back for changes).
 */

export type DocumentPdf = { pdf: Buffer; fileName: string; number: string };

/** Extra A: a car the customer has since sold, as they knew it (before any masking, so a private car stays masked). */
async function asKnown<T extends { customer: { id: string }; vehicle: { id: string } } | null>(row: T): Promise<T> {
  if (!row) return row;
  return { ...row, vehicle: await vehicleAsKnownBy(prisma, row.customer.id, row.vehicle) };
}
async function asKnownPayment<T extends { jobCard: { customer: { id: string }; vehicle: { id: string } } | null } | null>(row: T): Promise<T> {
  if (!row?.jobCard) return row;
  return { ...row, jobCard: await asKnown(row.jobCard) };
}

const ESTIMATE_PDF_SELECT = {
  id: true, jobNumber: true, continuedWithoutCustomerHow: true,
  vehicle: { select: { id: true, workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true, chassisNumber: true } },
  customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, fullName: true, address: true, customerType: true } },
  branch: {
    select: {
      id: true, name: true, address: true, hotlines: true, email: true,
      businessUnit: { select: { organisationId: true, organisation: { select: { name: true, legalName: true, hqAddress: true, poBox: true, rcNumber: true, hotlines: true, website: true, email: true, ...BILLING_SETTINGS_SELECT } } } },
    },
  },
  estimate: {
    select: {
      status: true, discountAmount: true, vatRate: true, customerApprovedAt: true, customerApprovedVia: true, termsVersion: true,
      revisions: { select: { status: true, customerNotifiedAt: true, removals: true, _count: { select: { lines: true } } } },
      // Stage 5: until the invoice is issued, the customer is sent only what they were last sent (the kept original).
      snapshots: { where: { kind: 'ORIGINAL' }, select: { kind: true, lines: true, discountAmount: true, vatRate: true } },
      lineItems: { orderBy: estimateLineOrder(), select: { type: true, description: true, quantity: true, exactQuantity: true, amount: true, unitOfMeasure: true, billTo: true, discountAmount: true, section: true, coveringWarranty: { select: { warrantyNumber: true } } } },
    },
  },
  // What is still owed today (lib/receipt-money), so a paid-up job's PDF carries no "How to pay".
  payments: { select: { amount: true } },
  refunds: { select: { amount: true } },
  invoice: { select: { total: true, creditNotes: { where: { status: 'APPROVED' }, select: { amount: true } } } },
} as const;

/**
 * The Job Card's estimate PDF, as attached to the "estimate ready" email:
 * the letterhead, the three customer figures, any discount and VAT, the
 * deposit for this customer and the branch's bank details. Only once the
 * Manager has approved it.
 */
export async function estimatePdfFor(jobCardId: string, organisationId?: string, reveal = true): Promise<DocumentPdf | null> {
  const jc = maskPrivate(ownCustomerDecides(await asKnown(await prisma.jobCard.findUnique({ where: { id: jobCardId }, select: ESTIMATE_PDF_SELECT }))), reveal);
  if (!jc?.estimate || jc.estimate.status !== 'MANAGER_APPROVED') return null;
  const org = jc.branch.businessUnit.organisation;
  if (organisationId && jc.branch.businessUnit.organisationId !== organisationId) return null;
  // Stage 5: a job whose invoice is being prepared shows the estimate the customer was sent, never the half-prepared lines.
  const shown = shownToCustomer(jc.estimate, { snapshots: jc.estimate.snapshots, invoiced: Boolean(jc.invoice) });
  const billing = { discountAmount: shown.discountAmount, vat: vatSettingFor(shown, org), depositFraction: depositFractionFor(org, String(jc.customer.customerType)) };
  const approvedRevisions = jc.estimate.revisions.filter((r) => r.status === 'APPROVED');
  const waiting = jc.estimate.revisions.find((r) => r.status === 'MD_APPROVED' && Boolean(r.customerNotifiedAt));
  // Owed today: the invoice (less credit notes) once issued, else the estimate; less what was paid.
  const owed = invoiceFigures({
    total: jc.invoice ? jc.invoice.total : jobCardTotals(shown, billing.vat).total,
    creditNotes: jc.invoice?.creditNotes ?? [],
    payments: jc.payments,
    refunds: jc.refunds,
  }).balance;
  const pdf = await renderToBuffer(
    EstimatePdf(jobEstimatePdfProps({
      letterhead: letterhead(org, jc.branch, portalBaseUrl()),
      bank: await bankDetailsFor(jc.branch.id),
      jobNumber: jc.jobNumber,
      customer: jc.customer,
      vehicle: jc.vehicle,
      lineItems: shown.lineItems,
      billing,
      // Once approved it never asks again: "Revised estimate", or approve only the extra work waiting.
      answer: {
        approved: wentAhead(jc.estimate),
        how: goAheadHow(jc.estimate),
        revised: approvedRevisions.length > 0,
        extraWorkWaiting: Boolean(waiting),
        // What the revisions did, so the wording never says "unchanged" when an approved line came off.
        takenOff: approvedRevisions.flatMap((r) => revisionRemovals(r.removals).map((x) => x.description)),
        extraWorkAdded: approvedRevisions.some((r) => r._count.lines > 0),
        takenOffIfApproved: waiting ? revisionRemovals(waiting.removals).map((x) => x.description) : [],
        continuedHow: jc.continuedWithoutCustomerHow,
      },
      owed,
      // Phase 3: the Terms of the version it was issued with (none for an estimate sent before the Terms existed).
      terms: await termsForVersion(jc.branch.businessUnit.organisationId, jc.estimate.termsVersion),
    })),
  );
  return { pdf, fileName: documentPdfFileName('ESTIMATE', jc.jobNumber), number: jc.jobNumber };
}

/** The invoice PDF, as attached to the invoice email (lib/invoices invoicePdfBuffer). */
export async function invoicePdfFor(invoiceId: string, organisationId?: string, reveal = true): Promise<DocumentPdf | null> {
  const inv = maskPrivate(ownCustomerDecides(await invoiceAsKnown(await prisma.invoice.findUnique({ where: { id: invoiceId }, select: { ...INVOICE_DOCUMENT_SELECT, organisationId: true } }))), reveal);
  if (!inv || (organisationId && inv.organisationId !== organisationId)) return null;
  return { pdf: await invoicePdfBuffer(inv), fileName: documentPdfFileName('INVOICE', inv.invoiceNumber), number: inv.invoiceNumber };
}

/**
 * One payment's receipt PDF: what was paid and how, who received it, and
 * the balance after it, as it stood then (lib/receipt-money): the Job
 * Card's total then, less credit notes approved by then, less payments up
 * to and including it and refunds by then. The same reading as the printed
 * receipt, the emails and the client portal.
 */
export async function receiptPdfFor(paymentId: string, organisationId?: string, reveal = true): Promise<DocumentPdf | null> {
  const p = maskPrivate(ownCustomerDecides(await asKnownPayment(await prisma.payment.findUnique({
    where: { id: paymentId },
    select: {
      receiptNumber: true, amount: true, method: true, notes: true, recordedAt: true, termsVersion: true,
      recordedBy: { select: { fullName: true } },
      jobCard: {
        select: {
          jobNumber: true,
          branch: { select: { name: true, address: true, hotlines: true, email: true, businessUnit: { select: { organisationId: true, organisation: { select: { name: true, legalName: true, hqAddress: true, poBox: true, rcNumber: true, hotlines: true, website: true, email: true, ...BILLING_SETTINGS_SELECT } } } } } },
          estimate: { select: ESTIMATE_RECEIPT_SELECT },
          invoice: { select: INVOICE_RECEIPT_SELECT },
          customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, fullName: true, customerType: true, customerCompany: { select: { companyName: true } } } },
          vehicle: { select: { id: true, workshopNumber: true, isPrivate: true, make: true, model: true, plateNumber: true } },
          payments: { select: { amount: true, recordedAt: true } },
          refunds: { select: { amount: true, recordedAt: true } },
        },
      },
    },
  }))), reveal);
  if (!p?.jobCard || !p.receiptNumber) return null;
  const jc = p.jobCard;
  if (organisationId && jc.branch.businessUnit.organisationId !== organisationId) return null;
  // As it stood when this payment was recorded, credit notes approved by then included (lib/receipt-money).
  const m = receiptMoney({ ...jc, vat: billingOf(jc) }, new Date(p.recordedAt));
  const customerName = jc.customer.customerType === 'ORGANIZATION' && jc.customer.customerCompany?.companyName ? jc.customer.customerCompany.companyName : titledName(jc.customer);
  const pdf = await renderToBuffer(
    ReceiptPdf(receiptPdfProps({
      letterhead: letterhead(jc.branch.businessUnit.organisation, jc.branch, portalBaseUrl()),
      receiptNumber: p.receiptNumber,
      receivedOnLabel: formatDateTime(new Date(p.recordedAt)),
      customerName,
      jobNumber: jc.jobNumber,
      vehicle: jc.vehicle,
      amount: p.amount,
      method: String(p.method),
      reference: p.notes,
      receivedByName: p.recordedBy.fullName,
      total: m.total,
      totalLabel: m.totalLabel,
      credits: m.credits,
      paidToDate: m.paidToDate,
      terms: await termsForVersion(jc.branch.businessUnit.organisationId, p.termsVersion),
    })),
  );
  return { pdf, fileName: documentPdfFileName('RECEIPT', p.receiptNumber), number: p.receiptNumber };
}

/**
 * A Vehicle Service's estimate PDF, as attached to its "estimate ready"
 * email (the Job Card layout with VEHICLE SERVICE as the reference). Only
 * once the Manager has approved it.
 */
export async function serviceEstimatePdfFor(vehicleServiceId: string, organisationId?: string, reveal = true): Promise<DocumentPdf | null> {
  const vs = maskPrivate(ownCustomerDecides(await asKnown(await prisma.vehicleService.findUnique({
    where: { id: vehicleServiceId },
    select: {
      serviceNumber: true, branchId: true,
      customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, fullName: true, address: true, customerType: true } },
      vehicle: { select: { id: true, workshopNumber: true, isPrivate: true, make: true, model: true, year: true, plateNumber: true, chassisNumber: true } },
      branch: { select: { name: true, address: true, hotlines: true, email: true, businessUnit: { select: { organisationId: true, organisation: { select: { name: true, legalName: true, hqAddress: true, poBox: true, rcNumber: true, hotlines: true, website: true, email: true, depositRequired: true, depositPercent: true } } } } } },
      serviceEstimate: { select: { status: true, lineItems: { orderBy: { createdAt: 'asc' as const }, select: { type: true, description: true, quantity: true, amount: true, unitOfMeasure: true } } } },
    },
  }))), reveal);
  if (!vs?.serviceEstimate || vs.serviceEstimate.status !== 'MANAGER_APPROVED') return null;
  if (organisationId && vs.branch.businessUnit.organisationId !== organisationId) return null;
  const org = vs.branch.businessUnit.organisation;
  const pdf = await renderToBuffer(
    EstimatePdf(serviceEstimatePdfProps({
      letterhead: letterhead(org, vs.branch, portalBaseUrl()),
      bank: await bankDetailsFor(vs.branchId),
      serviceNumber: vs.serviceNumber,
      customer: vs.customer,
      vehicle: vs.vehicle,
      lineItems: vs.serviceEstimate.lineItems,
      depositFraction: depositFractionFor(org, String(vs.customer.customerType)),
    })),
  );
  return { pdf, fileName: documentPdfFileName('SERVICE_ESTIMATE', vs.serviceNumber), number: vs.serviceNumber };
}

/** The PDF a document link opens, inside the link's organisation only. It is the customer's copy: their own real details. */
export function documentPdf(kind: DocumentKind, recordId: string, organisationId: string): Promise<DocumentPdf | null> {
  if (kind === 'ESTIMATE') return estimatePdfFor(recordId, organisationId, true);
  if (kind === 'INVOICE') return invoicePdfFor(recordId, organisationId, true);
  if (kind === 'SERVICE_ESTIMATE') return serviceEstimatePdfFor(recordId, organisationId, true);
  return receiptPdfFor(recordId, organisationId, true);
}
