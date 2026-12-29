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
  assert.match(a, /const \{ credit, advance \} = await heldOnJob\(tx, fromNow\);/);
  // An advance held for a job whose estimate has not gone ahead is never moved (it can be refunded).
  assert.match(a, /if \(advance > 0\) return \{ ok: false as const, message: `The money on \$\{fromNow\.jobNumber\} is an advance held for that job until its estimate goes ahead\. It can be refunded, not used elsewhere\.` \};/);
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
  // A car with no plate is named by its system number in the payment reference, the rework, QC and gate messages.
  assert.match(read('lib/actions/workshop.ts'), /const paymentRemarkSuggestion = \[estimate\.jobCard\.jobNumber, vehicleDescription, estimate\.jobCard\.vehicle\.plateNumber \?\? estimate\.jobCard\.vehicle\.workshopNumber\]/);
  assert.match(read('lib/actions/vehicle-service-estimate.ts'), /estimate\.vehicleService\.vehicle\.plateNumber \?\? estimate\.vehicleService\.vehicle\.workshopNumber\]/);
  assert.match(read('lib/actions/workshop.ts'), /\(\$\{vehicle\.plateNumber \?\? vehicle\.workshopNumber \?\? 'no plate'\}\)\. Decide whether it is free or charged\./);
  assert.match(read('lib/actions/quality-check.ts'), /j\.vehicle\.plateNumber \?\? j\.vehicle\.workshopNumber \? `, \$\{j\.vehicle\.plateNumber \?\? j\.vehicle\.workshopNumber\}`/);
  assert.match(read('lib/security-notify.ts'), /Vehicle released — \$\{rec\.vehicle\.plateNumber \?\? rec\.vehicle\.workshopNumber \?\? car\}/);
  assert.match(read('../website/lib/estimate-approval-core.ts'), /reference: \[jc\.jobNumber, jc\.vehicle\.plateNumber \?\? jc\.vehicle\.workshopNumber\]/);
});

