// Date of birth and the 18+ rule. Everything is computed on the server from the current UTC date, in the Gregorian calendar.
export interface Ymd { y: number; m: number; d: number }
const leap = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
export const daysIn = (y: number, m: number): number => [31, leap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;
/** Strict ISO date "YYYY-MM-DD" that really exists in the calendar; null otherwise. */
export function parseYmd(s: unknown): Ymd | null {
  if (typeof s !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s); if (!m) return null;
  const y = +m[1]!, mo = +m[2]!, d = +m[3]!;
  if (y < 1900 || mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo)) return null;
  return { y, m: mo, d };
}
export const utcToday = (now: Date = new Date()): Ymd => ({ y: now.getUTCFullYear(), m: now.getUTCMonth() + 1, d: now.getUTCDate() });
export const cmp = (a: Ymd, b: Ymd): number => a.y - b.y || a.m - b.m || a.d - b.d;
export const fmt = (a: Ymd): string => `${String(a.y).padStart(4, '0')}-${String(a.m).padStart(2, '0')}-${String(a.d).padStart(2, '0')}`;
/** Completed years on `today`. A 29 February birthday is treated as occurring on 1 March in a common year (the stricter reading: nobody is adult a day early). */
export function completedYears(dob: Ymd, today: Ymd): number {
  const bm = dob.m === 2 && dob.d === 29 && !leap(today.y) ? { m: 3, d: 1 } : { m: dob.m, d: dob.d };
  let age = today.y - dob.y;
  if (today.m < bm.m || (today.m === bm.m && today.d < bm.d)) age--;
  return age;
}
export type DobCheck = { ok: true; dob: Ymd; age: number } | { ok: false; reason: 'invalid_date' | 'future_date' | 'under_18' };
/** The mandatory rule: age >= 18, completed years, no rounding. */
export function checkDob(raw: unknown, now: Date = new Date()): DobCheck {
  const dob = parseYmd(raw); if (!dob) return { ok: false, reason: 'invalid_date' };
  const today = utcToday(now); if (cmp(dob, today) > 0) return { ok: false, reason: 'future_date' };
  const age = completedYears(dob, today);
  return age >= 18 ? { ok: true, dob, age } : { ok: false, reason: 'under_18' };
}
