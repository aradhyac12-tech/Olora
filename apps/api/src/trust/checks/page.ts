// Reads a document that has neither machine-readable lines nor a barcode: driving licences of the EU model, and cards with English labels.
// Nothing on such a page can check itself, so the picture is read twice in two different ways (vision/worker.ts) and a value counts only when both readings give the same one.
// That shows it was read correctly. It does NOT show that the document is genuine. Anything missing means "a person looks", never "refused".
import { parseYmd, type Ymd } from '../idv/age.ts';
import type { Zone } from './mrz.ts';
import type { DocProfile } from './documents.ts';
/** What the page says; `state` and `kind`: the page itself names the chosen country and the kind of document. */
export interface PageRead { zone: Zone; state: boolean; kind: boolean }

const plain = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/Ø/gi, 'O').replace(/Æ/gi, 'AE').replace(/Ł/gi, 'L').replace(/ß/g, 'SS').replace(/Đ/gi, 'D').toUpperCase();
/** How each country writes its own name on its licence, without accents. English names come from the platform. */
const OWN: Record<string, string> = { AT: 'OSTERREICH', BE: 'BELGIE|BELGIQUE|BELGIEN', BG: 'BULGARIA', HR: 'HRVATSKA', CY: 'CYPRUS|KIBRIS', CZ: 'CESKA REPUBLIKA', DE: 'DEUTSCHLAND', DK: 'DANMARK', EE: 'EESTI', ES: 'ESPANA', FI: 'SUOMI|FINLAND', FR: 'FRANCAISE|FRANCE', GB: 'UNITED KINGDOM|DVLA|DVA', GR: 'HELLENIC|ELLINIKI', HU: 'MAGYARORSZAG|MAGYAR', IE: 'EIRE|IRELAND|CEADUNAS', IS: 'ISLAND', IT: 'ITALIANA|ITALIA', LI: 'LIECHTENSTEIN', LT: 'LIETUVOS|LIETUVA', LU: 'LUXEMBOURG', LV: 'LATVIJAS|LATVIJA', MT: 'MALTA', NL: 'NEDERLAND|NEDERLANDEN', NO: 'NORGE|NOREG', PL: 'POLSKA', PT: 'PORTUGUESA|PORTUGAL', RO: 'ROMANIA', SE: 'SVERIGE', SI: 'SLOVENIJA', SK: 'SLOVENSKA', IN: 'INDIA|INDIAN|BHARAT' };
const LICENCE = /DRIV(?:ING|ER)\W{0,2}S? ?LICEN[CS]E|PERMIS DE CONDUIRE|FUHRERSCHEIN|PERMISO DE CONDUC|PATENTE DI GUIDA|CARTA DE CONDU|RIJBEWIJS|KORKORT|KOREKORT|FORERKORT|AJOKORTTI|PRAWO JAZDY|RIDICSKY PRUKAZ|VODICSKY PREUKAZ|VOZACKA DOZVOLA|VOZNISKO DOVOLJENJE|VEZETOI ENGEDELY|PERMIS DE CONDUCERE|JUHILUBA|VAIRUOTOJO PAZYMEJIMAS|VADITAJA APLIECIBA|OKUSKIRTEINI|LICENZJA TAS-SEWQAN|CEADUNAS TIOMANA|ADEIA ODIGISIS/;
const CARD = /IDENTITY|IDENTIFICATION|NATIONAL ID|ID CARD|RESIDENCE PERMIT|RESIDENT/;
const english = (c: string): string => { try { return plain(new Intl.DisplayNames(['en'], { type: 'region' }).of(c) ?? ''); } catch { return ''; } };
function names(t: string, c: string): boolean { const all = [...(OWN[c] ?? '').split('|'), english(c)].filter((x) => x.length > 2); return all.some((x) => new RegExp(`(?<![A-Z])${x.replace(/[^A-Z ]/g, '.')}(?![A-Z])`).test(t)); }

