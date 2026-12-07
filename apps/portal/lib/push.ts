import 'server-only';
import { prisma } from '@ejo/database';
import { sendWebPush, vapidConfig, type PushMessage, type VapidConfig } from '@ejo/utils/web-push';
import { cleanPushSubscription, type PushSubscriptionInput } from '@ejo/utils/pwa';
import { portalBaseUrl } from '@/lib/portal-url';
import { logFailure } from '@/lib/log';
import { VERIFIED_STAFF_WHERE } from '@/lib/staff-status';

/**
 * Free push notifications to the installed apps (Web Push), from the staff
 * portal: to colleagues beside each staff notice (lib/whatsapp/send
 * whatsAppToStaff, lib/workflow-notify emailColleagues) and to customers
 * beside each customer message (whatsAppToCustomer), so a notification goes
 * out wherever one is made for that person.
 *
 * Optional: without VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY nothing is sent
 * and nothing is offered (pushConfigured() is false). Like the email it
 * sits beside it never throws and never holds up the work: a device the
 * push service no longer knows is forgotten; one that keeps failing is
 * dropped after a few tries. Nothing of the message is stored.
 */

const MAX_FAILURES = 5;

/** The VAPID settings (null: push is off). */
export function pushConfig(): VapidConfig | null {
  return vapidConfig(process.env, portalBaseUrl());
}

export function pushConfigured(): boolean {
  return pushConfig() !== null;
}

/** The public key the browser subscribes with (null when push is off): public by design. */
export function pushPublicKey(): string | null {
  return pushConfig()?.publicKey ?? null;
}

type Target = { id: string; endpoint: string; p256dh: string; auth: string; failures: number };

async function deliver(cfg: VapidConfig, targets: Target[], message: PushMessage): Promise<number> {
  let sent = 0;
  for (let i = 0; i < targets.length; i += 10) {
    const results = await Promise.all(targets.slice(i, i + 10).map(async (t) => {
      const r = await sendWebPush(t, message, cfg);
      if (r.ok) {
        await prisma.pushSubscription.update({ where: { id: t.id }, data: { lastSentAt: new Date(), failures: 0 } }).catch(() => undefined);
        return true;
      }
      if (r.gone || t.failures + 1 >= MAX_FAILURES) await prisma.pushSubscription.delete({ where: { id: t.id } }).catch(() => undefined);
      else await prisma.pushSubscription.update({ where: { id: t.id }, data: { failures: { increment: 1 } } }).catch(() => undefined);
      return false;
    }));
    sent += results.filter(Boolean).length;
  }
  return sent;
}

const SELECT = { id: true, endpoint: true, p256dh: true, auth: true, failures: true } as const;

/**
 * A notification to colleagues' installed apps: active, Verified staff only
 * (the same people the staff emails reach), never the person who acted.
 * Returns how many devices took it. Never throws.
 */
export async function pushToStaff(o: {
  /** The colleagues, by account or by email (as the staff emails and WhatsApp notices address them). */
  to: readonly ({ id?: string | null; email?: string | null } | null | undefined)[];
  exceptUserId?: string | null;
  message: PushMessage;
}): Promise<number> {
  const cfg = pushConfig();
  if (!cfg) return 0;
  try {
    const ids = [...new Set(o.to.map((r) => r?.id).filter((x): x is string => Boolean(x)))];
    const emails = [...new Set(o.to.map((r) => r?.email?.trim().toLowerCase()).filter((x): x is string => Boolean(x)))];
    if (!ids.length && !emails.length) return 0;
    const targets = await prisma.pushSubscription.findMany({
      where: {
        user: {
          isActive: true, accountType: 'EMPLOYEE', ...VERIFIED_STAFF_WHERE,
          OR: [...(ids.length ? [{ id: { in: ids } }] : []), ...(emails.length ? [{ email: { in: emails, mode: 'insensitive' as const } }] : [])],
          ...(o.exceptUserId ? { NOT: { id: o.exceptUserId } } : {}),
        },
      },
      select: SELECT,
      take: 200,
    });
    return targets.length ? await deliver(cfg, targets, o.message) : 0;
  } catch (err) {
    logFailure('Push notification to colleagues failed', o.message.tag ?? 'staff', err);
    return 0;
  }
}

/** A notification to a customer's installed Client Portal (an active customer only). Never throws. */
export async function pushToCustomer(o: { customerId: string | null | undefined; message: PushMessage }): Promise<number> {
  const cfg = pushConfig();
  if (!cfg || !o.customerId) return 0;
  try {
    const targets = await prisma.pushSubscription.findMany({ where: { customerId: o.customerId, customer: { isActive: true } }, select: SELECT, take: 20 });
    return targets.length ? await deliver(cfg, targets, o.message) : 0;
  } catch (err) {
    logFailure('Push notification to a customer failed', o.message.tag ?? 'customer', err);
    return 0;
  }
}

/**
 * Keeps a staff member's device (the browser's subscription), replacing any
 * earlier holder of the same device: a shared phone notifies only the
 * person signed in on it now.
 */
export async function keepStaffDevice(o: { userId: string; organisationId: string; subscription: unknown; device?: unknown; replaces?: unknown }): Promise<boolean> {
  const sub: PushSubscriptionInput | null = cleanPushSubscription(o.subscription);
  if (!sub) return false;
  const device = typeof o.device === 'string' ? o.device.slice(0, 60) : null;
  if (typeof o.replaces === 'string' && o.replaces !== sub.endpoint) await prisma.pushSubscription.deleteMany({ where: { endpoint: o.replaces, userId: o.userId } });
  await prisma.pushSubscription.upsert({
    where: { endpoint: sub.endpoint },
    create: { endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, userId: o.userId, organisationId: o.organisationId, device },
    update: { p256dh: sub.keys.p256dh, auth: sub.keys.auth, userId: o.userId, customerId: null, organisationId: o.organisationId, device, failures: 0 },
  });
  return true;
}

/** Forgets one device for this person (notifications off, or signing out on it). */
export async function forgetStaffDevice(userId: string, endpoint: unknown): Promise<void> {
  if (typeof endpoint !== 'string' || endpoint.length > 1000) return;
  await prisma.pushSubscription.deleteMany({ where: { endpoint, userId } });
}
