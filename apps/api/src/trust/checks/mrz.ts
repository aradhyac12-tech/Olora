// Machine-readable lines of passports (TD3: 2 x 44) and identity cards (TD1: 3 x 30, TD2: 2 x 36), ICAO Doc 9303. Reads what OCR produced.
// Correct check digits mean the characters were read correctly. They are simple arithmetic anyone can compute: they do NOT show that a document is genuine.
import { checkDigit } from '../idv/passport.ts';
import { cmp, completedYears, daysIn, utcToday, type Ymd } from '../idv/age.ts';
export interface Zone { format: 'TD1' | 'TD2' | 'TD3' | 'AAMVA' | 'PAGE'; code: string; country: string; number: string; dob: Ymd; expiry: Ymd; surname: string; given: string }
export type ZoneRead = { ok: true; zone: Zone } | { ok: false; reason: 'no_zone' | 'zone_unclear' };

const DIGIT: Record<string, string> = { O: '0', Q: '0', D: '0', U: '0', I: '1', L: '1', Z: '2', S: '5', B: '8', G: '6' }; // OCR mix-ups, corrected only where the standard allows nothing but digits; the check digits still have to agree
const digits = (s: string): string => [...s].map((c) => DIGIT[c] ?? c).join('');
const ok = (seg: string, d: string): boolean => /^\d$/.test(d) && checkDigit(seg) === +d;
function date(s: string, future: boolean, now: Date): Ymd | null {
  if (!/^\d{6}$/.test(s)) return null; const t = utcToday(now), cur = t.y % 100, c = Math.floor(t.y / 100) * 100, yy = +s.slice(0, 2), m = +s.slice(2, 4), d = +s.slice(4, 6);
  const y = future ? (yy <= cur + 20 ? c + yy : c - 100 + yy) : (yy <= cur ? c + yy : c - 100 + yy);
  if (m < 1 || m > 12 || d < 1 || d > daysIn(y, m)) return null;
  const out = { y, m, d }; return !future && cmp(out, t) > 0 ? { ...out, y: y - 100 } : out;
}
const names = (s: string): { surname: string; given: string } => { const [a = '', b = ''] = s.split('<<').filter((x, i) => i < 2 || x); return { surname: a.replace(/</g, ' ').trim(), given: b.replace(/</g, ' ').trim() }; };
/** Line length forgives missing fillers at the end, which OCR often drops. */
const fit = (s: string, n: number): string | null => (s.length === n ? s : s.length > n && /^<+$/.test(s.slice(n)) ? s.slice(0, n) : s.length < n && s.length >= n - 8 && s.endsWith('<') ? s.padEnd(n, '<') : null);

export function readZone(text: string, now: Date = new Date()): ZoneRead {
  const lines = text.toUpperCase().split('\n').map((l) => l.replace(/[^A-Z0-9<]/g, '')).filter((l) => l.length >= 26 && l.includes('<')); let seen = false;
  const take = (format: Zone['format'], code: string, country: string, numberSeg: string, numberDigit: string, dobSeg: string, dobDigit: string, expSeg: string, expDigit: string, composite: boolean, name: string): Zone | null => {
    seen = true; const b = digits(dobSeg), e = digits(expSeg);
    if (!ok(numberSeg, digits(numberDigit)) || !ok(b, digits(dobDigit)) || !ok(e, digits(expDigit)) || !composite) return null;
    const dob = date(b, false, now), expiry = date(e, true, now), number = numberSeg.replace(/</g, ''); if (!dob || !expiry || number.length < 5) return null;
    return { format, code, country: country.replace(/</g, ''), number, dob, expiry, ...names(name) };
  };
  for (let i = 0; i + 1 < lines.length; i++) {
    const p1 = fit(lines[i]!, 44), p2 = lines[i + 1]!.length === 44 ? lines[i + 1]! : null;
    if (p1 && p2 && /^P/.test(p1)) {
      const n = p2, c = n.slice(0, 9) + digits(n[9]!) + digits(n.slice(13, 20)) + digits(n.slice(21, 28)) + n.slice(28, 42) + digits(n[42]!), extra = n.slice(28, 42), xd = digits(n[42]!);
      const z = take('TD3', p1.slice(0, 2), p1.slice(2, 5), n.slice(0, 9), n[9]!, n.slice(13, 19), n[19]!, n.slice(21, 27), n[27]!, ok(c, digits(n[43]!)) && (ok(extra, xd) || (/^<+$/.test(extra) && n[42] === '<')), p1.slice(5)); if (z) return { ok: true, zone: z };
    }
    const a1 = fit(lines[i]!, 30), a2 = lines[i + 1]!.length === 30 ? lines[i + 1]! : null, a3 = i + 2 < lines.length ? fit(lines[i + 2]!, 30) : null;
    if (a1 && a2 && a3 && /^[ACI]/.test(a1)) {
      const c = a1.slice(5, 14) + digits(a1[14]!) + a1.slice(15, 30) + digits(a2.slice(0, 7)) + digits(a2.slice(8, 15)) + a2.slice(18, 29);
      const z = take('TD1', a1.slice(0, 2), a1.slice(2, 5), a1.slice(5, 14), a1[14]!, a2.slice(0, 6), a2[6]!, a2.slice(8, 14), a2[14]!, ok(c, digits(a2[29]!)), a3); if (z) return { ok: true, zone: z };
    }
    const b1 = fit(lines[i]!, 36), b2 = lines[i + 1]!.length === 36 ? lines[i + 1]! : null;
    if (b1 && b2 && /^[ACI]/.test(b1)) {
      const c = b2.slice(0, 9) + digits(b2[9]!) + digits(b2.slice(13, 20)) + digits(b2.slice(21, 28)) + b2.slice(28, 35);
      const z = take('TD2', b1.slice(0, 2), b1.slice(2, 5), b2.slice(0, 9), b2[9]!, b2.slice(13, 19), b2[19]!, b2.slice(21, 27), b2[27]!, ok(c, digits(b2[35]!)), b1.slice(5)); if (z) return { ok: true, zone: z };
    }
  }
  return { ok: false, reason: seen || lines.some((l) => l.length >= 28) ? 'zone_unclear' : 'no_zone' };
}
export const adult = (z: Zone, now: Date = new Date()): boolean => completedYears(z.dob, utcToday(now)) >= 18;
export const outOfDate = (z: Zone, now: Date = new Date()): boolean => cmp(z.expiry, utcToday(now)) < 0;
