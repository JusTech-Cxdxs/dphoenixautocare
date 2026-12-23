import { NextResponse } from 'next/server';
import { prisma } from '@ejo/database';
import { getPhoto, photoStorage } from '@ejo/utils/photo-storage';
import { allows, seeJobCard } from '@/lib/authz/server';
import { PURCHASE_REQUEST_KEYS } from '@/lib/authz/catalogue';
import { requireUser } from '@/lib/actions/workshop';

/**
 * One Job Card photo, for staff who may open that Job Card (the same check as
 * the Job Card page). The bucket is private: the photo is fetched here with
 * the server's key and passed on, never cached by shared caches.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; photoId: string }> }) {
  const { id, photoId } = await params;
  try {
    await requireUser();
    await seeJobCard(id, 'jobCardPhoto');
  } catch {
    return new NextResponse('Not found', { status: 404 });
  }
  const photo = /^[a-z0-9]{20,40}$/.test(photoId) ? await prisma.jobCardPhoto.findFirst({ where: { id: photoId, jobCardId: id, removedAt: null }, select: { objectPath: true, contentType: true, stage: true, jobCard: { select: { branchId: true } } } }) : null;
  // A purchase receipt (Stage 6) shows what was spent: only for those who work Purchase Requests.
  if (photo?.stage === 'PURCHASE' && !(await Promise.all(PURCHASE_REQUEST_KEYS.map((k) => allows(k, { branchId: photo.jobCard.branchId })))).some(Boolean)) return new NextResponse('Not found', { status: 404 });
  const storage = photoStorage();
  const bytes = photo && storage ? await getPhoto(storage, photo.objectPath) : null;
  if (!photo || !bytes) return new NextResponse('Not found', { status: 404 });
  return new NextResponse(Buffer.from(bytes), {
    headers: {
      'Content-Type': photo.contentType,
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'inline',
    },
  });
}
