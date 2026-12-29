/**
 * What goes into each customer document, worked out in one place (pure): the
 * estimate a customer is sent for a Job Card or a Vehicle Service, and the
 * inspection report. The email to the customer and the bulk copies for the
 * records (A4c2) are built from these, so a copy made later is the document
 * the customer was sent — the same lines, figures, deposit and bank details.
 *
 * The customer sees three figures: Parts & Services, Labour and Sundry —
 * never the internal line types. On a Job Card, lines covered by warranty,
 * goodwill or the business are never charged, and show what covers them.
 */
import { paymentMethodLabel } from '@ejo/utils/billing';
import { titledName } from '@ejo/utils/customer-name';
import { customerGroupLabel, customerSubtotalRows } from '../estimate-line-types';
import { invoiceFigures, lineQuantity } from '@ejo/utils/billing';
import { groupBySection, hasSections } from '@ejo/utils/estimate-sections';
import { CUSTOMER_COVER_LABEL, billingTotals, coveredLabel, depositOf, depositPercentOf, isCustomerLine, type BillTo, type VatSetting } from '../estimate-billing';
import { pluralizeWord } from '../utils/pluralize';
import type { EstimatePdfProps, InspectionPdfProps, InvoicePdfProps, ReceiptPdfProps } from './document-types';
import { WENT_AHEAD, WENT_AHEAD_ON_PAYMENT, asksToAgree, MD_INSTRUCTION, type DocumentTerms } from '@ejo/utils/document-terms';
import type { GoAheadHow } from '@ejo/utils/go-ahead';

export type Letterhead = Pick<EstimatePdfProps, 'organisation' | 'branch' | 'logoUrl'>;
export type Bank = { bankName: string; accountName: string; accountNumber: string };

type Org = EstimatePdfProps['organisation'];
type Branch = EstimatePdfProps['branch'];
/** The letterhead from the organisation's and branch's own records, field by field (nothing else of theirs reaches a document). */
export function letterhead(org: Org, branch: Branch, portalUrl: string): Letterhead {
  return {
    organisation: { name: org.name, legalName: org.legalName, hqAddress: org.hqAddress, poBox: org.poBox, rcNumber: org.rcNumber, hotlines: org.hotlines, website: org.website, email: org.email },
    branch: { name: branch.name, address: branch.address, hotlines: branch.hotlines, email: branch.email },
    logoUrl: `${portalUrl.replace(/\/$/, '')}/images/logo/logo.png`,
  };
}

