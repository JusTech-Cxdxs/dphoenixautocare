import type { DocumentTerms } from '@ejo/utils/document-terms';

/**
 * The contents of each customer PDF, as types (no JSX here, so plain modules
 * and the unit tests can use them). The documents themselves are drawn in
 * estimate-pdf.tsx, inspection-pdf.tsx, invoice-pdf.tsx and receipt-pdf.tsx.
 */

export type EstimatePdfLineItem = {
  description: string;
  quantity: number;
  unitLabel: string | null;
  /** The price of one, as text ("₦45,000.00"); empty on a line the customer is not charged for. */
  unitPrice?: string;
  amount: string;
  /** The kind of line in one word (Part, Labour, External); shown in a Type column when given. */
  typeLabel?: string;
};

export type EstimatePdfProps = {
  organisation: {
    name: string;
    legalName: string | null;
    hqAddress: string | null;
    poBox: string | null;
    rcNumber: string | null;
    hotlines: string[];
    website: string | null;
    email: string | null;
  };
  branch: {
    name: string;
    address: string | null;
    hotlines: string[];
    email: string | null;
  };
  logoUrl: string;
  jobNumber: string;
  customerName: string;
  customerAddress: string | null;
  vehicleDescription: string;
  plateNumber: string | null;
  chassisNumber: string | null;
  lineItems: EstimatePdfLineItem[];
  servicesSubtotal: string | null;
  labourSubtotal: string | null;
  sundrySubtotal: string | null;
  /**
   * The estimate's headings (Engine, Brakes…), in the order of lineItems:
   * each takes the next `lineCount` lines and shows its subtotal (what the
   * customer pays). Null or absent: no headings, the lines as one list.
   */
  sections?: { title: string | null; lineCount: number; subtotal: string }[] | null;
  /** Subtotals by kind (Parts, Labour, External), shown instead of the three above when given. */
  subtotalsByType?: { label: string; amount: string }[] | null;
  /** Line and whole-estimate discounts together ("−₦1,000.00"); null when none. */
  discountAmount?: string | null;
  /** "VAT (7.5%)" and its amount; null when VAT is off. */
  vatLabel?: string | null;
  vatAmount?: string | null;
  totalAmount: string;
  /** The deposit due before work starts; null when none applies (no deposit box). */
  minimumDepositAmount: string | null;
  depositPercent?: number | null;
  bankName: string;
  accountName: string;
  accountNumber: string;
  paymentRemarkSuggestion: string;
  /** Label above the reference number. Defaults to "JOB CARD"; Vehicle
   * Service passes "VEHICLE SERVICE". */
  referenceLabel?: string;
  /** "Estimate" (the default) or "Revised estimate" once approved extra work joined it. */
  documentTitle?: string;
  /** Stage 4: once the customer has approved, this box replaces "Work begins once you approve this estimate". */
  approvalBox?: { eyebrow: string; note: string } | null;
  /** Stage 5: false on a job done on the MD's instruction: no "By approving you agree" (the Terms still print). Default true. */
  agreeLine?: boolean;
  /** Stage 4: false when nothing is owed on the job: "How to pay" is left out. Default shown. */
  showPayment?: boolean;
  /** Phase 3: the Terms and Conditions of the version the document was issued with (null: none print). */
  terms?: DocumentTerms | null;
};

export type InspectionPdfItem = {
  section: string;
  name: string;
  condition: string | null;
  severity: string | null;
  action: string | null;
};

export type InspectionPdfProps = {
  organisation: {
    name: string;
    legalName: string | null;
    hqAddress: string | null;
    poBox: string | null;
    rcNumber: string | null;
    hotlines: string[];
    website: string | null;
    email: string | null;
  };
  branch: {
    name: string;
    address: string | null;
    hotlines: string[];
    email: string | null;
  };
  logoUrl: string;
  serviceNumber: string;
  customerName: string;
  vehicleDescription: string;
  plateNumber: string | null;
  chassisNumber: string | null;
  inspectedByName: string;
  completedOnLabel: string;
  /** Reviewed items only: the customer copy never lists what wasn't checked
   * (same rule as the print page). */
  reviewedItems: InspectionPdfItem[];
};

