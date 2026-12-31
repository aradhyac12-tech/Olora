// Which documents can be sent, what each may claim, and reading them without a passport's lines. Made-up examples only: no real document of any country was used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOC_TYPES, documentChoices, documentClass, documentProfile } from '../src/trust/checks/documents.ts';
import { COUNTRIES, twoLetters } from '../src/trust/checks/country.ts';
import { readLicence } from '../src/trust/checks/barcode.ts';
import { datesIn } from '../src/trust/checks/printed.ts';
import { readZone } from '../src/trust/checks/mrz.ts';
import { checkDigit } from '../src/trust/idv/passport.ts';

test('every country can send something, a passport is never the only idea, and nothing claims more than it can', () => {
  const all = documentChoices().countries; assert.ok(COUNTRIES.length > 230); assert.deepEqual(Object.keys(all), COUNTRIES);
  for (const c of COUNTRIES) { const list = all[c]!.documents; assert.ok(list.some((d) => d.type !== 'passport' && d.type !== 'travel_document') || all[c]!.note, `${c}: either another document or a reason`); for (const d of list) { const p = documentProfile(c, d.type)!; assert.equal(p.review, 'always'); assert.ok(p.limits.length > 10); assert.equal(p.can.includes('cross_check'), p.lines !== 'none' || p.barcode !== null); assert.equal(p.can.includes('chip'), p.chip); if (p.barcode) assert.ok(p.back); } }
  assert.deepEqual(all.KG!.documents.map((d) => d.type), ['national_id', 'passport', 'travel_document']); assert.deepEqual(all.DE!.documents.map((d) => d.type), [...DOC_TYPES]); assert.deepEqual(all.US!.documents.map((d) => d.type), ['passport', 'driving_licence', 'travel_document']); assert.equal(all.US!.documents[1]!.barcode, true);
});
test('what is not supported cannot be sent: Aadhaar, a licence without a profile, unknown countries and kinds', () => {
  assert.equal(documentProfile('IN', 'national_id'), null); assert.match(documentChoices().countries.IN!.note!, /Aadhaar/); for (const [c, t] of [['BR', 'driving_licence'], ['BR', 'residence_permit'], ['GB', 'national_id'], ['ZZ', 'passport'], ['', 'passport'], ['KG', 'student_card'], ['kg', 'passport']]) assert.equal(documentProfile(c!, t!), null, `${c} ${t}`);
  assert.equal(documentClass('national_id'), documentClass('residence_permit')); assert.notEqual(documentClass('passport'), documentClass('driving_licence')); assert.equal(twoLetters('KGZ'), 'KG'); assert.equal(twoLetters('D'), 'DE'); assert.equal(twoLetters('RKS'), 'XK'); assert.equal(twoLetters('QQQ'), '');
});
const US = '@\n\x1e\rANSI 636000100002DL00410278ZV03190008DLDAQT64-235789\nDCSO\'MEMBER\nDDEN\nDACANN\nDADNONE\nDBB02291992\nDBA01152034\nDCGUSA\r';
test('North American licence barcode: both date orders, older name fields, and nothing invented', () => {
  const z = readLicence(US)!; assert.deepEqual([z.number, z.surname, z.given, z.country, z.dob, z.expiry], ['T64235789', "O'MEMBER", 'ANN', 'USA', { y: 1992, m: 2, d: 29 }, { y: 2034, m: 1, d: 15 }]);
  const ca = readLicence(US.replace('DBB02291992', 'DBB19920229').replace('DBA01152034', 'DBA20340115').replace('DCGUSA', 'DCGCAN'))!; assert.deepEqual([ca.country, ca.dob.d, ca.expiry.y], ['CAN', 29, 2034]);
  const old = readLicence(US.replace(/DCS[^\n]*\n/, 'DAAMEMBER,ANN,MARIE\n').replace('DACANN\n', ''))!; assert.deepEqual([old.surname, old.given], ['MEMBER', 'ANN MARIE']);
  for (const bad of ['', 'https://example.test', US.replace('ANSI', 'HELLO'), US.replace('02291992', '02291993'), US.replace('02291992', '19920229'), US.replace(/DBB\d+\n/, ''), US.replace('DCGUSA', 'DCGMEX'), US.replace(/DCS[^\n]*\n/, ''), US + 'x'.repeat(5000)]) assert.equal(readLicence(bad), null, JSON.stringify(bad).slice(0, 60));
});
test('dates are found in the ways countries write them; an impossible date is never one', () => {
  const has = (t: string, y: number, m: number, d: number) => datesIn(t).some((x) => x.y === y && x.m === m && x.d === d);
  assert.ok(has('3. 15.01.1990 OSH', 1990, 1, 15) && has('DOB 01/15/1990', 1990, 1, 15) && has('1990-01-15', 1990, 1, 15) && has('15 JAN / ЯНВ 1990', 1990, 1, 15) && has('05 / 04 / 1990', 1990, 4, 5) && has('05/04/1990', 1990, 5, 4) && has('29.02.1992', 1992, 2, 29));
  assert.deepEqual(datesIn('29.02.1993 31.04.2000 99/99/1990 150119901 2090'), []); assert.deepEqual(datesIn(''), []); assert.ok(datesIn(Array.from({ length: 28 }, (_, i) => `${i + 1}.01.1990 ${i + 1}.02.1991`).join('\n')).length <= 40);
});
test('ID cards and residence permits: three-line cards are read as well as passports', () => {
  const D = (s: string) => s + checkDigit(s); for (const code of ['ID', 'IR', 'AR', 'I<']) { const l1 = `${code}KGZ${D('AN1234567')}${'<'.repeat(15)}`, half = `${D('900115')}F${D('340101')}IND${'<'.repeat(11)}`, l2 = half + checkDigit(l1.slice(5, 30) + half.slice(0, 7) + half.slice(8, 15) + half.slice(18, 29)), z = readZone(`${l1}\n${l2}\n${'MEMBER<<ANN'.padEnd(30, '<')}`, new Date('2026-12-24')); assert.ok(z.ok, code); assert.deepEqual([z.zone.format, z.zone.country, z.zone.number], ['TD1', 'KGZ', 'AN1234567']); }
});
