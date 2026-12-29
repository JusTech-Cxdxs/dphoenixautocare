import { headers } from 'next/headers';
import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { getNotificationSummary } from '@/lib/actions/notifications';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'private, no-store, max-age=0' };

/**
 * GET /api/live/summary: the signed-in person's notification summary (the bell, the menu counts, the ticker).
 *
 * Every open page asks for it when it opens and whenever something changes, so it is a plain GET route, not a
 * server action (round 7): a server action goes through the page's router, and the router's answer then arrives
 * while the page may still be opening. Same data and the same per-person cache as getNotificationSummary.
 */
export async function GET() {
  try {
    const session = await auth.api.getSession({ headers: await headers() });
    if (!session?.user?.id) return NextResponse.json({ error: 'Not signed in' }, { status: 401, headers: NO_STORE });
    return NextResponse.json(await getNotificationSummary(), { headers: NO_STORE });
  } catch {
    return NextResponse.json({ error: 'Unavailable' }, { status: 503, headers: NO_STORE });
  }
}
