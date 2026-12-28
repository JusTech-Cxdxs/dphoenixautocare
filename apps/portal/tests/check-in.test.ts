/**
 * Stage 2: the check-in Job Order (their paper form, page 1), photos in a
 * private Supabase Storage bucket, the customer's signature on the screen,
 * the summary emailed and shown in the client portal, and the printable
 * check-in sheet.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CHECK_IN_PHOTO_SLOTS, FUEL_LEVELS, INVENTORY_ITEMS, INVENTORY_SECTIONS, OBSERVATIONS_TITLE, WARNING_LIGHTS,
  checkInventory, cleanWarningLights, fuelLabel, inventoryExceptions, isFuelLevel, isOtherItem, markSectionPresent, photoSlotLabel,
  type InventoryAnswer,
} from '../lib/check-in/job-order';
import { MAX_PHOTO_BYTES, PHOTO_STAGES, RESIZE_TO, isPhotoStage, photoObjectPath, shrunkSize, sniffImage } from '../lib/workshop/photo-rules';
import { DEFAULT_PHOTO_BUCKET, deletePhoto, getPhoto, isSafeObjectPath, photoStorage, photoStorageMissing, putPhoto } from '@ejo/utils/photo-storage';

const root = join(__dirname, '..', '..');
const repo = join(root, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const readRepo = (p: string) => readFileSync(join(repo, p), 'utf8');

/** Every required item Present: the starting point for most cases. */
const allPresent = (): InventoryAnswer[] => INVENTORY_ITEMS.filter((i) => !isOtherItem(i.code)).map((i) => ({ code: i.code, state: 'PRESENT' as const }));

// ── The Job Order, as on their form ──────────────────────────────────

test('the warning lights are the six on the form, plus Others written in', () => {
  assert.deepEqual(WARNING_LIGHTS.map((w) => w.label), ['Check engine', 'General warning', 'Oil pressure', 'ABS', 'Airbag', 'Battery / charging']);
  assert.deepEqual(cleanWarningLights(['abs', 'nonsense', 'check-engine', 'abs']), ['check-engine', 'abs'], 'known codes only, once each, in the form order');
  assert.deepEqual(cleanWarningLights([]), []);
});

test('the fuel level is Full, three quarters, half, a quarter or Empty', () => {
  assert.deepEqual(FUEL_LEVELS.map((f) => f.label), ['Full', '¾', '½', '¼', 'Empty']);
  assert.equal(isFuelLevel('HALF'), true);
  assert.equal(isFuelLevel('half'), false);
  assert.equal(fuelLabel('QUARTER'), '¼');
  assert.equal(fuelLabel(null), 'Not recorded');
});

test('the inventory has sections A to D with an Other in each, and E for observations', () => {
  assert.deepEqual(INVENTORY_SECTIONS.map((s) => s.key), ['A', 'B', 'C', 'D']);
  for (const s of INVENTORY_SECTIONS) assert.ok(s.items.some((i) => isOtherItem(i.code)), `section ${s.key} has Other`);
  assert.match(OBSERVATIONS_TITLE, /^E\. Scratches, dents/);
  assert.equal(new Set(INVENTORY_ITEMS.map((i) => i.code)).size, INVENTORY_ITEMS.length, 'codes are unique');
});

test('flexible but documented: an item not answered is kept as not checked, never as present', async () => {
  assert.deepEqual(checkInventory(allPresent()).ok, true);
  const missingOne = allPresent().filter((a) => a.code !== 'a-jack');
  const r = checkInventory(missingOne);
  assert.equal(r.ok, true);
  assert.equal((r as { answers: InventoryAnswer[] }).answers.some((a) => a.code === 'a-jack'), false, 'not stored as Present');
  const { notCheckedItems } = await import('@ejo/utils/job-order');
  assert.deepEqual(notCheckedItems(missingOne), ['Jack']);
  assert.equal(checkInventory([]).ok, true, 'nothing has to be answered');
  assert.equal(checkInventory([{ code: 'a-jack', state: 'NOPE' as never }]).ok, false, 'an answer that is not Present, Missing or Damaged is still refused');
});

test('a missing or damaged item may have a short note (optional), tidied', () => {
  const answers = allPresent().map((a) => (a.code === 'c-mirror-rhs' ? { ...a, state: 'DAMAGED' as const } : a));
  assert.equal(checkInventory(answers).ok, true);
  const withNote = answers.map((a) => (a.code === 'c-mirror-rhs' ? { ...a, note: '  cracked   glass ' } : a));
  const ok = checkInventory(withNote);
  assert.equal(ok.ok, true);
  assert.equal((ok as { answers: InventoryAnswer[] }).answers.find((a) => a.code === 'c-mirror-rhs')?.note, 'cracked glass');
});