export type InvoicePdfLineItem = {
  description: string;
  quantity: number;
  unitLabel: string | null;
  unitPrice: string;
  discount: string;
  amount: string;
};

export type InvoicePdfProps = {
  organisation: EstimatePdfProps['organisation'];
  branch: EstimatePdfProps['branch'];
  logoUrl: string;
  invoiceNumber: string;
  issuedOnLabel: string;
  /** "21 December 2026": printed as "Payment due by …"; null when due before collection. */
  dueOnLabel?: string | null;
  jobNumber: string;
  customerName: string;
  customerContact: string | null;
  customerAddress: string | null;
  vehicleDescription: string;
  plateNumber: string | null;
  mileage: string | null;
  lineItems: InvoicePdfLineItem[];
  subtotalAmount: string;
  discountAmount: string | null;
  discountReason: string | null;
  vatLabel: string | null;
  vatAmount: string | null;
  /** The organisation's TIN, printed beside VAT. */
  vatNumber: string | null;
  totalAmount: string;
  amountPaid: string;
  balanceDue: string;
  bankName: string;
  accountName: string;
  accountNumber: string;
  paymentRemarkSuggestion: string;
  /** "Thank you for choosing <the organisation>." */
  closing: string;
  /** Stage 4: "Invoice" or "Proforma invoice". */
  title?: string;
  /** Stage 4: a notice printed under the title ("Proforma: not a tax invoice"). */
  notice?: string | null;
  /** Stage 4: fully paid: a PAID stamp, balance ₦0, and no bank account or payment instructions. */
  paid?: boolean;
  /** Stage 4: the bank details and how to pay show only when a balance is due. */
  showPayment?: boolean;
  /** Stage 4: approved credit notes against the invoice ("Credit note CN-2026-000001", "−₦5,000.00"). */
  credits?: { label: string; amount: string }[];
  /** Stage 4: the customer's three groups (Parts & Services, Labour, Sundry) above the total. */
  groupRows?: { label: string; amount: string }[];
  /** Stage 4: the optional workmanship warranty line (a setting, off by default). */
  warrantyText?: string | null;
  /** Phase 3: the Terms and Conditions of the version the document was issued with (null: none print). */
  terms?: DocumentTerms | null;
  /** Stage 5: false on a job done on the MD's instruction: no "By approving you agree" (the Terms still print). Default true. */
  agreeLine?: boolean;
};

export type ReceiptPdfProps = {
  organisation: EstimatePdfProps['organisation'];
  branch: EstimatePdfProps['branch'];
  logoUrl: string;
  receiptNumber: string;
  /** "21 November 2026, 10:15" */
  receivedOnLabel: string;
  /** The person, or the organisation for a company customer. */
  customerName: string;
  jobNumber: string;
  vehicleDescription: string;
  plateNumber: string | null;
  amountReceived: string;
  /** "Cash" or "Bank Transfer". */
  methodLabel: string;
  reference: string | null;
  receivedByName: string;
  /** "Invoice total", "Estimate total" or "Total for this Job Card". */
  totalLabel?: string;
  totalAmount: string;
  /** Stage 4: each credit note approved by then ("Credit note CN-2026-000001", "−₦2,500.00"). */
  credits?: { label: string; amount: string }[];
  paidToDate: string;
  balanceAfter: string;
  /** "Paid in full" or "Part payment". */
  statusLabel: string;
  /** "Thank you for choosing <the organisation>." */
  closing: string;
  /** Phase 3: the Terms and Conditions of the version the document was issued with (null: none print). */
  terms?: DocumentTerms | null;
};
