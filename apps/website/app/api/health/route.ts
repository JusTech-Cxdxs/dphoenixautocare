import { NextResponse } from 'next/server';
import { prisma } from '@ejo/database';
import { photoStorage, photoStorageMissing } from '@ejo/utils/photo-storage';

export const dynamic = 'force-dynamic';

/**
 * GET /api/health — for uptime monitors (LOG-04). Checks the database with a
 * trivial query; answers only "ok" or "unavailable", never error details.
 * Also says whether photo storage is set up, and if not, the names of the
 * settings it lacks: never the address, the bucket or the key.
 */
export async function GET() {
  const headers = { 'Cache-Control': 'no-store' };
  try {
    await prisma.$queryRaw`SELECT 1`;
    return NextResponse.json({ status: 'ok', database: 'connected', photos: photoStorage() ? 'ready' : 'not set up', ...(photoStorage() ? {} : { photosMissing: photoStorageMissing() }), at: new Date().toISOString() }, { headers });
  } catch {
    return NextResponse.json({ status: 'unavailable', database: 'unreachable' }, { status: 503, headers });
  }
}
