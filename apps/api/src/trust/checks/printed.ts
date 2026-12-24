// Does the rest of the page say the same as the machine-readable lines? Looks for each value from the lines in the other printed text.
// "Not found" is common (other alphabets, decorated print, a weak picture) and only means "please look". It is never a reason to refuse anyone.
import type { Zone } from './mrz.ts';
import { daysIn, type Ymd } from '../idv/age.ts';
export interface Printed { dob: boolean; expiry: boolean; number: boolean; name: boolean }
const MONTH = ['JAN', 'FEB', 'MAR', 'APR', 'MA[YI]', 'JU[NI]N?', 'JU[LI]L?', 'AU?[GO]', 'SEP', 'O[CK]T', 'NOV', 'DE[CZ]'];
const plain = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
function hasDate(t: string, d: Ymd): boolean {
  const D = String(d.d).padStart(2, '0'), M = String(d.m).padStart(2, '0'), Y = `(?:${d.y}|${String(d.y).slice(2)})`, sep = '[ ./,-]{1,3}';
  return new RegExp(`(?<!\\d)${D}${sep}${M}${sep}${Y}(?!\\d)|(?<!\\d)${M}${sep}${D}${sep}${d.y}(?!\\d)|(?<!\\d)${d.y}${sep}${M}${sep}${D}(?!\\d)|(?<!\\d)${D}[^\\d\\n]{0,14}${MONTH[d.m - 1]}[^\\d\\n]{0,12}${Y}(?!\\d)`).test(t);
}
export function printedAgrees(text: string, z: Zone): Printed {
  const t = plain(text).split('\n').filter((l) => !/[<«]/.test(l) && !/\S{28,}/.test(l)).join('\n'), tight = t.replace(/[^A-Z0-9\n]/g, ''), words = `${z.surname}`.split(' ').filter((w) => w.length > 1); // without the machine-readable lines themselves
  return { dob: hasDate(t, z.dob), expiry: hasDate(t, z.expiry), number: tight.includes(z.number), name: words.length > 0 && words.every((w) => tight.includes(w)) };
}
export const found = (p: Printed): number => Number(p.dob) + Number(p.expiry) + Number(p.number) + Number(p.name);
/** Every date that can be read in the text, in each order it could mean. Used where a document has no lines: a second reading beside the reviewer's. */
export function datesIn(text: string): Ymd[] {
  const t = plain(text), out = new Map<string, Ymd>(), put = (y: number, m: number, d: number): void => { if (y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= daysIn(y, m) && out.size < 40) out.set(`${y}-${m}-${d}`, { y, m, d }); };
  for (const m of t.matchAll(/(?<!\d)(\d{1,2})[ ./-]{1,3}(\d{1,2})[ ./-]{1,3}(\d{4})(?!\d)/g)) { put(+m[3]!, +m[2]!, +m[1]!); put(+m[3]!, +m[1]!, +m[2]!); }
  for (const m of t.matchAll(/(?<!\d)(\d{4})[ ./-]{1,3}(\d{1,2})[ ./-]{1,3}(\d{1,2})(?!\d)/g)) put(+m[1]!, +m[2]!, +m[3]!);
  for (const [i, name] of MONTH.entries()) for (const m of t.matchAll(new RegExp(`(?<!\\d)(\\d{1,2})[^\\d\\n]{0,14}${name}[^\\d\\n]{0,12}(\\d{4})(?!\\d)`, 'g'))) put(+m[2]!, i + 1, +m[1]!);
  return [...out.values()];
}
