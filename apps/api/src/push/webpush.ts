// Browser push (Web Push, RFC 8030/8291/8292) with Node's own crypto: no library. Payloads carry no names and no text from people.
import { createECDH, createCipheriv, createPrivateKey, createSign, hkdfSync, randomBytes } from 'node:crypto';

export interface WebSub { endpoint: string; p256dh: string; auth: string }
export type WebResult = 'sent' | 'dead' | 'retry';
export interface WebPushSender { readonly configured: boolean; readonly publicKey: string; send(sub: WebSub, payload: Buffer | string): Promise<WebResult> }
export const WEB_OFF: WebPushSender = { configured: false, publicKey: '', send: async () => 'retry' };

const b64u = (v: Buffer) => v.toString('base64url');
const ALLOWED_HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)push\.apple\.com$/];
/** Only real browser push services: stops a stored endpoint from being used to make the server call arbitrary addresses. */
export function endpointAllowed(endpoint: string): boolean {
  try { const u = new URL(endpoint); return u.protocol === 'https:' && !u.username && !u.password && !u.port && ALLOWED_HOSTS.some((r) => r.test(u.hostname)) && endpoint.length <= 1024; } catch { return false; }
}
const hk = (ikm: Buffer, salt: Buffer, info: Buffer, n: number) => Buffer.from(hkdfSync('sha256', ikm, salt, info, n));

/** RFC 8291 aes128gcm body for one subscription. `eph` is only for tests. */
export function encrypt(sub: { p256dh: string; auth: string }, payload: Buffer, eph?: { ecdh: ReturnType<typeof createECDH>; salt: Buffer }): Buffer {
  const ua = Buffer.from(sub.p256dh, 'base64url'), auth = Buffer.from(sub.auth, 'base64url');
  if (ua.length !== 65 || ua[0] !== 4 || auth.length !== 16) throw new Error('bad subscription keys');
  if (payload.length > 3800) throw new Error('payload too large');
  const e = eph?.ecdh ?? createECDH('prime256v1'); if (!eph) e.generateKeys();
  const asPub = e.getPublicKey(), salt = eph?.salt ?? randomBytes(16);
  const prk = hk(e.computeSecret(ua), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua, asPub]), 32);
  const cek = hk(prk, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), nonce = hk(prk, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const c = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([payload, Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([65]), asPub, body]);
}

/** RFC 8292 header value. */
export function vapidHeader(endpoint: string, subject: string, pub: string, priv: string, nowMs: number): string {
  const aud = new URL(endpoint).origin, head = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claim = b64u(Buffer.from(JSON.stringify({ aud, exp: Math.floor(nowMs / 1000) + 12 * 3600, sub: subject })));
  const p = Buffer.from(pub, 'base64url');
  const key = createPrivateKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(p.subarray(1, 33)), y: b64u(p.subarray(33, 65)), d: priv }, format: 'jwk' });
  const sig = createSign('SHA256').update(`${head}.${claim}`).sign({ key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${claim}.${b64u(sig)}, k=${pub}`;
}

/** VAPID_PUBLIC_KEY (65-byte point) and VAPID_PRIVATE_KEY (32 bytes), both base64url; VAPID_SUBJECT is a mailto: or https: contact. Unusable = disabled. */
export function webPushFromEnv(env: Record<string, string | undefined>, fetchFn: typeof fetch = fetch, now: () => number = Date.now): WebPushSender {
  const pub = (env.VAPID_PUBLIC_KEY ?? '').trim(), priv = (env.VAPID_PRIVATE_KEY ?? '').trim(), subject = (env.VAPID_SUBJECT ?? '').trim();
  if (!pub || !priv || !/^(mailto:|https:\/\/)/.test(subject)) return WEB_OFF;
  try { const p = Buffer.from(pub, 'base64url'), d = Buffer.from(priv, 'base64url'); if (p.length !== 65 || p[0] !== 4 || d.length !== 32) return WEB_OFF; const t = createECDH('prime256v1'); t.setPrivateKey(d); if (!t.getPublicKey().equals(p)) return WEB_OFF; } catch { return WEB_OFF; }
  return {
    configured: true, publicKey: pub,
    async send(sub, payload) {
      if (!endpointAllowed(sub.endpoint)) return 'dead';
      try {
        const r = await fetchFn(sub.endpoint, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10_000), headers: { authorization: vapidHeader(sub.endpoint, subject, pub, priv, now()), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: 'normal' }, body: new Uint8Array(encrypt(sub, Buffer.from(payload))) });
        if (r.status === 201 || r.status === 200 || r.status === 202) return 'sent';
        return r.status === 404 || r.status === 410 ? 'dead' : 'retry';
      } catch { return 'retry'; }
    },
  };
}
