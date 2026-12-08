import nodemailer, { type Transporter } from 'nodemailer';
import { htmlToText, CONTACT_MARKER, contactFooterHtml } from './email-templates/layout';
import { mailProvider, sendViaResend, shouldFallBack, SMTP_TIMEOUTS, systemSender, type OutboundMessage } from './mail/outbound';
import { organisationContact } from './mail/org-contact';
import { EmailWithheldError, deliverableRecipients, recipientsOf } from './mail/withhold-rule';

export { EmailWithheldError, isEmailWithheld } from './mail/withhold-rule';

/**
 * The one outbound-email helper for the system's automatic emails. Nothing is
 * hard-coded: lib/mail/outbound.ts picks Resend (RESEND_API_KEY) or SMTP
 * (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD or SMTP_PASS), with SMTP as
 * the fallback when both are set. Sender: EMAIL_FROM (or SMTP_FROM);
 * replies: EMAIL_REPLY_TO.
 */
let transporter: Transporter | null = null;

function smtp(): Transporter {
  transporter ??= nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT ?? 587),
    secure: Number(process.env.SMTP_PORT) === 465,
    auth: process.env.SMTP_USER
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD ?? process.env.SMTP_PASS }
      : undefined,
    // Fails in seconds when the mail server cannot be reached (nodemailer waits 2 minutes by default).
    ...SMTP_TIMEOUTS,
  });
  return transporter;
}

async function sendBySmtp(msg: OutboundMessage): Promise<void> {
  const { from, replyTo } = systemSender();
  await smtp().sendMail({ from, ...(replyTo ? { replyTo } : {}), to: msg.to, ...(msg.bcc?.length ? { bcc: msg.bcc } : {}), subject: msg.subject, html: msg.html, text: msg.text, headers: msg.headers, attachments: msg.attachments });
}

/** Resend first when configured; SMTP when it is the only option or Resend is down. */
export async function deliver(msg: OutboundMessage): Promise<void> {
  const provider = mailProvider();
  if (provider === 'resend') {
    try {
      await sendViaResend(msg);
      return;
    } catch (err) {
      if (!shouldFallBack(err)) throw err;
      // eslint-disable-next-line no-console
      console.warn(JSON.stringify({ level: 'warn', at: 'email', message: 'Resend failed; sent by SMTP instead.', reason: err instanceof Error ? err.message : 'unknown' }));
    }
  }
  await sendBySmtp(msg);
}

/** Fills the footer's contact line from Settings → Organisation when the template left it open. */
export async function withContactLine(html: string): Promise<string> {
  if (!html.includes(CONTACT_MARKER)) return html;
  const line = contactFooterHtml(await organisationContact());
  return html.replace(CONTACT_MARKER, line);
}

export type EmailAttachment = {
  filename: string;
  content: Buffer;
  contentType?: string;
};

export type SendEmailOptions = {
  /** Plain-text part. Derived from the HTML when omitted. */
  text?: string;
  /** Extra headers, e.g. List-Unsubscribe on announcement emails. */
  headers?: Record<string, string>;
  /** false: never copied to the observer (sign-in links, password and account emails). */
  observer?: boolean;
};

/**
 * Sends one email as multipart/alternative (HTML and plain text), so
 * text-only clients and spam filters both get a proper version.
 */
/** Raised when there is no address to send to: a customer brought in from SAP or an old spreadsheet without an email. */
export class NoEmailAddressError extends Error {
  constructor() {
    super('This customer has no email address on file. Add one on their customer page, or reach them by phone.');
    this.name = 'NoEmailAddressError';
  }
}

/**
 * Sends one email. A missing address (a customer with no email on file) is
 * refused with NoEmailAddressError rather than skipped, so every caller's
 * existing "could not be sent" path runs and nothing is recorded as sent.
 */
export async function sendEmail(to: string | null | undefined, subject: string, html: string, attachments?: EmailAttachment[], options: SendEmailOptions = {}) {
  if (!to || !to.trim()) throw new NoEmailAddressError();
  // A reserved placeholder (a staff record without a login, an erased account): never sent.
  if (to.split(',').every((t) => /\.invalid$/i.test(t.trim()))) return;
  // The demo never sends real email (lib/mail/withhold-rule.ts): its people,
  // its customers, .example addresses, and anything while the demo is acting.
  // Withheld is not sent: the caller's "could not be sent" path runs.
  const { send, withheld } = await demoFilter(to);
  if (!send.length) throw new EmailWithheldError();
  const deliverTo = withheld.length ? send.join(', ') : to;
  // The observer copy is for staff workflow mail only: never sign-in links or
  // account emails (observer: false), never mail to customers or outsiders,
  // and never a copy of the demo's mail.
  const watch = options.observer === false || withheld.length ? [] : await staffOnly(deliverTo).then((ok) => (ok ? observerCopies(deliverTo) : [])).catch(() => []);
  const body = await withContactLine(html);
  await deliver({
    to: deliverTo,
    ...(watch.length ? { bcc: watch } : {}),
    subject,
    html: body,
    text: options.text ?? htmlToText(body),
    headers: options.headers,
    attachments,
  });
}

/** The recipients split into those that may be sent to and the demo's (never sent). */
async function demoFilter(to: string): Promise<{ send: string[]; withheld: string[] }> {
  const list = recipientsOf(to);
  try {
    const { demoAddresses, demoIsActing } = await import('./demo/demo-organisations');
    const [people, acting] = await Promise.all([demoAddresses(list), demoIsActing()]);
    return deliverableRecipients(list, people, acting);
  } catch {
    // The database could not say: the .example rule still holds.
    return deliverableRecipients(list, new Set(), false);
  }
}

/** Every recipient is an active staff account (so the copy never carries a customer's mail). */
async function staffOnly(to: string): Promise<boolean> {
  const list = to.toLowerCase().split(/[,;]/).map((x) => x.trim()).filter(Boolean);
  if (!list.length) return false;
  const { prisma } = await import('@ejo/database');
  const n = await prisma.user.count({ where: { email: { in: list, mode: 'insensitive' }, isActive: true, accountType: 'EMPLOYEE' } });
  return n === list.length;
}

/**
 * While the platform is being tested and handed over, the platform owner gets
 * a blind copy of every staff workflow email the portal sends — the real recipients (the
 * people whose role the step needs) still get theirs, and never see the copy.
 * MAIL_OBSERVER_BCC: a comma-separated list of addresses, or "off" to stop
 * (set it to off at go-live). Unset: the platform owner (PLATFORM_OWNER_EMAIL).
 */
export function observerCopies(to: string, env: Record<string, string | undefined> = process.env): string[] {
  const raw = (env.MAIL_OBSERVER_BCC ?? '').trim();
  if (raw.toLowerCase() === 'off') return [];
  const list = (raw || env.PLATFORM_OWNER_EMAIL || '').split(',').map((x) => x.trim().toLowerCase()).filter((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
  const already = to.toLowerCase().split(/[,;]/).map((x) => x.trim());
  return [...new Set(list)].filter((x) => !already.includes(x)).slice(0, 5);
}
