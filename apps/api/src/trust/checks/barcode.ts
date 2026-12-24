// The PDF417 barcode on the back of driving licences in the United States and Canada (AAMVA DL/ID Card Design Standard), as the reader returns it.
// It is not signed. Anyone can print one, so it shows only what the card SAYS, read without mistakes.
import { parseYmd, type Ymd } from '../idv/age.ts';
import type { Zone } from './mrz.ts';
const real = (y: string, m: string, d: string): Ymd | null => parseYmd(`${y}-${m}-${d}`);
/** MMDDYYYY in the United States, YYYYMMDD in Canada. */
function date(s: string | undefined, canada: boolean): Ymd | null { if (!s || !/^\d{8}$/.test(s)) return null; const us = real(s.slice(4), s.slice(0, 2), s.slice(2, 4)), ca = real(s.slice(0, 4), s.slice(4, 6), s.slice(6)); return canada ? ca : us; }
export function readLicence(raw: string, picked = ''): Zone | null {
  if (raw.length > 4000 || !/ANSI ?\d{6}|AAMVA\d{6}/.test(raw.slice(0, 60))) return null; const f = new Map<string, string>();
  for (const l of raw.split(/[\n\r\x1e]+/)) { const m = /^(?:.*?(?:DL|ID))?(D[A-D][A-Z])(.*)$/.exec(l.trim()), body = /^(D[A-D][A-Z])(.*)$/.exec(l.trim()) ?? m; if (body && !f.has(body[1]!)) f.set(body[1]!, body[2]!.trim()); }
  const get = (k: string): string => { const v = f.get(k) ?? ''; return /^(NONE|UNAVL|UNAVAIL)$/i.test(v) ? '' : v; }, land = get('DCG') || (picked === 'CA' ? 'CAN' : 'USA'); if (land !== 'USA' && land !== 'CAN') return null;
  const dob = date(f.get('DBB'), land === 'CAN'), expiry = date(f.get('DBA'), land === 'CAN'), number = get('DAQ').toUpperCase().replace(/[^A-Z0-9]/g, ''); if (!dob || !expiry || number.length < 4) return null;
  const whole = get('DAA').split(/[,$]/), surname = get('DCS') || get('DAB') || whole[0] || '', given = [get('DAC') || get('DCT').replace(/,/g, ' ') || whole.slice(1).join(' '), get('DAD')].filter(Boolean).join(' '); if (!surname) return null;
  return { format: 'AAMVA', code: 'D', country: land, number, dob, expiry, surname: surname.toUpperCase().trim(), given: given.toUpperCase().trim() };
}
