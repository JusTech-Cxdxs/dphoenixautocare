/**
 * Inbox, not spam: every email template is checked for the things spam
 * filters punish (test words, shouting subjects, spammy phrases, emails that
 * are mostly links or pictures, no plain-text part, no contact details, no
 * reason for the email), and the sender module (Resend first, SMTP as the
 * fallback, one sender and reply-to from the environment) is checked too.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emailSamples, type EmailSample } from './email-fixtures';
import { htmlToText, CONTACT_MARKER, contactFooterHtml } from '../lib/email-templates/layout';
import { mailProvider, systemSender, senderDomain, resendPayload, sendViaResend, shouldFallBack, ResendError, unsubscribeHeaders, bareAddress } from '../lib/mail/outbound';

const ROOT = join(__dirname, '..', '..');

function rendered(s: EmailSample): { subject: string; html: string } {
  const r = s.render();
  return typeof r === 'string' ? { subject: s.subject ?? '', html: r } : { subject: r.subject ?? '', html: r.html };
}

/** Short words that are allowed in capitals (they are names, not shouting). */
const ACRONYMS = new Set(['VAT', 'VIN', 'PDF', 'TIN', 'SAP', 'NIN', 'CAC', 'OTP', 'GPS', 'ABS', 'SUV', 'LPG', 'CNG', 'FAQ', 'URL', 'IT', 'HR', 'MD', 'QC', 'PO', 'GRN', 'ID', 'KM', 'AC', 'EJO', 'LFSL', 'JC', 'VS', 'EST', 'INV', 'RCP', 'KJA', 'XY', 'NGN', 'LTD', 'PLC', 'RC', 'WCN', 'TOYOTA', 'LEXUS']);
const SPAMMY = /\b(click here|act now|free of charge|100% free|risk[- ]free|winner|congratulations|limited time|cash bonus|earn money|no obligation|dear friend|lowest price|best price)\b|\$\$|!!/i;

test('templates: no test words, no shouting, no spam phrases', () => {
  for (const s of emailSamples()) {
    const { subject, html } = rendered(s);
    const text = htmlToText(html);
    const where = s.name;
    for (const t of [subject, text]) {
      assert.doesNotMatch(t, /\bdemo\b|\bdummy\b|\blorem\b/i, `${where}: test wording in a real email`);
      assert.doesNotMatch(t, SPAMMY, `${where}: spam phrase`);
    }
    // "Priority: Urgent" is a fair detail in the body; in a subject it is a spam signal.
    assert.doesNotMatch(subject, /\burgent|\bimportant\b|\baction required\b/i, `${where}: alarm word in the subject`);
    // Reference numbers (JC-2026-000123, SUP-…) are codes, not shouting.
    const words = subject.replace(/\b[A-Z]{2,}-[A-Z0-9-]+/g, '');
    const letters = words.replace(/[^A-Za-z]/g, '');
    if (letters.length) assert.ok(letters.replace(/[^A-Z]/g, '').length / letters.length < 0.4, `${where}: subject mostly in capitals (${subject})`);
    const shouting = (words.match(/\b[A-Z]{3,}\b/g) ?? []).filter((w) => !ACRONYMS.has(w));
    assert.deepEqual(shouting, [], `${where}: shouting words in the subject`);
  }
});