test('extra A: "New owner" moves the car only; the old owner’s jobs and money keep their own customer and are never shown to the new one', () => {
  const a = read('lib/actions/vehicle-owner.ts');
  assert.match(a, /^'use server';/);
  assert.match(a, /await authorize\('workshop\.customer\.manage', undefined, 'changeVehicleOwner'\);\n\s+await refuseDuringAssist\('changeVehicleOwner'\);/);
  assert.match(a, /prisma\.customer\.findFirst\(\{ where: \{ id: String\(newCustomerId \?\? ''\), \.\.\.org \}/);
  assert.match(a, /await lockExisting\(tx, 'customerVehicle', \[vehicle\.id\]/);
  // Privacy follows the car's records: a car that was private, or is sold by or to a private customer, stays private,
  // so the private seller's old jobs, invoices, lists, exports, notifications and history never show its plate.
  assert.match(a, /const isPrivate = now\.isPrivate \|\| vehicle\.customer\.isPrivate \|\| buyer\.isPrivate;/);
  assert.match(a, /tx\.customerVehicle\.update\(\{ where: \{ id: vehicle\.id \}, data: \{ customerId: buyer\.id, isPrivate, \.\.\.\(number \?\? \{\}\) \} \}\)/);
  assert.doesNotMatch(a, /isPrivate: buyer\.isPrivate/);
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

test('row 18: money held for customers is never cut short; the database finds the jobs that could hold it', () => {
  const c = read('lib/customer-credit.ts');
  assert.doesNotMatch(c, /take: \d/, 'no cap on the jobs read');
  assert.match(c, /export async function heldJobIds\(db: Db, scope: \{ customerId: string \} \| \{ organisationId: string \}\): Promise<string\[\]>/);
  // The total is worked out in kobo as billingTotals does: customer lines less line discounts, less the estimate's
  // discount, plus VAT at the estimate's fixed rate or the organisation's.
  assert.match(c, /SELECT GREATEST\(0, ROUND\(COALESCE\(li\."amount", 0\) \* 100\)\) AS k, GREATEST\(0, ROUND\(COALESCE\(li\."discountAmount", 0\) \* 100\)\) AS d\n\s+FROM "estimate_line_items" li WHERE li\."estimateId" = e\."id" AND li\."billTo" = 'CUSTOMER'/);
  assert.match(c, /CASE WHEN e\."vatRate" IS NOT NULL THEN e\."vatRate" WHEN o\."vatEnabled" THEN o\."vatRate" ELSE 0 END \* 100/);
  assert.match(c, /SELECT m\.subtotal - LEAST\(m\.subtotal, GREATEST\(0, ROUND\(COALESCE\(e\."discountAmount", 0\) \* 100\)\)\) AS after/);
  assert.match(c, /WHERE \$\{where\} AND j\."status" <> 'CANCELLED' AND m\.paid > 0/);
  assert.match(c, /NOT \(j\."directInvoice" OR j\."continuedWithoutCustomerAt" IS NOT NULL OR e\."customerApprovedAt" IS NOT NULL OR EXISTS \(SELECT 1 FROM "invoices" i2 WHERE i2\."jobCardId" = j\."id"\)\)/);
  assert.match(c, /OR m\.paid \+ m\.credited > a\.after \+ ROUND\(a\.after \* m\."rateH" \/ 10000\.0\)/);
  // Those jobs are then worked out exactly, 1,000 at a time.
  assert.match(c, /for \(let i = 0; i < ids\.length; i \+= 1000\)/);
  assert.match(c, /const h = await held\(db, await heldJobIds\(db, \{ customerId \}\)\);/);
  assert.match(c, /const h = await held\(prisma, await heldJobIds\(prisma, \{ organisationId \}\)\);/);
});

test('row 18: an advance (price not settled) is held for its job, not credit; only money over a total that went ahead is credit', () => {
  const c = read('lib/customer-credit.ts');
  assert.match(c, /return Boolean\(j\.directInvoice \|\| j\.continuedWithoutCustomerAt \|\| j\.invoice \|\| wentAhead\(j\.estimate\)\);/);
  assert.match(c, /if \(!priceSettled\(j\)\) return \{ credit: 0, advance: r2\(paid\) \};/);
  assert.match(c, /return \{ credit: Math\.max\(0, r2\(paid - owes\)\), advance: 0 \};/);
  const job = read('app/(app)/workshop/job-cards/[id]/page.tsx');
  assert.match(job, /data-testid="job-advance-held"/);
  assert.match(job, /Advance held for this job/);
  assert.match(read('app/(app)/crm/customers/[id]/page.tsx'), /data-testid="customer-advances"/);
  const owed = read('app/(app)/workshop/owed/page.tsx');
  assert.match(owed, /data-advances=/);
  assert.match(owed, /data-credit=/);
});

test('extra A: the seller sees the car on their own old records as they knew it, never with what the new owner gives it later', () => {
  const schema = read('../../packages/database/prisma/schema.prisma');
  const model = schema.slice(schema.indexOf('model VehicleOwnerChange {'), schema.indexOf('@@map("vehicle_owner_changes")'));
  for (const f of ['plateNumber    String?', 'workshopNumber String?', 'chassisNumber  String?', 'make           String?', 'model          String?', 'year           Int?', 'colour         String?']) assert.ok(model.includes(f), f);
  const a = read('lib/actions/vehicle-owner.ts');
  assert.match(a, /plateNumber: now\.plateNumber, workshopNumber: number\?\.workshopNumber \?\? now\.workshopNumber, chassisNumber: now\.chassisNumber, make: now\.make, model: now\.model, year: now\.year, colour: now\.colour,/);
  const k = read('../../packages/database/src/vehicle-as-known.ts');
  // The latest change made them the owner: as it is. Else the car as it was when they sold it.
  assert.match(k, /if \(!mine\.length \|\| mine\[0\]!\.toCustomerId === customerId\) continue;/);
  assert.match(k, /const sold = mine\.find\(\(c\) => c\.fromCustomerId === customerId\);/);
  assert.match(read('../../packages/database/src/index.ts'), /export \{ vehicleAsKnownBy, vehiclesAsKnownBy, type KnownVehicleFields \} from '\.\/vehicle-as-known';/);
  // Every customer-facing reader of an old job: Client Portal lists, warranties, the invoice and receipt pages, the
  // estimate and revision pages, the feedback page, the work-started message; and the staff's prints, PDFs, emails
  // and reminders of that customer's documents.
  const web = (p: string) => read(`../website/${p}`);
  const portal = web('lib/customer-portal/data.ts');
  assert.match(portal, /\]\)\.then\(\(\[jcs, vss\]\) => asKnown\(customerId, jcs, vss\)\);/);
  assert.match(portal, /const known = new Map\(\(await vehiclesAsKnownBy\(prisma, customerId, rows\.flatMap\(\(w\) => \(w\.vehicle \? \[w\.vehicle\] : \[\]\)\)\)\)/);
  // The job and service pages themselves (found by the browser run: they read the car apart from the lists).
  assert.match(web('app/customer-portal/dashboard/services/jc/[id]/page.tsx'), /jc\.vehicle = await vehicleAsKnownBy\(prisma, me\.id, jc\.vehicle\);/);
  assert.match(web('app/customer-portal/dashboard/services/vs/[id]/page.tsx'), /vs\.vehicle = await vehicleAsKnownBy\(prisma, me\.id, vs\.vehicle\);/);
  assert.match(web('app/customer-portal/dashboard/services/jc/[id]/receipt/[paymentId]/page.tsx'), /const v = await vehicleAsKnownBy\(prisma, me\.id, jc\.vehicle\);/);
  assert.match(web('app/customer-portal/dashboard/services/jc/[id]/invoice/page.tsx'), /const v = await vehicleAsKnownBy\(prisma, me\.id, inv\.jobCard\.vehicle\);/);
  assert.match(web('app/feedback/[token]/page.tsx'), /r\.jobCard\.vehicle = await vehicleAsKnownBy\(prisma, r\.jobCard\.customerId, r\.jobCard\.vehicle\);/);
  for (const f of ['lib/estimate-approval-core.ts', 'lib/estimate-revision-core.ts', 'lib/work-started.ts']) assert.match(web(f), /jc\.vehicle = await vehicleAsKnownBy\(prisma, jc\.customerId, jc\.vehicle\);/, f);
  // A car bought from another customer is "with us" for its new owner from the day it became theirs.
  assert.match(web('app/customer-portal/dashboard/vehicles/[id]/page.tsx'), /<KeyValue label="With us since">\{fmtDate\(since\)\}<\/KeyValue>/);
  assert.match(read('lib/invoices.ts'), /export async function invoiceAsKnown/);
  assert.match(read('lib/actions/invoices.ts'), /const inv = await invoiceAsKnown\(await prisma\.invoice\.findUnique/);
  assert.match(read('lib/actions/invoices.ts'), /vehicle: await vehicleAsKnownBy\(prisma, p\.jobCard\.customer\.id, p\.jobCard\.vehicle\)/);
  assert.match(read('lib/actions/workshop.ts'), /vehicle: ownCustomerDecides\(\{ customer: rec\.customer, vehicle: await vehicleAsKnownBy\(prisma, rec\.customerId, rec\.vehicle\) \}\)\.vehicle,/);
  assert.match(read('lib/receivables.ts'), /const rows = await asKnownRows\(await prisma\.invoice\.findMany/);
  assert.match(read('lib/whatsapp/documents.ts'), /vehicleText\(await vehicleAsKnownBy\(prisma, jc\.customerId, jc\.vehicle\)\)/);
  // The reverse: the new owner is never given what happened to the car before it was theirs (their data copy reads
  // the car's reminders and gate exits from the day it became theirs; the seller's, up to the day they sold it).
  const pack = read('lib/privacy/pack-server.ts');
  assert.match(pack, /const owned = await ownedWindows\(db, customerId, vehicles\);/);
  assert.match(pack, /db\.serviceReminderLog, \{ OR: owned\.map\(\(w\) => \(\{ vehicleId: w\.vehicleId, sentAt: w\.at \}\)\) \}/);
  assert.match(pack, /db\.vehicleGateExit, \{ OR: owned\.map\(\(w\) => \(\{ vehicleId: w\.vehicleId, exitedAt: w\.at \}\)\) \}/);
  assert.doesNotMatch(pack, /vehicleId: \{ in: vehicles \}/);
});
