/**
 * The customer website never sends the demo's email or WhatsApp
 * (lib/mail/withhold-rule.ts, the same rule as the staff portal's), and
 * chooses its organisation by its slug only — never by name.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deliverableRecipients, onExampleDomain } from '../lib/mail/withhold-rule';
import { soleSiteOrganisation } from '../lib/site-organisation-rule';

const ROOT = join(__dirname, '..', '..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');

test('the same rule as the staff portal', () => {
  const strip = (s: string) => s.replace(/\/\*\*[\s\S]*?\*\//, '');
  assert.equal(strip(src('lib/mail/withhold-rule.ts')), strip(src('../portal/lib/mail/withhold-rule.ts')));
  assert.equal(onExampleDomain('customer@demo.dphoenix.example'), true);
  assert.deepEqual(deliverableRecipients(['a@real.com'], new Set(), true).send, []);
});

test('the website’s sender, password resets and WhatsApp follow the rule', () => {
  const email = src('lib/email.ts');
  assert.match(email, /if \(!plan\.send\.length\) throw new EmailWithheldError\(\);/);
  assert.match(src('lib/auth-customer.ts'), /sendEmail\(customer\.email, subject, html\)\.catch\(unlessWithheld\)/);
  assert.match(src('lib/whatsapp.ts'), /isDemoOrganisation\(o\.organisationId\)/);
  assert.match(src('lib/demo-organisations.ts'), /isDemo: true, NOT: \{ slug: REAL_ORG_SLUG \}/);
});

test('the site organisation: the slug only when set; unset, only a sole non-demo organisation; never by name', () => {
  const s = src('lib/enyo/settings.ts');
  assert.doesNotMatch(s, /name: \{ in: names \}/);
  assert.match(s, /soleSiteOrganisation\(all\)/);
  const real = { id: 'r', name: "D'Phoenix Autocare", slug: 'dphoenix-autocare', isDemo: false };
  const demo = { id: 'd', name: "D'Phoenix Autocare", slug: 'dphoenix-demo', isDemo: true };
  assert.deepEqual(soleSiteOrganisation([real]), { id: 'r', name: "D'Phoenix Autocare" });
  assert.deepEqual(soleSiteOrganisation([real, demo]), { id: 'r', name: "D'Phoenix Autocare" });
  assert.equal(soleSiteOrganisation([real, { ...real, id: 'r2', slug: 'other' }]), null);
  assert.equal(soleSiteOrganisation([demo]), null);
  assert.equal(soleSiteOrganisation([]), null);
});
