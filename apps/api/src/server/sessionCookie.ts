// Browser sessions in an HttpOnly cookie instead of a token that page scripts can read (docs/session-cookie-migration.md).
// Off unless SESSION_COOKIE is set. Only for web origins; the Android app (capacitor://localhost, https://localhost) keeps its bearer token.
import { createHash, timingSafeEqual } from 'node:crypto';

export const COOKIE = '__Host-olora_session';
export type CookieMode = 'off' | 'on' | 'only';
export const parseCookieMode = (v: string | undefined): CookieMode | null => { const s = (v ?? '').trim().toLowerCase(); return s === '' || s === '0' || s === 'off' ? 'off' : s === '1' || s === 'on' ? 'on' : s === 'only' ? 'only' : null; };
const NATIVE = new Set(['capacitor://localhost', 'https://localhost', 'http://localhost']);
const TOKEN = /^[A-Za-z0-9_-]{32,128}$/;

/** Only the page origins that are real websites; never the native app's. */
export const isWebOrigin = (origin: unknown, allowed: Set<string>): origin is string => typeof origin === 'string' && allowed.has(origin) && !NATIVE.has(origin);
export function readCookie(header: unknown): string | null {
  if (typeof header !== 'string') return null;
  for (const part of header.split(';')) { const i = part.indexOf('='); if (i > 0 && part.slice(0, i).trim() === COOKIE) { const v = part.slice(i + 1).trim(); return TOKEN.test(v) ? v : null; } }
  return null;
}
/** Derived from the session token, so a page that cannot read the cookie cannot make it. It cannot be turned back into the token. */
export const csrfOf = (token: string): string => createHash('sha256').update('olora-csrf:' + token).digest('hex');
export function csrfOk(token: string, header: unknown): boolean {
  if (typeof header !== 'string') return false;
  const a = Buffer.from(csrfOf(token)), b = Buffer.from(header);
  return a.length === b.length && timingSafeEqual(a, b);
}
export const setCookie = (token: string, expiresAt: Date, now = Date.now()): string =>
  `${COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, Math.floor((expiresAt.getTime() - now) / 1000))}`;
export const clearCookie = (): string => `${COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
export const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
