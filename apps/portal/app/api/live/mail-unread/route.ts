import { headers } from 'next/headers';
import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { getMailUnreadNow } from '@/lib/actions/notifications';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'private, no-store, max-age=0' };

/** GET /api/live/mail-unread: the menu's unread-mail badge. A plain GET route for a background check, like /api/live/summary. */
export async function GET() {
  try {
    const session = await auth.api.getSession({ headers: await headers() });
    if (!session?.user?.id) return NextResponse.json({ error: 'Not signed in' }, { status: 401, headers: NO_STORE });
    return NextResponse.json({ unread: await getMailUnreadNow() }, { headers: NO_STORE });
  } catch {
    return NextResponse.json({ error: 'Unavailable' }, { status: 503, headers: NO_STORE });
  }
}
