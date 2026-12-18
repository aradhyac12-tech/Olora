// Passport input validation. This proves the INPUT is well formed. It never proves the passport is genuine.
import { cmp, daysIn, fmt, parseYmd, utcToday, type Ymd } from './age.ts';
const FORMATS: Record<string, RegExp> = {
  IN: /^[A-PR-WY][1-9]\d{6}$/, KG: /^[A-Z]{1,2}\d{7}$/, KZ: /^[A-Z]\d{8}$/, RU: /^\d{9}$/, UZ: /^[A-Z]{2}\d{7}$/, US: /^[A-Z0-9]\d{8}$/, GB: /^\d{9}$/,
  DE: /^[CFGHJKLMNPRTVWXYZ0-9]{9}$/, FR: /^\d{2}[A-Z]{2}\d{5}$/, CN: /^(?:[EGDSP]\d{8}|[EG][A-Z]\d{7})$/, PK: /^[A-Z]{2}\d{7}$/, BD: /^(?:[A-Z]\d{8}|[A-Z]{2}\d{7})$/, TR: /^[A-Z]\d{8}$/,
};
export const GENERIC_PASSPORT = /^[A-Z0-9]{6,9}$/; // ICAO allows up to 9 characters; countries not listed above get this weaker check
let names: Intl.DisplayNames | null = null;
export function isIsoCountry(code: unknown): code is string {
  if (typeof code !== 'string' || !/^[A-Z]{2}$/.test(code)) return false;
  try { names ??= new Intl.DisplayNames(['en'], { type: 'region' }); const n = names.of(code); return !!n && n !== code && code !== 'ZZ'; } catch { return false; }
}
/** Upper case, no spaces, hyphens or slashes. The characters themselves are never altered. */
export const normalisePassportNumber = (s: string): string => s.normalize('NFKC').toUpperCase().replace(/[\s\-/.]/g, '');
export type PassportCheck = { ok: true; number: string; format: 'country' | 'generic'; expiry: Ymd } | { ok: false; reason: 'unsupported_country' | 'invalid_number' | 'invalid_expiry' | 'expired' };
export function checkPassport(country: unknown, rawNumber: unknown, rawExpiry: unknown, now: Date = new Date()): PassportCheck {
  if (!isIsoCountry(country)) return { ok: false, reason: 'unsupported_country' };
  const number = typeof rawNumber === 'string' ? normalisePassportNumber(rawNumber) : '';
  const re = FORMATS[country], good = re ? re.test(number) : GENERIC_PASSPORT.test(number);
  if (!good) return { ok: false, reason: 'invalid_number' };
  const expiry = parseYmd(rawExpiry); if (!expiry) return { ok: false, reason: 'invalid_expiry' };
  if (cmp(expiry, utcToday(now)) < 0) return { ok: false, reason: 'expired' };               // valid through its expiry date
  if (expiry.y > utcToday(now).y + 20) return { ok: false, reason: 'invalid_expiry' };       // no passport lasts that long
  return { ok: true, number, format: re ? 'country' : 'generic', expiry };
}
/** Last four characters only. */
export const maskCredential = (n: string): string => (n.length <= 4 ? '****' : '*'.repeat(n.length - 4) + n.slice(-4));

// ---- ICAO Doc 9303 machine readable zone (TD3, two lines of 44). Check digits are arithmetic: they catch typing mistakes and prove nothing else.
const W = [7, 3, 1];
const val = (ch: string): number => (ch === '<' ? 0 : /\d/.test(ch) ? +ch : ch.charCodeAt(0) - 55);
export const checkDigit = (s: string): number => [...s].reduce((a, ch, i) => a + val(ch) * W[i % 3]!, 0) % 10;
export interface Mrz { number: string; dob: Ymd; expiry: Ymd; country: string; surname: string; given: string }
export function parseMrzTd3(l1: string, l2: string, now: Date = new Date()): { ok: true; mrz: Mrz } | { ok: false; reason: 'mrz_format' | 'mrz_check_digit' } {
  const a = l1.trim().toUpperCase(), b = l2.trim().toUpperCase();
  if (a.length !== 44 || b.length !== 44 || !/^P[A-Z<]/.test(a) || !/^[A-Z0-9<]{44}$/.test(b)) return { ok: false, reason: 'mrz_format' };
  const ok = (seg: string, d: string) => /^\d$/.test(d) && checkDigit(seg) === +d;
  const composite = b.slice(0, 10) + b.slice(13, 20) + b.slice(21, 43);
  if (!ok(b.slice(0, 9), b[9]!) || !ok(b.slice(13, 19), b[19]!) || !ok(b.slice(21, 27), b[27]!) || !ok(b.slice(28, 42), b[42]!) || !ok(composite, b[43]!)) return { ok: false, reason: 'mrz_check_digit' };
  const ymd = (s: string, future: boolean): Ymd | null => {
    const yy = +s.slice(0, 2), m = +s.slice(2, 4), d = +s.slice(4, 6), cur = utcToday(now).y % 100, century = Math.floor(utcToday(now).y / 100) * 100;
    const y = future ? (yy <= cur + 20 ? century + yy : century - 100 + yy) : (yy <= cur ? century + yy : century - 100 + yy);
    return m >= 1 && m <= 12 && d >= 1 && d <= daysIn(y, m) ? { y, m, d } : null;
  };
  const dob = ymd(b.slice(13, 19), false), expiry = ymd(b.slice(21, 27), true); if (!dob || !expiry) return { ok: false, reason: 'mrz_format' };
  const [sur, giv = ''] = a.slice(5).split('<<');
  return { ok: true, mrz: { number: b.slice(0, 9).replace(/</g, ''), dob, expiry, country: a.slice(2, 5).replace(/</g, ''), surname: (sur ?? '').replace(/</g, ' ').trim(), given: giv.replace(/</g, ' ').trim() } };
}
export const ymdText = fmt;
