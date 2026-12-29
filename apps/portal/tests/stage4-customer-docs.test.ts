/**
 * Stage 4: what the customer sees and is told. Three groups only (Parts &
 * Services, Labour, Sundry) and never a cost price; revisions that add only
 * new lines, approved by the MD before the customer; "Approve and pay"; the
 * invoice issued once at completion, locked, corrected only by a credit
 * note the MD approves; PAID with no bank details; the fleet proforma; the
 * warranty line (a setting, off); the no-reply footer and "CLIENT PORTAL";
 * and the internal steps (quality check, road test, rework, parts) never
 * told to the customer in this edition, kept behind a setting.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { CUSTOMER_GROUP_LABEL, LINE_TYPE_WORD, customerGroupLabel, customerGroupOf, customerSubtotalRows } from '../lib/estimate-line-types';
import { invoicePdfProps, jobEstimatePdfProps, jobEstimateTotals, receiptPdfProps, type InvoiceLine, type Letterhead } from '../lib/pdf/document-props';
import { REVISION_STATUS_LABEL, completionBlockedByRevision, isOpenRevision, revisionChange, revisionName, revisionRefusal } from '../lib/workshop/revisions';
import { paymentApproves } from '@ejo/utils/billing';
import { INTERNAL_JOB_CARD_NOTICES, JOB_CARD_NOTICES, invoiceMessage, jobCardNoticeMessage, jobCardNoticesFor, revisionMessage } from '../lib/whatsapp-messages';
import { INTERNAL_STEP_MESSAGES, INTERNAL_STEP_STATUSES, customerStatusMessage } from '../lib/workshop/customer-status-messages';
import { NO_REPLY_LINE, htmlToText } from '../lib/email-templates/layout';
import { renderCustomerInvoiceEmail } from '../lib/email-templates/customer-invoice';
import { renderCustomerEstimateRevisionEmail } from '../lib/email-templates/customer-estimate-revision';
import { renderCustomerEstimateApprovedEmail } from '../lib/email-templates/customer-estimate-approved';
import { APPROVAL_PERMISSIONS, MD_ONLY_KEYS, ROLE_GRANTS, decide, withheldFor } from '../lib/authz/catalogue';
import { emailSamples } from './email-fixtures';

const root = join(__dirname, '..', '..');
const repo = join(root, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const readRepo = (p: string) => readFileSync(join(repo, p), 'utf8');
/** The body of one exported function (up to the next top-level export). */
function body(src: string, name: string): string {
  const at = src.search(new RegExp(`export (async )?function ${name}\\(`));
  assert.ok(at >= 0, `${name} not found`);
  const next = src.indexOf('\nexport ', at + 10);
  return src.slice(at, next < 0 ? undefined : next);
}

/** Words that name an internal kind of line: never shown to a customer. */
const INTERNAL_WORDS = /\b(External|Internal job|Workshop job|Store part|Outside job|STORE_PART|EXTERNAL_PART|EXTERNAL_JOB|INTERNAL_JOB)\b/;
const COST_WORDS = /costPrice|unitCost|cost price|buyingPrice|lastCost|averageCost/i;

const lh = { organisation: { name: 'Lagos Fleet Services' }, branch: { name: 'Ajah Branch' }, logoUrl: null } as unknown as Letterhead;
const bank = { bankName: 'Example Bank Plc', accountName: 'Lagos Fleet Services', accountNumber: '0123456789' };
const vehicle = { make: 'Toyota', model: 'Hilux', plateNumber: 'EKY 482 KJ', chassisNumber: null, mileage: 84210 };
const figures = (total: number) => ({ subtotal: total, lineDiscounts: 0, discountAmount: 0, discountReason: null, vatRate: 0, vatAmount: 0, vatNumber: null, total });
const iline = (type: string, amount: number, billTo = 'CUSTOMER'): InvoiceLine => ({ description: `Item ${amount}`, type, quantity: 1, unitOfMeasure: null, unitPrice: amount, lineDiscount: 0, amount, billTo });
const allKinds = [iline('STORE_PART', 30000), iline('EXTERNAL_PART', 20000), iline('EXTERNAL_JOB', 15000), iline('INTERNAL_JOB', 5000), iline('LABOUR', 25000), iline('SUNDRY', 3500)];
const invoiceOf = (o: { paid: number; credits?: { number: string; amount: number }[]; proforma?: boolean; warrantyText?: string | null; lines?: InvoiceLine[] }) => {
  const lines = o.lines ?? allKinds;
  const total = lines.reduce((s, l) => s + (l.billTo === 'CUSTOMER' ? l.amount : 0), 0);
  return invoicePdfProps({
    letterhead: lh, bank, invoiceNumber: 'INV-2026-000012', issuedOnLabel: '12 October 2026', jobNumber: 'JC-2026-000123',
    customer: { name: 'Example Customer', contact: null, address: null }, vehicle, lines, figures: figures(total), amountPaid: o.paid,
    credits: o.credits, proforma: o.proforma, warrantyText: o.warrantyText,
  });
};

// ── Three groups only, never a cost price ───────────────────────────

test('customers see three groups only: every kind of line is Parts & Services, Labour or Sundry', () => {
  assert.deepEqual(Object.values(CUSTOMER_GROUP_LABEL), ['Parts & Services', 'Labour', 'Sundry']);
  for (const t of Object.keys(LINE_TYPE_WORD)) assert.ok(Object.values(CUSTOMER_GROUP_LABEL).includes(customerGroupLabel(t)), t);
  for (const t of ['STORE_PART', 'EXTERNAL_PART', 'EXTERNAL_JOB', 'INTERNAL_JOB']) assert.equal(customerGroupOf(t), 'services', `${t} is a service`);
  assert.equal(customerGroupLabel('LABOUR'), 'Labour');
  assert.equal(customerGroupLabel('SUNDRY'), 'Sundry');
  assert.equal(customerGroupLabel('SOMETHING_NEW'), 'Parts & Services', 'an unknown kind never shows as a fourth group');
  assert.deepEqual(customerSubtotalRows(allKinds), [
    { group: 'services', label: 'Parts & Services', amount: 70000 },
    { group: 'labour', label: 'Labour', amount: 25000 },
    { group: 'sundry', label: 'Sundry', amount: 3500 },
  ]);
  // Labour and Sundry show only when there are any; Parts & Services always.
  assert.deepEqual(customerSubtotalRows([iline('EXTERNAL_JOB', 100)]).map((r) => r.label), ['Parts & Services']);
});

