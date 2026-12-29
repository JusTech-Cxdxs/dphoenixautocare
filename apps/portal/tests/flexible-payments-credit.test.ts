import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { paymentMethodLabel, CUSTOMER_CREDIT_METHOD } from '@ejo/utils/billing';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

test('row 17: an advance from check-in on, counted towards the total, and it never starts the job by itself', () => {
  const w = read('lib/actions/workshop.ts');
  const pay = w.slice(w.indexOf('async function recordPaymentNow('), w.indexOf('async function recordPaymentNow(') + 16000);
  assert.match(pay, /const PAYABLE_STATUSES: JobCardStatus\[\] = \[\n\s+JobCardStatus\.CHECKED_IN,\n\s+JobCardStatus\.AWAITING_CUSTOMER_APPROVAL,/);
  assert.match(pay, /const advance = !jobCard\.estimate\?\.customerNotifiedAt \|\| roundedTotal <= 0;/);
  // Only a sent estimate awaiting the customer can be started by a payment (the Stage 5 rule, unchanged).
  assert.match(pay, /const waiting = now\.status === JobCardStatus\.AWAITING_CUSTOMER_APPROVAL && Boolean\(now\.estimate\) && !now\.estimate!\.customerApprovedAt;/);
  const page = read('app/(app)/workshop/job-cards/[id]/page.tsx');
  assert.match(page, /const paymentFormMayShow = \(\['CHECKED_IN', 'AWAITING_CUSTOMER_APPROVAL'/);
  assert.match(page, /a payment is an advance: it counts towards the deposit and the total, and nothing starts by itself/);
  assert.doesNotMatch(page, /counts as the customer’s approval/, 'a payment is never worded as the customer’s approval');
});

test('row 18: more than the balance is a one-tap warning naming the extra, decided again under the lock, kept as credit', () => {
  const w = read('lib/actions/workshop.ts');
  const pay = w.slice(w.indexOf('async function recordPaymentNow('), w.indexOf('async function recordPaymentNow(') + 16000);
  assert.match(pay, /kind: 'overpayment', fact: `\$\{toKobo\(overBy\(paid, of\)\)\}`/);
  assert.match(pay, /is kept as the customer’s credit, never as sales/);
  assert.match(pay, /if \(!advance && exceedsBalance\(alreadyPaid, roundedAmount, roundedTotal\) && !confirmed\.includes\('overpayment'\)\) throw overpaymentWarning/);
  // A payment recorded a moment ago changes the extra: a new warning, never a silent overpayment.
  assert.match(pay, /if \(overNow && \(!confirmed\.includes\('overpayment'\) \|\| overBy\(paidNow, totalNow\) !== overBy\(alreadyPaid, roundedTotal\)\)\) throw overpaymentWarning\(paidNow, totalNow\);/);
  assert.match(pay, /if \(overNow\) \{\n\s+await recordSkip\(tx, \{\n\s+kind: 'overpayment'/);
  const h = read('lib/actions/workshop-form-handlers.ts');
  assert.match(h, /if \(err instanceof NeedsConfirmation\) redirect\(`\/workshop\/job-cards\/\$\{encodeURIComponent\(jobCardId\)\}\?oneTap=payment&draft=/);
});

test('row 18: the credit is used on another job of the same customer once, under both locks, and never as cash or sales', () => {
  const a = read('lib/actions/customer-credit.ts');
  assert.match(a, /^'use server';/);
  assert.match(a, /if \(to\.customerId !== from\.customerId\) return \{ ok: false, message: 'The credit can only be used on a job of the same customer\.' \}/);
  assert.match(a, /await lockExisting\(tx, 'jobCard', \[toJobCardId, fromJobCardId\]\.sort\(\)/);
  assert.match(a, /const credit = await creditOnJob\(tx, fromNow\);/);
  assert.match(a, /const amount = Math\.min\(credit, owed\);/);
  assert.match(a, /await refuseDuringAssist\('useCustomerCredit'\)|await refuseDuringAssist\('applyCustomerCredit'\)/);
  // A refund of the same credit locks the same job and reads the same position (lib/actions/refunds.ts).
  assert.match(read('lib/actions/refunds.ts'), /await lockExisting\(tx, t\.kind === 'JOB_CARD' \? 'jobCard' : 'vehicleService', \[t\.id\]/);
  // Not cash, not sales: the day's figures, the cash postings and the branch totals leave it out.
  for (const f of ['lib/sap/postings-server.ts', 'lib/actions/leadership.ts', 'lib/actions/headquarters.ts', 'lib/actions/dashboard.ts']) {
    assert.match(read(f), /method: \{ not: 'CUSTOMER_CREDIT' \}/, f);
  }
  assert.match(read('../../packages/database/prisma/schema.prisma'), /enum PaymentMethod \{\n\s+BANK_TRANSFER\n\s+CASH\n[\s\S]*?CUSTOMER_CREDIT\n\}/);
  assert.equal(paymentMethodLabel(CUSTOMER_CREDIT_METHOD), 'Customer’s credit');
  assert.equal(paymentMethodLabel('CASH'), 'Cash');
  assert.equal(paymentMethodLabel('BANK_TRANSFER'), 'Bank Transfer');
});

test('row 18: the credit shows on the job, the customer, the MD’s owed page and the Client Portal', () => {
  assert.match(read('app/(app)/workshop/job-cards/[id]/page.tsx'), /data-testid="job-customer-credit"/);
  assert.match(read('app/(app)/workshop/job-cards/[id]/page.tsx'), /testId="use-customer-credit"/);
  assert.match(read('app/(app)/crm/customers/[id]/page.tsx'), /data-testid="customer-credit"/);
  assert.match(read('app/(app)/workshop/owed/page.tsx'), /data-testid="owed-to-customers"/);
  assert.match(read('../website/components/customer/ServiceDetail.tsx'), /data-testid="portal-credit-detail"/);
  assert.match(read('../website/lib/customer-portal/format.ts'), /overpaid: Math\.max\(0, round2\(netPaid - Math\.max\(0, total - \(o\.credited \?\? 0\)\)\)\),/);
});

test('row 20: the direct invoice adds the vehicle in place (the make, the model or the plate is enough), with createVehicle’s checks', () => {
  const a = read('lib/actions/direct-invoice.ts');
  const add = a.slice(a.indexOf('export async function addDirectInvoiceVehicle'), a.indexOf('export async function addDirectInvoiceVehicle') + 1800);
  assert.match(add, /await authorize\(DIRECT_INVOICE, undefined, 'directInvoice\.addVehicle'\);\n\s+await authorize\('workshop\.customer\.manage', undefined, 'createVehicle'\);/);
  assert.match(add, /where: \{ id: String\(input\.customerId \?\? ''\), \.\.\.\(await orgWhere\(\)\) \}/);
  assert.match(add, /owner\.isPrivate && !\(await canRevealPrivate\(\)\)/);
  assert.match(add, /registerVehicleCore\(user\.id,/);
  const f = read('components/DirectInvoiceForm.tsx');
  assert.match(f, /data-testid="direct-add-vehicle"/);
  assert.match(f, /Enter the make, the model or the plate \(the rest can wait\)\./);
});

test('row 21: an imported vehicle with no plate or VIN is kept (the workshop’s own number); the number is searched and printed', () => {
  const c = read('lib/data-exchange/check.ts');
  assert.doesNotMatch(c, /one of them is needed to know the vehicle/);
  assert.match(c, /if \(!make && !model\) fail\('chassisNumber', 'No chassis number \(VIN\), plate, make or model: nothing to know the vehicle by\.'\);/);
  assert.match(read('lib/actions/data-exchange.ts'), /for \(const x of creates\) if \(!x\.v\.plateNumber\) numbers\.set\(x\.id, await nextWorkshopNumber\(tx, job\.organisationId\)\);/);
  assert.match(read('app/print/job-cards/[id]/page.tsx'), /<Field label="SYSTEM NO\." value=\{jobCard\.vehicle\.workshopNumber\} \/>/);
  assert.match(read('app/print/job-cards/[id]/check-in/page.tsx'), /\['SYSTEM NO\.', v\.vehicle\.workshopNumber \?\? ''\],/);
  const s = read('lib/actions/search.ts');
  assert.match(s, /text: \['fullName', 'email', 'customerCompany\.companyName'\], phones: \['phone', 'altPhone'\]/);
  assert.match(s, /numbers: \[\['JC', 'jobNumber'\]\], text: \['customer\.fullName', 'customer\.customerCompany\.companyName'\], codes: \['vehicle\.plateNumber', 'vehicle\.workshopNumber'\]/);
  assert.match(s, /codes: \['plateNumber', 'workshopNumber', 'chassisNumber', 'engineNumber'\]/);
});

test('extra A: "New owner" moves the car only; the old owner’s jobs and money keep their own customer and are never shown to the new one', () => {
  const a = read('lib/actions/vehicle-owner.ts');
  assert.match(a, /^'use server';/);
  assert.match(a, /await authorize\('workshop\.customer\.manage', undefined, 'changeVehicleOwner'\);\n\s+await refuseDuringAssist\('changeVehicleOwner'\);/);
  assert.match(a, /prisma\.customer\.findFirst\(\{ where: \{ id: String\(newCustomerId \?\? ''\), \.\.\.org \}/);
  assert.match(a, /await lockExisting\(tx, 'customerVehicle', \[vehicle\.id\]/);
  assert.match(a, /tx\.customerVehicle\.update\(\{ where: \{ id: vehicle\.id \}, data: \{ customerId: buyer\.id, isPrivate: buyer\.isPrivate, \.\.\.\(number \?\? \{\}\) \} \}\)/);
  assert.match(a, /tx\.vehicleOwnerChange\.create\(/);
  // Nothing else is moved: no job card, invoice, payment, refund or warranty is touched.
  assert.doesNotMatch(a, /jobCard\.update|invoice\.update|payment\.update|refund\.update|warranty\.update/);
  // The Client Portal reads only the signed-in customer's own records, so the old owner's never reach the new one.
  const portal = read('../website/lib/customer-portal/data.ts');
  assert.match(portal, /prisma\.jobCard\.findMany\(\{ where: \{ customerId \}/);
  assert.match(portal, /prisma\.vehicleService\.findMany\(\{ where: \{ customerId \}/);
  // A reminder to the new owner is from their own services only.
  const r = read('lib/service-reminders-core.ts');
  assert.match(r, /where: \{ primaryServiceDate: \{ not: null \}, customerId: ownerId \}/);
  assert.match(r, /where: \{ \.\.\.SERVICE_JOB_CARD_WHERE, customerId: ownerId \}/);
  assert.match(read('../../packages/database/prisma/schema.prisma'), /model VehicleOwnerChange \{[\s\S]*?@@map\("vehicle_owner_changes"\)/);
});