const MONTHS = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ');
/** One date in a piece of text, in the order this document uses. Two different dates, or an order that cannot be known, give nothing. */
function oneDate(s: string, order: DocProfile['dates']): Ymd | null {
  const out = new Map<string, Ymd>(), put = (y: string, m: number, d: string): void => { const v = parseYmd(`${y}-${String(m).padStart(2, '0')}-${d.padStart(2, '0')}`); if (v) out.set(`${v.y}-${v.m}-${v.d}`, v); };
  for (const m of s.matchAll(/(?<!\d)(\d{1,2})[ ./-]{1,2}(\d{1,2})[ ./-]{1,2}((?:19|20)\d{2})(?!\d)/g)) { if (order !== 'mdy') put(m[3]!, +m[2]!, m[1]!); if (order !== 'dmy') put(m[3]!, +m[1]!, m[2]!); }
  for (const m of s.matchAll(/(?<!\d)((?:19|20)\d{2})[./-](\d{1,2})[./-](\d{1,2})(?!\d)/g)) put(m[1]!, +m[2]!, m[3]!);
  for (const m of s.matchAll(/(?<!\d)(\d{1,2})[ ./-]{0,2}([A-Z]{3})[A-Z]*[ ./,-]{0,2}((?:19|20)\d{2})(?!\d)/g)) { const i = MONTHS.indexOf(m[2]!); if (i >= 0) put(m[3]!, i + 1, m[1]!); }
  return out.size === 1 ? [...out.values()][0]! : null;
}
const word = (s: string): string => s.replace(/[^A-Z' -]/g, ' ').replace(/\s+/g, ' ').replace(/^[\s'-]+|[\s'-]+$/g, '');
const code = (s: string): string => s.replace(/[^A-Z0-9]/g, '');

interface Found { dob: Ymd; expiry: Ymd; number: string; surname: string; given: string }
/** The numbered fields of the EU model: 1 surname, 2 first names, 3 birth date and place, 4a issued, 4b valid until, 5 number. */
function numbered(t: string): Found | null {
  const field = (n: string, rest: string): string | null => { const m = new RegExp(`(?:^|[^A-Z0-9])${n}[.,:]\\s*(${rest})`, 'm').exec(t); return m ? m[1]! : null; };
  const surname = word(field('1', "[A-Z][A-Z' -]+") ?? ''), given = word(field('2', "[A-Z][A-Z' -]+") ?? ''), dob = oneDate(field('3', '\\d[\\d ./-]{7,11}') ?? '', 'dmy'), expiry = oneDate(field('4 ?[B8]', '\\d[\\d ./-]{7,11}') ?? '', 'dmy'), number = code(field('5', '[A-Z0-9][A-Z0-9 /.-]{4,}') ?? '');
  return surname.length > 1 && given.length > 1 && dob && expiry && number.length >= 5 ? { surname, given, dob, expiry, number } : null;
}
// ---- cards with English labels
const DOB = /(?:DATE OF BIRTH|BIRTH ?DATE|D\.?O\.?B\.?|BORN)/, UNTIL = /(?:VALID (?:TILL|UNTIL|UPTO|UP TO|THRU)|VALIDITY(?: ?\(?NT\)?)?|(?:DATE OF )?EXPIR(?:Y|ES|ATION)(?: DATE)?|EXP)/, NO = /(?:(?:DL|LICEN[CS]E|CARD|DOCUMENT|IDENTITY|ID|PERMIT) ?(?:NO|NUMBER|NUM|#)|(?:^|\s)DL)/;
/** Somebody else's name on the card: a parent or a husband. Never taken for the holder's. */
const OTHER = /(?:S ?\/ ?[OD]|D ?\/ ?[OD]|W ?\/ ?O|C ?\/ ?O|SON|DAUGHTER|WIFE|HUSBAND|FATHER|MOTHER|GUARDIAN|SPOUSE)/, LABEL = /DATE|BIRTH|BLOOD|ADDRESS|VALID|ISSUE|EXPIR|SEX|GENDER|NATIONAL|LICEN|NUMBER|SIGNATURE|AUTHORITY|GOVERNMENT|REPUBLIC/;
function labelled(t: string, order: DocProfile['dates']): Found | null {
  const l = t.split('\n').map((x) => x.trim()).filter(Boolean);
  /** What stands after a label: on the same line, otherwise on the next one. */
  const after = (label: RegExp, take: (s: string) => string | null, skip?: RegExp): string | null => { for (let i = 0; i < l.length; i++) { if (skip?.test(l[i]!)) continue; const m = label.exec(l[i]!); if (!m) continue; const here = take(l[i]!.slice(m.index + m[0].length)); if (here) return here; if (l[i + 1] && !skip?.test(l[i + 1]!)) { const next = take(l[i + 1]!); if (next) return next; } } return null; };
  const day = (label: RegExp): Ymd | null => { const s = after(label, (x) => (oneDate(x, order) ? x : null)); return s ? oneDate(s, order) : null; };
  const person = (s: string): string | null => { const w = word(s.split(/\s{3,}|\d/)[0]!); return w.length > 1 && !LABEL.test(w) ? w : null; };
  const number = code(after(NO, (s) => { const m = /[A-Z]{0,3}[ -]?\d[A-Z0-9 /-]{4,20}/.exec(s); return m && !oneDate(m[0], 'any') && (code(m[0]).match(/\d/g) ?? []).length >= 4 ? m[0] : null; }) ?? '');
  let surname = after(/(?:SURNAME|LAST NAME|FAMILY NAME|(?:^|\s)LN(?=\s))/, person, OTHER) ?? '', given = after(/(?:GIVEN NAMES?|FIRST NAMES?|FORENAMES?|(?:^|\s)FN(?=\s))/, person, OTHER) ?? '';
  if (!surname || !given) { const w = (after(/(?:^|[^A-Z])(?:FULL |HOLDER'?S? )?NAME(?![A-Z])/, person, OTHER) ?? '').split(' ').filter(Boolean); if (w.length < 2) return null; surname = w[w.length - 1]!; given = w.slice(0, -1).join(' '); }
  const dob = day(DOB), expiry = day(UNTIL); return dob && expiry && number.length >= 5 ? { surname, given, dob, expiry, number } : null;
}
const eq = (a: Ymd, b: Ymd): boolean => a.y === b.y && a.m === b.m && a.d === b.d;
/** Null unless both readings of the same picture agree on the name, both dates and the number. */
export function readPage(texts: string[], p: DocProfile): PageRead | null {
  if (texts.length < 2 || p.lines === 'always' || p.barcode) return null; const T = texts.map(plain), look = (t: string): Found | null => (p.type === 'driving_licence' ? numbered(t) : null) ?? labelled(t, p.dates), [a, b] = [look(T[0]!), look(T[1]!)]; if (!a || !b) return null;
  if (a.number !== b.number || a.surname !== b.surname || a.given !== b.given || !eq(a.dob, b.dob) || !eq(a.expiry, b.expiry)) return null;
  return { zone: { format: 'PAGE', code: '', country: p.country, number: a.number, dob: a.dob, expiry: a.expiry, surname: a.surname, given: a.given }, state: T.some((t) => names(t, p.country)), kind: T.some((t) => (p.type === 'driving_licence' ? LICENCE : CARD).test(t)) };
}
