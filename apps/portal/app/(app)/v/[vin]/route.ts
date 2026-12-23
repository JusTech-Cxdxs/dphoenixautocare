import { NextResponse } from 'next/server';
import { normaliseVin, isChassisLike, vehiclePagePath } from '@/lib/vin';

export const dynamic = 'force-dynamic';

/**
 * The address in a vehicle's QR code (/v/VIN): short, so the code stays
 * small and scans from a phone at arm's length. Signing in is required (the
 * middleware sends someone signed out to sign in and back here); the
 * vehicle's page checks what the person may see, and shows "You don't have
 * access" to a person who may not open it.
 *
 * A route, not a page: a redirect thrown by a page that is already streaming
 * under the app's loading screen broke the browser ("Something went wrong").
 * This is a plain HTTP redirect, sent before anything streams.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ vin: string }> }) {
  const { vin } = await params;
  let raw = vin;
  try { raw = decodeURIComponent(vin); } catch { /* a malformed escape: taken as it came */ }
  const v = normaliseVin(raw);
  // Not a chassis number: the vehicle's page still answers, with its own "Page not found" (a bare empty 404 here looked broken).
  const to = isChassisLike(v) ? vehiclePagePath(v) : `/vehicles/${encodeURIComponent(raw.trim().slice(0, 64) || 'unknown')}`;
  // A relative Location: the server may sit behind a proxy that rewrites the host.
  return new NextResponse(null, { status: 307, headers: { Location: to, 'Cache-Control': 'private, no-store' } });
}