test('an Other left Present with nothing written is dropped; one written down is kept', () => {
  const blank = checkInventory([...allPresent(), { code: 'a-other', state: 'PRESENT' }]);
  assert.equal(blank.ok && blank.answers.some((a) => a.code === 'a-other'), false);
  const written = checkInventory([...allPresent(), { code: 'a-other', state: 'PRESENT', note: 'Child seat' }]);
  assert.equal(written.ok && written.answers.some((a) => a.code === 'a-other'), true);
});

test('an unknown item or state is refused in plain words', () => {
  assert.equal(checkInventory([...allPresent(), { code: 'z-rocket', state: 'PRESENT' }]).ok, false);
  assert.equal(checkInventory(allPresent().map((a, i) => (i === 0 ? { ...a, state: 'LOST' as never } : a))).ok, false);
});

test('Mark all present fills one section only', () => {
  const after = markSectionPresent('B', { 'a-jack': 'MISSING' });
  for (const i of INVENTORY_SECTIONS.find((s) => s.key === 'B')!.items) assert.equal(after[i.code], 'PRESENT');
  assert.equal(after['a-jack'], 'MISSING', 'section A is untouched');
  assert.equal(after['c-washer'], undefined, 'section C is untouched');
});

test('the customer is told only the items not present, in plain words', () => {
  const lines = inventoryExceptions([
    { code: 'a-jack', state: 'MISSING', note: 'none in the boot' },
    { code: 'b-audio', state: 'PRESENT' },
    { code: 'c-mirror-lhs', state: 'DAMAGED' },
  ]);
  assert.deepEqual(lines, ['Jack: missing (none in the boot)', 'Side mirror (LHS): damaged']);
});

test('the guided photos are the eight on the build list', () => {
  assert.deepEqual(CHECK_IN_PHOTO_SLOTS.map((s) => s.slot), ['front', 'rear', 'left', 'right', 'dashboard', 'vin', 'tyres', 'damage']);
  assert.match(photoSlotLabel('dashboard'), /ignition on/);
  assert.equal(photoSlotLabel('nope'), '');
});

// ── Photos ───────────────────────────────────────────────────────────

test('photos are shrunk to 1600 px on the longest side, never enlarged', () => {
  assert.equal(RESIZE_TO, 1600);
  assert.deepEqual(shrunkSize(4000, 3000), { width: 1600, height: 1200 });
  assert.deepEqual(shrunkSize(3000, 4000), { width: 1200, height: 1600 });
  assert.deepEqual(shrunkSize(800, 600), { width: 800, height: 600 });
  assert.deepEqual(shrunkSize(0, 600), { width: 0, height: 0 });
  assert.ok(MAX_PHOTO_BYTES <= 2_000_000, 'matches the 2 MB bucket limit');
});

test('a photo is a photo: JPEG, PNG or WebP by its first bytes, whatever it claims', () => {
  assert.equal(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniffImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
  assert.equal(sniffImage(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])), 'image/webp');
  assert.equal(sniffImage(new TextEncoder().encode('<svg onload=alert(1)>')), null);
  assert.equal(sniffImage(new Uint8Array([])), null);
});

test('each photo belongs to a stage, and is stored per organisation and job under an unguessable name', () => {
  assert.deepEqual(PHOTO_STAGES.map((s) => s.key), ['CHECK_IN', 'EXAMINATION', 'WORK', 'QUALITY', 'COLLECTION']);
  assert.equal(isPhotoStage('CHECK_IN'), true);
  assert.equal(isPhotoStage('ANYTIME'), false);
  assert.equal(photoObjectPath('org1', 'job1', 'abc', 'image/jpeg'), 'org1/job-cards/job1/abc.jpg');
  assert.equal(photoObjectPath('org1', 'job1', 'abc', 'image/webp'), 'org1/job-cards/job1/abc.webp');
});

test('storage: Supabase when the URL and service key are set; switched off otherwise; a folder only off Vercel', () => {
  assert.deepEqual(photoStorage({ NEXT_PUBLIC_SUPABASE_URL: 'https://x.supabase.co/', SUPABASE_SERVICE_ROLE_KEY: 'k' }), { kind: 'supabase', url: 'https://x.supabase.co', key: 'k', bucket: DEFAULT_PHOTO_BUCKET });
  assert.equal(DEFAULT_PHOTO_BUCKET, 'job-photos');
  assert.equal(photoStorage({ SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k', SUPABASE_STORAGE_BUCKET: 'other' })?.kind === 'supabase' && (photoStorage({ SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k', SUPABASE_STORAGE_BUCKET: 'other' }) as { bucket: string }).bucket, 'other');
  assert.equal(photoStorage({ NEXT_PUBLIC_SUPABASE_URL: 'https://x.supabase.co' }), null, 'no service key: off');
  assert.equal(photoStorage({ SUPABASE_URL: 'http://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' }), null, 'never plain http');
  assert.deepEqual(photoStorage({ PHOTO_STORAGE_DIR: '/tmp/p' }), { kind: 'folder', dir: '/tmp/p' });
  assert.equal(photoStorage({ PHOTO_STORAGE_DIR: '/tmp/p', VERCEL: '1' }), null, 'never a folder on Vercel');
  assert.equal(photoStorage({}), null);
});

