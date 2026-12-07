/**
 * Job Card photos (pure): what may be uploaded and the stage a photo belongs
 * to. Taken from Rock Foundation (lib/workshop/photo-rules.ts); here the
 * photos live in Supabase Storage (a private bucket), not in the database.
 */

export const PHOTO_STAGES = [
  { key: 'CHECK_IN', label: 'At check-in' },
  { key: 'EXAMINATION', label: 'Examination' },
  { key: 'WORK', label: 'During the work' },
  { key: 'QUALITY', label: 'Quality check' },
  { key: 'COLLECTION', label: 'At release' },
] as const;
export type PhotoStage = (typeof PHOTO_STAGES)[number]['key'];
export const isPhotoStage = (v: unknown): v is PhotoStage => PHOTO_STAGES.some((s) => s.key === v);
export const photoStageLabel = (v: string): string => PHOTO_STAGES.find((s) => s.key === v)?.label ?? 'Photo';

/** The longest side the browser shrinks a photo to before upload, so storage stays small. */
export const RESIZE_TO = 1600;
/** JPEG quality used when shrinking. */
export const JPEG_QUALITY = 0.8;
/** Shrunk in the browser first; this is the most the server takes. */
export const MAX_PHOTO_BYTES = 2_000_000;
export const MAX_PHOTOS_PER_JOB = 80;

/** The size a photo is shrunk to: the longest side at most `max`, never enlarged. */
export function shrunkSize(width: number, height: number, max = RESIZE_TO): { width: number; height: number } {
  if (!(width > 0) || !(height > 0)) return { width: 0, height: 0 };
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** What the bytes really are (from their first bytes), whatever the browser said: JPEG, PNG or WebP only. */
export function sniffImage(bytes: Uint8Array): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return null;
}

/** The object's path in the bucket: per organisation and job, never guessable. */
export function photoObjectPath(organisationId: string, jobCardId: string, photoId: string, contentType: string): string {
  const ext = contentType === 'image/png' ? 'png' : contentType === 'image/webp' ? 'webp' : 'jpg';
  return `${organisationId}/job-cards/${jobCardId}/${photoId}.${ext}`;
}
