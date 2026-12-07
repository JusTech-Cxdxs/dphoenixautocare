import { JPEG_QUALITY, shrunkSize } from './photo-rules';

/**
 * Shrinks a photo in the browser (longest side 1600 px, JPEG) so it uploads
 * fast on a phone network and the free storage lasts (from Rock Foundation).
 * Browser only.
 */
export async function shrinkPhoto(file: Blob): Promise<{ blob: Blob; width: number; height: number }> {
  const bitmap = await createImageBitmap(file);
  const { width, height } = shrunkSize(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('resize'))), 'image/jpeg', JPEG_QUALITY));
  return { blob, width, height };
}