/** PDFs embed Noto Sans (lib/pdf/fonts.ts), which has the ₦, so money reads as it does on screen. */
export const nairaForPdf = (value: number) => `₦${value.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** The deposit on a total at the fraction the one rule gave (depositFractionFor); 0 = none. */
export const minimumDepositOf = (total: number, depositFraction = 0) => depositOf(total, depositFraction);

type Vehicle = { make: string | null; model: string | null; year?: number | null; plateNumber: string | null; workshopNumber?: string | null; chassisNumber: string | null };
type Customer = { fullName: string; title?: string | null; address: string | null };

const JOB_SERVICES = new Set(['STORE_PART', 'EXTERNAL_PART', 'EXTERNAL_JOB', 'INTERNAL_JOB']);
export type JobEstimateLine = { type: string; description: string; quantity: unknown; exactQuantity?: unknown; amount: unknown; unitOfMeasure: string | null; billTo?: string | null; discountAmount?: unknown; coveringWarranty?: { warrantyNumber: string } | null; section?: string | null };

/**
 * The estimate-level money a Job Card total needs beside its lines: its
 * discount, the organisation's VAT, and the deposit share for this customer
 * (depositFractionFor; 0 or left out = no deposit).
 */
export type JobEstimateBilling = { discountAmount?: unknown; vat?: VatSetting | null; depositFraction?: number };

/**
 * A Job Card estimate's customer figures: only lines the customer pays
 * count. The three plain figures are the lines' own amounts; the discounts,
 * VAT and total come from the one shared calculation (@ejo/utils/billing).
 */
export function jobEstimateTotals(lines: { type: string; amount: unknown; billTo?: string | null; discountAmount?: unknown }[], billing: JobEstimateBilling = {}) {
  let services = 0, labour = 0, sundry = 0;
  for (const li of lines) {
    if (!isCustomerLine(li)) continue;
    const amount = Number(li.amount ?? 0);
    if (li.type === 'LABOUR') labour += amount;
    else if (li.type === 'SUNDRY') sundry += amount;
    else if (JOB_SERVICES.has(li.type)) services += amount;
  }
  const t = billingTotals({ lines, discountAmount: billing.discountAmount, vat: billing.vat });
  return {
    services: Math.round(services * 100) / 100, labour: Math.round(labour * 100) / 100, sundry: Math.round(sundry * 100) / 100,
    discounts: Math.round((t.lineDiscounts + t.discountAmount) * 100) / 100, vatRate: t.vatRate, vatAmount: t.vatAmount,
    total: t.total, minimumDeposit: minimumDepositOf(t.total, billing.depositFraction ?? 0), depositPercent: depositPercentOf(billing.depositFraction ?? 0),
  };
}

/** "VAT (7.5%)" */
export const vatLabel = (rate: number) => `VAT (${Number(rate.toFixed(2))}%)`;

/** Stage 4: where the customer's answer stands, for the estimate PDF's title and approval box. */
export type EstimateAnswerState = {
  /** The work went ahead on the estimate (lib go-ahead: the customer's approval, a payment, a free rework). */
  approved: boolean;
  /** How it went ahead (@ejo/utils/go-ahead): only the customer's own approval is ever "You approved". */
  how?: GoAheadHow;
  /** Extra work the customer approved has joined the estimate (a revision). */
  revised: boolean;
  /** Extra work sent to the customer is waiting for their answer. */
  extraWorkWaiting: boolean;
  /** Lines of the work approved before that an approved revision took off (their descriptions). */
  takenOff?: string[];
  /** An approved revision added extra work (false when it only took lines off). */
  extraWorkAdded?: boolean;
  /** Lines the extra work waiting for the customer would take off. */
  takenOffIfApproved?: string[];
  /** Stage 5: how the job continued without waiting for the customer (MD_INSTRUCTION: no approval asked or claimed). */
  continuedHow?: string | null;
};

/** "A; B and C" */
const listOf = (items: readonly string[]) => {
  const xs = items.map((x) => x.trim()).filter(Boolean);
  return xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join('; ')} and ${xs[xs.length - 1]}`;
};

/**
 * The estimate PDF's title and approval box. Before the customer answers:
 * "Estimate" and "Work begins once you approve this estimate". After they
 * approve, it never asks again: "Revised estimate" once extra work they
 * approved has joined it, and a request to approve only the extra work while
 * some waits for them.
 */
