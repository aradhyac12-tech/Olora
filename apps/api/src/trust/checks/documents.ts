// Which government documents Olora can look at, by issuing country. One place, on purpose: a document that is not here cannot be sent.
// A passport is one of them and never required. Nothing here says that a document is genuine: that is a reviewer's judgement, or the signature on a chip (chip.ts).
//
// TO ADD A DOCUMENT: write a profile, try it with real examples of every version in use, say what cannot be checked in `limits`, add it to documents.unit.test.ts. Never copy a neighbour's profile.
// NOT TESTED WITH REAL DOCUMENTS: none of these profiles has been tried with a genuine document of its country yet (only made-up ones). See docs/DOCUMENTS.md.
import { COUNTRIES, sameState } from './country.ts';
export const DOC_TYPES = ['national_id', 'passport', 'driving_licence', 'residence_permit', 'travel_document'] as const;
export type DocType = (typeof DOC_TYPES)[number];
/** What the software can really do with a document. A result never claims more than this. */
export type Ability = 'text' | 'cross_check' | 'portrait' | 'match' | 'chip'; // there is no 'security_features': nobody has built and measured that for any document
export interface DocProfile {
  id: string; country: string; type: DocType; name: string; authority: string; versions: string;
  /** Pictures needed. */ back: boolean;
  /** Machine-readable lines (ICAO 9303): always there, usual on this kind, or none. */ lines: 'always' | 'usual' | 'none';
  barcode: 'aamva' | null; /** Is an expiry date always printed? */ expiry: 'always' | 'sometimes'; dates: 'dmy' | 'mdy' | 'any';
  /** A chip that follows ICAO 9303 and so can be proved genuine. */ chip: boolean;
  can: Ability[]; /** Software alone never decides. */ review: 'always'; limits: string;
}
type Part = Omit<DocProfile, 'id' | 'country' | 'type' | 'review' | 'can'>;
const make = (country: string, type: DocType, p: Part): DocProfile => ({ ...p, id: `${country}:${type}`, country, type, review: 'always', can: ['text', ...(p.lines !== 'none' || p.barcode ? ['cross_check' as const] : []), 'portrait', 'match', ...(p.chip ? ['chip' as const] : [])] });

// ---- documents that follow one worldwide standard, whatever the country
const PASSPORT: Part = { name: 'Passport', authority: 'The country’s passport office', versions: 'ICAO 9303 TD3', back: false, lines: 'always', barcode: null, expiry: 'always', dates: 'any', chip: true, limits: 'Security features are not checked by software.' };
const TRAVEL: Part = { ...PASSPORT, name: 'Refugee or other travel document', authority: 'The country that gave protection or issued it', limits: 'For convention travel documents, documents for stateless people and similar ones with two printed lines at the bottom. It shows who the person is, not a citizenship.' };
const CARD: Part = { name: 'National ID card', authority: 'The country’s identity office', versions: 'cards with printed <<< lines (ICAO 9303 TD1 or TD2); others are read by a person', back: true, lines: 'usual', barcode: null, expiry: 'sometimes', dates: 'any', chip: true, limits: 'No profile for this country’s card yet: the reviewer has to know or look up what it should look like.' };
// ---- profiles
const EU_CARD: Part = { ...CARD, versions: 'format of Regulation (EU) 2019/1157; older cards are read by a person', limits: 'Older paper or plastic cards may have no lines and no chip.' };
const EU_PERMIT: Part = { ...CARD, name: 'Residence permit', authority: 'The country’s migration office', versions: 'uniform EU format', expiry: 'sometimes', limits: 'Shows a right to live there, not a citizenship.' };
const EU_LICENCE: Part = { name: 'Driving licence', authority: 'Printed in field 4c', versions: 'EU model: 1 surname, 2 first names, 3 birth date and place, 4a issued, 4b valid until, 4c authority, 5 number', back: false, lines: 'none', barcode: null, expiry: 'sometimes', dates: 'dmy', chip: false, limits: 'Nothing on it can be read twice by software, so the reviewer types number and dates.' };
const NA_LICENCE: Part = { name: 'Driver’s license', authority: 'The state or province printed on it', versions: 'AAMVA card design with a PDF417 barcode on the back', back: true, lines: 'none', barcode: 'aamva', expiry: 'always', dates: 'any', chip: false, limits: 'The barcode is not signed: anyone can print one. It only shows that front and back agree.' };
const own = (limits: string, versions: string): Part => ({ ...CARD, versions, limits });
const EU = 'AT BE BG HR CY CZ EE FI FR DE GR HU IT LV LI LT LU MT NL NO PL PT RO SK SI ES SE IS'.split(' ');
const PROFILES = new Map<string, DocProfile>(); const add = (c: string, t: DocType, p: Part): void => { PROFILES.set(`${c}:${t}`, make(c, t, p)); };
for (const c of EU) { add(c, 'national_id', EU_CARD); add(c, 'residence_permit', EU_PERMIT); add(c, 'driving_licence', EU_LICENCE); }
for (const c of ['DK', 'IE']) { add(c, 'residence_permit', EU_PERMIT); add(c, 'driving_licence', EU_LICENCE); }
add('GB', 'driving_licence', { ...EU_LICENCE, authority: 'DVLA or DVA' });
for (const c of ['US', 'CA']) add(c, 'driving_licence', NA_LICENCE);
add('KG', 'national_id', own('Names are printed in Kyrgyz and Russian, the lines are in Latin letters. The chip may ask for a PIN; then it cannot be read here.', '2017 card and later'));
add('IN', 'driving_licence', { name: 'Driving licence', authority: 'The state transport office', versions: 'smart card and booklet forms differ by state', back: true, lines: 'none', barcode: null, expiry: 'always', dates: 'dmy', chip: false, limits: 'Looks different in every state. Nothing on it can be read twice by software, so the reviewer types number and dates.' });

/** No national ID card there, or one that must not be collected. The reason is told. */
const NO_CARD: Record<string, string> = Object.fromEntries(['GB', 'US', 'CA', 'AU', 'NZ', 'DK', 'IE'].map((c) => [c, 'This country has no national ID card.']));
NO_CARD.IN = 'Olora cannot check Aadhaar yet, so please do not send it.';

export function documentProfile(country: string, type: string): DocProfile | null {
  if (!COUNTRIES.includes(country)) return null; const p = PROFILES.get(`${country}:${type}`); if (p) return p;
  if (type === 'passport') return make(country, 'passport', PASSPORT); if (type === 'travel_document') return make(country, 'travel_document', TRAVEL); return type === 'national_id' && !NO_CARD[country] ? make(country, 'national_id', CARD) : null;
}
export interface DocChoice { type: DocType; name: string; back: boolean; barcode: boolean }
/** For the form: only what can be sent, the most common first. */
export function documentChoices(): { countries: Record<string, { documents: DocChoice[]; note: string | null }> } {
  return { countries: Object.fromEntries(COUNTRIES.map((c) => [c, { documents: DOC_TYPES.map((t) => documentProfile(c, t)).filter((p): p is DocProfile => p !== null).map((p) => ({ type: p.type, name: p.name, back: p.back, barcode: p.barcode !== null })), note: NO_CARD[c] ?? null }])) };
}
/** One document must give one code, whoever read it and however it was named: a card sent once as "ID" and once as "permit" is the same card. */
export const documentClass = (t: DocType): 'P' | 'C' | 'D' => (t === 'passport' || t === 'travel_document' ? 'P' : t === 'driving_licence' ? 'D' : 'C');
export { sameState };
