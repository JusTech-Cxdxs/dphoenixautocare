import { NextResponse, type NextRequest } from 'next/server';
import { currentCustomer } from '@/lib/customer-portal/session';
import { forgetCustomerDevice, keepCustomerDevice, pushConfig, pushToDevice } from '@/lib/push';
import { cleanPushSubscription, appNames } from '@ejo/utils/pwa';
import { siteConfig } from '@/lib/site-config';
import { logCustomerError } from '@/lib/error-events';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'private, no-store, max-age=0' } as const;
const answer = (body: Record<string, unknown>, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

/**
 * POST   /api/customer/push  { subscription, device?, replaces? }  notifications on for this device
 * DELETE /api/customer/push  { endpoint }                         notifications off (or signing out on it)
 *
 * For the signed-in customer only (their own devices), from this site only
 * (the Origin must be this site, as JSON). When push is not set up (no
 * VAPID keys), POST answers 404 and nothing is kept.
 */
async function who(request: NextRequest): Promise<{ id: string; organisationId: string } | Response> {
  const origin = request.headers.get('origin');
  if (!origin || origin !== request.nextUrl.origin || !(request.headers.get('content-type') ?? '').includes('application/json')) return answer({ error: 'Not allowed.' }, 403);
  const me = await currentCustomer();
  if (!me) return answer({ error: 'signed_out' }, 401);
  return { id: me.id, organisationId: me.organisationId };
}

async function body(request: NextRequest): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > 4000) return {};
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function POST(request: NextRequest): Promise<Response> {
  try {
    if (!pushConfig()) return answer({ error: 'Notifications are not set up.' }, 404);
    const me = await who(request);
    if (me instanceof Response) return me;
    const b = await body(request);
    const kept = await keepCustomerDevice({ customerId: me.id, organisationId: me.organisationId, subscription: b.subscription, device: b.device, replaces: b.replaces });
    if (!kept) return answer({ error: 'That is not a notification subscription this app can use.' }, 400);
    const sub = cleanPushSubscription(b.subscription);
    if (sub) await pushToDevice(me.id, sub.endpoint, { title: appNames(siteConfig.organisationName).client, body: 'Notifications are on for this device.', url: '/customer-portal/dashboard', tag: 'push-on' });
    return answer({ ok: true });
  } catch (err) {
    await logCustomerError('push.subscribe', err);
    return answer({ error: 'Could not turn notifications on.' }, 500);
  }
}

export async function DELETE(request: NextRequest): Promise<Response> {
  try {
    const me = await who(request);
    if (me instanceof Response) return me;
    const b = await body(request);
    await forgetCustomerDevice(me.id, b.endpoint);
    return answer({ ok: true });
  } catch (err) {
    await logCustomerError('push.unsubscribe', err);
    return answer({ error: 'Could not turn notifications off.' }, 500);
  }
}
