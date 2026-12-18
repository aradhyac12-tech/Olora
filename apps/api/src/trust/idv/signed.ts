// The signed provider result. An authorised provider (or the operator's gateway to one) returns the identity attributes it verified, signed with Ed25519.
// OLOra trusts a result only if the signature checks against the key the operator configured for that provider, it is fresh, bound to one attempt, and unused.
import { createPublicKey, createHash, randomBytes, timingSafeEqual, verify } from 'node:crypto';
export const RESULT_MAX_AGE_S = 600;
export interface ProviderResult {
  v: 1; provider: string; attempt: string; state: string; nonce: string; issuedAt: string; // ISO time
  outcome: 'verified' | 'rejected'; credentialType: 'passport' | 'aadhaar' | 'pan';
  given?: string; family?: string; dob?: string; credentialValid?: boolean;
}
/** Canonical bytes: keys sorted, no whitespace. Both sides sign and verify exactly this. */
export const canonical = (o: Record<string, unknown>): string => JSON.stringify(Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))));
export type Verified = { ok: true; result: ProviderResult } | { ok: false; reason: 'bad_signature' | 'malformed' | 'expired' };
export function verifyResult(body: unknown, publicKeyPem: string, now: Date = new Date()): Verified {
  if (!body || typeof body !== 'object') return { ok: false, reason: 'malformed' };
  const { signature, ...rest } = body as Record<string, unknown>;
  if (typeof signature !== 'string' || !/^[A-Za-z0-9_-]{80,100}$/.test(signature)) return { ok: false, reason: 'malformed' };
  let good = false;
  try { good = verify(null, Buffer.from(canonical(rest)), createPublicKey(publicKeyPem), Buffer.from(signature, 'base64url')); } catch { good = false; }
  if (!good) return { ok: false, reason: 'bad_signature' };
  const r = rest as unknown as ProviderResult;
  if (r.v !== 1 || typeof r.provider !== 'string' || typeof r.attempt !== 'string' || typeof r.state !== 'string' || typeof r.nonce !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(r.nonce)
    || (r.outcome !== 'verified' && r.outcome !== 'rejected') || !['passport', 'aadhaar', 'pan'].includes(r.credentialType)) return { ok: false, reason: 'malformed' };
  const t = Date.parse(r.issuedAt); const age = (now.getTime() - t) / 1000;
  if (!Number.isFinite(t) || age > RESULT_MAX_AGE_S || age < -60) return { ok: false, reason: 'expired' };
  return { ok: true, result: r };
}
export const newState = (): { state: string; hash: string } => { const s = randomBytes(24).toString('base64url'); return { state: s, hash: sha(s) }; };
export const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
export const sameHash = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
