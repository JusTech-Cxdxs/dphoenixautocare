/**
 * Stage 4 re-check fixes: every receipt and invoice text (WhatsApp, email,
 * PDF, print, client portal) reads one figure source; the revised estimate
 * PDF says what came off and drops "How to pay" when nothing is owed; the
 * timeline's "Estimate sent to you" keeps the total that was sent; and the
 * MD-only sections refuse without a thrown redirect (React error #310).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { invoiceFigures, receiptFigures } from '@ejo/utils/billing';
import { invoiceMoney, receiptMoney } from '../lib/receipt-money';
import { invoiceWhatsAppText, receiptWhatsAppText, type InvoiceForWhatsApp, type ReceiptForWhatsApp } from '../lib/whatsapp/document-texts';
import { estimateApprovalBox, invoicePdfProps, jobEstimatePdfProps, receiptPdfProps, type Letterhead } from '../lib/pdf/document-props';
import { revisionMessage } from '../lib/whatsapp-messages';
import { decide, withheldFor, type Principal } from '../lib/authz/catalogue';
import { pageOpens } from '../lib/authz/page-areas';
import { guideFor } from '../lib/help/features';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const readWeb = (p: string) => readFileSync(join(root, '..', 'website', p), 'utf8');

const day = (d: number) => new Date(Date.UTC(2026, 11, d, 10));
const line = (amount: number) => ({ amount, billTo: 'CUSTOMER', discountAmount: null });
const workshop = { name: 'Victoria Island Workshop', phone: '0800 000 0000' };
const customer = { fullName: 'Ada Example', phone: '08030000000', altPhone: null, customerType: 'INDIVIDUAL' };
const LETTERHEAD: Letterhead = {
  organisation: { name: 'D\'Phoenix Autocare', legalName: null, hqAddress: null, poBox: null, rcNumber: null, hotlines: [], website: null, email: null },
  branch: { name: 'Victoria Island Workshop', address: null, hotlines: [], email: null },
  logoUrl: 'https://www.example.com/logo.png',
};
const BANK = { bankName: 'Example Bank Plc', accountName: 'Example Workshop Ltd', accountNumber: '0123456789' };
const noVat = { vatEnabled: false, vatRate: 0, depositRequired: true, depositPercent: 50 };

// ── The invoice: total − approved credit notes − paid ───────────────

const invoice = (o: { total: number; credits: number[]; paid: number[]; refunds?: number[] }): InvoiceForWhatsApp => ({
  invoiceNumber: 'INV-2026-000043', jobCardId: 'jc1', total: o.total, dueDate: null, customer: { ...customer, title: null },
  jobCard: { jobNumber: 'JC-2026-000043', payments: o.paid.map((amount) => ({ amount })), refunds: (o.refunds ?? []).map((amount) => ({ amount })) },
  creditNotes: o.credits.map((amount) => ({ amount })),
});

test('invoiceFigures: the invoice total, less approved credit notes, less payments net of refunds, never below ₦0', () => {
  assert.deepEqual(invoiceFigures({ total: 93500, creditNotes: [{ amount: 5000 }], payments: [{ amount: 48650 }, { amount: 39850 }] }), { total: 93500, credited: 5000, owed: 88500, paidToDate: 88500, balance: 0, paidInFull: true });
  assert.equal(invoiceFigures({ total: 93500, creditNotes: [{ amount: 5000 }], payments: [{ amount: 48650 }] }).balance, 39850);
  assert.equal(invoiceFigures({ total: 1000, payments: [{ amount: 600 }], refunds: [{ amount: 100 }] }).balance, 500);
  assert.equal(invoiceFigures({ total: 1000, creditNotes: [{ amount: 2000 }], payments: [] }).balance, 0);
  // The receipt rule read "now" gives the same answer: one rule underneath.
  const now = day(20);
  assert.equal(receiptFigures({ at: now, total: 93500, payments: [{ amount: 48650, recordedAt: day(3) }], creditNotes: [{ amount: 5000, decidedAt: day(9) }] }).balance, invoiceFigures({ total: 93500, creditNotes: [{ amount: 5000 }], payments: [{ amount: 48650 }] }).balance);
});

test('the invoice WhatsApp on a paid job with a ₦5,000 credit note says paid in full, never "Balance to pay: ₦5,000.00"', () => {
  const inv = invoice({ total: 93500, credits: [5000], paid: [48650, 39850] });
  const m = invoiceWhatsAppText(inv, { portalUrl: null, pdfUrl: null, workshop });
  assert.match(m, /Your invoice INV-2026-000043 for job card JC-2026-000043 is ₦93,500\.00\./);
  assert.match(m, /Credit notes: −₦5,000\.00\./);
  assert.match(m, /It is paid in full\. Thank you\./);
  assert.doesNotMatch(m, /Balance to pay/);
  // The same figure as the invoice PDF, the email and print (invoiceMoney / invoicePdfProps).
  assert.equal(invoiceMoney(inv).balance, 0);
  const pdf = invoicePdfProps({ letterhead: LETTERHEAD, bank: BANK, invoiceNumber: 'INV-2026-000043', issuedOnLabel: '9 Dec 2026', jobNumber: 'JC-2026-000043', customer: { name: 'Ada Example', contact: null, address: null }, vehicle: { make: 'Toyota', model: 'Corolla', plateNumber: 'LAG1', chassisNumber: null, mileage: null }, lines: [], figures: { subtotal: 93500, lineDiscounts: 0, discountAmount: 0, discountReason: null, vatRate: 0, vatAmount: 0, vatNumber: null, total: 93500 }, amountPaid: 88500, credits: [{ number: 'CN-2026-000001', amount: 5000 }] });
  assert.equal(pdf.balanceDue, '₦0.00');
  assert.equal(pdf.paid, true);
});

test('the invoice WhatsApp with something left: the balance after the credit note', () => {
  const m = invoiceWhatsAppText(invoice({ total: 93500, credits: [5000], paid: [48650] }), { portalUrl: null, pdfUrl: null, workshop });
  assert.match(m, /Balance to pay: ₦39,850\.00\./);
  // No credit note: no credit line.
  assert.doesNotMatch(invoiceWhatsAppText(invoice({ total: 93500, credits: [], paid: [] }), { portalUrl: null, pdfUrl: null, workshop }), /Credit notes/);
});

// ── A receipt: the balance as at that payment ───────────────────────

/** A job sent at ₦41,700 (deposit 50% ₦20,850 paid on day 3), extra work of ₦24,000 approved on day 5, an invoice of ₦65,700 on day 8, a ₦5,000 credit note on day 9, and the rest paid on day 10. */
function job(): ReceiptForWhatsApp['jobCard'] {
  const before = [line(30000), line(11700)];
  return {
    jobNumber: 'JC-2026-000043', customer: { ...customer, title: null },
    branch: { businessUnit: { organisation: noVat } },
    estimate: { discountAmount: 0, vatRate: null, lineItems: [...before, line(24000)], revisions: [{ customerApprovedAt: day(5), before }] },
    invoice: { invoiceNumber: 'INV-2026-000043', total: 65700, issuedAt: day(8), creditNotes: [{ creditNoteNumber: 'CN-2026-000001', amount: 5000, decidedAt: day(9) }] },
    payments: [{ amount: 20850, recordedAt: day(3) }, { amount: 39850, recordedAt: day(10) }],
    refunds: [],
  };
}
const receipt = (amount: number, at: Date): ReceiptForWhatsApp => ({ receiptNumber: 'RCT-2026-000013', amount, recordedAt: at, jobCard: job() });

