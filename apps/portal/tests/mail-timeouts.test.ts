/**
 * An unreachable mail server never holds up a save: every SMTP transport
 * and the Resend call give up after about 10 seconds (nodemailer would wait
 * 2 minutes, past the server's own time limit), so the record is saved and
 * the email is simply reported as not sent.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAIL_TIMEOUT_MS, SMTP_TIMEOUTS } from '../lib/mail/outbound';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

test('the timeouts are about 10 seconds, for every SMTP step', () => {
  assert.equal(MAIL_TIMEOUT_MS, 10_000);
  assert.deepEqual(SMTP_TIMEOUTS, { connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 10_000 });
});

test('both apps\' SMTP transports use them, and Resend gives up at the same time', () => {
  for (const p of ['lib/email.ts', '../website/lib/email.ts']) {
    const src = read(p);
    const transport = src.slice(src.indexOf('nodemailer.createTransport({'), src.indexOf('});', src.indexOf('nodemailer.createTransport({')));
    assert.match(transport, /\.\.\.SMTP_TIMEOUTS,/, `${p}: the transport sets connection, greeting and socket timeouts`);
  }
  for (const p of ['lib/mail/outbound.ts', '../website/lib/mail/outbound.ts']) {
    const src = read(p);
    assert.match(src, /setTimeout\(\(\) => controller\.abort\(\), MAIL_TIMEOUT_MS\)/, `${p}: Resend is cut off at MAIL_TIMEOUT_MS`);
    assert.doesNotMatch(src, /controller\.abort\(\), 20_000/);
  }
  // The mailbox transport (Mail) already had its own timeouts.
  assert.match(read('lib/mail/transport.ts'), /connectionTimeout: 10_000,/);
});
