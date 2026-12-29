/**
 * Stage 5 (tester round 5, N1): one answer to "did the customer approve this estimate, and if not, how did the work
 * go ahead?" (@ejo/utils/go-ahead). A job a payment started, or a free rework, is never called "approved".
 *
 * The guard: every file in both apps and the packages that reads customerApprovedAt asks the shared function, or is
 * listed below with the reason it does not need to (it only writes the field, or reads a revision's own answer, which
 * no payment can give). A new reader that does neither fails here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { customerApproved, goAheadHow, wentAhead } from '@ejo/utils/go-ahead';
import { estimateApprovalBox } from '../lib/pdf/document-props';
import { prepareRefusal, noCustomerApproval } from '../lib/continue-without-approval-core';
import { ABOVE_APPROVED_ORDINARY, INVOICE_ABOVE_APPROVED_ORDINARY, priceVerdict } from '../lib/approved-price-core';
import { agreedPrice } from '../lib/invoice-gate-core';

const ROOT = join(__dirname, '..', '..');
const REPO = join(ROOT, '..', '..');
const readRepo = (rel: string) => readFileSync(join(REPO, rel), 'utf8');

/** Files that read customerApprovedAt without asking @ejo/utils/go-ahead, each with why that is right. */
const NOT_A_READER: Record<string, string> = {
  'packages/utils/src/go-ahead.ts': 'the shared answer itself',
  'apps/portal/lib/workshop/demo/load.ts': 'writes the demo data',
  'apps/portal/lib/receipt-money.ts': 'selects approved revisions (their dates) for the money figures',
  'apps/portal/lib/actions/workflow-actions.ts': 'a database filter for "Invoice waiting", then invoiceIssuesItself (lib/invoice-gate-core), which asks go-ahead',
  'packages/utils/src/billing.ts': 'orders approved revisions by date (a revision is answered only by the customer)',
  'apps/portal/lib/actions/purchase-requests.ts': 'selects the fields goneAhead (lib/purchase-requests/server.ts) passes to go-ahead',
  'apps/portal/lib/invoices.ts': 'passes the approval date and its way to approved-price-core, which asks go-ahead',
  'apps/portal/lib/approved-price.ts': 'passes the approval date and its way to approved-price-core, which asks go-ahead',
  'packages/database/src/approved-price.ts': 'selects the fields approved-price-core reads',
  'apps/portal/lib/approval-repeat.ts': 'a double press: the same staff member, the same way, within minutes (no wording)',
  'apps/website/lib/estimate-revision-core.ts': 'a revision’s own answer (by the link or the portal; never a payment)',
  'packages/database/src/estimate-revision.ts': 'writes a revision’s answer',
  'apps/website/app/customer-portal/dashboard/services/jc/[id]/receipt/[paymentId]/page.tsx': 'selects approved revisions for the receipt figures',
};

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

test('every reader of customerApprovedAt asks @ejo/utils/go-ahead, or is listed with its reason', () => {
  const dirs = ['apps/portal/lib', 'apps/portal/app', 'apps/portal/components', 'apps/website/lib', 'apps/website/app', 'apps/website/components', 'packages/utils/src', 'packages/database/src'];
  const readers = dirs.flatMap((d) => files(join(REPO, d))).filter((f) => readFileSync(f, 'utf8').includes('customerApprovedAt'));
  assert.ok(readers.length > 20, 'the scan found the readers');
  const skipped = readers.map((f) => relative(REPO, f)).filter((rel) => !NOT_A_READER[rel] && !readRepo(rel).includes("from '@ejo/utils/go-ahead'"));
  assert.deepEqual(skipped, [], `these read customerApprovedAt without the shared answer: ${skipped.join(', ')}`);
  // The list stays honest: a file listed here that no longer reads the field comes off it.
  for (const rel of Object.keys(NOT_A_READER)) assert.ok(readRepo(rel).includes('customerApprovedAt'), `${rel} no longer reads customerApprovedAt: take it off the list`);
});

