import { NextResponse, type NextRequest } from 'next/server';
import { prisma } from '@ejo/database';
import { signedInSession } from '@/lib/assist/server';
import { forgetStaffDevice, keepStaffDevice, pushConfigured, pushToStaff } from '@/lib/push';
import { appNames } from '@ejo/utils/pwa';
import { portalConfig } from '@/lib/site-config';
import { logError } from '@/lib/errors';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'private, no-store, max-age=0' } as const;
const answer = (body: Record<string, unknown>, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

/**
 * POST   /api/push  { subscription, device?, replaces? }  notifications on for this device
 * DELETE /api/push  { endpoint }                         notifications off (or signing out on it)
 *
 * For the signed-in staff member only (their own devices), from this site
 * only (the Origin must be this site, as JSON). When push is not set up
 * (no VAPID keys), POST answers 404 and nothing is kept.
 */
async function who(request: NextRequest): Promise<{ id: string; organisationId: string } | Response> {
  const origin = request.headers.get('origin');
  if (!origin || origin !== request.nextUrl.origin || !(request.headers.get('content-type') ?? '').includes('application/json')) return answer({ error: 'Not allowed.' }, 403);
  const session = await signedInSession().catch(() => null);
  if (!session?.user?.id) return answer({ error: 'Sign in first.' }, 401);
  const u = await prisma.user.findUnique({ where: { id: session.user.id }, select: { id: true, isActive: true, organisationId: true } });
  if (!u?.isActive || !u.organisationId) return answer({ error: 'Sign in first.' }, 401);
  return { id: u.id, organisationId: u.organisationId };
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
    if (!pushConfigured()) return answer({ error: 'Notifications are not set up.' }, 404);
    const me = await who(request);
    if (me instanceof Response) return me;
    const b = await body(request);
    const kept = await keepStaffDevice({ userId: me.id, organisationId: me.organisationId, subscription: b.subscription, device: b.device, replaces: b.replaces });
    if (!kept) return answer({ error: 'That is not a notification subscription this app can use.' }, 400);
    // The first one: proof that it works on this device.
    await pushToStaff({ to: [{ id: me.id }], message: { title: appNames(portalConfig.organisationName).staff, body: 'Notifications are on for this device.', url: '/dashboard', tag: 'push-on' } });
    return answer({ ok: true });
  } catch (err) {
    logError('push.subscribe', err);
    return answer({ error: 'Could not turn notifications on.' }, 500);
  }
}

export async function DELETE(request: NextRequest): Promise<Response> {
  try {
    const me = await who(request);
    if (me instanceof Response) return me;
    const b = await body(request);
    await forgetStaffDevice(me.id, b.endpoint);
    return answer({ ok: true });
  } catch (err) {
    logError('push.unsubscribe', err);
    return answer({ error: 'Could not turn notifications off.' }, 500);
  }
}