test('the estimate PDF and its totals: the three groups, Sundry shown, never an internal kind', () => {
  const p = jobEstimatePdfProps({
    letterhead: lh, bank, jobNumber: 'JC-2026-000123', customer: { fullName: 'Example Customer', address: null }, vehicle,
    lineItems: allKinds.map((l) => ({ type: l.type, description: l.description, quantity: 1, amount: l.amount, unitOfMeasure: null })),
  });
  assert.deepEqual(p.lineItems.map((l) => l.typeLabel), ['Parts & Services', 'Parts & Services', 'Parts & Services', 'Parts & Services', 'Labour', 'Sundry']);
  assert.deepEqual(p.subtotalsByType?.map((r) => r.label), ['Parts & Services', 'Labour', 'Sundry']);
  assert.equal(p.sundrySubtotal, '₦3,500.00', 'Sundry is shown');
  assert.doesNotMatch(JSON.stringify(p), INTERNAL_WORDS);
  const t = jobEstimateTotals(allKinds.map((l) => ({ type: l.type, amount: l.amount })));
  assert.deepEqual([t.services, t.labour, t.sundry, t.total], [70000, 25000, 3500, 98500]);
});

test('the invoice PDF: the three groups, never an internal kind', () => {
  const p = invoiceOf({ paid: 0 });
  assert.deepEqual(p.groupRows?.map((r) => r.label), ['Parts & Services', 'Labour', 'Sundry']);
  assert.doesNotMatch(JSON.stringify(p), INTERNAL_WORDS);
});

test('emails, print copies, PDFs and the Client Portal never name an internal kind of line', () => {
  // Every customer email sample, rendered.
  for (const s of emailSamples().filter((x) => x.audience === 'customer')) {
    const r = s.render();
    const out = typeof r === 'string' ? r : r.html;
    assert.doesNotMatch(htmlToText(out), INTERNAL_WORDS, s.name);
  }
  // The estimate email groups by the customer's words (it said "Parts and services" and "Sundries" before).
  const est = htmlToText(renderCustomerEstimateApprovedEmail({
    customerName: 'Example Customer', jobNumber: 'JC-2026-000123', vehicleDescription: 'Toyota Hilux', lineItems: [{ description: 'Brake pads', quantity: 1, amount: '₦48,500.00' }],
    servicesSubtotal: '₦48,500.00', labourSubtotal: '₦25,000.00', sundrySubtotal: '₦3,500.00', totalAmount: '₦77,000.00',
    ...bank, paymentRemarkSuggestion: 'JC-2026-000123', dashboardUrl: 'https://www.example.com/x', logoUrl: 'https://www.example.com/l.png', companyName: 'Lagos Fleet Services', branchName: 'Ajah Branch',
  }));
  assert.match(est, /Parts & Services/);
  assert.match(est, /Sundry/);
  assert.doesNotMatch(est, /Parts and services|Sundries/);
  // The customer's print copy: the Type column only on the organisation copy, and the three groups.
  const print = read('components/print/EstimatePrintDocument.tsx');
  assert.match(print, /\{isOrgCopy \? <td style=\{cell\}>\{line\.typeLabel\}<\/td> : null\}/);
  assert.match(print, /Parts &amp; Services<\/td>[\s\S]*>Labour<\/td>[\s\S]*>Sundry<\/td>/);
  // The Client Portal (apps/website): one rule, three groups, no "Other".
  const detail = readRepo('apps/website/components/customer/ServiceDetail.tsx');
  assert.match(detail, /const groupOf = customerGroupOf;/);
  assert.match(readRepo('apps/website/lib/customer-portal/estimate-groups.ts'), /const customerGroupOf = \(type: string\): CustomerGroupName => \(type === 'LABOUR' \? 'Labour' : type === 'SUNDRY' \? 'Sundry' : 'Parts & Services'\);/);
  assert.doesNotMatch(detail, /'Other'/);
  assert.match(readRepo('apps/website/lib/estimate-revision-core.ts'), /const groupOf = \(type: string\) => \(type === 'LABOUR' \? 'Labour' : type === 'SUNDRY' \? 'Sundry' : 'Parts & Services'\);/);
  const invPage = readRepo('apps/website/app/customer-portal/dashboard/services/jc/[id]/invoice/page.tsx');
  assert.match(invPage, /const groups = \{ 'Parts & Services': 0, Labour: 0, Sundry: 0 \}/);
});

test('no cost price reaches a customer: not in the PDFs, emails, print copies or the Client Portal', () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(e.name)) files.push(p);
    }
  };
  for (const d of ['apps/website/app', 'apps/website/components', 'apps/website/lib', 'apps/portal/lib/pdf', 'apps/portal/components/print', 'apps/portal/app/print']) walk(join(repo, d));
  for (const f of readdirSync(join(root, 'lib', 'email-templates')).filter((f) => f.startsWith('customer-'))) files.push(join(root, 'lib', 'email-templates', f));
  assert.ok(files.length > 50, `${files.length} files`);
  const leaks = files.filter((f) => COST_WORDS.test(readFileSync(f, 'utf8')));
  assert.deepEqual(leaks, []);
});

test('Sundry can be added: on the estimate (one line) and on a revision', () => {
  assert.match(read('components/EstimateLineItemForm.tsx'), /\{ value: 'SUNDRY', label: 'Sundry' \}/);
  assert.match(read('lib/actions/estimate-revisions.ts'), /const LINE_TYPES = \[[^\]]*'SUNDRY'[^\]]*\] as const;/);
  // The revision form offers the estimate editor's own types and labels (Sundry among them).
  assert.match(read('app/(app)/workshop/job-cards/[id]/revisions/page.tsx'), /const TYPE_OPTIONS = ENTRY_TYPES\.map\(\(code\) => \(\{ code, label: ENTRY_TYPE_LABEL\[code\] \}\)\);/);
  assert.match(read('lib/estimate-entry.ts'), /export const ENTRY_TYPES[^\n]*'SUNDRY'/);
  assert.match(read('lib/estimate-entry.ts'), /SUNDRY: 'Sundry',/);
});

// ── Revisions ────────────────────────────────────────────────────────

test('extra work is added only after the customer approved, before completion and before the invoice', () => {
  const ok = { estimateStatus: 'MANAGER_APPROVED', customerApproved: true, jobStatus: 'IN_PROGRESS', invoiced: false, openRevision: false };
  assert.equal(revisionRefusal(ok), null);
  assert.match(revisionRefusal({ ...ok, customerApproved: false })!, /change the estimate itself/);
  assert.match(revisionRefusal({ ...ok, invoiced: true })!, /invoice has been issued/);
  for (const s of ['QUALITY_CHECK', 'COMPLETED', 'READY_FOR_COLLECTION', 'CHECKED_OUT', 'CLOSED']) assert.match(revisionRefusal({ ...ok, jobStatus: s })!, /work is complete/, s);
  assert.match(revisionRefusal({ ...ok, openRevision: true })!, /already open/);
  assert.equal(completionBlockedByRevision(['SUBMITTED'])?.startsWith('Extra work'), true);
  assert.equal(completionBlockedByRevision(['MD_APPROVED'])?.startsWith('Extra work'), true);
  assert.equal(completionBlockedByRevision(['APPROVED', 'DECLINED', 'WITHDRAWN']), null);
  assert.equal(isOpenRevision('MD_APPROVED'), true);
  assert.equal(isOpenRevision('APPROVED'), false);
  assert.equal(revisionName(2), 'Revision 1', 'the first revision is Revision 1 (its stored number is the estimate version after it)');
  assert.equal(revisionName(3), 'Revision 2');
  assert.equal(REVISION_STATUS_LABEL.SUBMITTED.length > 0, true);
});