test('the shared answer: only the customer’s own (or recorded, or imported) approval is an approval', () => {
  const at = new Date();
  const of = (via: string | null) => ({ customerApprovedAt: at, customerApprovedVia: via });
  assert.equal(goAheadHow(null), 'none');
  assert.equal(goAheadHow({ customerApprovedAt: null, customerApprovedVia: 'DEPOSIT' }), 'none');
  assert.equal(goAheadHow(of('LINK')), 'own');
  assert.equal(goAheadHow(of('PORTAL')), 'own');
  for (const via of ['PHONE', 'WHATSAPP', 'IN_PERSON']) assert.equal(goAheadHow(of(via)), 'recorded');
  assert.equal(goAheadHow(of('IMPORT')), 'imported');
  assert.equal(goAheadHow(of('DEPOSIT')), 'payment');
  assert.equal(goAheadHow(of('FREE_REWORK')), 'free');
  assert.equal(customerApproved(of('DEPOSIT')), false);
  assert.equal(customerApproved(of('FREE_REWORK')), false);
  assert.equal(customerApproved(of('PHONE')), true);
  assert.equal(wentAhead(of('DEPOSIT')), true);
  assert.equal(wentAhead(of('FREE_REWORK')), true);
  // The Client Portal's words follow it.
  assert.match(readRepo('apps/website/lib/customer-portal/status.ts'), /const how = goAheadHow\(/);
});

test('N1: the estimate PDF, the price refusal and Prepare the invoice never say "approved" on a payment-started job', () => {
  const box = estimateApprovalBox({ approved: true, how: 'payment', revised: false, extraWorkWaiting: false });
  assert.doesNotMatch(`${box.box?.eyebrow} ${box.box?.note}`, /APPROVED|you approved/i);
  assert.match(box.box!.note, /went ahead on your payment/);
  const free = estimateApprovalBox({ approved: true, how: 'free', revised: false, extraWorkWaiting: false });
  assert.doesNotMatch(`${free.box?.eyebrow} ${free.box?.note}`, /APPROVED|you approved/i);
  assert.equal(estimateApprovalBox({ approved: true, how: 'own', revised: false, extraWorkWaiting: false }).box?.eyebrow, 'APPROVED');

  assert.doesNotMatch(ABOVE_APPROVED_ORDINARY(100_00, 200_00, true), /customer approved/i);
  assert.match(ABOVE_APPROVED_ORDINARY(100_00, 200_00, false), /The customer approved/);
  assert.doesNotMatch(INVOICE_ABOVE_APPROVED_ORDINARY(100_00, 200_00, true), /customer approved/i);

  const j = { status: 'COMPLETED', workStartedAt: new Date(), reworkOfId: null, reworkCharge: null, invoiced: false, approved: true };
  assert.doesNotMatch(prepareRefusal({ ...j, how: 'payment' }) ?? '', /customer approved/i);
  assert.match(prepareRefusal({ ...j, how: 'payment' }) ?? '', /started on the customer’s payment/);
  assert.match(prepareRefusal({ ...j, how: 'own' }) ?? '', /The customer approved/);

  // The MD's "No customer approval" tag shows on a job a payment started (the customer did not approve it).
  const started = { status: 'IN_PROGRESS', workStartedAt: new Date(), reworkCharge: null };
  assert.equal(noCustomerApproval({ ...started, estimate: { customerApprovedAt: new Date(), customerApprovedVia: 'DEPOSIT' } }), true);
  assert.equal(noCustomerApproval({ ...started, estimate: { customerApprovedAt: new Date(), customerApprovedVia: 'LINK' } }), false);
  // The invoice gate still counts the price the customer paid on as agreed (the invoice is never above it).
  assert.equal(agreedPrice({ customerApprovedAt: new Date(), customerApprovedVia: 'DEPOSIT' }), true);
  assert.equal(agreedPrice({ customerApprovedAt: new Date(), customerApprovedVia: 'FREE_REWORK' }), false);
});

test('N1: Audit Logs (and its export and Enyo’s audit trail), notifications and the export read old payment entries as started on a payment', () => {
  const logs = readRepo('apps/portal/lib/actions/audit-logs.ts');
  assert.match(logs, /securityActionLabel\(historyActionOf\(r\)\)/);
  // Stage 6 words the feed with activityTitle (lib/security-labels), from the same historyActionOf.
  assert.match(readRepo('apps/portal/lib/actions/notifications.ts'), /title: activityTitle\(historyActionOf\(r\), number\),\n\s+detail: securityActionDetail\(historyActionOf\(r\), meta\),/);
  // The export and Enyo's audit_trail read the audit page itself.
  assert.match(readRepo('apps/portal/lib/exports/kinds.ts'), /getAuditLogPage\(/);
  assert.match(readRepo('apps/portal/lib/enyo/tools/integrity.ts'), /getAuditLogPage/);
  assert.match(readRepo('apps/portal/lib/security-labels.ts'), /'estimate\.started_on_payment': 'Started on a payment \(not the customer’s approval\)'/);
  assert.doesNotMatch(readRepo('apps/portal/app/(app)/workshop/job-cards/[id]/revisions/page.tsx'), /<p[^>]*>These lines were approved by the customer/);
});

test('no text anywhere says the customer approved the earlier work, or that a payment counts as their approval', () => {
  // Extra work is often found on a job a payment started: "the work you approved before" would be untrue there, so the
  // same neutral words are used on every job ("The rest of the work stays as it is").
  // ("The extra work you approved" is true: extra work is only ever approved by the customer.)
  const BANNED = /(?<!extra )work you (have already )?approved|you approved before|only the work (already )?approved|counts as the customer.s approval|estimate the customer approved is above|approved lines stay/i;
  const dirs = ['apps/portal/lib', 'apps/portal/app', 'apps/portal/components', 'apps/website/lib', 'apps/website/app', 'apps/website/components', 'packages/utils/src'];
  const found = dirs.flatMap((d) => files(join(REPO, d))).flatMap((f) => readFileSync(f, 'utf8').split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && BANNED.test(line)).map((line) => `${relative(REPO, f)}: ${line.trim().slice(0, 160)}`));
  assert.deepEqual(found, []);
  const page = readRepo('apps/portal/app/(app)/workshop/job-cards/[id]/page.tsx');
  assert.match(page, /is paid in full, the work starts by itself, kept as “Started on a payment” \(not as the customer’s approval\)\. A smaller payment is recorded only\./);
  assert.match(page, /No deposit applies\. A payment here is recorded only: the job keeps waiting for the customer/);
});

test('a rework a payment started: the price refusals never say the customer approved', () => {
  const s = { status: 'IN_PROGRESS', workStartedAt: new Date(), rework: true, approvedAt: new Date(), approvedVia: 'DEPOSIT', approvedTotal: 50_000 };
  for (const change of ['charge', 'line', 'invoice'] as const) {
    const paid = priceVerdict(s, { beforeKobo: 5_000_000, afterKobo: 6_000_000, change });
    assert.equal(paid.ok, false);
    assert.match(paid.ok ? '' : paid.reason, /on the customer’s payment against the estimate they were sent, ₦50,000\.00/);
    assert.doesNotMatch(paid.ok ? '' : paid.reason, /customer (has )?approved|they approved|agreed/);
    const own = priceVerdict({ ...s, approvedVia: 'LINK' }, { beforeKobo: 5_000_000, afterKobo: 6_000_000, change });
    assert.match(own.ok ? '' : own.reason, /the customer approved ₦50,000\.00/);
  }
});

test('the estimate print: once the work has started it no longer asks for the deposit or the approval', () => {
  assert.match(readRepo('apps/portal/app/print/job-cards/[id]/estimate/page.tsx'), /started=\{jobCard\.workStartedAt \? \(goAheadHow\(estimate\) === 'payment' \? 'payment' : 'yes'\) : null\}/);
  const print = readRepo('apps/portal/components/print/EstimatePrintDocument.tsx');
  const box = print.slice(print.indexOf("started === 'payment' ? ("), print.indexOf('DEPOSIT BEFORE WORK STARTS'));
  assert.match(box, /WENT_AHEAD_ON_PAYMENT\.note[\s\S]*\) : started \? null : minimumDeposit > 0 \?/);
});
