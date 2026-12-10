// Search-term handling for people finding. Pure and deterministic: no AI, no semantic guessing.
// Rules: a term matches only as a WHOLE token or whole phrase (so "art" never matches "cartography"); technical terms keep their punctuation
// (c++, c#, .net, node.js); a short word is a search term only if it is on the SHORT_TECH list (so "to" or "is" never are); aliases are explicit and listed below.
// normText() is mirrored by the SQL function wcim_norm_text (migration 0037): both sides MUST stay identical, and the tests check the JS side against fixed cases.

/** Characters turned into spaces. NOT included: letters of any script, digits, "+", "#" and "." (kept for c++, c#, .net, node.js). */
export const SEPARATORS = ',;:!?()[]{}"\'/\\|<>=*@^~`&$%_-\u00a0\u2013\u2014\u2018\u2019\u201c\u201d\u2026';
const SPACES = ' '.repeat(SEPARATORS.length);

export function normText(text: string): string {
  let v = text.normalize('NFKC').toLowerCase();
  let out = '';
  for (const ch of v) { const i = SEPARATORS.indexOf(ch); out += i >= 0 ? ' ' : ch; }
  v = out.replace(/\.+(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
  return v;
}

/** Short words that ARE meaningful search terms. Everything else shorter than three characters is dropped. */
export const SHORT_TECH = new Set(['ai', 'ml', 'ux', 'ui', 'c', 'go', 'js', 'ts', 'qa', 'vr', 'ar', 'xr', 'ci', 'cd', 'bi', 'pm', 'hr', 'c++', 'c#', 'f#', 'r']);
/** Technical terms that begin with a dot, or contain "." / "+" / "#", and must not be cut apart. */
const KEEP_DOT_LEAD = new Set(['.net']);

/** Scripts where a two-character word is normal. Note: these scripts are written without spaces, and there is no word segmentation here, so whole-token matching only works where the text is spaced. */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

const STOP = new Set(['someone', 'person', 'people', 'looking', 'experienced', 'with', 'who', 'the', 'and', 'for', 'about', 'want', 'meet', 'find', 'need', 'help', 'that', 'has', 'have', 'from', 'into', 'work', 'working']);

/** Explicit alias groups: every member means the same thing for matching. Phrases are allowed. Edit here; nothing is inferred. */
export const ALIAS_GROUPS: string[][] = [
  ['ai', 'artificial intelligence'], ['ml', 'machine learning'], ['nlp', 'natural language processing'], ['ux', 'user experience'], ['ui', 'user interface'],
  ['vr', 'virtual reality'], ['ar', 'augmented reality'], ['js', 'javascript'], ['ts', 'typescript'], ['golang', 'go'], ['.net', 'dotnet'], ['c#', 'csharp'],
  ['c++', 'cpp'], ['api', 'apis'], ['sql', 'postgresql', 'postgres'], ['k8s', 'kubernetes'], ['qa', 'quality assurance'], ['pm', 'product management'], ['hr', 'human resources'],
];
const GROUP_OF = new Map<string, string[]>();
for (const g of ALIAS_GROUPS) for (const m of g) GROUP_OF.set(m, g);

function cleanWord(w: string): string {
  let x = w.replace(/\.+$/, '');
  if (x.startsWith('.') && !KEEP_DOT_LEAD.has(x)) x = x.replace(/^\.+/, '');
  if (!/^[\p{L}\p{N}.]+(\+\+|#)$/u.test(x)) x = x.replace(/[+#]+$/, ''); // keep the "++" of c++ and the "#" of c#; strip stray ones
  return x.replace(/^[+#]+/, '');
}

/** Words worth matching, in order, without repeats. */
export function words(text: string): string[] {
  const out: string[] = [];
  for (const raw of normText(text).split(' ')) {
    const w = cleanWord(raw); if (!w || STOP.has(w)) continue;
    if (w.length >= 3 || SHORT_TECH.has(w) || (w.length >= 2 && CJK.test(w))) out.push(w); // two characters are a full word in Han, Kana and Hangul
  }
  return [...new Set(out)];
}

/** The words of `text` plus the alias groups they (or two- and three-word phrases in the text) belong to. Capped. */
export function expandedTerms(text: string, baseCap = 8, cap = 40): string[] {
  const base = words(text).slice(0, baseCap), norm = ' ' + normText(text) + ' ', out = new Set<string>(base);
  for (const w of base) for (const m of GROUP_OF.get(w) ?? []) out.add(m);
  for (const [phrase, g] of GROUP_OF) if (phrase.includes(' ') && norm.includes(' ' + phrase + ' ')) for (const m of g) out.add(m);
  return [...out].slice(0, cap);
}

/** Whole-token / whole-phrase test, the same rule the database applies. */
export const hasTerm = (text: string, term: string): boolean => (' ' + normText(text) + ' ').includes(' ' + term + ' ');
export const hasAny = (text: string, terms: readonly string[]): boolean => { const n = ' ' + normText(text) + ' '; return terms.some((t) => n.includes(' ' + t + ' ')); };
/** Escape for a LIKE pattern (terms never contain % or _ after normalisation, but this keeps the SQL honest). */
export const likeEscape = (s: string): string => s.replace(/[\\%_]/g, '\\$&');