export function estimateApprovalBox(a: EstimateAnswerState | null | undefined): { title: string; box: { eyebrow: string; note: string } | null } {
  const title = a?.revised ? 'Revised estimate' : 'Estimate';
  // Stage 5: done on the MD's instruction: never "Work begins once you approve", never "You approved".
  if (!a?.approved && a?.continuedHow === MD_INSTRUCTION) return { title, box: { eyebrow: WENT_AHEAD.eyebrow, note: WENT_AHEAD.note } };
  if (!a?.approved) return { title, box: null };
  // A free rework, or a job a payment started: the work went ahead, the customer did not approve it.
  if (a.how === 'free') return { title, box: { eyebrow: WENT_AHEAD.eyebrow, note: WENT_AHEAD.note } };
  if (a.how === 'payment' && !a.revised && !a.extraWorkWaiting) return { title, box: { eyebrow: WENT_AHEAD_ON_PAYMENT.eyebrow, note: WENT_AHEAD_ON_PAYMENT.note } };
  const waitingOff = listOf(a.takenOffIfApproved ?? []);
  if (a.extraWorkWaiting) return { title, box: { eyebrow: 'EXTRA WORK TO APPROVE', note: `We found extra work on your vehicle. This estimate shows the work you have already approved. Please approve the extra work with the link in our email or in your client portal, or call us. ${waitingOff ? `If you approve it, these lines from the work you approved before are taken off: ${waitingOff}.` : 'The work you approved before is not affected.'}` } };
  if (a.revised) {
    // The wording follows what the revision did: never "unchanged" when an approved line was taken off.
    const off = listOf(a.takenOff ?? []);
    const added = a.extraWorkAdded !== false ? 'This revised estimate includes the extra work you approved.' : 'This revised estimate includes the changes you approved.';
    return { title, box: { eyebrow: 'REVISED ESTIMATE', note: `${added} ${off ? `These lines from the work you approved before are taken off: ${off}.` : 'The work you approved before is unchanged.'}` } };
  }
  return { title, box: { eyebrow: 'APPROVED', note: 'You approved this estimate. Thank you.' } };
}

export function jobEstimatePdfProps(p: {
  letterhead: Letterhead; bank: Bank; jobNumber: string; customer: Customer; vehicle: Vehicle; lineItems: JobEstimateLine[]; billing?: JobEstimateBilling; answer?: EstimateAnswerState | null;
  /** What is still owed on the job today (lib/receipt-money); 0 hides "How to pay". Absent: shown. */
  owed?: number | null;
  /** Phase 3: the Terms of the version the estimate was issued with (none: nothing prints). */
  terms?: DocumentTerms | null;
}): EstimatePdfProps {
  const t = jobEstimateTotals(p.lineItems, p.billing);
  const approval = estimateApprovalBox(p.answer);
  const vehicleDescription = [p.vehicle.make, p.vehicle.model].filter(Boolean).join(' ') || 'Vehicle';
  return {
    ...p.letterhead,
    jobNumber: p.jobNumber,
    customerName: titledName(p.customer),
    customerAddress: p.customer.address,
    vehicleDescription,
    plateNumber: p.vehicle.plateNumber ?? p.vehicle.workshopNumber ?? null,
    chassisNumber: p.vehicle.chassisNumber,
    lineItems: p.lineItems.map((li) => ({
      description: li.description,
      quantity: lineQuantity(li),
      unitLabel: li.unitOfMeasure ? pluralizeWord(lineQuantity(li), li.unitOfMeasure) : null,
      // The line amount is quantity × unit price, so one unit is the amount over the quantity.
      unitPrice: isCustomerLine(li) && li.amount != null && lineQuantity(li) > 0 ? nairaForPdf(Math.round((Number(li.amount) / lineQuantity(li)) * 100) / 100) : '',
      amount: isCustomerLine(li) ? nairaForPdf(Number(li.amount ?? 0)) : coveredLabel(li.billTo, li.coveringWarranty?.warrantyNumber),
      // The customer's group (Parts & Services, Labour, Sundry): never an internal kind.
      typeLabel: customerGroupLabel(li.type),
    })),
    // Headings (Engine, Brakes…) with what the customer pays under each; none when the estimate has no headings.
    sections: estimateSections(p.lineItems),
    // The customer's three groups (what they pay for), above the discount and VAT.
    subtotalsByType: customerSubtotalRows(p.lineItems.filter((li) => isCustomerLine(li))).map((r) => ({ label: r.label, amount: nairaForPdf(r.amount) })),
    servicesSubtotal: t.services > 0 ? nairaForPdf(t.services) : null,
    labourSubtotal: t.labour > 0 ? nairaForPdf(t.labour) : null,
    sundrySubtotal: t.sundry > 0 ? nairaForPdf(t.sundry) : null,
    discountAmount: t.discounts > 0 ? `−${nairaForPdf(t.discounts)}` : null,
    vatLabel: t.vatRate > 0 ? vatLabel(t.vatRate) : null,
    vatAmount: t.vatRate > 0 ? nairaForPdf(t.vatAmount) : null,
    totalAmount: nairaForPdf(t.total),
    // No deposit box when none applies (deposit switched off, or an organisation customer), or once the customer has approved.
    minimumDepositAmount: t.minimumDeposit > 0 && !approval.box ? nairaForPdf(t.minimumDeposit) : null,
    depositPercent: t.minimumDeposit > 0 && !approval.box ? t.depositPercent : null,
    documentTitle: approval.title,
    approvalBox: approval.box,
    // Nothing owed (paid in full, or checked out settled): no bank details or payment instructions.
    showPayment: p.owed === undefined || p.owed === null || p.owed > 0,
    ...p.bank,
    // Payment reference: number, vehicle, plate.
    paymentRemarkSuggestion: [p.jobNumber, vehicleDescription, p.vehicle.plateNumber ?? p.vehicle.workshopNumber].filter(Boolean).join(' '),
    terms: p.terms ?? null,
    agreeLine: asksToAgree(p.answer?.continuedHow),
  };
}

