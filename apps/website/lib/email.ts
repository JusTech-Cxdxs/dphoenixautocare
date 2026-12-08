import { siteConfig } from './site-config';
import nodemailer, { type Transporter } from 'nodemailer';
import { htmlToText, CONTACT_MARKER, contactFooterHtml, type BranchContact } from './email-templates/layout';
import { mailProvider, sendViaResend, shouldFallBack, SMTP_TIMEOUTS, systemSender, type OutboundMessage } from './mail/outbound';
import { EmailWithheldError, deliverableRecipients, recipientsOf } from './mail/withhold-rule';

export { EmailWithheldError, isEmailWithheld, unlessWithheld } from './mail/withhold-rule';

/**
 * Outbound email for the website (customer portal: password reset, support,
 * estimate answers). Mirrors apps/portal/lib/email.ts: the two apps are
 * separate deployments and never import from each other. Same environment
 * names as the portal: RESEND_API_KEY, EMAIL_FROM, EMAIL_REPLY_TO, and the
 * SMTP_* fallback (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD or SMTP_PASS).
 */
let transporter: Transporter | null = null;

function getTransporter(): Transporter {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT ?? 587),
      secure: Number(process.env.SMTP_PORT) === 465,
      auth: process.env.SMTP_USER
        ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD ?? process.env.SMTP_PASS }
        : undefined,
      // Fails in seconds when the mail server cannot be reached (nodemailer waits 2 minutes by default).
      ...SMTP_TIMEOUTS,
    });
  }
  return transporter;
}

async function deliver(msg: OutboundMessage): Promise<void> {
  if (mailProvider() === 'resend') {
    try {
      await sendViaResend(msg);
      return;
    } catch (err) {
      if (!shouldFallBack(err)) throw err;
      // eslint-disable-next-line no-console
      console.warn(JSON.stringify({ level: 'warn', at: 'email', message: 'Resend failed; sent by SMTP instead.', reason: err instanceof Error ? err.message : 'unknown' }));
    }
  }
  const { from, replyTo } = systemSender(process.env, siteConfig.organisationName);
  await getTransporter().sendMail({ from, ...(replyTo ? { replyTo } : {}), to: msg.to, subject: msg.subject, html: msg.html, text: msg.text, headers: msg.headers });
}

let memo: { at: number; value: BranchContact | null } | null = null;

/** The organisation's contact line from Settings → Organisation (five minutes' memory). */
async function organisationContact(): Promise<BranchContact | null> {
  if (memo && Date.now() - memo.at < 5 * 60_000) return memo.value;
  try {
    const { siteOrganisation } = await import('./enyo/settings');
    const { prisma } = await import('@ejo/database');
    const site = await siteOrganisation();
    const org = site ? await prisma.organisation.findUnique({ where: { id: site.id }, select: { hqAddress: true, hotlines: true, email: true } }) : null;
    const value: BranchContact | null = org
      ? { address: org.hqAddress || siteConfig.contact.address || null, phones: org.hotlines.length ? org.hotlines : [siteConfig.contact.phone].filter(Boolean), email: org.email || siteConfig.contact.email || null }
      : { address: siteConfig.contact.address || null, phones: [siteConfig.contact.phone].filter(Boolean), email: siteConfig.contact.email || null };
    memo = { at: Date.now(), value };
    return value;
  } catch {
    return null;
  }
}

/** Sends one email as multipart/alternative (HTML and plain text). */
export async function sendEmail(to: string, subject: string, html: string, text?: string) {
  // The demo never sends real email (lib/mail/withhold-rule.ts): withheld is not sent, and the caller's
  // "could not be sent" path runs.
  const list = recipientsOf(to);
  let plan = deliverableRecipients(list, new Set(), false);
  try {
    const { demoAddresses, demoIsActing } = await import('./demo-organisations');
    const [people, acting] = await Promise.all([demoAddresses(list), demoIsActing()]);
    plan = deliverableRecipients(list, people, acting);
  } catch { /* the database could not say: the .example rule still holds */ }
  if (!plan.send.length) throw new EmailWithheldError();
  if (plan.withheld.length) to = plan.send.join(', ');
  if (mailProvider() === 'none') {
    // Local preview builds have no mail server; a request must not fail over it.
    // eslint-disable-next-line no-console
    console.warn('Email not sent: neither RESEND_API_KEY nor SMTP_HOST is set.');
    return;
  }
  const body = html.includes(CONTACT_MARKER) ? html.replace(CONTACT_MARKER, contactFooterHtml(await organisationContact())) : html;
  await deliver({ to, subject, html: body, text: text ?? htmlToText(body) });
}

/** The website's own public address — absolute links in emails (lib/site-urls.ts). */
export { websiteBaseUrl } from './site-urls';
