/**
 * Contacting a customer, or being handed anything built from their contact details, goes through one guard
 * (assertMayContactCustomer and its Job Card / Vehicle Service / vehicle-owner forms in lib/private-customers.ts):
 * for a private customer it refuses anyone who may not see private customers (everyone but the MD and the Administrator).
 *
 * This test reads every function under lib/actions. An exported server action that (directly, through a helper in
 * lib/actions, or through a send helper) emails or WhatsApps a customer, or makes a share/approval link or a wa.me
 * address, must reach the guard, or be named in AUTOMATIC below with the reason it is allowed to stay as it is.
 * A new action that sends and skips the guard fails here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..');
const dir = join(root, 'lib', 'actions');

/** What reaches a customer, or builds something from their contact details. */
const SENDS = new RegExp(
  [
    // email to a customer: the recipient is the customer's (or a fleet / owner contact's) address
    String.raw`sendEmail\(\s*[\w.?!]*\b(customer|contact)\b[\w.?]*`,
    // WhatsApp, wa.me, share and approval links
    String.raw`\b(whatsAppToCustomer|whatsAppInvoice|whatsAppPaymentReceipt|whatsAppEstimate|customerWhatsAppUrl|whatsAppShareUrlFor|estimateShareUrl|issueDocumentLink|issueApprovalLink|newApprovalToken)\(`,
    // email helpers that go to the customer (issueAfterStep: the invoice a step issues by itself, emailed when issued)
    String.raw`\b(issueAfterStep|sendInvoiceEmail|sendCreditNoteEmail|sendCustomerAccessEmail|prepareCustomerAccessWhatsApp|sendServiceReminder|sendCheckInSummary|issueCustomerSetPasswordLink)\(`,
  ].join('|'),
);
const GUARD = /\b(assertMayContact(Customer|JobCard|VehicleService|VehicleOwner)|privateContactRefusal(JobCard|VehicleService|VehicleOwner)?)\(/;

/**
 * Actions that send to a customer as a step of the workflow itself, or on a schedule the owner set, and are not
 * a person's "send / share / copy this to the customer" choice. They stay as they are: the customer is told
 * their own news, and nothing built from the customer's details comes back to the person who clicked.
 */
const AUTOMATIC: Record<string, string> = {
  // the workflow step's own customer notice (ready, started, collected, approved, declined, cancelled, closed)
  updateJobCardStatus: 'status emails to the customer follow the step',
  createJobCard: 'check-in summary follows the check-in',
  approveCloseRequest: 'the customer is told the job is closed',
  approveCancellationRequest: 'the customer is told of the cancellation',
  recordPayment: 'the receipt follows the payment',
  recordRefund: 'the refund notice follows the refund',
  issueInvoice: 'the invoice is emailed when it is first issued',
  // Stage 5: Prepare the invoice issues it once; the email follows, as for any invoice.
  issuePreparedInvoice: 'the invoice is emailed when it is first issued',
  // Phase 5: the direct invoice is emailed once, when it is issued, as for any invoice.
  issueDirectInvoice: 'the invoice is emailed when it is first issued',
  requestJobCardClose: 'workflow step',
  // Vehicle Services: the same steps
  updateVehicleServiceStatus: 'status emails to the customer follow the step',
  approveVehicleServiceCloseRequest: 'the customer is told the job is closed',
  approveVehicleServiceCancellationRequest: 'the customer is told of the cancellation',
  escalateVehicleServiceToJobCard: 'workflow step',
  recordServicePayment: 'the receipt follows the payment',
  // the owner's own switch for a whole run: private customers are left out unless the MD switched reminders on for them
  runServiceRemindersNow: 'service reminders follow privateReminders for private customers',
  syncJobCardSourcingStatus: 'the “work resumed” notice when parts arrive, only where the organisation tells customers internal steps',
  decideCreditNote: 'the credit note is emailed when it is decided',
  // Stage 5: a rework's invoice waited for the MD's free-or-charged decision; it is emailed once, when it is first issued.
  decideRework: 'the invoice is emailed when it is first issued, after the rework decision',
  decideReworkFormAction: 'the invoice is emailed when it is first issued, after the rework decision',
  walkInAction: 'the welcome follows registering; a private client is registered by the MD or the Administrator only',
  findOrCreateCustomer: 'the welcome follows registering; a private client is registered by the MD or the Administrator only',
  // read-only: tells whether a message could be sent
  getEstimateRevisions: 'returns only whether the customer could be reached on WhatsApp, never the address',
  // a reply to the customer's own support ticket (staff cannot attach a private client to a ticket)
  replyToSupportTicket: 'a reply on the customer’s own ticket; nothing built from their details comes back',
  // data import: invitations go to the people in the file; private customers are left out of it
  sendCustomerPortalInvitations: 'imported customers only; the batch leaves private clients out for anyone who may not see them',
};

function strip(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

type Fn = { name: string; exported: boolean; body: string; file: string };

function functionsOf(file: string): Fn[] {
  const code = strip(readFileSync(join(dir, file), 'utf8'));
  const decl = /^(export )?(async )?function (\w+)/gm;
  const heads: { name: string; exported: boolean; at: number }[] = [];
  for (let m = decl.exec(code); m; m = decl.exec(code)) heads.push({ name: m[3]!, exported: Boolean(m[1]), at: m.index });
  return heads.map((h, i) => ({ name: h.name, exported: h.exported, file, body: code.slice(h.at, heads[i + 1]?.at ?? code.length) }));
}

const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('-form-handlers.ts') && !f.endsWith('.d.ts'));
const all = files.flatMap(functionsOf);
const byName = new Map<string, Fn[]>();
for (const f of all) byName.set(f.name, [...(byName.get(f.name) ?? []), f]);

/**
 * Whether `re` matches the function's body or the body of any function it calls (here, in lib/actions).
 * With `skipAllowed`, a function named in AUTOMATIC is not followed: what it sends is its own, already accounted for.
 */
function reaches(fn: Fn, re: RegExp, skipAllowed = false, seen = new Set<Fn>()): boolean {
  if (seen.has(fn)) return false;
  seen.add(fn);
  if (re.test(fn.body)) return true;
  for (const call of fn.body.matchAll(/\b([A-Za-z_]\w*)\(/g)) {
    if (skipAllowed && call[1]! in AUTOMATIC) continue;
    for (const g of byName.get(call[1]!) ?? []) if (g !== fn && reaches(g, re, skipAllowed, seen)) return true;
  }
  return false;
}

test('every exported server action that sends to a customer or shares a link goes through the private-customer guard', () => {
  const sending = all.filter((f) => f.exported && reaches(f, SENDS, true));
  assert.ok(sending.length > 20, `the scan found the sending actions (${sending.length})`);
  const unguarded = sending.filter((f) => !reaches(f, GUARD) && !(f.name in AUTOMATIC)).map((f) => `${f.file}: ${f.name}`);
  assert.deepEqual(unguarded, [], 'these actions send to a customer or build a link, but skip assertMayContactCustomer (or are not named in AUTOMATIC with a reason)');
});

test('the actions people choose to send, share or copy are guarded, by name', () => {
  for (const name of [
    'makeWhatsAppMessage', 'sendWhatsAppNow', 'makeWelcomeWhatsAppMessage', 'emailInvoice', 'sendEstimateApprovalLink', 'prepareEstimateWhatsApp',
    'sendEstimateOnWhatsAppNow', 'sendEstimateRevisionToCustomer', 'notifyCustomerOfApprovedEstimate', 'notifyCustomerOfApprovedServiceEstimate',
    'sendApprovalReminder', 'sendReadyForCollectionReminder', 'notifyOverdueCancelledVehicle', 'sendVehicleServiceCollectionReminder',
    'sendVehicleServiceCancelledCollectionNotice', 'sendManualServiceReminder', 'sendCustomerSetPasswordLink', 'sendCustomerAccessOnWhatsApp',
    'sendFleetServiceReminder', 'emailFleetReport', 'feedbackWhatsApp', 'sendWarrantyCertificateEmail', 'sendWarrantyExpiryReminder',
  ]) {
    const fn = (byName.get(name) ?? []).find((f) => f.exported);
    assert.ok(fn, `${name} exists`);
    assert.ok(reaches(fn!, GUARD), `${name} reaches the guard`);
  }
});

test('the allowance list names only actions that exist, still send, and skip the guard on purpose', () => {
  const stale: string[] = [];
  for (const name of Object.keys(AUTOMATIC)) {
    const fn = byName.get(name)?.[0];
    if (!fn) stale.push(`${name}: not a function in lib/actions`);
    else if (!reaches(fn, SENDS)) stale.push(`${name}: no longer sends (remove it from the list)`);
    else if (reaches(fn, GUARD)) stale.push(`${name}: is guarded now (remove it from the list)`);
  }
  assert.deepEqual(stale, []);
});

test('the guard itself: private and not allowed to see private refuses; the message names who sends', () => {
  const src = readFileSync(join(root, 'lib', 'private-customers.ts'), 'utf8');
  assert.match(src, /if \(isPrivate && !\(await canRevealPrivate\(\)\)\) throw new Error\(PRIVATE_CONTACT_MESSAGE\)/);
  assert.match(src, /PRIVATE_CONTACT_MESSAGE = '[^']*MD or the Administrator\.'/);
});

test('the Client Portal’s invoice and receipt write the customer with their title', () => {
  for (const f of ['invoice/page.tsx', 'receipt/[paymentId]/page.tsx']) {
    const src = readFileSync(join(root, '..', 'website', 'app', 'customer-portal', 'dashboard', 'services', 'jc', '[id]', f), 'utf8');
    assert.match(src, /import \{ titledName \} from '@ejo\/utils\/customer-name'/, f);
    assert.match(src, /: titledName\(me\);/, f);
  }
});

test('the custody list gives no WhatsApp address for a private client to someone who may not see them', () => {
  assert.match(readFileSync(join(root, 'lib', 'actions', 'workshop.ts'), 'utf8'), /whatsApp: jc\.customer\.isPrivate && !reveal \? undefined :/);
});
