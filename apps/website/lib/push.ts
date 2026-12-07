import 'server-only';
import { prisma } from '@ejo/database';
import { sendWebPush, vapidConfig, type PushMessage, type VapidConfig } from '@ejo/utils/web-push';
import { cleanPushSubscription } from '@ejo/utils/pwa';
import { portalBaseUrl } from '@/lib/site-urls';

/**
 * Notifications in the installed Client Portal (Web Push, free): the
 * customer turns them on here (the browser's subscription is kept for
 * them), and the staff portal sends one beside each customer message
 * (apps/portal/lib/push.ts). Both apps use the same VAPID_PUBLIC_KEY and
 * VAPID_PRIVATE_KEY; without them nothing is offered and nothing is kept.
 */

export function pushConfig(): VapidConfig | null {
  return vapidConfig(process.env, portalBaseUrl());
}

/** The public key the browser subscribes with (null when push is off): public by design. */
export function pushPublicKey(): string | null {
  return pushConfig()?.publicKey ?? null;
}

/** Keeps the customer's device, replacing any earlier holder of it (a shared phone notifies only who is signed in now). */
export async function keepCustomerDevice(o: { customerId: string; organisationId: string; subscription: unknown; device?: unknown; replaces?: unknown }): Promise<boolean> {
  const sub = cleanPushSubscription(o.subscription);
  if (!sub) return false;
  const device = typeof o.device === 'string' ? o.device.slice(0, 60) : null;
  if (typeof o.replaces === 'string' && o.replaces !== sub.endpoint) await prisma.pushSubscription.deleteMany({ where: { endpoint: o.replaces, customerId: o.customerId } });
  await prisma.pushSubscription.upsert({
    where: { endpoint: sub.endpoint },
    create: { endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, customerId: o.customerId, organisationId: o.organisationId, device },
    update: { p256dh: sub.keys.p256dh, auth: sub.keys.auth, customerId: o.customerId, userId: null, organisationId: o.organisationId, device, failures: 0 },
  });
  return true;
}

/** Forgets one of the customer's devices (notifications off, or signing out on it). */
export async function forgetCustomerDevice(customerId: string, endpoint: unknown): Promise<void> {
  if (typeof endpoint !== 'string' || endpoint.length > 1000) return;
  await prisma.pushSubscription.deleteMany({ where: { endpoint, customerId } });
}

/** One notification to one of the customer's devices (the first, to show it works). Never throws. */
export async function pushToDevice(customerId: string, endpoint: string, message: PushMessage): Promise<boolean> {
  const cfg = pushConfig();
  if (!cfg) return false;
  try {
    const sub = await prisma.pushSubscription.findFirst({ where: { endpoint, customerId }, select: { endpoint: true, p256dh: true, auth: true } });
    if (!sub) return false;
    const r = await sendWebPush(sub, message, cfg);
    if (r.gone) await prisma.pushSubscription.deleteMany({ where: { endpoint, customerId } });
    return r.ok;
  } catch {
    return false;
  }
}
