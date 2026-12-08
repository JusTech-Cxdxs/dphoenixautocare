/**
 * The demo never sends a real email or WhatsApp message
 * (lib/mail/withhold-rule.ts): not to its people or customers, not to any
 * .example address, not while the demo organisation is the one acting; a
 * withheld message is never counted as sent, and the platform owner never
 * gets a blind copy of the demo's mail.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EmailWithheldError, WITHHELD_MESSAGE, deliverableRecipients, isEmailWithheld, onExampleDomain, recipientsOf, unlessWithheld } from '../lib/mail/withhold-rule';

const ROOT = join(__dirname, '..', '..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');

test('.example addresses are never delivered; real ones are', () => {
  assert.equal(onExampleDomain('workshop-manager@demo.dphoenix.example'), true);
  assert.equal(onExampleDomain('Someone@Fleet.EXAMPLE'), true);
  assert.equal(onExampleDomain('a@example'), true);
  assert.equal(onExampleDomain('md@dphoenixautocare.com'), false);
  assert.equal(onExampleDomain('person@e2e.test'), false);
  assert.equal(onExampleDomain('someone@example.com'), false);
  assert.equal(onExampleDomain('x@notexample'), false);
});

test('recipients: the demo’s people and .example addresses are withheld, the rest sent; nothing while the demo acts', () => {
  assert.deepEqual(recipientsOf(' A@x.com; b@y.com , '), ['a@x.com', 'b@y.com']);
  const demo = new Set(['customer@real-looking.com']);
  assert.deepEqual(deliverableRecipients(['md@real.com', 'cso@demo.dphoenix.example', 'customer@real-looking.com'], demo, false), { send: ['md@real.com'], withheld: ['cso@demo.dphoenix.example', 'customer@real-looking.com'] });
  assert.deepEqual(deliverableRecipients(['md@real.com'], new Set(), true), { send: [], withheld: ['md@real.com'] });
  assert.deepEqual(deliverableRecipients(['md@real.com'], new Set(), false), { send: ['md@real.com'], withheld: [] });
});

test('a withheld email is an error the callers treat as "not sent"; sign-in link senders pass it over quietly', () => {
  const e = new EmailWithheldError();
  assert.equal(e.message, WITHHELD_MESSAGE);
  assert.equal(isEmailWithheld(e), true);
  assert.equal(isEmailWithheld(new Error('SMTP down')), false);
  assert.doesNotThrow(() => unlessWithheld(e));
  assert.throws(() => unlessWithheld(new Error('SMTP down')), /SMTP down/);
});

test('the one email sender applies the rule before sending, and never copies the demo’s mail to the observer', () => {
  const s = src('lib/email.ts');
  assert.match(s, /const \{ send, withheld \} = await demoFilter\(to\);\s*if \(!send\.length\) throw new EmailWithheldError\(\);/);
  assert.match(s, /options\.observer === false \|\| withheld\.length \? \[\]/);
  assert.match(s, /to: deliverTo,/);
  const demo = src('lib/demo/demo-organisations.ts');
  // Detected as the demo console does: marked isDemo, never the real organisation's slug.
  assert.match(demo, /isDemo: true, NOT: \{ slug: REAL_ORG_SLUG \}/);
  assert.match(demo, /currentAuditActor\(\)/);
});

test('Better Auth mails, support mailboxes, personal mail and WhatsApp follow the rule', () => {
  assert.equal((src('lib/auth.ts').match(/\.catch\(unlessWithheld\)/g) ?? []).length, 2);
  assert.match(src('lib/support/server.ts'), /if \(await isDemoOrganisation\(o\.organisationId\)\.catch\(\(\) => false\)\) throw new EmailWithheldError\(\);/);
  assert.match(src('lib/actions/mail.ts'), /it never sends real email/);
  const wa = src('lib/whatsapp/send.ts');
  assert.match(wa, /if \(await isDemoOrganisation\(o\.organisationId\)\.catch\(\(\) => false\)\) \{\s*await record\(\{[^}]*status: 'SKIPPED'/);
  assert.match(src('lib/log.ts'), /EmailWithheldError/);
});
