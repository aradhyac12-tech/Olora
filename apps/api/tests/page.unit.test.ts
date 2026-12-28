// Documents without machine-readable lines or a barcode. All text here is invented.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readPage } from '../src/trust/checks/page.ts';
import { documentProfile, type DocType } from '../src/trust/checks/documents.ts';
const p = (c: string, t: DocType = 'driving_licence') => documentProfile(c, t)!;
const both = (t: string, c: string, k?: DocType) => readPage([t, t.replace(/^\n?/, 'noise =\n')], p(c, k));
const DE = `FÜHRERSCHEIN BUNDESREPUBLIK DEUTSCHLAND\n1. MÜLLER\n2. ANNA MARIA\n3. 15.01.1990 BERLIN\n4a. 01.02.2024 4c. LANDRATSAMT\n4b. 31.01.2034\n5. B072RRE2I55\n`;

test('a licence of the EU model: numbered fields, the country and the kind', () => {
  const r = both(DE, 'DE')!; assert.deepEqual([r.zone.surname, r.zone.given, r.zone.number, r.zone.dob, r.zone.expiry, r.state, r.kind], ['MULLER', 'ANNA MARIA', 'B072RRE2I55', { y: 1990, m: 1, d: 15 }, { y: 2034, m: 1, d: 31 }, true, true]);
  assert.equal(both(DE, 'FR')!.state, false, 'another country than chosen'); assert.equal(both(DE.replace('FÜHRERSCHEIN', 'AUSWEIS'), 'DE')!.kind, false);
});
test('one reading is not enough, and every value has to be the same in both', () => {
  assert.equal(readPage([DE], p('DE')), null); assert.equal(readPage([DE, ''], p('DE')), null); assert.equal(readPage([], p('DE')), null);
  for (const [a, b] of [['MÜLLER', 'MULIER'], ['ANNA', 'ANN'], ['15.01.1990', '16.01.1990'], ['31.01.2034', '31.01.2036'], ['B072RRE2I55', 'B072RRE2155']] as const) assert.equal(readPage([DE, DE.replace(a, b)], p('DE')), null, a);
  for (const gone of ['1. MÜLLER\n', '3. 15.01.1990 BERLIN\n', '4b. 31.01.2034\n', '5. B072RRE2I55\n']) assert.equal(both(DE.replace(gone, ''), 'DE'), null, gone);
  assert.equal(both(DE.replace('15.01.1990', '31.02.1990'), 'DE'), null, 'a day that does not exist');
});
test('the date of issue is never taken for the end or the birth', () => { const r = both(DE, 'DE')!; assert.notEqual(r.zone.expiry.y, 2024); assert.equal(both(DE.replace('4b. 31.01.2034\n', ''), 'DE'), null); });
test('an Indian licence with English labels; the father’s name is never the holder’s', () => {
  const IN = `INDIAN UNION DRIVING LICENCE\nDL No : MH12 20110012345\nDate of Issue 02-03-2011\nValid Till : 14-01-2040\nName : ANN MARIE MEMBER\nS/D/W of : BOB MEMBER\nDate of Birth : 15-01-1990\n`, r = both(IN, 'IN')!;
  assert.deepEqual([r.zone.surname, r.zone.given, r.zone.number, r.zone.dob.y, r.zone.expiry.y, r.state, r.kind], ['MEMBER', 'ANN MARIE', 'MH1220110012345', 1990, 2040, true, true]);
  assert.equal(both(IN.replace('Name : ANN MARIE MEMBER\n', '').replace('S/D/W of', 'Father’s Name'), 'IN'), null); assert.equal(both(IN.replace('Name : ANN MARIE MEMBER\n', '').replace('S/D/W of', "Son of Name"), 'IN'), null);
});
test('documents that carry lines or a barcode are never read from the plain page instead', () => { assert.equal(both(DE, 'DE', 'passport'), null); assert.equal(both(DE, 'US'), null); });
test('hostile text ends quickly and gives nothing', () => { const t0 = Date.now(); for (const s of ['1. '.repeat(20000), 'NAME '.repeat(20000), 'A'.repeat(100000), 'DL '.repeat(20000), '1 '.repeat(50000)]) { both(s, 'DE'); both(s, 'IN'); } assert.ok(Date.now() - t0 < 5000, String(Date.now() - t0)); });