test('the deposit receipt WhatsApp reads the balance as it stood then (₦20,850.00), the same as its PDF and email, never today\'s total', () => {
  const m = receiptWhatsAppText(receipt(20850, day(3)), { pdfUrl: null, workshop });
  assert.match(m, /We have received ₦20,850\.00/);
  assert.match(m, /Balance still to pay: ₦20,850\.00\./);
  assert.doesNotMatch(m, /₦44,850\.00/);
  // The PDF of the same receipt: the same balance.
  const money = receiptMoney({ ...job(), vat: noVat }, day(3));
  const pdf = receiptPdfProps({ letterhead: LETTERHEAD, receiptNumber: 'RCT-2026-000013', receivedOnLabel: '3 Dec 2026', customerName: 'Ada Example', jobNumber: 'JC-2026-000043', vehicle: { make: 'Toyota', model: 'Corolla', plateNumber: 'LAG1' }, amount: 20850, method: 'BANK_TRANSFER', reference: null, receivedByName: 'Front Desk', total: money.total, paidToDate: money.paidToDate, totalLabel: money.totalLabel, credits: money.credits });
  assert.equal(pdf.balanceAfter, '₦20,850.00');
});

test('the final receipt WhatsApp on a job paid in full after a ₦5,000 credit note: nothing more is owed, never "Balance still to pay: ₦5,000.00"', () => {
  const m = receiptWhatsAppText(receipt(39850, day(10)), { pdfUrl: null, workshop });
  assert.match(m, /Nothing more is owed on this job card\. Thank you\./);
  assert.doesNotMatch(m, /Balance still to pay/);
  assert.equal(receiptMoney({ ...job(), vat: noVat }, day(10)).balance, 0);
});