test('object paths never climb out of the bucket', () => {
  assert.equal(isSafeObjectPath('org/job-cards/j/abc.jpg'), true);
  for (const bad of ['../etc/passwd', 'org/../x.jpg', '/abs.jpg', 'a//b.jpg', 'a b.jpg', '']) assert.equal(isSafeObjectPath(bad), false, bad);
});

test('the local stand-in stores, reads, never overwrites, and removes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'photos-'));
  try {
    const s = { kind: 'folder' as const, dir };
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
    await putPhoto(s, 'org/job-cards/j/a.jpg', bytes, 'image/jpeg');
    assert.deepEqual(await getPhoto(s, 'org/job-cards/j/a.jpg'), bytes);
    await assert.rejects(putPhoto(s, 'org/job-cards/j/a.jpg', bytes, 'image/jpeg'));
    await assert.rejects(putPhoto(s, '../escape.jpg', bytes, 'image/jpeg'));
    await deletePhoto(s, 'org/job-cards/j/a.jpg');
    assert.equal(await getPhoto(s, 'org/job-cards/j/a.jpg'), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Supabase is called with the service key on the server, to the private bucket, never upserting', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response(null, { status: 200 }); }) as typeof fetch;
  try {
    await putPhoto({ kind: 'supabase', url: 'https://x.supabase.co', key: 'secret', bucket: 'job-photos' }, 'org/job-cards/j/a.jpg', new Uint8Array([1]), 'image/jpeg');
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(calls[0]!.url, 'https://x.supabase.co/storage/v1/object/job-photos/org/job-cards/j/a.jpg');
  const h = calls[0]!.init.headers as Record<string, string>;
  assert.equal(h.Authorization, 'Bearer secret');
  assert.equal(h['x-upsert'], 'false');
});

// ── Who may do what, and where it shows ──────────────────────────────

test('adding photos is for Front Desk and the people working on the job; anyone on the job sees them', () => {
  const src = read('lib/actions/job-card-photos.ts');
  assert.match(src, /const ADD_PHOTOS = \['workshop\.job_card\.create', 'workshop\.inspection\.perform', 'workshop\.job\.work'\]/);
  assert.match(src, /seeJobCard\(jobCardId, 'uploadJobCardPhoto'\)/);
  assert.match(src, /sniffImage\(bytes\)/, 'the bytes are checked, not the file name');
  assert.match(src, /takenById: user\.id/, 'who took it');
  assert.match(src, /stage, slot, objectPath/, 'the stage it belongs to');
  assert.match(src, /removedAt: new Date\(\), removedById: user\.id/, 'removing keeps the record');
});

test('the staff photo route checks the Job Card; the portal route checks it is the customer’s own', () => {
  assert.match(read('app/api/job-cards/[id]/photos/[photoId]/route.ts'), /seeJobCard\(id, 'jobCardPhoto'\)/);
  const web = readRepo('apps/website/app/api/customer/job-cards/[id]/photos/[photoId]/route.ts');
  assert.match(web, /jobCard: \{ customerId: me\.id \}/);
  assert.match(web, /stage: \{ in: \[\.\.\.CUSTOMER_PHOTO_STAGES\] \}/);
  assert.match(web, /'Cache-Control': 'private/);
});

test('the Job Order is filled in by Front Desk or the MD, and locked once the vehicle has left', () => {
  const src = read('lib/actions/check-in.ts');
  assert.match(src, /authorizeOnJobCard\('workshop\.job_card\.create', jobCardId, 'checkIn\.save'\)/);
  assert.match(src, /authorizeOnJobCard\('workshop\.job_card\.create', jobCardId, 'checkIn\.sign'\)/);
  assert.match(src, /\['CHECKED_OUT', 'CANCELLED'\]\.includes\(job\.status\)/);
  assert.match(src, /checkInventory\(input\.inventory\)/);
  assert.match(src, /The customer signs in the box first\./);
  assert.match(src, /Choose the service consultant from the staff list\./);
});

test('the customer’s copy is emailed once, only to a real address, and shown in the portal only once signed', () => {
  const summary = read('lib/check-in/summary.ts');
  assert.match(summary, /^import 'server-only';/);
  assert.match(summary, /if \(!j\?\.checkIn \|\| j\.checkIn\.summarySentAt\) return false;/);
  assert.match(summary, /if \(!hasEmail\(j\.customer\.email\)\)/);
  assert.match(summary, /key: 'check_in_record'/);
  assert.match(summary, /data: \{ summarySentAt: new Date\(\) \}/);
  assert.match(read('lib/actions/check-in-form-handlers.ts'), /const sent = first \? await sendCheckInSummary/);
  assert.match(readRepo('apps/website/lib/customer-portal/check-in.ts'), /if \(!j \|\| !c\?\.completedAt\) return null;/);
});

test('the check-in sheet prints with the customer and service consultant signature lines', () => {
  const sheet = read('app/print/job-cards/[id]/check-in/page.tsx');
  assert.match(sheet, /label: 'Customer signature'/);
  assert.match(sheet, /label: 'Service consultant signature'/);
  assert.match(sheet, /documentTitle="Job Order: Vehicle Check-in"/);
});

test('the screen is tap to answer with Mark all present per section', () => {
  const form = read('components/CheckInForm.tsx');
  assert.match(form, />Mark all present</);
  assert.match(form, /role="radiogroup" aria-label="Fuel level"/);
  assert.match(form, /aria-pressed=\{on\}/);
  assert.match(read('components/JobCardPhotos.tsx'), /capture="environment"/);
});

test('the storage settings are names only, with the setup steps written down', () => {
  const env = readRepo('.env.example');
  assert.match(env, /^SUPABASE_SERVICE_ROLE_KEY=""$/m);
  assert.match(env, /^# SUPABASE_STORAGE_BUCKET="job-photos"$/m);
  const doc = readRepo('docs/PHOTO_STORAGE_SETUP.md');
  assert.match(doc, /\*\*Public bucket:\*\* \*\*off\*\*/);
  assert.match(doc, /2 MB/);
  assert.match(doc, /image\/jpeg, image\/png, image\/webp/);
});

test('the database changes are additive: new tables and one new column', () => {
  const schema = readRepo('packages/database/prisma/schema.prisma');
  assert.match(schema, /@@map\("job_card_check_ins"\)/);
  assert.match(schema, /@@map\("job_card_inventory_items"\)/);
  assert.match(schema, /@@map\("job_card_photos"\)/);
  assert.match(schema, /engineCapacity\s+String\?/);
});

test('the signed check-in goes on the free one-tap WhatsApp too: the record and the customer\'s portal link', async () => {
  const { checkInRecordMessage } = await import('../lib/whatsapp-messages');
  const text = checkInRecordMessage({ customerName: 'Ada Okafor', vehicle: { make: 'Toyota', model: 'Camry', plateNumber: 'EKY 482 KJ' }, jobNumber: 'JC-2026-000123', portalUrl: 'https://my.example.com/customer-portal/dashboard/services/jc/abc', workshop: { name: 'D\'Phoenix Autocare', phone: '0803 000 0000' } });
  assert.match(text, /^Hello Ada,/);
  assert.match(text, /Toyota Camry \(EKY 482 KJ\) under job card JC-2026-000123 is signed/);
  assert.match(text, /Your copy is in your client portal: https:\/\/my\.example\.com\//);
  const page = readFileSync(join(__dirname, '..', '..', 'app/(app)/workshop/job-cards/[id]/check-in/page.tsx'), 'utf8');
  assert.match(page, /const recordWhatsApp = done\s*\? customerWhatsAppUrl\(checkIn\.customer, checkInRecordMessage/);
  assert.match(page, /testId="check-in-whatsapp"/);
});

test('when photos are not set up, the health check names the missing settings (never a value)', () => {
  assert.deepEqual(photoStorageMissing({ SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' }), []);
  assert.deepEqual(photoStorageMissing({}), ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']);
  assert.deepEqual(photoStorageMissing({ NEXT_PUBLIC_SUPABASE_URL: 'https://x.supabase.co' }), ['SUPABASE_SERVICE_ROLE_KEY']);
  assert.deepEqual(photoStorageMissing({ SUPABASE_SERVICE_ROLE_KEY: 'secret-value' }), ['SUPABASE_URL']);
  assert.deepEqual(photoStorageMissing({ SUPABASE_URL: 'http://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' }), ['SUPABASE_URL (must start with https://)']);
  for (const env of [{ SUPABASE_SERVICE_ROLE_KEY: 'secret-value' }, { SUPABASE_URL: 'http://x.supabase.co' }]) {
    const text = JSON.stringify(photoStorageMissing(env));
    assert.ok(!text.includes('secret-value') && !text.includes('x.supabase.co'), 'names only');
  }
});
