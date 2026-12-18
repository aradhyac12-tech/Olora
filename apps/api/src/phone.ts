// The one phone-number parser (libphonenumber-js, "max" metadata). The browser bundle (web/phone-lib.js) is the SAME library and metadata; web/contacts.js applies the same rules below.
// parity is tested in tests/phone.parity.test.ts. The country is NEVER guessed from an IP address: a national-format number is read only with a region the person chose.
import { getCountries, parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js/max';

export type PhoneRead = string | 'nocode' | 'ambiguous' | null;

/**
 * Returns an E.164 string, or: 'nocode' (national-format number and no region chosen), 'ambiguous' (could be national or international without the +: not guessed), null (not a valid number).
 * Layout characters are ignored; "00" is read as "+".
 */
export function readPhone(raw: unknown, region?: string | null): PhoneRead {
  let v = String(raw ?? '').replace(/[\s().\- ‑‒–]/g, '');
  if (v.startsWith('00')) v = '+' + v.slice(2);
  if (v.startsWith('+')) { const p = parsePhoneNumberFromString(v); return p && p.isValid() ? p.number : null; }
  if (!/^[0-9]{4,}$/.test(v)) return null; // no number is shorter (a few small territories have 5-digit local numbers, so the library, not a length rule, decides from 4 digits)
  const code = String(region ?? '').toUpperCase() as CountryCode;
  if (!region || !getCountries().includes(code)) return v.length < 6 ? null : 'nocode'; // no region, or one the library does not know: behaves like none
  const nat = parsePhoneNumberFromString(v, code), intl = parsePhoneNumberFromString('+' + v);
  const natOk = nat && nat.isValid() ? nat.number : null, intlOk = intl && intl.isValid() ? intl.number : null;
  if (natOk && intlOk && natOk !== intlOk) return 'ambiguous';
  if (natOk) return natOk;
  return intlOk ? 'ambiguous' : null;
}

/** Countries accepted for a member's OWN phone (the SMS / Telegram verification product scope). Contact scanning reads every valid region. Add a code here, and in web/app.js, to open another. */
export const OWN_PHONE_REGIONS: readonly string[] = ['IN', 'KG'];
export function normalizePhone(raw: string, region?: string | null): string | null {
  const e = readPhone(raw, region);
  if (e === null || e === 'nocode' || e === 'ambiguous') return null;
  const p = parsePhoneNumberFromString(e);
  // a code can only be texted on a mobile line: landline and other ranges are refused
  return p && p.country && OWN_PHONE_REGIONS.includes(p.country) && (p.getType() === 'MOBILE' || p.getType() === 'FIXED_LINE_OR_MOBILE') ? e : null;
}