test('every WhatsApp invoice and receipt text comes from the shared figures: no balance worked out on its own', () => {
  const action = read('lib/actions/whatsapp.ts');
  assert.match(action, /invoiceWhatsAppText\(inv, \{/);
  assert.match(action, /receiptWhatsAppText\(\{ \.\.\.p, receiptNumber: p\.receiptNumber, jobCard: jc \}, \{/);
  assert.doesNotMatch(action, /jobCardTotals|balanceDue|invoiceMessage\(|receiptMessage\(/);
  const auto = read('lib/whatsapp/documents.ts');
  assert.match(auto, /const m = invoiceMoney\(inv\);/);
  assert.match(auto, /receiptMoney\(/);
  assert.doesNotMatch(auto, /balanceDue/);
  // The invoice email, PDF and print: lib/invoices reads invoiceMoney.
  const inv = read('lib/invoices.ts');
  assert.match(inv, /export const invoiceBalance = \(inv: InvoiceDocument\) => invoiceMoney\(inv\)\.balance;/);
  assert.match(inv, /export const paidTowards = \(inv: InvoiceDocument\) => invoiceMoney\(inv\)\.paidToDate;/);
  assert.match(read('lib/pdf/document-props.ts'), /invoiceFigures\(\{ total, creditNotes: p\.credits \?\? \[\], payments: \[\{ amount: p\.amountPaid \}\] \}\)\.balance/);
  // What an organisation owes on its invoices (credit limit, the owed list): credit notes count there too.
  assert.match(read('lib/credit.ts'), /const \{ paidToDate: paid, balance \} = invoiceMoney\(r\);/);
  // The client portal's invoice page and money picture: the same rule.
  assert.match(readWeb('app/customer-portal/dashboard/services/jc/[id]/invoice/page.tsx'), /invoiceFigures\(\{ total: inv\.total, creditNotes: inv\.creditNotes/);
  assert.match(readWeb('lib/customer-portal/format.ts'), /balance: invoiceFigures\(/);
});

// ── The revised estimate PDF ────────────────────────────────────────

test('the revised estimate says which approved lines came off, and "unchanged" only when none did', () => {
  const same = estimateApprovalBox({ approved: true, revised: true, extraWorkWaiting: false, takenOff: [], extraWorkAdded: true });
  assert.equal(same.box?.note, 'This revised estimate includes the extra work you approved. The work you approved before is unchanged.');
  const off = estimateApprovalBox({ approved: true, revised: true, extraWorkWaiting: false, takenOff: ['Wheel alignment', 'Cabin filter'], extraWorkAdded: true });
  assert.equal(off.box?.note, 'This revised estimate includes the extra work you approved. These lines from the work you approved before are taken off: Wheel alignment and Cabin filter.');
  assert.doesNotMatch(off.box!.note, /unchanged/);
  const onlyOff = estimateApprovalBox({ approved: true, revised: true, extraWorkWaiting: false, takenOff: ['Wheel alignment'], extraWorkAdded: false });
  assert.match(onlyOff.box!.note, /^This revised estimate includes the changes you approved\. These lines from the work you approved before are taken off: Wheel alignment\.$/);
  const waiting = estimateApprovalBox({ approved: true, revised: false, extraWorkWaiting: true, takenOffIfApproved: ['Wheel alignment'] });
  assert.match(waiting.box!.note, /If you approve it, these lines from the work you approved before are taken off: Wheel alignment\./);
  assert.doesNotMatch(waiting.box!.note, /not affected/);
  // The PDF reads the approved revisions' removals.
  const pdfs = read('lib/document-pdfs.ts');
  assert.match(pdfs, /takenOff: approvedRevisions\.flatMap\(\(r\) => revisionRemovals\(r\.removals\)/);
});

test('the revised estimate PDF has no "How to pay" when nothing is owed', () => {
  const base = { letterhead: LETTERHEAD, bank: BANK, jobNumber: 'JC-1', customer: { fullName: 'Ada Example', address: null }, vehicle: { make: 'Toyota', model: 'Corolla', plateNumber: 'LAG1', chassisNumber: null }, lineItems: [{ type: 'PART', description: 'Pads', quantity: 1, amount: 10000, unitOfMeasure: null, billTo: 'CUSTOMER' }] };
  assert.equal(jobEstimatePdfProps({ ...base, owed: 0 }).showPayment, false);
  assert.equal(jobEstimatePdfProps({ ...base, owed: 500 }).showPayment, true);
  assert.equal(jobEstimatePdfProps(base).showPayment, true);
  assert.match(read('lib/pdf/estimate-pdf.tsx'), /\{props\.showPayment !== false \? \(<>\s*<Text style=\{styles\.paymentTitle\}>How to pay<\/Text>/);
  assert.match(read('lib/document-pdfs.ts'), /const owed = invoiceFigures\(\{/);
});

test('extra work that also takes approved lines off never says the earlier work is "not affected"', () => {
  const m = revisionMessage({ customerName: 'Ada Example', vehicle: { make: 'Toyota', model: 'Hilux' }, jobNumber: 'JC-2026-000123', reason: 'Brake discs worn', added: 45000, removed: 8000, removals: [{ description: 'Wheel alignment' }], approvalUrl: 'https://www.example.com/a', workshop });
  assert.match(m, /the rest of the work you approved before is not affected\./);
  assert.doesNotMatch(m, /; the work you approved before is not affected/);
});

// ── "Estimate sent to you": the total that was sent ─────────────────

test('the timeline shows the total kept when the estimate was sent, else no amount', () => {
  assert.match(read('lib/actions/workshop.ts'), /action: 'estimate\.customer_notified',\s*entityType: 'JobCard',\s*entityId: jobCardId,\s*metadata: \{ total: t\.total, deposit: t\.minimumDeposit \},/);
  const detail = readWeb('components/customer/ServiceDetail.tsx');
  assert.match(detail, /label: 'Estimate sent to you', at: i\.estimateNotifiedAt, icon: 'receipt', text: i\.estimateSent \? `Total \$\{naira\(i\.estimateSent\.total\)\}\.` : undefined/);
  const data = readWeb('lib/customer-portal/data.ts');
  assert.match(data, /action: 'estimate\.customer_notified'/);
  // Once the work has started, no fresh deposit on a bigger total (extra work approved later).
  assert.match(data, /depositFraction: jc\.workStartedAt \? 0 : depositFractionFor\(/);
});

// ── React error #310: section layouts refuse without throwing a redirect ─

test('the MD-only sections refuse in place (lib/authz/layout-guard), never by throwing a redirect from the layout', () => {
  for (const [p, key] of [['app/(app)/users/layout.tsx', 'admin.users.manage'], ['app/(app)/roles/layout.tsx', 'admin.roles.manage']] as const) {
    const s = read(p);
    assert.match(s, new RegExp(`const refused = await layoutGuard\\('${key.replace(/\./g, '\\.')}'`), p);
    assert.doesNotMatch(s, /guardPage\(/, p);
  }
  // Phase 3: /organisation also opens for the document settings alone (the Administrator reads Organisation → Documents);
  // it still refuses in place, and each page under it keeps its own guard.
  const org = read('app/(app)/organisation/layout.tsx');
  assert.match(org, /const refused = await layoutGuardAny\(\['admin\.organisation\.manage', 'documents\.settings\.view'\], '\/organisation'\);/);
  assert.doesNotMatch(org, /guardPage\(/);
  for (const page of ['app/(app)/organisation/page.tsx', 'app/(app)/organisation/people/page.tsx']) assert.match(read(page), /layoutGuard\('admin\.organisation\.manage'/, page);
  assert.match(read('lib/authz/layout-guard.tsx'), /return to \? <AccessDeniedRedirect href=\{to\} \/> : null;/);
});

test('/data-exchange refuses in place too: its page guard returns the refusal, never throws a redirect while streaming', () => {
  const s = read('app/(app)/data-exchange/page.tsx');
  assert.match(s, /const refused = await layoutGuardAny\(\['dataexchange\.import\.run', 'dataexchange\.import\.approve'\], '\/data-exchange'\);\s*\n(?:\s*\/\/.*\n)*\s*if \(refused\) return refused;/);
  assert.doesNotMatch(s, /guardAnyPage\(|guardPage\(/);
});

// As getPrincipal builds them: what the organisation holds back from a role (the MD grants it) included.
const person = (roles: string[]): Principal => ({ userId: 'u', isSuperAdmin: false, roleSlugs: roles, branchId: 'b1', departmentId: null, organisationId: 'o1', orgBranchIds: ['b1'], withheld: withheldFor(roles, { frontDeskSeesMoney: true }) });
const opensFor = (roles: string[]) => (href: string) => pageOpens(href, (k) => decide(person(roles), k).allowed, person(roles));

test('pageOpens follows the guards: the most specific section, both halves of a paired guard', () => {
  const tech = opensFor(['technician']);
  const desk = opensFor(['front-desk-admin']);
  const md = opensFor(['owner']);
  assert.equal(tech('/crm'), false);
  assert.equal(tech('/crm/customers/abc?tab=x'), false);
  assert.equal(tech('/workshop/job-cards/abc'), true);
  assert.equal(tech('/workshop/vehicles'), false, 'assigned-only technicians cannot open vehicle history');
  assert.equal(tech('/workshop/vehicles/abc/edit'), false, 'the edit route is hidden too');
  assert.equal(md('/workshop/vehicles/abc/edit'), true, 'the MD retains vehicle access');
  assert.equal(tech('/support/help'), true, 'an address in no listed section is open');
  assert.equal(desk('/settings/support'), false, 'support.manage alone is not enough: the /settings section needs admin.settings.manage');
  assert.equal(md('/settings/support'), true);
  assert.equal(desk('/crm'), true);
  // Edition features are hidden for everyone, even when the role permission exists.
  for (const href of ['/data-requests', '/news', '/roadmap', '/support/speak-up', '/data-exchange/sap']) {
    assert.equal(md(href), false, `${href} is switched off in this edition`);
  }
  // Stage 6: Purchase Requests replace the outside purchases (the old address opens the new list); profit is the MD's.
  assert.equal(md('/workshop/purchase-requests'), true);
  assert.equal(desk('/workshop/purchase-requests'), true);
  assert.equal(tech('/workshop/purchase-requests'), false, 'a technician sees no money');
  assert.equal(tech('/workshop/purchase-requests/abc'), false);
  assert.equal(tech('/workshop/job-cards/abc/purchases'), false);
  assert.equal(md('/workshop/profit'), true);
  assert.equal(desk('/workshop/profit'), false, 'the Front Desk never sees profit');
  assert.equal(desk('/workshop/job-cards/abc/reconciliation'), false);
  assert.equal(md('/workshop/job-cards/abc/reconciliation'), true);
});

test('What I can do here: a technician is never offered a link to a page that refuses them', () => {
  const p = person(['technician']);
  const cards = guideFor(p).flatMap((g) => g.entries);
  for (const c of cards) assert.equal(c.opens, pageOpens(c.href, (k) => decide(p, k).allowed, p), c.id);
  assert.ok(cards.filter((c) => c.href.startsWith('/crm')).every((c) => !c.opens), 'no Customers link for the technician');
  assert.ok(cards.filter((c) => c.href === '/workshop/vehicles' || c.href.startsWith('/workshop/vehicles/')).every((c) => !c.opens), 'no vehicle history link for the technician');
  assert.match(read('components/support/GuideBrowser.tsx'), /\{e\.opens \? <Link href=\{e\.href\}/);
  assert.match(read('app/(app)/support/features/page.tsx'), /\{opens\(h\.href\) \? <Link href=\{h\.href\}/);
});


test('a refused payment returns directly to its visible error beside the payment form, with unique anchors', () => {
  const page = read('app/(app)/workshop/job-cards/[id]/page.tsx');
  const handler = read('lib/actions/workshop-form-handlers.ts');
  assert.match(handler, /flashPaymentError\(jobCardId, refused\);\s+redirect\(`\/workshop\/job-cards\/\$\{encodeURIComponent\(jobCardId\)\}\?paymentError=1#payment-error`\)/, 'the address carries a flag, never the words');
  assert.doesNotMatch(handler, /paymentError=\$\{encodeURIComponent\(message\)\}/);
  assert.match(page, /id="payments"/);
  assert.match(page, /id="payment-error"[\s\S]{0,180}FormFeedbackBanner kind="error" message=\{paymentError\}/);
  assert.equal((page.match(/id="payments"/g) ?? []).length, 1, 'one payments section anchor');
  assert.equal((page.match(/id="payment-error"/g) ?? []).length, 1, 'one payment error anchor');
});

test('the support centre offers "Set up" only to someone Settings lets in', () => {
  assert.match(read('lib/actions/support.ts'), /canSetUp: canManage && canSettings/);
  assert.match(read('lib/actions/support.ts'), /allows\('support\.manage'\), allows\('admin\.settings\.manage'\)/);
  assert.match(read('app/(app)/crm/support/page.tsx'), /\{inbox\.canSetUp \? <HeaderAction href="\/settings\/support"/);
});
