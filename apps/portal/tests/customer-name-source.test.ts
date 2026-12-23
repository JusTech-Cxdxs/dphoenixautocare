import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { greeting } from '../lib/email-templates/layout';
import { vehicleTag, staffVehicle } from '@ejo/utils/vehicle-ref';

/**
 * Phase 2: a customer's name is written in one place (customerName in packages/utils), so a title is never
 * hand-joined to a name and a private customer's name never reaches a staff screen raw. These tests read the source.
 */
const ROOT = join(__dirname, '..', '..', '..', '..'); // .test-out/tests -> apps/portal
const PORTAL = join(ROOT);

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (['node_modules', '.next', '.test-out', 'tests', 'e2e', 'test-results', 'prisma'].includes(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}
const sources = ['app', 'lib', 'components'].flatMap((d) => files(join(PORTAL, 'apps', 'portal', d)));
const rel = (p: string) => relative(join(PORTAL, 'apps', 'portal'), p).replace(/\\/g, '/');

test('no source joins a title and a name by hand', () => {
  const offenders: string[] = [];
  const hand = [/\$\{[\w.?!]*\.title\}\s*\$\{[\w.?!]*\.fullName\}/, /\.title\s*\+\s*['"` ]+\s*\+?\s*[\w.?!]*\.fullName/, /\[[\w.?!]*\.title,\s*[\w.?!]*\.fullName\]\s*\.filter/];
  for (const f of sources) {
    const text = readFileSync(f, 'utf8');
    if (hand.some((r) => r.test(text))) offenders.push(rel(f));
  }
  assert.deepEqual(offenders, []);
});

test('no screen, print page or component writes customer.fullName raw', () => {
  // Forms that edit the name itself, and the typed values of a form, are the only places the raw field is read.
  // The two Job Card pages also write the message a colleague sends to the customer on WhatsApp: that one carries the real name (and title) on purpose,
  // and the job record is masked by getJobCard for a person who may not see a private customer, so they get the private label and no phone.
  const allowed = new Set(['components/CheckInForm.tsx', 'components/crm/EditCustomerForm.tsx', 'components/crm/CustomerFields.tsx', 'app/(app)/workshop/job-cards/[id]/check-in/page.tsx', 'app/(app)/workshop/job-cards/[id]/page.tsx']);
  const offenders: string[] = [];
  for (const f of sources) {
    const r = rel(f);
    if (!(r.startsWith('app/') || r.startsWith('components/')) || allowed.has(r)) continue;
    const text = readFileSync(f, 'utf8');
    if (/\bcustomer\??\.fullName\b/.test(text)) offenders.push(r);
  }
  assert.deepEqual(offenders, [], 'write the name with customerName(c, reveal)');
});

test('text kept for staff (details lines, intros) uses the private label, never the real name', () => {
  const offenders: string[] = [];
  for (const f of sources) {
    const r = rel(f);
    if (!r.startsWith('lib/')) continue;
    const text = readFileSync(f, 'utf8');
    if (/\['Customer',\s*[\w.?!]*\.fullName\]/.test(text)) offenders.push(`${r}: details line`);
    // A "customerName:" given to a template with no title beside it is a staff-facing name and must not be the raw field.
    for (const m of text.matchAll(/customerName:\s*([\w.?!]+)\.fullName\b(?!,\s*customerTitle)/g)) {
      const around = text.slice(Math.max(0, m.index! - 40), m.index! + 120);
      if (!/(customerTitle|titledName)/.test(around)) offenders.push(`${r}: ${m[0]}`);
    }
  }
  // The few customer-facing builders that have no greeting of their own carry the real name on purpose.
  const allowed = [/lib\/actions\/vehicle-service-estimate\.ts: customerName: estimate\.vehicleService\.customer\.fullName/, /lib\/actions\/support\.ts/, /lib\/support\//, /lib\/privacy\/pack-server\.ts: customerName: customer\.fullName/];
  assert.deepEqual(offenders.filter((o) => !allowed.some((a) => a.test(o))), []);
});

test('an email opens "Dear Chief Okafor," with a title and "Hello Tolani," without', () => {
  assert.match(String(greeting('Chiedu Okafor', 'Chief')), /Dear Chief Okafor,/);
  assert.match(String(greeting('Tolani Adeyemi', null)), /Hello Tolani,/);
  assert.match(String(greeting('Dangote Transport', null, true)), /Hello Dangote Transport,/);
  assert.match(String(greeting(null, null)), /Hello,/);
});

test('every customer-facing email template greets with the title', () => {
  const dir = join(PORTAL, 'apps', 'portal', 'lib', 'email-templates');
  for (const name of readdirSync(dir)) {
    if (!/^customer-.*\.ts$/.test(name)) continue;
    const text = readFileSync(join(dir, name), 'utf8');
    if (text.includes('greeting(o.customerName')) assert.match(text, /greeting\(o\.customerName, o\.customerTitle/, name);
  }
});

test('vehicleTag shows the plate, else the workshop number; a private plate shows the number', () => {
  const v = { plateNumber: 'ABC123DE', workshopNumber: 'DPX-V-0004', isPrivate: false };
  assert.equal(vehicleTag(v, false), 'ABC123DE');
  assert.equal(vehicleTag({ ...v, plateNumber: null }, false), 'DPX-V-0004');
  assert.equal(vehicleTag({ ...v, isPrivate: true }, false), 'DPX-V-0004');
  assert.equal(vehicleTag({ ...v, isPrivate: true }, true), 'ABC123DE');
  assert.equal(vehicleTag({ plateNumber: null, workshopNumber: null, isPrivate: false }, false), null);
  assert.equal(vehicleTag(null, true), null);
  assert.equal(staffVehicle({ ...v, isPrivate: true }).plateNumber, 'DPX-V-0004');
});