test('a revision adds only new lines; removing an approved line is listed on it with a reason', () => {
  const c = revisionChange([{ amount: 45000 }, { amount: 3500 }], [{ id: 'l1', description: 'Wiper blades', amount: 8000, reason: 'Customer will bring their own' }]);
  assert.deepEqual([c.added, c.removed, c.net], [48500, 8000, 40500]);
  assert.equal(c.removals[0]!.reason, 'Customer will bring their own');
});

test('approved lines are never overwritten: an approved estimate refuses edits, and a revision only adds lines', () => {
  const w = read('lib/actions/workshop.ts');
  // Editing, deleting or saving lines on a Manager-approved estimate is refused.
  assert.ok((w.match(/'This estimate has already been approved by the manager and can no longer be edited\.'/g) ?? []).length >= 3);
  const ans = readRepo('packages/database/src/estimate-revision.ts');
  const fn = ans.slice(ans.indexOf('export async function answerEstimateRevision('));
  // Only after the MD approved it; the estimate as it stood is kept on the revision (all versions kept).
  assert.match(fn, /if \(rev\.status !== 'MD_APPROVED'\) throw new RevisionAnswerRefused\('not-waiting'\);/);
  assert.match(fn, /status: 'APPROVED', customerApprovedAt: now[\s\S]*before: rev\.estimate\.lineItems\.map/);
  // The new lines are created with the revision's number; no existing line is updated.
  assert.match(fn, /tx\.estimateLineItem\.create\(\{[\s\S]*revisionNumber: rev\.number/);
  assert.doesNotMatch(fn, /estimateLineItem\.update(Many)?\(/);
  // Only the approved removals (MD, then customer) leave the estimate, and never a line a purchase acts on.
  assert.match(fn, /deleteMany\(\{ where: \{ id: \{ in: removeIds \}, estimateId: rev\.estimate\.id \} \}\)/);
  assert.match(fn, /if \(inUse\) throw new RevisionAnswerRefused\('line-in-use'\);/);
  assert.match(fn, /tx\.estimate\.update\(\{ where: \{ id: rev\.estimate\.id \}, data: \{ version: rev\.number, customerApprovedTotal: agreed \} \}\)/);
  // Declined: marked, the estimate stays as it was.
  assert.match(fn, /status: 'DECLINED', customerDeclinedAt: now/);
  // Revisions are kept: nothing deletes one.
  for (const f of ['lib/actions/estimate-revisions.ts', 'lib/actions/workshop.ts']) assert.doesNotMatch(read(f), /estimateRevision\.delete(Many)?\(/, f);
  const schema = readRepo('packages/database/prisma/schema.prisma');
  assert.match(schema, /model EstimateRevision \{[\s\S]*?before\s+Json\?/);
  assert.match(schema, /revisionNumber Int @default\(1\)/);
});

test('the MD approves a revision before the customer sees it; removing an approved line needs the MD and the customer', () => {
  const r = read('lib/actions/estimate-revisions.ts');
  assert.match(body(r, 'approveEstimateRevision'), /await authorize\('workshop\.estimate\.revision_approve', \{ branchId: job\.branchId \}, 'approveEstimateRevision', 'Only the MD approves extra work\.'\);/);
  assert.match(body(r, 'sendEstimateRevisionBack'), /await authorize\('workshop\.estimate\.revision_approve'/);
  assert.match(body(r, 'sendEstimateRevisionToCustomer'), /if \(rev\.status !== 'MD_APPROVED'\) throw new RevisionError\(rev\.status === 'SUBMITTED' \? 'The MD approves the extra work before the customer sees it\.'/);
  // The MD's own revision is approved in the same step; anyone else's waits for the MD.
  const submit = body(r, 'submitEstimateRevision');
  assert.match(submit, /const isMd = await allows\('workshop\.estimate\.revision_approve'/);
  assert.match(submit, /isMd\s*\? \{ status: 'MD_APPROVED'[\s\S]*: \{ status: 'SUBMITTED'/);
  // A removal is part of the revision (MD, then the customer), never a direct delete.
  assert.match(body(r, 'askToRemoveApprovedLine'), /removals/);
  assert.doesNotMatch(body(r, 'askToRemoveApprovedLine'), /estimateLineItem\.delete/);
  // The customer's answer by phone or WhatsApp, after the MD, and never after the invoice.
  const ans = body(r, 'recordEstimateRevisionAnswer');
  assert.match(ans, /if \(rev\.status !== 'MD_APPROVED'\) throw new RevisionError/);
  assert.match(ans, /if \(inv\) throw new RevisionError\('The invoice has been issued/);
  // The MD hears about revisions to approve: the owner role, or a role the MD switched the permission on for.
  assert.match(r, /role: \{ OR: \[\{ slug: 'owner' \}, \{ permissions: \{ some: \{ permission: \{ key: 'workshop\.estimate\.revision_approve' \} \} \} \}\] \}/);
});

test('the revision message: what was found, what it adds, only the new items, one full stop', () => {
  const m = revisionMessage({ customerName: 'Ada Example', vehicle: { make: 'Toyota', model: 'Hilux' }, jobNumber: 'JC-2026-000123', reason: 'Front brake discs worn below the limit.', added: 45000, removed: 0, approvalUrl: 'https://www.example.com/estimate/approve/x', workshop: { name: 'Lagos Fleet Services', phone: null } });
  assert.match(m, /we found something else that needs attention: Front brake discs worn below the limit\.\n/);
  assert.doesNotMatch(m, /\.\./);
  assert.match(m, /You are only approving the new items; the rest of the work stays as it is\./);
  const e = renderCustomerEstimateRevisionEmail({ customerName: 'Ada Example', companyName: 'Lagos Fleet Services', jobNumber: 'JC-2026-000123', vehicleDescription: 'Toyota Hilux', reason: 'Front brake discs worn.', added: '₦45,000.00', approvalUrl: 'https://www.example.com/a', expiresOn: 'Friday, 16 October 2026', portalUrl: 'https://www.example.com/p', logoUrl: 'https://www.example.com/l.png' });
  assert.equal(e.subject, 'Extra work found on your vehicle: job card JC-2026-000123');
  assert.doesNotMatch(htmlToText(e.html), /worn\.\./);
  // The email lists the new items, in the customer's groups.
  const listed = htmlToText(renderCustomerEstimateRevisionEmail({ customerName: 'Ada Example', companyName: 'Lagos Fleet Services', jobNumber: 'JC-2026-000123', vehicleDescription: 'Toyota Hilux', reason: 'Front brake discs worn.', added: '₦45,000.00', items: [{ description: 'Front brake discs (pair)', group: 'Parts & Services', amount: '₦30,000.00' }, { description: 'Fit the discs', group: 'Labour', amount: '₦15,000.00' }], approvalUrl: 'https://www.example.com/a', expiresOn: 'Friday, 16 October 2026', portalUrl: 'https://www.example.com/p', logoUrl: 'https://www.example.com/l.png' }).html);
  assert.match(listed, /Front brake discs \(pair\)[\s\S]*Parts & Services[\s\S]*₦30,000\.00[\s\S]*Fit the discs[\s\S]*Labour[\s\S]*₦15,000\.00/);
  assert.match(read('lib/actions/estimate-revisions.ts'), /items: rev\.lines\.map\(\(l\) => \(\{ description: l\.description, group: customerGroupLabel\(l\.type\), amount: nairaText\(Number\(l\.amount\)\) \}\)\)/);
});

// ── Approve and pay ──────────────────────────────────────────────────

test('a recorded payment counts as approval: the first payment with no deposit, or the deposit met', () => {
  assert.equal(paymentApproves({ total: 100000, deposit: 0, paidBefore: 0, paidAfter: 10000 }), true, 'no deposit: any first payment');
  assert.equal(paymentApproves({ total: 100000, deposit: 70000, paidBefore: 0, paidAfter: 70000 }), true, 'the deposit met');
  assert.equal(paymentApproves({ total: 100000, deposit: 70000, paidBefore: 0, paidAfter: 30000 }), false, 'part of the deposit is not yet a go-ahead');
  assert.equal(paymentApproves({ total: 100000, deposit: 70000, paidBefore: 0, paidAfter: 100000 }), true, 'paid in full');
  const pay = read('lib/actions/workshop.ts');
  const rp = pay.slice(pay.indexOf('export async function recordPayment('), pay.indexOf('async function requireJobCardCreatorOrSupervisor('));
  // Stage 5: the owner's rule in one place (lib/started-on-payment-core paymentGoesAhead).
  assert.match(rp, /const waiting = now\.status === JobCardStatus\.AWAITING_CUSTOMER_APPROVAL[^\n]*\n[\s\S]*const ahead = paymentGoesAhead\(\{\s*waiting,/);
  assert.match(rp, /customerApprovedVia: STARTED_ON_PAYMENT_VIA/);
  assert.match(read('lib/customer-approval.ts'), /DEPOSIT: 'started on a payment'/, 'never worded as the customer’s approval');
});

test('staff record "approved by phone / on WhatsApp", with the customer’s name and who took it', () => {
  const a = read('lib/actions/customer-approval.ts');
  const fn = body(a, 'recordCustomerApprovalByPhone');
  assert.match(fn, /const via = viaRaw === 'WHATSAPP' \? 'WHATSAPP' : 'PHONE';/);
  assert.match(fn, /customerApprovedVia: via, customerApprovedByStaffId: user\.id/);
  assert.match(fn, /customerApprovalNote: \[who \? `Spoke with \$\{who\}\.` : 'Name not written\.'/);
  assert.match(fn, /a name\s+\/\/ that was not given is never printed/, 'who you spoke with is optional');
  const labels = read('lib/customer-approval.ts');
  assert.match(labels, /PHONE: 'by phone'/);
  assert.match(labels, /WHATSAPP: 'on WhatsApp'/);
  const page = read('app/(app)/workshop/job-cards/[id]/page.tsx');
  assert.match(page, /<input type="radio" name="via" value="WHATSAPP" \/> On WhatsApp/);
  assert.match(page, /\(estimate\.customerApprovedVia === 'PHONE' \|\| estimate\.customerApprovedVia === 'WHATSAPP'\) && estimate\.customerApprovedByStaff \? ` \(taken by/);
  assert.match(read('lib/actions/customer-approval-form-handlers.ts'), /str\(formData, 'via'\) === 'WHATSAPP' \? 'WHATSAPP' : 'PHONE'/);
});

test('"Approve and pay" for individual customers; fleet customers approve without paying', () => {
  const core = readRepo('apps/website/lib/estimate-approval-core.ts');
  assert.match(core, /export function mayPayFirst\(jc: Pick<JobRow, 'customer'>\): boolean \{\s*return String\(jc\.customer\.customerType\) !== 'ORGANIZATION';/);
  // Bank details only when something is owed.
  assert.match(body(core, 'payDetailsFor'), /if \(amount <= 0 \|\| !b\.bankName/);
  assert.match(core, /pay: o\.answer === 'approve' && mayPayFirst\(done\.jc\) \? payDetailsFor/);
  const form = readRepo('apps/website/components/EstimateAnswerForm.tsx');
  assert.match(form, /\{mayPay && !revisionId \? \([\s\S]*data-testid="estimate-approve-pay">Approve and pay<\/button>/);
  assert.match(readRepo('apps/website/app/customer-portal/dashboard/services/jc/[id]/page.tsx'), /mayPay=\{me\.customerType !== 'ORGANIZATION'\}/);
  assert.match(readRepo('apps/website/app/estimate/approve/[token]/page.tsx'), /<EstimateAnswerForm token=\{token\} mayPay=\{view\.mayPay\} shown=\{\{ totalKobo: shownKobo\(t\.total\), termsVersion: shownTermsVersion\(view\.terms\?\.version\) \}\} \/>/);
});

// ── The invoice ──────────────────────────────────────────────────────

test('the invoice is issued once, at completion, from the approved lines, and locked after issue', () => {
  const inv = read('lib/invoices.ts');
  assert.match(inv, /export const INVOICEABLE_STATUSES = \['COMPLETED', 'READY_FOR_COLLECTION', 'CHECKED_OUT', 'CLOSED'\] as const;/);
  // Phase 5: ensureInvoice issues through issueInvoiceIn (shared with the direct invoice).
  const ensure = body(inv, 'ensureInvoice') + body(inv, 'issueInvoiceIn');
  assert.match(ensure, /const existing = await prisma\.invoice\.findUnique\(\{ where: \{ jobCardId \}/);
  assert.match(ensure, /if \(existing\) return \{ invoice: existing, created: false \};/);
  assert.match(ensure, /jc\.estimate\?\.status !== 'MANAGER_APPROVED'\) return null;/);
  assert.match(ensure, /lines: invoiceLinesFrom\(jc\.estimate\.lineItems\)/, 'the lines are frozen on the invoice');
  assert.match(readRepo('packages/database/prisma/schema.prisma'), /model Invoice \{[\s\S]*?jobCardId\s+String\s+@unique/);
  // Issued when the work is marked complete.
  // Stage 5: once, at completion, where it issues itself (the customer approved, or a free rework).
  assert.match(read('lib/actions/workshop.ts'), /if \(issuesItself\) \{\s*try \{\s*await issueAfterStep\(id, user\.id, 'JOB_COMPLETED'\);/);
  // Locked: nothing rewrites an issued invoice (only a missing due date is filled in).
  const writes: string[] = [];
  for (const d of ['lib', 'app']) {
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e.name)) for (const m of readFileSync(p, 'utf8').matchAll(/\binvoice\.(update|updateMany|upsert|delete|deleteMany)\(\{[^\n]*/g)) writes.push(m[0]);
      }
    };
    walk(join(root, d));
  }
  // Stage 5: an individual released owing (the 80% rule, or the MD's override) owes the rest at once.
  assert.deepEqual(writes, ["invoice.updateMany({ where: { id: invoiceId, dueDate: null }, data: { dueDate: invoiceDueDate(inv.issuedAt, paymentTermsDays) } });", 'invoice.updateMany({ where: { id: invoiceId, dueDate: null }, data: { dueDate: new Date() } });']);
  // Extra work after the invoice is refused.
  assert.match(read('lib/actions/estimate-revisions.ts'), /'The invoice has been issued, so the estimate can no longer change\.'/);
});

test('all approved lines, less credit notes and payments, is the balance', () => {
  const p = invoiceOf({ paid: 40000, credits: [{ number: 'CN-2026-000001', amount: 8500 }] });
  assert.equal(p.totalAmount, '₦98,500.00');
  assert.equal(p.amountPaid, '₦40,000.00');
  assert.deepEqual(p.credits, [{ label: 'Credit note CN-2026-000001', amount: '−₦8,500.00' }]);
  assert.equal(p.balanceDue, '₦50,000.00');
  // Lines the business covers are not charged.
  const covered = invoiceOf({ paid: 0, lines: [iline('LABOUR', 10000), iline('STORE_PART', 5000, 'WARRANTY')] });
  assert.equal(covered.totalAmount, '₦10,000.00');
  assert.match(covered.lineItems[1]!.amount, /\(no charge\)$/);
  const inv = read('lib/invoices.ts');
  // total − credit notes − paid, through the one shared rule (lib/receipt-money invoiceMoney → @ejo/utils/billing invoiceFigures).
  assert.match(inv, /export const invoiceBalance = \(inv: InvoiceDocument\) => invoiceMoney\(inv\)\.balance;/);
  // The invoice email shows the credit notes too, so total − credits − paid is the balance it states.
  const email = htmlToText(renderCustomerInvoiceEmail({
    customerName: 'Ada Example', invoiceNumber: 'INV-2026-000012', jobNumber: 'JC-2026-000123', vehicleDescription: 'Toyota Hilux', issuedOn: '12 October 2026',
    totalAmount: '₦98,500.00', amountPaid: '₦40,000.00', credited: '₦8,500.00', balanceDue: '₦50,000.00', ...bank,
    dashboardUrl: 'https://www.example.com/p', logoUrl: 'https://www.example.com/l.png', companyName: 'Lagos Fleet Services', branchName: 'Ajah Branch',
  }));
  assert.match(email, /Credit notes:\s*−₦8,500\.00/);
  assert.match(body(inv, 'sendInvoiceEmail'), /credited: creditedOn\(inv\) > 0 \? nairaForPdf\(creditedOn\(inv\)\) : null,/);
});

test('a correction is a credit note, approved by the MD only, and counted only once approved', () => {
  const cn = read('lib/actions/credit-notes.ts');
  assert.match(body(cn, 'decideCreditNote'), /await authorize\('finance\.credit_note\.approve', \{ branchId: cn\.invoice\.branchId \}, 'decideCreditNote', 'Only the MD approves a credit note\.'\);/);
  assert.match(body(cn, 'requestCreditNote'), /prisma\.creditNote\.create\(\{ data: \{ invoiceId: inv\.id, amount, reason, requestedById: user\.id \} \}\)/);
  assert.doesNotMatch(cn, /invoice\.update/);
  assert.match(cn, /role: \{ OR: \[\{ slug: 'owner' \}, \{ permissions: \{ some: \{ permission: \{ key: 'finance\.credit_note\.approve' \} \} \} \}\] \}/);
  assert.match(read('lib/invoices.ts'), /creditNotes: \{ where: \{ status: 'APPROVED' \}/);
  assert.match(readRepo('apps/website/app/customer-portal/dashboard/services/jc/[id]/invoice/page.tsx'), /creditNotes: \{ where: \{ status: 'APPROVED' \}/);
  // A payment is capped at what is still owed after credit notes.
  assert.match(read('lib/actions/workshop.ts'), /creditedOnJobCard\(/);
});

test('an approved credit note lowers what must be paid everywhere: the release, check-out, the close and the Job Card page', () => {
  const ws = read('lib/actions/workshop.ts');
  const lowered = /Math\.max\(0, Math\.round\(\(jobCardTotals\([^)]*\)[^;]*\.total - \(await creditedOnJobCard\([^)]*\)\)\) \* 100\) \/ 100\)/;
  assert.match(body(ws, 'updateJobCardStatus'), lowered, 'check-out');
  assert.match(body(ws, 'requestJobCardClose'), lowered, 'the close request');
  assert.match(ws, /const owedTotal = money \? Math\.max\(0, Math\.round\(\(jobCardTotals\(money\.estimate, billingOf\(money\)\)\.total - \(await creditedOnJobCard\(request\.jobCardId\)\)\)/, 'the close decision');
  // Stage 5: the release passes the credited amount to the one payment rule (releasePayment), which takes it off.
  const rel = read('lib/actions/release.ts');
  assert.match(rel, /const credited = await creditedOnJobCard\(j\.id\);/, 'the release');
  assert.match(rel, /releasePayment\(\{\s*customerType: String\(j\.customer\.customerType\), total, credited, paid,/, 'the release rule');
  const page = read('app/(app)/workshop/job-cards/[id]/page.tsx');
  // The credited amount is read with the page's other lookups (one round), then taken off.
  assert.match(page, /creditedHere[\s\S]*?creditedOnJobCard\(id\),/);
  assert.match(page, /const owedTotal = Math\.max\(0, Math\.round\(\(estimateTotal - creditedHere\) \* 100\) \/ 100\);/);
  // Paid is payments less refunds (paidNet), as everywhere (Stage 5).
  assert.match(page, /const paidTotal = paidNet\(payments, refunds\);/);
  assert.match(page, /const isPaidInFull = paidInFull\(paidTotal, owedTotal\);/);
  assert.match(page, /const outstanding = balanceDue\(owedTotal, paidTotal\);/);
  // The Client Portal's balance on the job card follows it too.
  assert.match(readRepo('apps/website/lib/customer-portal/format.ts'), /balance: invoiceFigures\(\{ total, creditNotes: \[\{ amount: o\.credited \?\? 0 \}\], payments: o\.payments, refunds: o\.refunds \}\)\.balance/);
  assert.match(readRepo('apps/website/lib/customer-portal/data.ts'), /credited: round2\(\(jc\.invoice\?\.creditNotes \?\? \[\]\)/);
});

test('part-payments get receipts: one per payment, marked part payment until paid in full', () => {
  const base = { letterhead: lh, receivedOnLabel: '12 October 2026', customerName: 'Ada Example', jobNumber: 'JC-2026-000123', vehicle, method: 'BANK_TRANSFER', reference: null, receivedByName: 'Front Desk', total: 98500 };
  const first = receiptPdfProps({ ...base, receiptNumber: 'RCT-2026-000031', amount: 40000, paidToDate: 40000 });
  assert.equal(first.statusLabel, 'Part payment');
  assert.equal(first.balanceAfter, '₦58,500.00');
  const last = receiptPdfProps({ ...base, receiptNumber: 'RCT-2026-000032', amount: 58500, paidToDate: 98500 });
  assert.equal(last.statusLabel, 'Paid in full');
  assert.equal(last.balanceAfter, '₦0.00');
  const w = read('lib/actions/workshop.ts');
  const rp = w.slice(w.indexOf('export async function recordPayment('), w.indexOf('async function requireJobCardCreatorOrSupervisor('));
  assert.match(rp, /const receiptNumber = await generateReceiptNumber\(tx\);/);
  assert.match(rp, /await whatsAppPaymentReceipt\(settled\.paymentId, user\.id\);/);
});

test('a fully paid invoice shows PAID, balance ₦0, and no bank account or payment instructions', () => {
  const paid = invoiceOf({ paid: 98500 });
  assert.equal(paid.paid, true);
  assert.equal(paid.showPayment, false);
  assert.equal(paid.balanceDue, '₦0.00');
  const owed = invoiceOf({ paid: 10000 });
  assert.equal(owed.paid, false);
  assert.equal(owed.showPayment, true);
  // Paid by a credit note and payments together is paid too.
  assert.equal(invoiceOf({ paid: 90000, credits: [{ number: 'CN-1', amount: 8500 }] }).paid, true);
  // The PDF prints the bank only when showPayment.
  const pdf = read('lib/pdf/invoice-pdf.tsx');
  assert.match(pdf, /\{props\.paid \? <Text style=\{styles\.paidStamp\}>PAID<\/Text> : null\}/);
  assert.match(pdf, /\{props\.showPayment \?\? true \? \(/);
  // The printed invoice and the Client Portal's invoice: PAID, and the bank only when a balance is due.
  const print = read('app/print/invoices/[id]/page.tsx');
  assert.match(print, /\{balance <= 0 \? <div data-testid="invoice-paid"[^>]*>PAID<\/div> : null\}/);
  assert.match(print, /\{balance > 0 \? \(\s*<div[\s\S]*?Bank: \{bank\.bankName\}/);
  const site = readRepo('apps/website/app/customer-portal/dashboard/services/jc/[id]/invoice/page.tsx');
  assert.match(site, /\{balance <= 0 \? <p[^>]*data-testid="invoice-paid">PAID<\/p> : null\}/);
  assert.match(site, /\{balance > 0 && inv\.branch\.bankAccountNumber \? \(\s*<div[\s\S]*?Bank: \{inv\.branch\.bankName\}/);
  // The invoice email: paid in full, ₦0 due, no "How to pay".
  const opts = {
    customerName: 'Ada Example', invoiceNumber: 'INV-2026-000013', jobNumber: 'JC-2026-000123', vehicleDescription: 'Toyota Hilux', issuedOn: '12 October 2026',
    totalAmount: '₦98,500.00', amountPaid: '₦98,500.00', ...bank, dashboardUrl: 'https://www.example.com/p', logoUrl: 'https://www.example.com/l.png', companyName: 'Lagos Fleet Services', branchName: 'Ajah Branch',
  };
  const paidEmail = htmlToText(renderCustomerInvoiceEmail({ ...opts, balanceDue: null }));
  assert.match(paidEmail, /Balance due:\s*₦0\.00 \(paid in full\)/);
  assert.doesNotMatch(paidEmail, /How to pay|Example Bank Plc|0123456789/);
  const dueEmail = htmlToText(renderCustomerInvoiceEmail({ ...opts, amountPaid: '₦0.00', balanceDue: '₦98,500.00' }));
  assert.match(dueEmail, /How to pay[\s\S]*Example Bank Plc[\s\S]*0123456789/);
  // On WhatsApp: no payment line when paid.
  const wa = invoiceMessage({ customerName: 'Ada Example', invoiceNumber: 'INV-2026-000013', jobNumber: 'JC-2026-000123', total: 98500, balance: 0, dueOn: null, portalUrl: null, workshop: { name: 'Lagos Fleet Services', phone: null } });
  assert.match(wa, /It is paid in full\. Thank you\./);
  assert.doesNotMatch(wa, /Balance to pay/);
});

test('the fleet proforma is marked "Proforma: not a tax invoice", for organisation customers only', () => {
  const p = invoiceOf({ paid: 0, proforma: true, warrantyText: 'Workmanship warranty' });
  assert.equal(p.title, 'Proforma invoice');
  assert.equal(p.notice, 'Proforma: not a tax invoice');
  assert.equal(p.paid, false, 'a proforma is never stamped PAID');
  assert.equal(p.warrantyText, null);
  assert.equal(invoiceOf({ paid: 0 }).notice, null);
  const page = read('app/print/job-cards/[id]/estimate/page.tsx');
  assert.match(page, /if \(proforma && \(jobCard\.customer\.customerType !== 'ORGANIZATION' \|\| !wentAhead\(estimate\) \|\| \(await getJobCardInvoice\(id\)\.catch\(\(\) => null\)\)\)\) notFound\(\);/, 'only once the customer approved the estimate');
  assert.match(read('app/(app)/workshop/job-cards/[id]/page.tsx'), /estimate\.status === 'MANAGER_APPROVED' && wentAhead\(estimate\) && jobCard\.customer\.customerType === 'ORGANIZATION' && !invoice \? \(/);
  const doc = read('components/print/EstimatePrintDocument.tsx');
  assert.match(doc, /data-testid="proforma-notice"[\s\S]*?Proforma: not a tax invoice\./);
  assert.match(doc, /\{proforma( \|\| original)? \? null : (wentAhead \? \([\s\S]{0,900}\) : )?(started === 'payment' \? \([\s\S]{0,900}\) : started \? null : )?minimumDeposit > 0 \?/, 'no deposit box on the proforma');
});

test('the warranty line on the invoice is a setting, off by default', () => {
  const schema = readRepo('packages/database/prisma/schema.prisma');
  assert.match(schema, /invoiceWarrantyOn\s+Boolean @default\(false\)/);
  assert.match(schema, /invoiceWarrantyText String\?/);
  const inv = read('lib/invoices.ts');
  assert.match(inv, /export const warrantyLineOf = \(org: \{ invoiceWarrantyOn: boolean; invoiceWarrantyText: string \| null \}\) => \(org\.invoiceWarrantyOn \? \(org\.invoiceWarrantyText\?\.trim\(\) \|\| DEFAULT_WARRANTY_TEXT\) : null\);/);
  assert.equal(invoiceOf({ paid: 0 }).warrantyText, null);
  assert.equal(invoiceOf({ paid: 0, warrantyText: 'Workmanship warranty: 30 days.' }).warrantyText, 'Workmanship warranty: 30 days.');
  assert.match(read('app/print/invoices/[id]/page.tsx'), /\{warranty \? <div data-testid="invoice-warranty"/);
  assert.match(readRepo('apps/website/app/customer-portal/dashboard/services/jc/[id]/invoice/page.tsx'), /\{warranty \? <p[^>]*data-testid="invoice-warranty">/);
});

test('the warranty wording is frozen on the invoice when it is issued; every copy shows only that', () => {
  const schema = readRepo('packages/database/prisma/schema.prisma');
  assert.match(schema, /model Invoice \{[\s\S]*?\n  warrantyText      String\?\n[\s\S]*?\n\}/, 'an optional column (additive)');
  const inv = read('lib/invoices.ts');
  assert.match(inv, /warrantyText: warrantyLineOf\(settings\),/, 'set at issue from the setting as it stood');
  assert.match(inv, /invoiceWarrantyOn: true, invoiceWarrantyText: true \} \} \} \} \} \},/);
  assert.match(inv, /warrantyText: inv\.warrantyText,\n  \}\)\)\);/, 'the PDF reads the frozen wording');
  assert.doesNotMatch(inv, /warrantyLineOf\(inv\.organisation\)/);
  assert.match(read('app/print/invoices/[id]/page.tsx'), /const warranty = inv\.warrantyText;/);
  const web = readRepo('apps/website/app/customer-portal/dashboard/services/jc/[id]/invoice/page.tsx');
  assert.match(web, /const warranty = inv\.warrantyText;/);
  assert.doesNotMatch(web, /invoiceWarrantyOn/);
});

// ── Footer and heading ───────────────────────────────────────────────

test('every customer email ends "This is an automated message. Please do not reply to this email."', () => {
  assert.equal(NO_REPLY_LINE, 'This is an automated message. Please do not reply to this email.');
  for (const s of emailSamples().filter((x) => x.audience === 'customer')) {
    const r = s.render();
    const out = typeof r === 'string' ? r : r.html;
    // The support replies are the exception: the customer may answer those, and the answer is read.
    if (/support/.test(s.name)) continue;
    assert.ok(out.includes(NO_REPLY_LINE), s.name);
  }
  // The website's copy of the layout matches the portal's.
  assert.equal(readRepo('apps/website/lib/email-templates/layout.ts'), read('lib/email-templates/layout.ts'));
});

test('the Client Portal heading reads CLIENT PORTAL', () => {
  const shell = readRepo('apps/website/components/customer/PortalShell.tsx');
  assert.match(shell, /data-testid="portal-heading">CLIENT PORTAL<\/p>/);
  assert.match(shell, /· CLIENT PORTAL<\/p>/);
  assert.match(readRepo('apps/website/components/customer/CustomerAuthShell.tsx'), />CLIENT PORTAL<\/(span|p)>/);
});

// ── Internal steps: never told to the customer in this edition ───────

test('internal steps are never told to the customer while the setting is off (the default)', () => {
  assert.match(readRepo('packages/database/prisma/schema.prisma'), /customerHearsInternalSteps Boolean @default\(false\)/);
  const base = { rework: false, firstStart: false, reworkedBefore: false, internalSteps: false };
  const moves: [string, string, Partial<typeof base>][] = [
    ['QUALITY_CHECK', 'IN_PROGRESS', {}],
    ['COMPLETED', 'QUALITY_CHECK', {}],
    ['IN_PROGRESS', 'QUALITY_CHECK', { rework: true }],
    ['IN_PROGRESS', 'AWAITING_PARTS', {}],
  ];
  for (const [status, priorStatus, extra] of moves) assert.equal(customerStatusMessage({ ...base, ...extra, status, priorStatus }), null, `${priorStatus} → ${status}`);
  // What the customer does hear: work started (first time only) and ready for collection.
  assert.equal(customerStatusMessage({ ...base, status: 'IN_PROGRESS', priorStatus: 'AWAITING_CUSTOMER_APPROVAL', firstStart: true }), 'work_started');
  assert.equal(customerStatusMessage({ ...base, status: 'IN_PROGRESS', priorStatus: 'ON_HOLD', firstStart: false }), null);
  assert.equal(customerStatusMessage({ ...base, status: 'READY_FOR_COLLECTION', priorStatus: 'COMPLETED' }), 'ready_for_collection');
  assert.equal(customerStatusMessage({ ...base, status: 'READY_FOR_COLLECTION', priorStatus: 'READY_FOR_COLLECTION' }), null, 'no message without a move');
  // The Client Portal shows the internal steps as work in progress, with no "Final checks" step.
  const status = readRepo('apps/website/lib/customer-portal/status.ts');
  assert.match(status, /AWAITING_PARTS: \{ label: 'Work in progress'/);
  assert.match(status, /QUALITY_CHECK: \{ label: 'Work in progress'/);
  assert.match(status, /export const JOB_CARD_STEPS = \['Checked in', 'Approval', 'Repair', 'Ready', 'Collected'\] as const;/);
});

test('with "Tell customers about internal steps" switched on, the EJO 100 messages go as before', () => {
  const on = { rework: false, firstStart: false, reworkedBefore: false, internalSteps: true };
  assert.equal(customerStatusMessage({ ...on, status: 'QUALITY_CHECK', priorStatus: 'IN_PROGRESS' }), 'quality_check');
  assert.equal(customerStatusMessage({ ...on, status: 'QUALITY_CHECK', priorStatus: 'IN_PROGRESS', reworkedBefore: true }), null, 'once only');
  assert.equal(customerStatusMessage({ ...on, status: 'COMPLETED', priorStatus: 'QUALITY_CHECK' }), 'work_completed');
  assert.equal(customerStatusMessage({ ...on, status: 'IN_PROGRESS', priorStatus: 'QUALITY_CHECK', rework: true }), 'rework');
  assert.equal(customerStatusMessage({ ...on, status: 'IN_PROGRESS', priorStatus: 'AWAITING_PARTS' }), 'work_resumed');
  assert.deepEqual([...INTERNAL_STEP_MESSAGES].sort(), ['quality_check', 'rework', 'work_completed', 'work_resumed']);
  for (const s of ['IN_PROGRESS', 'QUALITY_CHECK', 'COMPLETED', 'READY_FOR_COLLECTION']) assert.ok(INTERNAL_STEP_STATUSES.includes(s), s);
});

test('the quality-check email is kept, but sent only through the setting; the one-tap notices follow it too', () => {
  // The templates stay in the code (nothing deleted), each marked as not sent in this edition.
  for (const f of ['customer-quality-check.ts', 'customer-job-completed.ts', 'customer-job-work-update.ts']) {
    const src = read(`lib/email-templates/${f}`);
    assert.match(src, /NOT sent in\s+(\*\s+)?this edition/, f);
    assert.match(src, /customerHearsInternalSteps/, f);
  }
  // Only the status change sends them, and only for the message customerStatusMessage chose.
  const users: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(e.name) && !p.includes('email-templates') && /renderCustomerQualityCheckEmail\(/.test(readFileSync(p, 'utf8'))) users.push(p.slice(root.length + 1));
    }
  };
  walk(join(root, 'lib'));
  walk(join(root, 'app'));
  assert.deepEqual(users, ['lib/actions/workshop.ts']);
  const w = read('lib/actions/workshop.ts');
  const fn = w.slice(w.indexOf('export async function updateJobCardStatus('), w.indexOf('export async function approveJobCard('));
  assert.match(fn, /const internalSteps = priorStatus !== status && INTERNAL_STEP_STATUSES\.includes\(status\)/);
  assert.match(fn, /customerHearsInternalSteps/);
  assert.match(fn, /const message = customerStatusMessage\(\{ status, priorStatus, rework: isReworkTransition, firstStart, reworkedBefore, internalSteps \}\);/);
  assert.match(fn, /\} else if \(message === 'quality_check'\) \{[\s\S]*?renderCustomerQualityCheckEmail\(shared\)/);
  // Parts arriving: the "work resumed" message only through the same rule.
  // Stage 6: the parts rule is shared (lib/job-parts-status.ts), and so is its "work resumed" notice.
  assert.match(read('lib/job-parts-status.ts'), /customerStatusMessage\(\{[^)]*\}\) !== 'work_resumed'\) return;/);
  // The notices Front Desk can send by hand: no quality check or "checks passed" while the setting is off.
  assert.deepEqual([...JOB_CARD_NOTICES], ['CHECKED_IN', 'IN_PROGRESS', 'CHECKED_OUT', 'CANCELLED', 'CLOSED']);
  assert.deepEqual([...jobCardNoticesFor(false)], [...JOB_CARD_NOTICES]);
  assert.deepEqual([...jobCardNoticesFor(true)], [...JOB_CARD_NOTICES, ...INTERNAL_JOB_CARD_NOTICES]);
  assert.match(read('app/(app)/workshop/job-cards/[id]/page.tsx'), /jobCardNoticesFor\(jobCard\.branch\.businessUnit\.organisation\.customerHearsInternalSteps === true\)/);
  // The setting is on the Organisation page, saved with the other workshop rules.
  assert.match(read('app/(app)/organisation/page.tsx'), /name: 'customerHearsInternalSteps'[\s\S]*?label: 'Tell customers about internal steps'/);
  assert.match(read('lib/actions/organisation.ts'), /customerHearsInternalSteps: input\.customerHearsInternalSteps \?\? before\.customerHearsInternalSteps/);
  assert.match(read('lib/actions/organisation-form-handlers.ts'), /customerHearsInternalSteps: formData\.get\('customerHearsInternalSteps'\) === 'on'/);
});

test('customer messages never mention internal steps (quality check, road test, rework, parts) in this edition', () => {
  const internal = /quality check|quality inspection|road test|final checks|rework|parts we were waiting/i;
  const sent = emailSamples().filter((s) => s.audience === 'customer' && !['customer-quality-check', 'customer-inspection-passed', 'customer-work-resumed', 'customer-rework', 'customer-ready-after-rework'].includes(s.name));
  for (const s of sent) {
    const r = s.render();
    assert.doesNotMatch(htmlToText(typeof r === 'string' ? r : r.html), internal, s.name);
  }
  for (const notice of JOB_CARD_NOTICES) {
    const m = jobCardNoticeMessage({ notice, customerName: 'Ada Example', vehicle: { make: 'Toyota', model: 'Hilux' }, jobNumber: 'JC-2026-000123', portalUrl: 'https://www.example.com/p', workshop: { name: 'Lagos Fleet Services', phone: null } });
    assert.doesNotMatch(m, internal, notice);
  }
});

// ── MD-only ──────────────────────────────────────────────────────────

test('only the MD (owner) approves revisions and credit notes by default; both are MD-only and checked on the server', () => {
  const base = { userId: 'u1', isSuperAdmin: false, branchId: 'b1', departmentId: null, orgBranchIds: ['b1'] };
  for (const key of ['workshop.estimate.revision_approve', 'finance.credit_note.approve'] as const) {
    const holders = Object.keys(ROLE_GRANTS).filter((slug) =>
      decide({ ...base, roleSlugs: [slug], withheld: withheldFor([slug], { frontDeskSeesMoney: true }) }, key, { branchId: 'b1' }).allowed);
    assert.deepEqual(holders, ['owner'], key);
    assert.ok(MD_ONLY_KEYS.includes(key), `${key} is MD-only`);
    assert.ok(APPROVAL_PERMISSIONS.includes(key), `${key} is an approval`);
    assert.ok(withheldFor(['front-desk-admin'], null, [key])?.includes(key), `${key}: even a grant does not give it to Front Desk`);
    assert.equal(ROLE_GRANTS['workshop-manager']?.[key], undefined, `${key}: not the Workshop Manager's`);
    assert.ok(decide({ ...base, roleSlugs: ['workshop-manager'], extraGrants: { [key]: 'BRANCH' } }, key, { branchId: 'b1' }).allowed, `${key}: switched on for a role on the Roles page`);
  }
  const cat = read('lib/authz/catalogue.ts');
  assert.match(cat, /'workshop\.estimate\.revision_approve': \{ module: 'Workshop', label: '[^']*\(the MD; another role only if switched on here\)' \}/);
  assert.match(cat, /'finance\.credit_note\.approve': \{ module: 'Finance', label: '[^']*\(the MD; another role only if switched on here\)' \}/);
});
