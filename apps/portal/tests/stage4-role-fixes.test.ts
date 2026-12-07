/**
 * Stage 4 role-tester fixes: the one-workshop screen for bank details; a
 * receipt is the balance at the time it was given (approved credit notes
 * included) and every copy of it agrees; credit notes on their own line;
 * the revision email names what comes off; fleet invoice wording; and the
 * smaller wording fixes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { jobTotalAt, receiptFigures } from '@ejo/utils/billing';
import { receiptMoney, type ReceiptJob } from '../lib/receipt-money';
import { branchDetailsPath } from '../lib/branch-links';
import { estimateApprovalBox, receiptPdfProps, type Letterhead } from '../lib/pdf/document-props';
import { renderCustomerCreditNoteEmail, whenToPay } from '../lib/email-templates/customer-invoice';
import { renderCustomerPaymentReceivedEmail } from '../lib/email-templates/customer-payment-received';
import { renderCustomerEstimateRevisionEmail } from '../lib/email-templates/customer-estimate-revision';
import { htmlToText } from '../lib/email-templates/layout';
import { revisionMessage } from '../lib/whatsapp-messages';
import { revisionName } from '../lib/workshop/revisions';
import { withheldFor } from '../lib/authz/catalogue';

const root = join(__dirname, '..', '..');
const repo = join(root, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const readRepo = (p: string) => readFileSync(join(repo, p), 'utf8');

const day = (d: number) => new Date(Date.UTC(2026, 9, d, 10));
const line = (amount: number) => ({ amount, billTo: 'CUSTOMER', discountAmount: null });

// ── 1. The one-workshop edition's screen for bank details ───────────

test('with one workshop, "Add bank details" opens Organisation → Workshop details, never the switched-off Branches page', () => {
  assert.equal(branchDetailsPath('b1', { edit: true, multiBranch: false }), '/organisation/workshop/b1');
  assert.equal(branchDetailsPath('b1', { multiBranch: false }), '/organisation/workshop/b1');
  assert.equal(branchDetailsPath('b1', { edit: true, multiBranch: true }), '/branches/b1?edit=true');
  assert.equal(branchDetailsPath('b1', { multiBranch: true }), '/branches/b1');
  const org = read('app/(app)/organisation/page.tsx');
  assert.match(org, /branchDetailsPath\(b\.id, \{ edit: true \}\)/);
  assert.doesNotMatch(org, /\/branches\/\$\{b\.id\}\?edit=true/);
  // Every other link to a branch's details follows the edition too.
  assert.match(read('lib/actions/branches.ts'), /\$\{branchDetailsPath\(branchId\)\}/);
  assert.match(read('lib/actions/search.ts'), /branchDetailsPath\(/);
  assert.match(read('lib/notification-rules.ts'), /Branch: featureOn\('multiBranch'\) \? '\/branches' : `\/organisation\/workshop\/\$\{id\}`/);
});

test('the Workshop details screen: name, address, hotlines, email and the bank account, behind the same server checks', () => {
  const page = read('app/(app)/organisation/workshop/[id]/page.tsx');
  assert.match(page, /await guardPage\('admin\.structure\.manage', '\/organisation'\);/);
  for (const field of ['name="name"', 'name="address"', 'name="email"', 'HotlineListInput', 'name="bankName"', 'name="bankAccountName"', 'name="bankAccountNumber"']) assert.ok(page.includes(field), field);
  assert.match(read('app/(app)/organisation/layout.tsx'), /admin\.organisation\.manage/);
  // The save is the same guarded action as a branch's page.
  const save = read('lib/actions/branches-form-handlers.ts');
  assert.match(save, /export async function updateWorkshopDetailsFormAction[\s\S]*?await updateBranch\(branchId, \{/);
  assert.match(read('lib/actions/branches.ts'), /await authorize\('admin\.structure\.manage', \{ branchId \}, 'branch\.update'/);
  // Front Desk gains nothing: both permissions stay held back unless the MD grants "System settings".
  const held = withheldFor(['front-desk-admin'], null, []) ?? [];
  assert.ok(held.includes('admin.structure.manage'));
  assert.ok(held.includes('admin.organisation.manage'));
  const granted = withheldFor(['front-desk-admin'], null, ['settings']) ?? [];
  assert.equal(granted.includes('admin.structure.manage'), false);
});

// ── 2 and 5. A receipt is the balance at the time it was given ──────

const job = (o: Partial<ReceiptJob> = {}): ReceiptJob => ({
  vat: null,
  estimate: { discountAmount: 0, vatRate: 0, lineItems: [line(100000)], revisions: [] },
  invoice: null,
  payments: [],
  refunds: [],
  ...o,
});

test('a receipt after an approved credit note: invoice total, the credit note on its own line, ₦0.00 when paid', () => {
  const jc = job({
    invoice: { invoiceNumber: 'INV-2026-000012', total: 100000, issuedAt: day(5), creditNotes: [{ creditNoteNumber: 'CN-2026-000004', amount: 2500, decidedAt: day(6) }] },
    payments: [{ amount: 20000, recordedAt: day(5) }, { amount: 77500, recordedAt: day(7) }],
  });
  const last = receiptMoney(jc, day(7));
  assert.equal(last.totalLabel, 'Invoice total');
  assert.equal(last.total, 100000);
  assert.equal(last.credited, 2500);
  assert.deepEqual(last.credits, [{ number: 'CN-2026-000004', amount: 2500 }]);
  assert.equal(last.paidToDate, 97500);
  assert.equal(last.balance, 0);
  assert.equal(last.paidInFull, true);
  // The first receipt came before the credit note: it stays as it was.
  const first = receiptMoney(jc, day(5));
  assert.equal(first.credited, 0);
  assert.deepEqual(first.credits, []);
  assert.equal(first.balance, 80000);
});

test('a receipt before the invoice reads the estimate total as it stood then, not extra work approved later', () => {
  const before = [line(60000)];
  const jc = job({
    estimate: { discountAmount: 0, vatRate: 0, lineItems: [line(60000), line(40000)], revisions: [{ customerApprovedAt: day(8), before }] },
    payments: [{ amount: 30000, recordedAt: day(3) }],
  });
  const deposit = receiptMoney(jc, day(3));
  assert.equal(deposit.totalLabel, 'Estimate total');
  assert.equal(deposit.total, 60000);
  assert.equal(deposit.balance, 30000);
  assert.equal(jobTotalAt({ at: day(9), estimate: jc.estimate, revisions: jc.estimate!.revisions }), 100000);
  // A pending credit note, a later payment or a later refund never changes a receipt.
  const f = receiptFigures({ at: day(3), total: 60000, payments: [{ amount: 30000, recordedAt: day(3) }, { amount: 30000, recordedAt: day(4) }], refunds: [{ amount: 5000, recordedAt: day(4) }], creditNotes: [{ amount: 1000, decidedAt: null }] });
  assert.equal(f.paidToDate, 30000);
  assert.equal(f.balance, 30000);
});

test('the receipt PDF shows the total, each credit note, paid to date and the balance, from the same figures', () => {
  const lh = { organisation: { name: 'Lagos Fleet Services' }, branch: { name: 'Ajah Branch' }, logoUrl: null } as unknown as Letterhead;
  const p = receiptPdfProps({
    letterhead: lh, receiptNumber: 'RCT-2026-000032', receivedOnLabel: '7 October 2026', customerName: 'Example Customer', jobNumber: 'JC-2026-000123',
    vehicle: { make: 'Toyota', model: 'Hilux', plateNumber: 'EKY 482 KJ' }, amount: 77500, method: 'CASH', reference: null, receivedByName: 'Front Desk',
    total: 100000, paidToDate: 97500, totalLabel: 'Invoice total', credits: [{ number: 'CN-2026-000004', amount: 2500 }],
  });
  assert.equal(p.totalLabel, 'Invoice total');
  assert.equal(p.credits?.length, 1);
  assert.match(p.credits![0]!.label, /^Credit note CN-2026-000004$/);
  assert.match(p.credits![0]!.amount, /^−.*2,500\.00$/);
  assert.match(p.balanceAfter, /0\.00$/);
  assert.match(read('lib/pdf/receipt-pdf.tsx'), /props\.credits/);
});

test('every copy of a receipt reads the one rule: PDF, printed page, email, WhatsApp and the client portal', () => {
  assert.match(read('lib/document-pdfs.ts'), /receiptMoney\(/);
  assert.match(read('app/print/receipts/[id]/page.tsx'), /receiptMoney\(/);
  assert.match(read('lib/whatsapp/documents.ts'), /receiptMoney\(/);
  assert.match(read('lib/actions/workshop.ts'), /receiptMoney\(/);
  const portal = readRepo('apps/website/app/customer-portal/dashboard/services/jc/[id]/receipt/[paymentId]/page.tsx');
  assert.match(portal, /jobTotalAt\(/);
  assert.match(portal, /receiptFigures\(/);
  assert.match(portal, /data-testid="receipt-credit-note"/);
});

test('the payment email: the total named for what it is, credit notes on their own line, and "Balance due ₦0.00" when paid', () => {
  const t = htmlToText(renderCustomerPaymentReceivedEmail({ customerName: 'Ada Example', jobNumber: 'JC-2026-000123', amountReceived: '₦77,500.00', totalPaidSoFar: '₦97,500.00', totalEstimate: '₦100,000.00', totalLabel: 'Invoice total', credits: [{ label: 'Credit note CN-2026-000004', amount: '−₦2,500.00' }], dashboardUrl: 'https://www.example.com/d', logoUrl: 'https://www.example.com/l.png', companyName: 'Lagos Fleet Services', branchName: 'Ajah Branch' }));
  assert.match(t, /Invoice total[\s\S]*₦100,000\.00[\s\S]*Credit note CN-2026-000004[\s\S]*−₦2,500\.00/);
  assert.match(t, /Balance due[\s\S]*₦0\.00/);
});

test('the client portal: the credit note on its own line in Payments, "Invoice total" once invoiced, kobo shown', () => {
  const sd = readRepo('apps/website/components/customer/ServiceDetail.tsx');
  assert.match(sd, /data-testid="payments-credit-note"/);
  assert.match(sd, /'Invoice total'/);
  const data = readRepo('apps/website/lib/customer-portal/data.ts');
  assert.match(data, /Waiting for your deposit of/);
  assert.match(data, /Credit note −\$\{naira\(i\.money\.credited\)\}/);
  assert.match(readRepo('apps/website/app/customer-portal/dashboard/payments/page.tsx'), /balanceLine\(/);
  assert.match(readRepo('apps/website/components/customer/CountUp.tsx'), /minimumFractionDigits: 2/);
});

// ── 6. The revision names the line coming off ───────────────────────

test('the revision email and WhatsApp name each approved line coming off, with the branch in the header', () => {
  const e = renderCustomerEstimateRevisionEmail({ customerName: 'Ada Example', companyName: 'Lagos Fleet Services', branchName: 'Ajah Branch', jobNumber: 'JC-2026-000123', vehicleDescription: 'Toyota Hilux', reason: 'Front brake discs worn.', added: '₦45,000.00', removed: '₦12,000.00', removals: [{ description: 'Rear brake shoes', amount: '₦12,000.00' }], approvalUrl: 'https://www.example.com/a', expiresOn: 'Friday, 16 October 2026', portalUrl: 'https://www.example.com/p', logoUrl: 'https://www.example.com/l.png' });
  const t = htmlToText(e.html);
  assert.match(t, /Rear brake shoes[\s\S]*₦12,000\.00/);
  assert.match(t, /Ajah Branch/);
  const m = revisionMessage({ customerName: 'Ada Example', vehicle: { make: 'Toyota', model: 'Hilux' }, jobNumber: 'JC-2026-000123', reason: 'Front brake discs worn.', added: 45000, removed: 12000, removals: [{ description: 'Rear brake shoes' }], approvalUrl: 'https://www.example.com/a', workshop: { name: 'Lagos Fleet Services', phone: null } });
  assert.match(m, /We are also taking Rear brake shoes off the estimate \(₦12,000(\.00)?\)\./);
  assert.match(readRepo('apps/website/components/RevisionToApprove.tsx'), /replace\(\/\[\.!\\s\]\+\$\//);
});

// ── 7. Fleet invoice wording ────────────────────────────────────────

test('the invoice email: a fleet on credit pays by the invoice due date; other organisations before the vehicle leaves; a person as before', () => {
  assert.equal(whenToPay({ dueOn: '6 November 2026', organisation: true }), 'Please pay the balance by 6 November 2026, the due date on this invoice.');
  assert.equal(whenToPay({ organisation: true }), 'Please pay the balance before the vehicle leaves our workshop.');
  assert.equal(whenToPay({}), 'Please pay the balance before collecting your vehicle.');
  const inv = read('lib/invoices.ts');
  const send = inv.slice(inv.indexOf('export async function sendInvoiceEmail'));
  assert.ok(send.indexOf('await dueDateIfOnCredit(invoiceId)') < send.indexOf('whatsAppInvoice'), 'the due date is set before anything is sent');
});

// ── 8. Smaller fixes ────────────────────────────────────────────────

test('the customer hears about an approved credit note: its number, the amount, the new balance and the no-reply line', () => {
  const e = renderCustomerCreditNoteEmail({ customerName: 'Ada Example', creditNoteNumber: 'CN-2026-000004', invoiceNumber: 'INV-2026-000012', jobNumber: 'JC-2026-000123', amount: '₦2,500.00', balanceDue: '₦41,000.00', dashboardUrl: 'https://www.example.com/d', logoUrl: 'https://www.example.com/l.png', companyName: 'Lagos Fleet Services', branchName: 'Ajah Branch' });
  assert.equal(e.subject, 'Credit note CN-2026-000004 on your invoice INV-2026-000012');
  const t = htmlToText(e.html);
  assert.match(t, /CN-2026-000004[\s\S]*₦2,500\.00[\s\S]*Balance due now[\s\S]*₦41,000\.00/);
  assert.match(t, /This is an automated message\. Please do not reply to this email\./);
  const decide = read('lib/actions/credit-notes.ts');
  assert.match(decide, /await sendCreditNoteEmail\(cn\.id\);/);
});

test('"closed" is the workshop’s own step: the customer hears it only with internal steps switched on', () => {
  const w = read('lib/actions/workshop.ts');
  const close = w.slice(w.indexOf('export async function approveCloseRequest'));
  const gate = close.indexOf('if (await customerHearsInternalSteps(request.jobCard.branchId)) {');
  assert.ok(gate > 0);
  assert.ok(close.indexOf("key: 'job_closed'") > gate);
  assert.ok(close.indexOf('renderCustomerJobCardClosedEmail(') > gate);
});

test('the estimate PDF after approval never asks again: "Revised estimate", and only the extra work to approve', () => {
  assert.deepEqual(estimateApprovalBox(null), { title: 'Estimate', box: null });
  assert.equal(estimateApprovalBox({ approved: true, revised: false, extraWorkWaiting: false }).box?.eyebrow, 'APPROVED');
  const revised = estimateApprovalBox({ approved: true, revised: true, extraWorkWaiting: false });
  assert.equal(revised.title, 'Revised estimate');
  assert.equal(revised.box?.eyebrow, 'REVISED ESTIMATE');
  assert.match(estimateApprovalBox({ approved: true, revised: false, extraWorkWaiting: true }).box!.note, /approve the extra work/);
});

test('the first revision reads "Revision 1" everywhere, with a space before "(added in revision …)"', () => {
  assert.equal(revisionName(2), 'Revision 1');
  assert.equal(revisionName(1), 'Revision 1');
  const page = read('app/(app)/workshop/job-cards/[id]/revisions/page.tsx');
  assert.match(page, /\{' '\}/);
  assert.match(page, /pb-28/, 'room under the lines for the floating Enyo button at 390px');
  assert.match(page, /ENTRY_TYPE_LABEL/, 'the same staff labels as the estimate editor');
  assert.doesNotMatch(page, /'Outside job'/);
  assert.match(readRepo('apps/website/lib/estimate-revision-core.ts'), /revision \$\{Math\.max\(1, r\.number - 1\)\}/);
});
