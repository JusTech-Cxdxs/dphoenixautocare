/**
 * Photo storage for job cards: a PRIVATE Supabase Storage bucket, reached
 * from the server only with the service key (never sent to a browser).
 * Browsers never load from Supabase directly: the staff app and the client
 * portal serve each photo through their own route after checking who is
 * asking.
 *
 * Settings (names only; the values are set in Vercel):
 *   SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL)  the project address
 *   SUPABASE_SERVICE_ROLE_KEY                  the service key (server only)
 *   SUPABASE_STORAGE_BUCKET                    the bucket, default "job-photos"
 *
 * Without them photos are simply switched off ("Photo storage is not set up
 * yet") and nothing else is affected. For local and browser tests only, a
 * folder can stand in for the bucket (PHOTO_STORAGE_DIR; never in production).
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path';

export type PhotoStorage =
  | { kind: 'supabase'; url: string; key: string; bucket: string }
  | { kind: 'folder'; dir: string };

export const DEFAULT_PHOTO_BUCKET = 'job-photos';

/** The storage in use, or null when it is not set up (photos switched off). */
export function photoStorage(env: Record<string, string | undefined> = process.env): PhotoStorage | null {
  const url = (env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = (env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (url.startsWith('https://') && key) return { kind: 'supabase', url, key, bucket: (env.SUPABASE_STORAGE_BUCKET || DEFAULT_PHOTO_BUCKET).trim() };
  const dir = (env.PHOTO_STORAGE_DIR || '').trim();
  // A local folder stands in for the bucket in local and browser tests only: never on Vercel.
  if (dir && env.VERCEL !== '1') return { kind: 'folder', dir };
  return null;
}

/**
 * When photo storage is not set up: the NAMES of the settings to add (never a
 * value), for the health check. Empty when it is ready.
 */
export function photoStorageMissing(env: Record<string, string | undefined> = process.env): string[] {
  if (photoStorage(env)) return [];
  const missing: string[] = [];
  const url = (env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  if (!url) missing.push('SUPABASE_URL');
  else if (!url.startsWith('https://')) missing.push('SUPABASE_URL (must start with https://)');
  if (!(env.SUPABASE_SERVICE_ROLE_KEY || '').trim()) missing.push('SUPABASE_SERVICE_ROLE_KEY');
  return missing;
}

/** A safe object path: letters, digits, dashes, dots and slashes only, never "..". */
export function isSafeObjectPath(path: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._/-]{0,300}$/.test(path) && !path.includes('..') && !path.includes('//');
}

function objectUrl(s: Extract<PhotoStorage, { kind: 'supabase' }>, path: string): string {
  return `${s.url}/storage/v1/object/${encodeURIComponent(s.bucket)}/${path.split('/').map(encodeURIComponent).join('/')}`;
}
function headers(s: Extract<PhotoStorage, { kind: 'supabase' }>, extra: Record<string, string> = {}): Record<string, string> {
  return { Authorization: `Bearer ${s.key}`, apikey: s.key, ...extra };
}
function folderPath(s: Extract<PhotoStorage, { kind: 'folder' }>, path: string): string {
  const full = normalize(join(s.dir, path));
  if (!full.startsWith(normalize(s.dir))) throw new Error('Bad photo path.');
  return full;
}

/** Stores the bytes at `path` (never overwrites). Throws with a plain message on failure. */
export async function putPhoto(s: PhotoStorage, path: string, bytes: Uint8Array, contentType: string): Promise<void> {
  if (!isSafeObjectPath(path)) throw new Error('Bad photo path.');
  if (s.kind === 'folder') {
    const f = folderPath(s, path);
    await mkdir(dirname(f), { recursive: true });
    await writeFile(f, bytes, { flag: 'wx' });
    return;
  }
  const res = await fetch(objectUrl(s, path), {
    method: 'POST',
    headers: headers(s, { 'Content-Type': contentType, 'x-upsert': 'false', 'Cache-Control': 'max-age=31536000' }),
    body: bytes as unknown as BodyInit,
  });
  if (!res.ok) throw new Error(`The photo could not be stored (storage answered ${res.status}).`);
}

/** The bytes at `path`, or null when there is nothing there. */
export async function getPhoto(s: PhotoStorage, path: string): Promise<Uint8Array | null> {
  if (!isSafeObjectPath(path)) return null;
  if (s.kind === 'folder') {
    try { return new Uint8Array(await readFile(folderPath(s, path))); } catch { return null; }
  }
  const res = await fetch(objectUrl(s, path), { headers: headers(s), cache: 'no-store' });
  if (!res.ok) return null;
  return new Uint8Array(await res.arrayBuffer());
}

/** Removes the object at `path` (nothing there is fine). */
export async function deletePhoto(s: PhotoStorage, path: string): Promise<void> {
  if (!isSafeObjectPath(path)) return;
  if (s.kind === 'folder') {
    await rm(folderPath(s, path), { force: true });
    return;
  }
  await fetch(`${s.url}/storage/v1/object/${encodeURIComponent(s.bucket)}`, {
    method: 'DELETE',
    headers: headers(s, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ prefixes: [path] }),
  });
}
