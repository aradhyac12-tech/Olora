// Contact-matching tokens. What the server receives from a phone is sha256(normalised value) (so the phone never sends an address or number in the clear);
// what the server STORES and compares is HMAC-SHA256(secret key, channel ':' that hash). The key lives only in the API's environment.
// Honest limits (see docs/contact-matching-security.md): this protects the stored table (a database leak alone cannot be dictionary-attacked) and makes lookups indexed.
// It does NOT hide a value from someone who can read the request itself, because sha256 of an email is guessable. Only an OPRF/PSI protocol would.
import { createHash, createHmac } from 'node:crypto';

export type Channel = 'email' | 'phone';
export interface MatchKey { version: number; key: Buffer }
export interface MatchKeys { current: MatchKey; all: MatchKey[] }

/** "2:<base64url>,1:<base64url>" — the first entry signs new tokens; the others are accepted only while a rotation is under way. */
export function parseMatchKeys(raw: string | undefined, production: boolean): { keys: MatchKeys | null; problem?: string } {
  const text = (raw ?? '').trim();
  if (!text) {
    if (production) return { keys: null, problem: 'CONTACT_MATCH_KEYS is not set; finding people by contacts is switched off' };
    const dev = { version: 1, key: createHmac('sha256', 'olora-development-only').update('contact-match').digest() }; // development and tests only; never used in production
    return { keys: { current: dev, all: [dev] } };
  }
  // A single bare secret (what a host's "generate a value" button produces) is key version 1; its bytes are the SHA-256 of the text. Rotation uses the explicit form below.
  if (!text.includes(':') && !text.includes(',')) {
    if (text.length < 32) return { keys: null, problem: 'CONTACT_MATCH_KEYS is too short; use at least 32 random characters' };
    const k = { version: 1, key: createHash('sha256').update(text, 'utf8').digest() };
    return { keys: { current: k, all: [k] } };
  }
  const all: MatchKey[] = [];
  for (const part of text.split(',')) {
    const m = /^(\d{1,4}):([A-Za-z0-9_-]{43,})$/.exec(part.trim());
    if (!m) return { keys: null, problem: 'CONTACT_MATCH_KEYS must look like "2:<base64url key>,1:<older key>" with keys of at least 32 random bytes' };
    const key = Buffer.from(m[2]!, 'base64url');
    if (key.length < 32 || Number(m[1]) < 1 || Number(m[1]) > 32000 || all.some((k) => k.version === Number(m[1]))) return { keys: null, problem: 'CONTACT_MATCH_KEYS has a short, repeated or out-of-range key' };
    all.push({ version: Number(m[1]), key });
  }
  return { keys: { current: all[0]!, all } };
}

export const tokenOf = (k: MatchKey, channel: Channel, valueHash: string): Buffer => createHmac('sha256', k.key).update(`${channel}:${valueHash}`, 'utf8').digest();

/** The same rules run on the phone: Unicode NFKC, trim, lower-case, one "@", a dot in the domain, no spaces, at most 254 characters. */
export function normalizeEmail(raw: string): string | null {
  const v = raw.normalize('NFKC').trim().toLowerCase();
  return v.length <= 254 && /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(v) ? v : null;
}
