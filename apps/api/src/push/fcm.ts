// Firebase Cloud Messaging, HTTP v1, with no library: a signed service-account JWT is traded for a short-lived access token, then one POST per device.
// Messages carry no names and no text from people: only a fixed sentence and the event kind.
import { createSign } from 'node:crypto';

export interface PushMessage { token: string; title: string; body: string; kind: string; /** The screen a tap opens. */ open?: string; /** A newer notice with the same tag replaces the older one. */ tag?: string }
export type PushResult = 'sent' | 'dead' | 'retry';
export interface PushSender { readonly configured: boolean; send(m: PushMessage): Promise<PushResult> }

export const OFF: PushSender = { configured: false, send: async () => 'retry' };

interface Account { client_email: string; private_key: string; project_id: string; token_uri?: string }
const b64u = (v: Buffer | string) => Buffer.from(v).toString('base64url');

/** Accepts the service-account JSON as text (env var). Anything unusable gives the disabled sender; the server then runs without push. */
export function fcmFromEnv(raw: string | undefined, fetchFn: typeof fetch = fetch, now: () => number = Date.now): PushSender {
  if (!raw || !raw.trim()) return OFF;
  let a: Account;
  try { a = JSON.parse(raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8')) as Account; } catch { return OFF; }
  if (!a.client_email || !a.private_key || !a.project_id) return OFF;
  const tokenUri = a.token_uri || 'https://oauth2.googleapis.com/token';
  let access: { value: string; until: number } | null = null;

  async function accessToken(): Promise<string | null> {
    if (access && access.until > now() + 60_000) return access.value;
    const iat = Math.floor(now() / 1000);
    const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' })), claim = b64u(JSON.stringify({ iss: a.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: tokenUri, iat, exp: iat + 3600 }));
    const sig = createSign('RSA-SHA256').update(`${head}.${claim}`).sign(a.private_key).toString('base64url');
    const r = await fetchFn(tokenUri, { method: 'POST', signal: AbortSignal.timeout(10_000), headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claim}.${sig}` }) });
    if (!r.ok) return null;
    const j = await r.json() as { access_token?: string; expires_in?: number };
    if (!j.access_token) return null;
    access = { value: j.access_token, until: now() + (j.expires_in ?? 3600) * 1000 };
    return access.value;
  }
  return {
    configured: true,
    async send(m) {
      try {
        const t = await accessToken(); if (!t) return 'retry';
        const r = await fetchFn(`https://fcm.googleapis.com/v1/projects/${a.project_id}/messages:send`, { method: 'POST', signal: AbortSignal.timeout(10_000), headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' },
          body: JSON.stringify({ message: { token: m.token, notification: { title: m.title, body: m.body }, data: { kind: m.kind, open: m.open ?? 'introductions' }, android: { priority: 'HIGH', ttl: '86400s', notification: { channel_id: 'olora_updates', ...(m.tag ? { tag: m.tag } : {}) } } } }) });
        if (r.ok) return 'sent';
        // Google's own code for the device is in error.details[].errorCode (FcmError); error.status holds a general one (NOT_FOUND, INVALID_ARGUMENT).
        // Only a device that is gone, or a token Google calls malformed, is forgotten: a bad request of ours must not wipe out everyone's phones.
        if (r.status === 404 || r.status === 400) {
          const j = await r.json().catch(() => ({})) as { error?: { status?: string; message?: string; details?: Array<{ errorCode?: string }> } }, code = (j.error?.details ?? []).map((x) => x.errorCode).find(Boolean);
          return code === 'UNREGISTERED' || (r.status === 404 && !code) || (r.status === 400 && /registration token/i.test(j.error?.message ?? '')) ? 'dead' : 'retry';
        }
        if (r.status === 401) access = null;
        return 'retry';
      } catch { return 'retry'; }
    },
  };
}
