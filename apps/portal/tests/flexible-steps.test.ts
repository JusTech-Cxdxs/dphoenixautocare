/**
 * "Flexible but documented" (the owner's rule of 28 December): warn, do not block; one tap to continue; every skip
 * recorded with who, when and why. Part 1: registering with a name only, search, the job card and the walk-in.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

test('the one-tap warning: the kinds continued past come back from the form, a draft round-trips without the confirmations', async () => {
  const { confirmedKinds, sameName, draftParam, readDraft, NeedsConfirmation, SKIP_KINDS, isSkipKind } = await import('../lib/skips-core');
  const f = new FormData();
  f.append('confirm', 'same-name'); f.append('confirm', 'same-name'); f.append('confirm', 'not-a-kind'); f.append('fullName', 'Ada');
  assert.deepEqual(confirmedKinds(f), ['same-name'], 'repeated and unknown kinds dropped');
  assert.ok(sameName(' Ada  Obi ', 'ada obi') && !sameName('', '') && !sameName('Ada', 'Ade'));
  const g = new FormData();
  g.append('customerId', 'c1'); g.append('complaints', 'Noise'); g.append('complaints', 'Brakes'); g.append('confirm', 'x'); g.append('$ACTION_ID_abc', '');
  const d = readDraft(decodeURIComponent(draftParam(g, { kind: 'second-open-job', message: 'This vehicle already has an open Job Card, JC-1.', fact: 'JC-1' }, ['same-name'])));
  assert.ok(d);
  assert.deepEqual(d!.entries, [['customerId', 'c1'], ['complaints', 'Noise'], ['complaints', 'Brakes']]);
  assert.deepEqual(d!.confirmed, ['same-name']);
  assert.equal(d!.warning.kind, 'second-open-job');
  assert.equal(readDraft('{"warning":{"kind":"nope","message":"x"},"entries":[]}'), null, 'an unknown kind is no warning');
  assert.equal(readDraft('not json'), null);
  const e = new NeedsConfirmation({ kind: 'same-name', message: 'm' });
  assert.ok(e instanceof Error && e.warning.kind === 'same-name');
  assert.ok(Object.keys(SKIP_KINDS).every(isSkipKind));
});

test('every skip is one audit entry written in the step’s own transaction, read back by job and kind', () => {
  const skips = read('portal/lib/skips.ts');
  assert.match(skips, /export async function recordSkip\(tx: Prisma\.TransactionClient/);
  assert.match(skips, /tx\.auditLog\.create\(\{[\s\S]{0,200}action: SKIPPED_ACTION/);
  assert.match(skips, /kind: s\.kind, fact: s\.fact \?\? null, reason: s\.reason\?\.trim\(\) \|\| null/);
  assert.match(skips, /where: \{ action: SKIPPED_ACTION, entityType: 'JobCard', entityId: jobCardId, metadata: \{ path: \['kind'\], equals: kind \} \}/);
  assert.match(read('portal/components/OneTapWarning.tsx'), /<button type="submit" name="confirm" value=\{warning\.kind\} data-testid="one-tap-continue"/);
});

test('registering: only the name is compulsory; someone with the same name is a one-tap warning, the same phone is the same person', () => {
  const core = read('portal/lib/register-customer.ts');
  assert.match(core, /const phone = cleanPhone\(input\.phone, \{ required: false/);
  assert.doesNotMatch(core, /A fleet needs a contact person/, 'a fleet needs only its company name');
  assert.match(core, /if \(contactName\) contact = /);
  assert.match(core, /phoneKey\(c\.phone\) === phoneKey\(phone\)/, '0803… is +234803…');
  assert.match(core, /\.\.\.\(input\.canFindPrivate \? \{\} : \{ isPrivate: false \}\)/, 'a private customer is never compared for someone who may not find them');
  assert.match(core, /if \(sameNameContinued && !\(input\.confirmed \?\? \[\]\)\.includes\('same-name'\)\) throw new NeedsConfirmation/);
  assert.match(core, /if \(sameNameContinued\) await recordSkip\(tx, \{ kind: 'same-name'/);
  assert.doesNotMatch(read('portal/components/crm/CustomerFields.tsx'), /name="phone" type="tel" required/);
  assert.match(read('portal/lib/actions/crm.ts'), /phone: cleanPhone\(input\.phone, \{ required: false, label: 'Phone number' \}\)/, 'and on editing');
  const handler = read('portal/lib/actions/crm-form-handlers.ts');
  assert.match(handler, /if \(err instanceof NeedsConfirmation\) return \{ error: null, values, warning: err\.warning, confirmed \}/);
});

test('a vehicle needs one thing to tell it apart; with no plate it keeps its system number', () => {
  const core = read('portal/lib/register-customer.ts');
  assert.match(core, /if \(!make && !model && !rawVin && !\(input\.plateNumber \?\? ''\)\.trim\(\)\) throw new CrmInputError/);
  const picker = read('portal/components/VehicleMakeModelPicker.tsx');
  assert.doesNotMatch(picker, /name="make"\s*required/);
  assert.doesNotMatch(picker, /name="model"\s*required/);
});

test('the job card: no complaint or mileage needed, no type taken as Passenger, a second open one is a warning recorded once', () => {
  const ws = read('portal/lib/actions/workshop.ts');
  const create = ws.slice(ws.indexOf('export async function createJobCard('), ws.indexOf('const MAX_ATTEMPTS = NUMBER_CLASH_TRIES;'));
  assert.doesNotMatch(create, /at least one complaint are required/);
  assert.doesNotMatch(create, /Enter the mileage at check-in: the next service/);
  assert.match(create, /updateMany\(\{ where: \{ id: input\.vehicleId, vehicleType: null \}, data: \{ vehicleType: 'PASSENGER' \} \}\)/);
  assert.match(create, /lockExisting\(tx, 'customerVehicle'[\s\S]{0,1000}if \(open && !\(input\.confirmed \?\? \[\]\)\.includes\('second-open-job'\)\)/, 'decided under the vehicle lock');
  assert.match(create, /if \(open\) await recordSkip\(tx, \{ kind: 'second-open-job'/);
  assert.match(read('portal/lib/actions/workshop-form-handlers.ts'), /if \(err instanceof NeedsConfirmation\) redirect\(`\/workshop\/job-cards\?draft=\$\{draftParam\(formData, err\.warning, confirmed\)\}#one-tap`\)/);
  assert.match(read('portal/app/(app)/workshop/job-cards/[id]/page.tsx'), /data-testid="no-complaint">No complaint written</);
});

test('search finds a customer by name, phone, plate, company, system number or job number; the walk-in uses it', () => {
  const ws = read('portal/lib/actions/workshop.ts');
  const keys = ws.slice(ws.indexOf('async function customerKeyMatches('), ws.indexOf('export async function searchCustomers('));
  for (const m of [/customerIdsByPhone/, /vehicleIdsByPlate/, /workshopNumber: \{ contains/, /customerCompany: \{ is: \{ companyName: \{ contains/, /jobCards: \{ some: \{ jobNumber: \{ equals/]) assert.match(keys, m);
  assert.match(keys, /const vehicleFence = mayFind \? \{\} : \{ isPrivate: false \}/, 'a private customer’s vehicle is never matched for others');
  const walk = read('portal/lib/actions/walk-in.ts');
  assert.match(walk, /: \(await searchCustomers\(q\)\)\.slice\(0, 5\)/);
  assert.match(walk, /if \(err instanceof NeedsConfirmation\) return warn\(err\)/);
  assert.match(read('portal/components/WalkInForm.tsx'), /placeholder="Phone, name, plate or system number"/);
});