/** The estimate's sections in the order of its lines, each subtotal counting only what the customer pays; null without headings. */
export function estimateSections(lines: JobEstimateLine[]): EstimatePdfProps['sections'] {
  if (!hasSections(lines)) return null;
  return groupBySection(lines, { amountOf: (li) => (isCustomerLine(li) ? li.amount : 0) }).map((g) => ({ title: g.title, lineCount: g.lines.length, subtotal: nairaForPdf(g.subtotal) }));
}

export type ServiceEstimateLine = { type: string; description: string; quantity: unknown; exactQuantity?: unknown; amount: unknown; unitOfMeasure: string | null };

/** A Vehicle Service estimate's customer figures: Labour, Sundry, and everything else as Parts & Services. */
export function serviceEstimateTotals(lines: { type: string; amount: unknown }[], depositFraction = 0) {
  let services = 0, labour = 0, sundry = 0;
  for (const li of lines) {
    const amount = Number(li.amount ?? 0);
    if (li.type === 'LABOUR') labour += amount;
    else if (li.type === 'SUNDRY') sundry += amount;
    else services += amount;
  }
  const total = lines.reduce((sum, li) => sum + Number(li.amount ?? 0), 0);
  return { services, labour, sundry, total, minimumDeposit: minimumDepositOf(total, depositFraction) };
}

const serviceVehicle = (v: Vehicle) => [v.year, v.make, v.model].filter(Boolean).join(' ') || [v.make, v.model].filter(Boolean).join(' ') || 'Vehicle';

export function serviceEstimatePdfProps(p: { letterhead: Letterhead; bank: Bank; serviceNumber: string; customer: Customer; vehicle: Vehicle; lineItems: ServiceEstimateLine[]; depositFraction?: number }): EstimatePdfProps {
  const t = serviceEstimateTotals(p.lineItems, p.depositFraction ?? 0);
  return {
    ...p.letterhead,
    jobNumber: p.serviceNumber,
    referenceLabel: 'VEHICLE SERVICE',
    customerName: titledName(p.customer),
    customerAddress: p.customer.address,
    vehicleDescription: serviceVehicle(p.vehicle),
    plateNumber: p.vehicle.plateNumber ?? p.vehicle.workshopNumber ?? null,
    chassisNumber: p.vehicle.chassisNumber,
    lineItems: p.lineItems.map((li) => ({
      description: li.description,
      quantity: lineQuantity(li),
      unitLabel: li.unitOfMeasure ? pluralizeWord(lineQuantity(li), li.unitOfMeasure) : null,
      unitPrice: li.amount != null && lineQuantity(li) > 0 ? nairaForPdf(Math.round((Number(li.amount) / lineQuantity(li)) * 100) / 100) : '',
      amount: nairaForPdf(Number(li.amount ?? 0)),
    })),
    servicesSubtotal: t.services > 0 ? nairaForPdf(t.services) : null,
    labourSubtotal: t.labour > 0 ? nairaForPdf(t.labour) : null,
    sundrySubtotal: t.sundry > 0 ? nairaForPdf(t.sundry) : null,
    totalAmount: nairaForPdf(t.total),
    minimumDepositAmount: t.minimumDeposit > 0 ? nairaForPdf(t.minimumDeposit) : null,
    depositPercent: t.minimumDeposit > 0 ? depositPercentOf(p.depositFraction ?? 0) : null,
    ...p.bank,
    paymentRemarkSuggestion: [p.serviceNumber, [p.vehicle.make, p.vehicle.model].filter(Boolean).join(' ') || 'Vehicle', p.vehicle.plateNumber ?? p.vehicle.workshopNumber].filter(Boolean).join(' '),
  };
}

