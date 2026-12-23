/**
 * A message to a company customer is written to its contact person ("Dear Engr Lawal,"), not to the company's name.
 * Every place that builds a customer message takes the names from addressee(); none writes customer.fullName into
 * a greeting itself. Reads the source.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const PORTAL = join(__dirname, '..', '..', '..', '..', 'apps', 'portal');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next' || name === '.test-out' || name === 'e2e' || name === 'tests') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

test('no message to a customer builds its own greeting names: they come from addressee()', () => {
  const offenders: string[] = [];
  for (const root of ['lib', 'app']) {
    for (const f of walk(join(PORTAL, root))) {
      const src = readFileSync(f, 'utf8');
      if (/customerOrganisation: [A-Za-z0-9_.?!]+\.customerType === 'ORGANIZATION'/.test(src) && !/o\.to \?\?/.test(src)) offenders.push(f.slice(PORTAL.length + 1));
    }
  }
  assert.deepEqual(offenders, [], 'these build a greeting from the company name: use `...(await addressee(customer))`');
});

test('addressee: a company is written to by its fleet or transport contact, else its first contact, else its own name', () => {
  const src = readFileSync(join(PORTAL, 'lib', 'addressee.ts'), 'utf8');
  assert.match(src, /fleet\|transport\|logistic/);
  assert.match(src, /customerContact\.findMany/);
  assert.match(src, /customerOrganisation: true/, 'a company with no contact person is greeted by its name');
});

test('the WhatsApp greeting follows the addressee over the old organisation flag', () => {
  const src = readFileSync(join(PORTAL, 'lib', 'whatsapp-messages.ts'), 'utf8');
  assert.doesNotMatch(src, /o\.organisation \|\| o\.customerOrganisation/);
  assert.match(src, /o\.customerOrganisation \?\? o\.organisation/);
});
