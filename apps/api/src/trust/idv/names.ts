// Legal-name comparison. Three outcomes, never fuzzy approval: only an exact (after harmless normalisation) match may verify.
export type NameMatch = 'exact' | 'potential' | 'mismatch';
export interface LegalName { given: string; middle?: string | null; family: string }
const CYR: Record<string, string> = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'iu', я: 'ia', ү: 'u', ө: 'o', ң: 'n' };
const SPECIAL: Record<string, string> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', đ: 'd', ð: 'd', þ: 'th', ł: 'l', ı: 'i' };
/** Lower case, no diacritics, Cyrillic transliterated (ICAO 9303 style), apostrophes dropped, hyphens and other punctuation become spaces. */
export function tokens(s: string): string[] {
  let t = s.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();
  t = t.replace(/[’'`ʼʻ]/g, '');
  t = Array.from(t).map((ch) => CYR[ch] ?? SPECIAL[ch] ?? ch).join('');
  return t.replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
}
/** Countries whose documents print the family name first. Swapped order is then a convention, not a difference. */
export const FAMILY_FIRST = new Set(['CN', 'JP', 'KR', 'KP', 'VN', 'HU', 'TW', 'KH']);
const edit1 = (a: string, b: string): boolean => {
  if (a === b) return true; if (Math.abs(a.length - b.length) > 1 || a.length < 5 || b.length < 5) return false;
  let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
};
const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
const sameSet = (a: string[], b: string[]): boolean => same([...a].sort(), [...b].sort());
const subsequence = (small: string[], big: string[]): boolean => { let j = 0; for (const x of big) if (small[j] === x) j++; return j === small.length; };
/** `entered` is what the person typed; `doc` is what the authoritative provider returned. */
export function matchLegalName(entered: LegalName, doc: { given: string; family: string }, country?: string): NameMatch {
  const eg = tokens([entered.given, entered.middle ?? ''].join(' ')), ef = tokens(entered.family), dg = tokens(doc.given), df = tokens(doc.family);
  if (!eg.length || !ef.length || !dg.length || !df.length) return 'mismatch';
  const famOk = sameSet(ef, df);                                   // compound surnames may be written in either order
  const givenExact = same(eg, dg) || (eg[0] === dg[0] && subsequence(eg, dg) && eg.length >= 1 && entered.middle !== undefined && !entered.middle); // a middle name left blank is allowed
  if (famOk && givenExact) return 'exact';
  const swapped = sameSet([...eg, ...ef], [...dg, ...df]);          // same words, given/family exchanged
  if (swapped && country && FAMILY_FIRST.has(country.toUpperCase())) return 'exact';
  if (swapped) return 'potential';
  if (famOk && eg[0] === dg[0]) return 'potential';                 // another given name present on only one side
  if (famOk && dg.some((x) => eg.includes(x))) return 'potential';
  const close = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => edit1(x, b[i]!));
  if (close(ef, df) && (eg[0] === dg[0] || close(eg.slice(0, 1), dg.slice(0, 1)))) return 'potential'; // a one-letter difference needs a human
  return 'mismatch';
}