export type InspectionItem = { section: string; name: string; condition: string | null; severity: string | null; action: string | null };

/** The customer's inspection report: reviewed items only (the customer copy never lists what was not checked). */
export function inspectionPdfProps(p: { letterhead: Letterhead; serviceNumber: string; customerName: string; vehicle: Vehicle; inspectedByName: string; completedOnLabel: string; items: InspectionItem[] }): InspectionPdfProps {
  return {
    ...p.letterhead,
    serviceNumber: p.serviceNumber,
    customerName: p.customerName,
    vehicleDescription: serviceVehicle(p.vehicle),
    plateNumber: p.vehicle.plateNumber ?? p.vehicle.workshopNumber ?? null,
    chassisNumber: p.vehicle.chassisNumber,
    inspectedByName: p.inspectedByName,
    completedOnLabel: p.completedOnLabel,
    reviewedItems: p.items.filter((i) => i.severity).map((i) => ({ section: i.section, name: i.name, condition: i.condition, severity: i.severity, action: i.action })),
  };
}

/** One line of an invoice as frozen when it was issued (Invoice.lines). */
export type InvoiceLine = { description: string; type: string; quantity: number; unitOfMeasure: string | null; unitPrice: number | null; lineDiscount: number; amount: number; billTo: string };

/** The frozen figures of an issued invoice (the Invoice row). */
export type InvoiceFigures = { subtotal: unknown; lineDiscounts: unknown; discountAmount: unknown; discountReason: string | null; vatRate: unknown; vatAmount: unknown; vatNumber: string | null; total: unknown };

const money = (v: unknown) => Math.round(Number(v ?? 0) * 100) / 100;

/** The lines as an invoice keeps them: what each cost, its discount, and what the customer pays for it. */
export function invoiceLinesFrom(lineItems: { type: string; description: string; quantity: unknown; exactQuantity?: unknown; unitPrice: unknown; amount: unknown; unitOfMeasure: string | null; billTo?: string | null; discountAmount?: unknown }[]): InvoiceLine[] {
  const t = billingTotals({ lines: lineItems });
  return lineItems.map((li, i) => ({
    description: li.description,
    type: li.type,
    quantity: lineQuantity(li),
    unitOfMeasure: li.unitOfMeasure,
    unitPrice: li.unitPrice === null || li.unitPrice === undefined ? null : money(li.unitPrice),
    lineDiscount: t.lines[i]!.discount,
    amount: t.lines[i]!.amount,
    billTo: (li.billTo ?? 'CUSTOMER') as string,
  }));
}

/**
 * The customer's invoice PDF: the letterhead, the customer and vehicle, the
 * frozen lines and figures, what has been paid and what is still due, and
 * how to pay. Pure, like the estimate.
 */
