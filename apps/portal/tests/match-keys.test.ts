/**
 * A phone and a plate are compared by what they say, not how they were typed; the walk-in screen finds a returning
 * customer by phone and says a taken plate before saving; the portal shows no portal switch for a customer with no email.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { phoneKey, plateKey, looksLikePhone } from '@ejo/utils/match-keys';

const PORTAL = join(__dirname, '..', '..', '..', '..', 'apps', 'portal');
const read = (p: string) => readFileSync(join(PORTAL, p), 'utf8');

test('one phone however it is typed', () => {
  const k = phoneKey('0803 791 1001');
  assert.equal(k, '8037911001');
  for (const t of ['08037911001', '+2348037911001', '+234 803 791 1001', '234-803-791-1001', '803 791 1001']) assert.equal(phoneKey(t), k, t);
  assert.equal(phoneKey('7911001').length, 7);
  assert.equal(phoneKey(null), '');
});

test('one plate however it is typed', () => {
  for (const t of ['LAG 456 KJ', 'lag456kj', 'LAG-456-KJ', ' Lag 456  kj ']) assert.equal(plateKey(t), 'LAG456KJ', t);
});

test('what reads as a phone number', () => {
  assert.equal(looksLikePhone('0803 791 1001'), true);
  assert.equal(looksLikePhone('+234 8037'), true);
  assert.equal(looksLikePhone('12'), false);
  assert.equal(looksLikePhone('LAG456KJ'), false);
});

test('search, the Customers list, the pickers and the duplicate check all use the keys', () => {
  const search = read('lib/actions/search.ts');
  assert.match(search, /customerIdsByPhone/);
  assert.match(search, /vehicleIdsByPlate/);
  assert.match(search, /privateNumber: Number\(privateNo/, 'the MD finds a private customer by P-0001');
  assert.match(read('lib/actions/crm.ts'), /customerIdsByPhone[\s\S]{0,400}vehicleIdsByPlate/);
  const workshop = read('lib/actions/workshop.ts');
  assert.match(workshop, /customerIdsByPhone\(q/);
  assert.match(workshop, /vehicleIdsByPlate\(q/);
  assert.match(workshop, /vehicleWithPlate\(plateNumber, input\.id\)/, 'editing a vehicle: the same plate in another spacing is a duplicate');
  assert.match(read('lib/register-customer.ts'), /vehicleWithPlate\(plateNumber\)/, 'registering a vehicle: likewise');
});

test('the keys never return a private customer to someone who may not find them', () => {
  const src = read('lib/match-keys-server.ts');
  assert.match(src, /"isPrivate" = false OR \$2::boolean/);
  assert.match(src, /v\."isPrivate" = false OR \$2::boolean/);
});

test('walk-in: a returning customer is found by phone, their vehicle reused, a taken plate refused before anything is saved', () => {
  const walkIn = read('lib/actions/walk-in.ts');
  assert.match(walkIn, /export async function findWalkInCustomers/);
  assert.match(walkIn, /withoutPrivateCustomers/);
  const plateCheck = walkIn.indexOf('vehicleWithPlate(typedPlate)');
  const create = walkIn.indexOf('findOrCreateCustomer(customerInputFrom');
  assert.ok(plateCheck > 0 && create > plateCheck, 'the plate is checked before the customer is created');
  assert.match(walkIn, /Nothing has been saved/);
  assert.match(walkIn, /attempts\.get\(key\)/, 'a double tap is answered once');
  const form = read('components/WalkInForm.tsx');
  assert.match(form, /findWalkInCustomers/);
  assert.match(form, /name="existingVehicleId"/);
  assert.match(form, /name="attempt"/);
});

test('a customer with no email has no portal account: no switch, no link button', () => {
  const page = read('app/(app)/crm/customers/[id]/page.tsx');
  assert.match(page, /const noEmail = !hasEmail\(c\.email\)/);
  assert.match(page, /No email: no portal account/);
  assert.match(page, /can\.manage && !noEmail \?/);
});

test('a vehicle with no plate is named by its workshop number in customer messages', () => {
  assert.match(read('lib/whatsapp-messages.ts'), /v\.plateNumber \|\| v\.workshopNumber/);
  assert.match(read('lib/service-reminders-core.ts'), /vehicle\.plateNumber \?\? vehicle\.workshopNumber/);
  assert.match(read('lib/actions/customer-approval.ts'), /plateNumber: jc\.vehicle\.plateNumber \?\? jc\.vehicle\.workshopNumber/);
});

test('a colleague’s PDF is masked for a private customer; the customer’s own copy is a separate, explicit mode', () => {
  const pdfs = read('lib/document-pdfs.ts');
  for (const fn of ['estimatePdfFor', 'invoicePdfFor', 'receiptPdfFor', 'serviceEstimatePdfFor']) assert.match(pdfs, new RegExp(`export async function ${fn}\\([^)]*reveal = true\\)`), fn);
  // Extra A: the car as this customer knew it is read first, then masked (a private car stays masked).
  assert.equal((pdfs.match(/maskPrivate\(ownCustomerDecides\(await (?:asKnown|asKnownPayment|invoiceAsKnown)\(await prisma\./g) ?? []).length, 4, 'every drawing masks what it read');
  // The customer's copy (email, WhatsApp link, Client Portal) says "true" out loud.
  assert.match(pdfs, /export function documentPdf[\s\S]*estimatePdfFor\(recordId, organisationId, true\)[\s\S]*invoicePdfFor\(recordId, organisationId, true\)/);
  // The staff route asks whether the colleague may see private customers.
  assert.match(read('app/api/documents/pdf/route.ts'), /const reveal = await canRevealPrivate\(\)/);
  // The bulk download carries real details only for someone who may find AND see private customers.
  assert.match(read('app/(app)/data-exchange/documents/download/route.ts'), /\(await canFindPrivate\(\)\) && \(await canRevealPrivate\(\)\)/);
  assert.match(read('lib/private-mask.ts'), /out\.customerCompany = null/);
});

test('the plate boxes ignore a typed space or hyphen', () => {
  const box = read('components/SegmentedCodeInput.tsx');
  assert.match(box, /const separators = \/\[\\s-\]\+\/g/);
  assert.match(box, /e\.key === ' ' \|\| e\.key === '-'/);
  assert.match(box, /defaultValue\.toUpperCase\(\)\.replace\(separators, ''\)/);
});
