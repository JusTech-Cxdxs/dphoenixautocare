/**
 * How the system's automatic emails leave: Resend's HTTP API when
 * RESEND_API_KEY is set, otherwise SMTP (SMTP_HOST …), which also covers
 * Resend's own SMTP server (smtp.resend.com). If the Resend API refuses or
 * cannot be reached and SMTP is configured too, the email goes by SMTP
 * instead, so one provider's outage does not stop job emails.
 *
 * The portal and the website keep byte-for-byte copies (lib/mail/outbound.ts);
 * a unit test fails if the two drift apart. No secret is ever logged.
 *
 *   EMAIL_FROM       "D'phoenix Autocare <no-reply@example.com>" (falls back to SMTP_FROM)
 *   EMAIL_REPLY_TO   where replies go, e.g. a monitored company mailbox
 *   RESEND_API_KEY   the Resend API key (sending access is enough)
 */

import { PLATFORM } from '../brand';

export type Env = Record<string, string | undefined>;

export type OutboundAttachment = { filename: string; content: Buffer; contentType?: string };

export type OutboundMessage = {
  to: string;
  bcc?: string[];
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
  attachments?: OutboundAttachment[];
};

export type Provider = 'resend' | 'smtp' | 'none';

const ADDRESS = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** Which way mail goes, from the environment. */
export function mailProvider(env: Env = process.env): Provider {
  if ((env.RESEND_API_KEY ?? '').trim()) return 'resend';
  if ((env.SMTP_HOST ?? '').trim()) return 'smtp';
  return 'none';
}

/** The sender and reply-to every system email uses. */
export function systemSender(env: Env = process.env, fallbackName: string = PLATFORM.name): { from: string; replyTo?: string } {
  const from = (env.EMAIL_FROM ?? '').trim() || (env.SMTP_FROM ?? '').trim() || `${fallbackName} <no-reply@example.com>`;
  const replyTo = (env.EMAIL_REPLY_TO ?? '').trim();
  return { from, ...(ADDRESS.test(bareAddress(replyTo)) ? { replyTo } : {}) };
}

/** "Name <a@b.c>" → "a@b.c". */
export function bareAddress(value: string): string {
  const m = /<([^>]+)>/.exec(value);
  return (m ? m[1]! : value).trim();
}

/** The domain the system sends from (for Message-IDs). */
export function senderDomain(env: Env = process.env): string {
  const address = bareAddress(systemSender(env).from);
  return address.includes('@') ? address.slice(address.indexOf('@') + 1) : 'localhost';
}

/**
 * One-click unsubscribe headers for announcement emails (RFC 8058): the
 * https address of the preferences page, plus a mailto to the reply-to
 * mailbox when there is one.
 */
export function unsubscribeHeaders(preferencesUrl: string, env: Env = process.env): Record<string, string> {
  const { replyTo } = systemSender(env);
  const parts = [`<${preferencesUrl}>`];
  if (replyTo) parts.push(`<mailto:${bareAddress(replyTo)}?subject=unsubscribe>`);
  return { 'List-Unsubscribe': parts.join(', ') };
}

/** The JSON body for POST https://api.resend.com/emails. */
export function resendPayload(msg: OutboundMessage, env: Env = process.env): Record<string, unknown> {
  const { from, replyTo } = systemSender(env);
  return {
    from,
    to: msg.to.split(/[,;]/).map((x) => x.trim()).filter(Boolean),
    ...(msg.bcc?.length ? { bcc: msg.bcc } : {}),
    ...(replyTo ? { reply_to: replyTo } : {}),
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    ...(msg.headers && Object.keys(msg.headers).length ? { headers: msg.headers } : {}),
    ...(msg.attachments?.length
      ? { attachments: msg.attachments.map((a) => ({ filename: a.filename, content: a.content.toString('base64'), ...(a.contentType ? { content_type: a.contentType } : {}) })) }
      : {}),
  };
}

export class ResendError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'ResendError';
  }
}

/**
 * How long one email may take before it is given up (Resend's API, and each
 * SMTP step: connecting, the greeting, any quiet moment on the line). A mail
 * server that cannot be reached then fails in seconds, so a save that sends
 * an email (a staff member, a customer, a job card) is never held up until
 * the server's own time limit: the record is saved, the email is reported as
 * not sent.
 */
export const MAIL_TIMEOUT_MS = 10_000;
export const SMTP_TIMEOUTS = { connectionTimeout: MAIL_TIMEOUT_MS, greetingTimeout: MAIL_TIMEOUT_MS, socketTimeout: MAIL_TIMEOUT_MS } as const;

/** Sends through Resend's API. Throws ResendError with a plain message on refusal. */
export async function sendViaResend(msg: OutboundMessage, env: Env = process.env, fetchImpl: typeof fetch = fetch): Promise<{ id: string | null }> {
  const key = (env.RESEND_API_KEY ?? '').trim();
  if (!key) throw new ResendError('RESEND_API_KEY is not set.', 0);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MAIL_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(resendPayload(msg, env)),
      signal: controller.signal,
    });
  } catch {
    throw new ResendError('Resend could not be reached.', 0);
  } finally {
    clearTimeout(timer);
  }
  const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string; name?: string };
  if (!res.ok) {
    const reason = String(body.message ?? body.name ?? `HTTP ${res.status}`).replace(/re_[A-Za-z0-9_]+/g, '[key]').slice(0, 200);
    throw new ResendError(`Resend refused the email: ${reason}`, res.status);
  }
  return { id: body.id ?? null };
}

/** Whether a Resend failure should fall back to SMTP (never for a bad recipient or a malformed message). */
export function shouldFallBack(err: unknown, env: Env = process.env): boolean {
  if (!(env.SMTP_HOST ?? '').trim()) return false;
  if (!(err instanceof ResendError)) return true;
  return err.status === 0 || err.status === 401 || err.status === 403 || err.status === 429 || err.status >= 500;
}