export function invoicePdfProps(p: {
  letterhead: Letterhead;
  bank: Bank;
  invoiceNumber: string;
  issuedOnLabel: string;
  /** "Payment due by …" for an organisation on credit; null = due before collection. */
  dueOnLabel?: string | null;
  jobNumber: string;
  customer: { name: string; contact: string | null; address: string | null };
  vehicle: Vehicle & { mileage: number | null };
  lines: InvoiceLine[];
  figures: InvoiceFigures;
  amountPaid: number;
  /** Stage 4: approved credit notes against the invoice. */
  credits?: { number: string; amount: number }[];
  /** Stage 4: the workmanship warranty line, when the setting is on. */
  warrantyText?: string | null;
  /** Stage 4: a proforma (fleet customers, from the approved estimate): marked "Proforma: not a tax invoice". */
  proforma?: boolean;
  /** Phase 3: the Terms of the version the invoice was issued with (none: nothing prints). */
  terms?: DocumentTerms | null;
  /** Stage 5: how the job continued without the customer (MD_INSTRUCTION: no "By approving you agree"). */
  continuedHow?: string | null;
}): InvoicePdfProps {
  const total = money(p.figures.total);
  const vatRate = Number(p.figures.vatRate ?? 0);
  const discounts = money(p.figures.lineDiscounts) + money(p.figures.discountAmount);
  const vehicleDescription = [p.vehicle.make, p.vehicle.model].filter(Boolean).join(' ') || 'Vehicle';
  // The one invoice rule (@ejo/utils/billing invoiceFigures): total − approved credit notes − paid.
  const balance = invoiceFigures({ total, creditNotes: p.credits ?? [], payments: [{ amount: p.amountPaid }] }).balance;
  // Fully paid (before or after issue): PAID, balance ₦0, and no bank account or payment instructions.
  const paid = !p.proforma && balance <= 0;
  return {
    ...p.letterhead,
    title: p.proforma ? 'Proforma invoice' : 'Invoice',
    notice: p.proforma ? 'Proforma: not a tax invoice' : null,
    paid,
    showPayment: balance > 0,
    credits: (p.credits ?? []).map((c) => ({ label: `Credit note ${c.number}`, amount: `−${nairaForPdf(c.amount)}` })),
    groupRows: customerSubtotalRows(p.lines.filter((l) => isCustomerLine(l)).map((l) => ({ type: l.type, amount: Math.round((l.amount - l.lineDiscount) * 100) / 100 }))).map((r) => ({ label: r.label, amount: nairaForPdf(r.amount) })),
    warrantyText: p.proforma ? null : p.warrantyText ?? null,
    invoiceNumber: p.invoiceNumber,
    issuedOnLabel: p.issuedOnLabel,
    dueOnLabel: p.dueOnLabel ?? null,
    jobNumber: p.jobNumber,
    customerName: p.customer.name,
    customerContact: p.customer.contact,
    customerAddress: p.customer.address,
    vehicleDescription,
    plateNumber: p.vehicle.plateNumber ?? p.vehicle.workshopNumber ?? null,
    mileage: p.vehicle.mileage != null ? `${p.vehicle.mileage.toLocaleString('en-NG')} km` : null,
    lineItems: p.lines.map((l) => ({
      description: l.description,
      quantity: l.quantity,
      unitLabel: l.unitOfMeasure ? pluralizeWord(l.quantity, l.unitOfMeasure) : null,
      unitPrice: isCustomerLine(l) && l.unitPrice !== null ? nairaForPdf(l.unitPrice) : '',
      discount: isCustomerLine(l) && l.lineDiscount > 0 ? `−${nairaForPdf(l.lineDiscount)}` : '',
      amount: isCustomerLine(l) ? nairaForPdf(Math.round((l.amount - l.lineDiscount) * 100) / 100) : `${CUSTOMER_COVER_LABEL[l.billTo as BillTo] || 'Covered by us'} (no charge)`,
    })),
    subtotalAmount: nairaForPdf(money(p.figures.subtotal) + money(p.figures.lineDiscounts)),
    discountAmount: discounts > 0 ? `−${nairaForPdf(Math.round(discounts * 100) / 100)}` : null,
    discountReason: money(p.figures.discountAmount) > 0 ? p.figures.discountReason : null,
    vatLabel: vatRate > 0 ? vatLabel(vatRate) : null,
    vatAmount: vatRate > 0 ? nairaForPdf(money(p.figures.vatAmount)) : null,
    vatNumber: vatRate > 0 ? p.figures.vatNumber : null,
    totalAmount: nairaForPdf(total),
    amountPaid: nairaForPdf(Math.round(p.amountPaid * 100) / 100),
    balanceDue: nairaForPdf(balance),
    ...p.bank,
    paymentRemarkSuggestion: [p.invoiceNumber, p.jobNumber, p.vehicle.plateNumber ?? p.vehicle.workshopNumber].filter(Boolean).join(' '),
    closing: `Thank you for choosing ${p.letterhead.organisation.name}.`,
    terms: p.terms ?? null,
    agreeLine: asksToAgree(p.continuedHow),
  };
}

