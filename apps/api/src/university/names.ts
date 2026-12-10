// Pure identity-name comparison for university evidence. A matching name is NEVER proof of identity on its own: this only decides whether a
// reviewer may proceed (match), must explain themselves (ambiguous) or must stop (mismatch). Nothing here reads a document.
const CYR: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts',
  ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', ү: 'u', ө: 'o', ң: 'n', ҥ: 'n', ґ: 'g', і: 'i', ї: 'i', є: 'e' };
const VARIANTS: Array<[RegExp, string]> = [[/kh/g, 'h'], [/ts/g, 'c'], [/zh/g, 'j'], [/sh/g, 's'], [/ch/g, 'c'], [/yu/g, 'u'], [/ya/g, 'a'], [/y/g, 'i'], [/w/g, 'v'], [/q/g, 'k'], [/x/g, 'ks'], [/(.)\1+/g, '$1']];
/** Lower-case, de-accent, transliterate Cyrillic and drop punctuation. */
export function latinise(s: string): string {
  const lowered = s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
  let out = ''; for (const ch of lowered) out += CYR[ch] ?? ch;
  return out.replace(/[^a-z\s'-]/g, ' ').replace(/['-]/g, '').replace(/\s+/g, ' ').trim();
}
/** Collapse the spelling variants that differ between transliteration schemes (Yuliya/Iuliia, Kh/H, double letters). */
export const phonetic = (token: string): string => VARIANTS.reduce((t, [re, to]) => t.replace(re, to), token);
const tokens = (s: string): string[] => latinise(s).split(' ').filter(Boolean).map(phonetic).filter(Boolean);
const lev = (a: string, b: string): number => { const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]); for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length]![b.length]!; };
const same = (a: string, b: string): boolean => a === b || (a.length >= 4 && b.length >= 4 && lev(a, b) <= 1);
const initialOf = (a: string, b: string): boolean => (a.length === 1 && b.startsWith(a)) || (b.length === 1 && a.startsWith(b));

export type NameMatch = 'match' | 'ambiguous' | 'mismatch' | 'unknown';
/**
 * `account` is the OLOra display name, `document` the name printed on the document (typed by the reviewer).
 * match: every token of the shorter name appears in the other (any order), with at most spelling variants.
 * ambiguous: exactly one token pair differs or only initials / a single token agree; a human must explain.
 * mismatch: nothing meaningful in common.  unknown: either side is empty.
 */
export function compareNames(account: string | null | undefined, document: string | null | undefined): NameMatch {
  const a = tokens(account ?? ''), d = tokens(document ?? '');
  if (!a.length || !d.length) return 'unknown';
  const [small, big] = a.length <= d.length ? [a, d] : [d, a];
  const used = new Set<number>(); let exact = 0, initials = 0;
  for (const t of small) { const i = big.findIndex((u, k) => !used.has(k) && same(t, u)); if (i >= 0) { used.add(i); exact++; continue; }
    const j = big.findIndex((u, k) => !used.has(k) && initialOf(t, u)); if (j >= 0) { used.add(j); initials++; } }
  if (exact === small.length && small.length >= 2) return 'match';
  if (exact === small.length && small.length === 1) return 'ambiguous'; // a single shared word is not an identity
  if (exact >= 1 && exact + initials === small.length) return 'ambiguous';
  if (exact >= 1) return 'ambiguous'; // some words agree and some do not: a legitimate name change is possible, so a human decides and must say why
  return 'mismatch';
}
