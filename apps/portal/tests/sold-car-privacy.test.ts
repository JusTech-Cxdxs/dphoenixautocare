import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { maskPrivate, ownCustomerDecides } from '../lib/private-mask';
import { vehicleTag } from '@ejo/utils/vehicle-ref';

/**
 * Extra A, privacy of a sold car. The car keeps its privacy flag (a private seller's old records stay hidden in every
 * list), but on a customer's own record and papers the car is private exactly when THAT customer is: a buyer who is
 * not private always gets their real plate and their own name, whoever looks.
 */
const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

// The car was sold by a private customer; its flag stayed private.
const car = { id: 'v1', plateNumber: 'ABC-123', workshopNumber: 'DPX-0007', chassisNumber: 'VIN123', isPrivate: true };
const buyer = { id: 'b', fullName: 'Buyer Name', title: null, isPrivate: false, privateNumber: null, phone: '0800', email: 'b@x.test' };
const seller = { id: 's', fullName: 'Seller Name', title: null, isPrivate: true, privateNumber: 7, phone: '0801', email: 's@x.test' };

test('the buyer’s own job, invoice and receipt show their real plate and name to a colleague who may not see private customers', () => {
  const job = maskPrivate(ownCustomerDecides({ customer: buyer, vehicle: car }), false);
  assert.equal(job.vehicle.plateNumber, 'ABC-123');
  assert.equal(job.vehicle.chassisNumber, 'VIN123');
  assert.equal(job.customer.fullName, 'Buyer Name');
  assert.equal(vehicleTag(job.vehicle, false), 'ABC-123');
  const invoice = maskPrivate(ownCustomerDecides({ customer: buyer, jobCard: { vehicle: car } }), false);
  assert.equal(invoice.jobCard.vehicle.plateNumber, 'ABC-123');
  const receipt = maskPrivate(ownCustomerDecides({ amount: 1, jobCard: { customer: buyer, vehicle: car } }), false);
  assert.equal(receipt.jobCard.vehicle.plateNumber, 'ABC-123');
  assert.equal(receipt.jobCard.customer.fullName, 'Buyer Name');
});

test('the private seller’s old records stay hidden: their papers and every list that reads the car alone', () => {
  const old = maskPrivate(ownCustomerDecides({ customer: seller, vehicle: car }), false);
  assert.equal(old.vehicle.plateNumber, null);
  assert.equal(old.customer.fullName, 'Private client P-0007');
  assert.equal(vehicleTag(old.vehicle, false), 'DPX-0007');
  // A list row with no customer beside the car: the car's own flag decides (private).
  assert.equal(maskPrivate(ownCustomerDecides({ jobNumber: 'JC-1', vehicle: car }), false).vehicle.plateNumber, null);
  // Someone who may see private customers sees everything, as before.
  assert.equal(maskPrivate(ownCustomerDecides({ customer: seller, vehicle: car }), true).vehicle.plateNumber, 'ABC-123');
});

test('the rule is used only where the car was read as that customer knew it, and the New owner screen says why in one line', () => {
  assert.match(read('lib/actions/invoices.ts'), /return presentPrivate\(ownCustomerDecides\(await getInvoiceRaw\(invoiceId\)\)\);/);
  assert.match(read('lib/actions/invoices.ts'), /return presentPrivate\(ownCustomerDecides\(await getReceiptRaw\(paymentId\)\)\);/);
  assert.match(read('lib/actions/workshop.ts'), /vehicle: ownCustomerDecides\(\{ customer: rec\.customer, vehicle: await vehicleAsKnownBy\(prisma, rec\.customerId, rec\.vehicle\) \}\)\.vehicle,/);
  const pdfs = read('lib/document-pdfs.ts');
  assert.equal((pdfs.match(/maskPrivate\(ownCustomerDecides\(await (?:asKnown|asKnownPayment|invoiceAsKnown)\(/g) ?? []).length, 4);
  // Every use of the rule sits on a car read with vehicleAsKnownBy.
  for (const f of ['lib/actions/invoices.ts', 'lib/actions/workshop.ts', 'lib/document-pdfs.ts']) assert.match(read(f), /vehicleAsKnownBy|invoiceAsKnown|asKnown/, f);
  const page = read('app/(app)/workshop/vehicles/[id]/edit/page.tsx');
  assert.match(page, /\{vehicle\.isPrivate && !vehicle\.customer\.isPrivate \? \(/);
  assert.match(page, /data-testid="kept-private">This car keeps its system number because an earlier owner was private\. Its owner’s own papers still show its plate\.<\/p>/);
  // Customer messages never mask the car: emails, WhatsApp and the Client Portal show the owner's plate.
  for (const f of ['lib/whatsapp/documents.ts', 'lib/actions/customer-approval.ts', 'lib/service-reminders-core.ts']) assert.doesNotMatch(read(f), /maskPrivate|presentPrivate|vehicleTag\(/, f);
  assert.doesNotMatch(read('../website/lib/customer-portal/data.ts'), /isPrivate/);
  // A buyer who later changes their own privacy never unmasks a car a private seller sold them; a seller who turns
  // private takes the cars they sold with them.
  const crm = read('lib/actions/crm.ts');
  assert.match(crm, /const keep = isPrivate \? \[\] : await carsOfAPrivateSeller\(tx, c\.id\);/);
  assert.match(crm, /const sold = await tx\.vehicleOwnerChange\.findMany\(\{ where: \{ fromCustomerId: c\.id \}, select: \{ vehicleId: true \} \}\);/);
});
