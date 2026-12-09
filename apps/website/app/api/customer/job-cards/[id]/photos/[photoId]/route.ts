import { NextResponse } from 'next/server';
import { prisma } from '@ejo/database';
import { getPhoto, photoStorage } from '@ejo/utils/photo-storage';
import { currentCustomer } from '@/lib/customer-portal/session';
import { CUSTOMER_PHOTO_STAGES, customerMaySeePhoto } from '@/lib/customer-portal/check-in';

export const dynamic = 'force-dynamic';

/**
 * One photo of the signed-in customer's own job card (the check-in photos,
 * and the repair and release photos once the work is finished). Anyone else's Job Card, or a photo
 * the customer is not shown, is "not found". The bucket is private: the
 * photo is fetched here with the server's key and passed on.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; photoId: string }> }) {
  const { id, photoId } = await params;
  const me = await currentCustomer();
  if (!me || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || !/^[a-z0-9]{20,40}$/.test(photoId)) return new NextResponse('Not found', { status: 404 });
  const photo = await prisma.jobCardPhoto.findFirst({
    where: { id: photoId, jobCardId: id, removedAt: null, stage: { in: [...CUSTOMER_PHOTO_STAGES] }, jobCard: { customerId: me.id } },
    select: { objectPath: true, contentType: true, stage: true, jobCard: { select: { status: true } } },
  });
  if (photo && !customerMaySeePhoto(photo.stage, String(photo.jobCard.status))) return new NextResponse('Not found', { status: 404 });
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