test('templates: real text, few links, no picture-only email', () => {
  for (const s of emailSamples()) {
    const { html } = rendered(s);
    const text = htmlToText(html);
    const where = s.name;
    const words = text.split(/\s+/).filter((w) => /[A-Za-z]{2,}/.test(w)).length;
    const links = new Set([...html.matchAll(/href="(https?:[^"]+)"/g)].map((m) => m[1]));
    const images = (html.match(/<img\b/gi) ?? []).length;
    assert.ok(words >= 30, `${where}: only ${words} words of text`);
    assert.ok(links.size <= 6, `${where}: ${links.size} different links`);
    assert.ok(words / Math.max(1, links.size) >= 10, `${where}: more link than text`);
    assert.ok(images <= 1, `${where}: ${images} images (the logo is the only one)`);
    assert.match(html, /alt="[^"]+"/, `${where}: the logo has alt text`);
    // Who it is from and why the reader got it, every time.
    assert.match(text, /You are receiving this|This email was sent by|you received this|You received this|because/i, `${where}: reason line`);
    // A contact line, or the marker the sender fills from Settings → Organisation.
    assert.ok(html.includes(CONTACT_MARKER) || /ejo-muted" style="margin: 0 0 2px 0;[^"]*">[^<]*·?/.test(html), `${where}: contact details`);
  }
});

test('the contact line is filled in, and an empty one leaves nothing behind', () => {
  assert.equal(contactFooterHtml(null), '');
  assert.equal(contactFooterHtml({ address: ' ', phones: [], email: null }), '');
  const line = contactFooterHtml({ address: '1 Example Road, Lagos', phones: ['+234 800 000 0000', ''], email: 'hello@example.com' });
  assert.match(line, /1 Example Road, Lagos · \+234 800 000 0000 · hello@example\.com/);
  assert.match(contactFooterHtml({ address: 'A & B <Road>' }), /A &amp; B &lt;Road&gt;/, 'escaped');
  const out = rendered(emailSamples().find((s) => s.name === 'staff-job-card-approved')!).html;
  const filled = out.replace(CONTACT_MARKER, line);
  assert.match(htmlToText(filled), /1 Example Road, Lagos · \+234 800 000 0000 · hello@example\.com/);
});

test('sender: Resend when its key is set, SMTP otherwise, one sender and reply-to', () => {
  assert.equal(mailProvider({}), 'none');
  assert.equal(mailProvider({ SMTP_HOST: 'smtp.resend.com' }), 'smtp');
  assert.equal(mailProvider({ RESEND_API_KEY: 'k', SMTP_HOST: 'smtp.example.com' }), 'resend');
  const env = { EMAIL_FROM: "D'phoenix Autocare <no-reply@example.com>", EMAIL_REPLY_TO: 'david@example.com', SMTP_FROM: 'Old <old@example.org>' };
  assert.deepEqual(systemSender(env), { from: "D'phoenix Autocare <no-reply@example.com>", replyTo: 'david@example.com' });
  assert.deepEqual(systemSender({ SMTP_FROM: 'Old <old@example.org>' }), { from: 'Old <old@example.org>' }, 'SMTP_FROM still works');
  assert.deepEqual(systemSender({ EMAIL_REPLY_TO: 'not an address' }), { from: 'EJO 100 <no-reply@example.com>' }, 'a bad reply-to is dropped');
  assert.equal(senderDomain(env), 'example.com');
  assert.equal(bareAddress('Name <a@b.co>'), 'a@b.co');
  assert.deepEqual(unsubscribeHeaders('https://my.example.com/customer-portal/dashboard/profile', env), { 'List-Unsubscribe': '<https://my.example.com/customer-portal/dashboard/profile>, <mailto:david@example.com?subject=unsubscribe>' });
  assert.deepEqual(unsubscribeHeaders('https://x.example.com/p', {}), { 'List-Unsubscribe': '<https://x.example.com/p>' });
});

test('sender: the Resend request carries both parts, the reply-to and attachments', async () => {
  const env = { RESEND_API_KEY: 're_secret_value', EMAIL_FROM: "D'phoenix Autocare <no-reply@example.com>", EMAIL_REPLY_TO: 'david@example.com' };
  const msg = { to: 'a@example.com, b@example.com', bcc: ['c@example.com'], subject: 'Your invoice', html: '<p>Hi</p>', text: 'Hi', headers: { 'X-Entity-Ref-ID': '1' }, attachments: [{ filename: 'invoice.pdf', content: Buffer.from('pdf'), contentType: 'application/pdf' }] };
  const body = resendPayload(msg, env);
  assert.deepEqual(body, {
    from: "D'phoenix Autocare <no-reply@example.com>", to: ['a@example.com', 'b@example.com'], bcc: ['c@example.com'], reply_to: 'david@example.com',
    subject: 'Your invoice', html: '<p>Hi</p>', text: 'Hi', headers: { 'X-Entity-Ref-ID': '1' },
    attachments: [{ filename: 'invoice.pdf', content: Buffer.from('pdf').toString('base64'), content_type: 'application/pdf' }],
  });
  let seen: { url: string; init: RequestInit } | null = null;
  const ok = (async (url: string, init: RequestInit) => { seen = { url, init }; return new Response(JSON.stringify({ id: 'msg_1' }), { status: 200 }); }) as unknown as typeof fetch;
  assert.deepEqual(await sendViaResend(msg, env, ok), { id: 'msg_1' });
  assert.equal(seen!.url, 'https://api.resend.com/emails');
  assert.equal((seen!.init.headers as Record<string, string>).Authorization, 'Bearer re_secret_value');
  const refused = (async () => new Response(JSON.stringify({ message: 'API key re_secret_value is invalid' }), { status: 403 })) as unknown as typeof fetch;
  await assert.rejects(sendViaResend(msg, env, refused), (e: unknown) => e instanceof ResendError && e.status === 403 && !e.message.includes('re_secret_value'));
  const down = (async () => { throw new Error('ECONNRESET'); }) as unknown as typeof fetch;
  await assert.rejects(sendViaResend(msg, env, down), (e: unknown) => e instanceof ResendError && e.status === 0);
});

test('sender: falls back to SMTP only when SMTP is set and Resend itself failed', () => {
  const smtp = { SMTP_HOST: 'smtp.example.com' };
  assert.equal(shouldFallBack(new ResendError('down', 0), smtp), true);
  assert.equal(shouldFallBack(new ResendError('server', 503), smtp), true);
  assert.equal(shouldFallBack(new ResendError('domain not verified', 403), smtp), true);
  assert.equal(shouldFallBack(new ResendError('too many', 429), smtp), true);
  assert.equal(shouldFallBack(new ResendError('bad address', 422), smtp), false, 'a bad recipient fails the same everywhere');
  assert.equal(shouldFallBack(new ResendError('down', 0), {}), false, 'no SMTP: the failure is reported');
});

test('both apps keep identical copies of the sender module', () => {
  const portal = readFileSync(join(ROOT, 'lib', 'mail', 'outbound.ts'), 'utf8');
  const site = readFileSync(join(ROOT, '..', 'website', 'lib', 'mail', 'outbound.ts'), 'utf8');
  assert.equal(site, portal, 'apps/website/lib/mail/outbound.ts must match apps/portal/lib/mail/outbound.ts');
});

test('the system sender is never hard-coded to a vercel.app address', () => {
  for (const f of ['lib/email.ts', 'lib/mail/outbound.ts', 'lib/portal-url.ts', '../website/lib/email.ts', '../website/lib/site-urls.ts']) {
    assert.doesNotMatch(readFileSync(join(ROOT, f), 'utf8'), /vercel\.app/, f);
  }
});