/**
 * The customer's receipt for one Job Card payment (the RCT-number), as the
 * printed receipt shows it: what was paid, how, who received it, and what is
 * still due after it — payments up to and including this one, less refunds
 * by then, against the Job Card's total. Pure, like the invoice.
 */
export function receiptPdfProps(p: {
  letterhead: Letterhead;
  receiptNumber: string;
  receivedOnLabel: string;
  customerName: string;
  jobNumber: string;
  vehicle: { make: string | null; model: string | null; plateNumber: string | null; workshopNumber?: string | null };
  amount: unknown;
  method: string;
  reference: string | null;
  receivedByName: string;
  total: number;
  /** Payments up to and including this one, less refunds by then. */
  paidToDate: number;
  /** "Invoice total" once the invoice was issued (default "Total for this Job Card"). */
  totalLabel?: string;
  /** Stage 4: credit notes approved by the time of this payment (lib/receipt-money), each its own line. */
  credits?: { number: string; amount: number }[];
  /** Phase 3: the Terms of the version the receipt was issued with (none: nothing prints). */
  terms?: DocumentTerms | null;
}): ReceiptPdfProps {
  const total = money(p.total);
  const paid = money(p.paidToDate);
  const credits = (p.credits ?? []).filter((c) => money(c.amount) > 0);
  // The same rule as every copy of the receipt: total − credit notes by then − paid to date.
  const balance = invoiceFigures({ total, creditNotes: credits, payments: [{ amount: paid }] }).balance;
  return {
    ...p.letterhead,
    receiptNumber: p.receiptNumber,
    receivedOnLabel: p.receivedOnLabel,
    customerName: p.customerName,
    jobNumber: p.jobNumber,
    vehicleDescription: [p.vehicle.make, p.vehicle.model].filter(Boolean).join(' ') || 'Vehicle',
    plateNumber: p.vehicle.plateNumber ?? p.vehicle.workshopNumber ?? null,
    amountReceived: nairaForPdf(money(p.amount)),
    methodLabel: paymentMethodLabel(p.method),
    reference: p.reference?.trim() || null,
    receivedByName: p.receivedByName,
    totalLabel: p.totalLabel ?? 'Total for this Job Card',
    totalAmount: nairaForPdf(total),
    credits: credits.map((c) => ({ label: `Credit note ${c.number}`, amount: `−${nairaForPdf(money(c.amount))}` })),
    paidToDate: nairaForPdf(paid),
    balanceAfter: nairaForPdf(balance),
    statusLabel: balance > 0 ? 'Part payment' : 'Paid in full',
    closing: `Thank you for choosing ${p.letterhead.organisation.name}.`,
    terms: p.terms ?? null,
  };
}
