/**
 * Web Push from the server, free: the browsers' own push services (Google,
 * Apple, Mozilla, Microsoft) carry the notification to the installed app.
 * Server only (node:crypto). No package needed: the message is encrypted as
 * RFC 8291 says (aes128gcm) and the server identifies itself with VAPID
 * (RFC 8292, an ES256-signed token).
 *
 * Optional. It works only when both keys are set:
 *
 *   VAPID_PUBLIC_KEY    the public key, base64url (65 bytes, starts with 0x04)
 *   VAPID_PRIVATE_KEY   the private key, base64url (32 bytes)
 *   VAPID_SUBJECT       optional: a contact, "mailto:…" or "https://…"
 *                       (default: the staff portal's address)
 *
 * The same pair in both apps (the Client Portal makes the customer's
 * subscription; the staff portal sends to it). Without them nothing is
 * offered and nothing is sent: no error anywhere.
 *
 * Make a pair once, on any computer with Node.js:
 *   npx web-push generate-vapid-keys
 * or, with nothing installed:
 *   node -e "const k=require('crypto').generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({format:'jwk'});console.log('VAPID_PUBLIC_KEY='+Buffer.concat([Buffer.from([4]),Buffer.from(k.x,'base64url'),Buffer.from(k.y,'base64url')]).toString('base64url'));console.log('VAPID_PRIVATE_KEY='+k.d)"
 */
import { createCipheriv, createECDH, createHmac, createPrivateKey, randomBytes, sign } from 'node:crypto';

export type VapidConfig = { publicKey: string; privateKey: string; subject: string };

const b64url = (buf: Uint8Array) => Buffer.from(buf).toString('base64url');
const fromB64url = (s: string) => Buffer.from(s.replace(/=+$/, ''), 'base64url');

/**
 * The VAPID settings, or null when they are not set or not a usable pair
 * (then push is simply off). Never logs or returns anything of the private key.
 */
export function vapidConfig(env: Record<string, string | undefined> = process.env, fallbackSubject = ''): VapidConfig | null {
  const publicKey = (env.VAPID_PUBLIC_KEY ?? '').trim();
  const privateKey = (env.VAPID_PRIVATE_KEY ?? '').trim();
  if (!publicKey || !privateKey) return null;
  try {
    const pub = fromB64url(publicKey);
    const priv = fromB64url(privateKey);
    if (pub.length !== 65 || pub[0] !== 4 || priv.length !== 32) return null;
    // The pair must belong together: the public key made from the private one must match.
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(priv);
    if (!ecdh.getPublicKey().equals(pub)) return null;
  } catch {
    return null;
  }
  const given = (env.VAPID_SUBJECT ?? '').trim();
  const subject = /^(mailto:\S+@\S+|https:\/\/\S+)$/.test(given) ? given : /^https:\/\//.test(fallbackSubject) ? fallbackSubject : 'mailto:no-reply@example.com';
  return { publicKey: publicKey.replace(/=+$/, ''), privateKey: privateKey.replace(/=+$/, ''), subject };
}

function hmac(key: Uint8Array, data: Uint8Array): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

/** HKDF (RFC 5869) with SHA-256, for one block (up to 32 bytes). */
function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Buffer {
  const prk = hmac(salt, ikm);
  return hmac(prk, Buffer.concat([info, Buffer.from([1])])).subarray(0, length);
}

/**
 * The encrypted body for one subscription (RFC 8291, content coding
 * aes128gcm, one record). `salt` and `serverKey` are for tests only; each
 * message otherwise gets fresh ones.
 */
export function encryptPushPayload(
  payload: Uint8Array,
  sub: { p256dh: string; auth: string },
  o: { salt?: Uint8Array; serverPrivateKey?: Uint8Array } = {},
): Buffer {
  const uaPublic = fromB64url(sub.p256dh);
  const authSecret = fromB64url(sub.auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error('Not a usable push subscription.');
  const ecdh = createECDH('prime256v1');
  if (o.serverPrivateKey) ecdh.setPrivateKey(o.serverPrivateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = o.salt ?? randomBytes(16);
  // RFC 8291 §3.3: the input key from the shared secret and the subscription's auth secret.
  const ikm = hkdf(authSecret, shared, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  // One record: the payload, then the last-record delimiter (0x02), no padding.
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

/** The VAPID Authorization header for a push service (RFC 8292): a 12-hour ES256 token for its origin. */
export function vapidAuthorization(endpoint: string, cfg: VapidConfig, now = Date.now()): string {
  const aud = new URL(endpoint).origin;
  const header = b64url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64url(Buffer.from(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: cfg.subject })));
  const pub = fromB64url(cfg.publicKey);
  const key = createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: cfg.privateKey, x: b64url(pub.subarray(1, 33)), y: b64url(pub.subarray(33, 65)) },
    format: 'jwk',
  });
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${b64url(signature)}, k=${cfg.publicKey}`;
}

/** What the app shows: a title, a line, and the page it opens. */
export type PushMessage = { title: string; body: string; url: string; tag?: string };

/** The message as the service worker reads it; kept well under the push services' 4 KB. */
export function pushPayload(m: PushMessage): string {
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  return JSON.stringify({ title: cut(m.title.trim(), 120), body: cut(m.body.replace(/\s+/g, ' ').trim(), 400), url: m.url.slice(0, 500), ...(m.tag ? { tag: m.tag.slice(0, 64) } : {}) });
}

export type PushOutcome = { ok: boolean; status: number; gone: boolean };

/**
 * Sends one notification. `gone` means the push service no longer knows the
 * device (unsubscribed, app removed): the subscription should be deleted.
 * Never throws; a slow push service is given up after a few seconds.
 */
export async function sendWebPush(
  sub: { endpoint: string; p256dh: string; auth: string },
  message: PushMessage,
  cfg: VapidConfig,
  o: { ttlSeconds?: number; timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<PushOutcome> {
  try {
    const body = encryptPushPayload(Buffer.from(pushPayload(message)), sub);
    const res = await (o.fetchImpl ?? fetch)(sub.endpoint, {
      method: 'POST',
      headers: {
        Authorization: vapidAuthorization(sub.endpoint, cfg),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(o.ttlSeconds ?? 24 * 3600),
        Urgency: 'normal',
      },
      body: new Uint8Array(body),
      signal: AbortSignal.timeout(o.timeoutMs ?? 5000),
    });
    return { ok: res.status >= 200 && res.status < 300, status: res.status, gone: res.status === 404 || res.status === 410 };
  } catch {
    return { ok: false, status: 0, gone: false };
  }
}
