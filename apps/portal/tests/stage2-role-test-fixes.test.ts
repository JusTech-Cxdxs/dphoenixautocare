/**
 * Stage 2 fixes from testing each role at each screen size: check-in times in
 * Lagos time, a signed check-in keeps its photos fixed, the desktop name
 * search stays on the screen, whole words on phone buttons, and "No plate"
 * for a vehicle without one.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

test('check-in times are shown in Lagos time (the server runs on UTC)', () => {
  for (const f of [
    'app/(app)/workshop/job-cards/[id]/page.tsx',
    'app/(app)/workshop/job-cards/[id]/check-in/page.tsx',
    'components/CheckInSummary.tsx',
    'components/JobCardPhotos.tsx',
    '../website/components/customer/CheckInRecord.tsx',
  ]) {
    for (const line of read(f).split('\n').filter((l) => l.includes("toLocaleString('en-GB'") && l.includes('hour'))) {
      assert.match(line, /timeZone: 'Africa\/Lagos'/, `${f}: ${line.trim()}`);
    }
  }
});

test('a signed check-in keeps its photos: only the person filling it in adds them, and only before the signature', () => {
  const action = read('lib/actions/job-card-photos.ts');
  const rule = action.slice(action.indexOf("if (stage === 'CHECK_IN')"));
  assert.match(rule, /allows\('workshop\.job_card\.create', r\.rec\)/, 'a technician cannot add check-in photos');
  assert.match(rule, /signed\?\.completedAt\) throw new PhotoError\('The check-in is signed, so its photos are fixed/);
  const page = read('app/(app)/workshop/job-cards/[id]/check-in/page.tsx');
  assert.match(page, /canAdd=\{photoData\.canAdd && editing && !done\}/);
  assert.match(page, /photosReady=\{photoData\.canAdd && photoData\.storageReady && !done\}/);
});

test('the desktop name search keeps its whole panel (search box and list) on the screen', () => {
  const src = read('components/SelectSearch.tsx');
  assert.match(src, /maxHeight: box\.maxH, \.\.\.\(box\.up/, 'the panel, not only the list, is limited');
  assert.match(src, /className="relative min-h-0 flex-1 overflow-y-auto py-1"/, 'the list takes what is left');
  assert.match(src, /className="shrink-0 border-b/, 'the search box never shrinks');
});

test('phone buttons keep whole words on one line', () => {
  assert.match(read('components/CheckInForm.tsx'), /justify-center whitespace-nowrap rounded-full border px-3/);
  assert.match(read('components/JobCardPhotos.tsx'), /min-h-10 shrink-0 items-center gap-1\.5 whitespace-nowrap/);
});

test('a vehicle without a plate reads "No plate"', () => {
  assert.match(read('components/CustomerVehiclePicker.tsx'), /v\.plateNumber \|\| v\.chassisNumber \|\| 'No plate'/);
  assert.match(read('app/(app)/workshop/job-cards/[id]/check-in/page.tsx'), /checkIn\.vehicle\.plateNumber \|\| 'No plate'/);
});

test('the check-in says that a changed address or phone updates the customer record', () => {
  assert.match(read('components/CheckInForm.tsx'), /A changed address or phone number here also updates the customer’s record\./);
});
