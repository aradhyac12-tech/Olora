// One parser, two callers: the server (apps/api/src/phone.ts) and the browser (web/contacts.js + phone-lib.js, the same library bundle) must agree on every input.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { getCountries, parsePhoneNumberFromString } from 'libphonenumber-js/max';
import examples from 'libphonenumber-js/examples.mobile.json';
import { readPhone, normalizePhone } from '../src/phone.ts';

const at = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const ctx: Record<string, unknown> = { crypto: { subtle: { digest: async () => new ArrayBuffer(32) } }, TextEncoder, setTimeout, Promise, Intl }; ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx); vm.runInContext(at('../../../node_modules/libphonenumber-js/bundle/libphonenumber-max.js'), ctx); vm.runInContext(at('../../../web/contacts.js'), ctx);
const web = (ctx.OloraScan as { normPhone: (r: string, region?: string) => unknown }).normPhone;
const same = (raw: string, region?: string) => assert.equal(web(raw, region), readPhone(raw, region), `${JSON.stringify(raw)} / ${region}`);

test('the browser bundle is the same library version and metadata as the server', () => {
  const b = (ctx.libphonenumber as { getCountries: () => string[] }).getCountries();
  assert.deepEqual([...b].sort(), [...getCountries()].sort());
});
test('named regions: Kyrgyzstan, India, United States, United Kingdom (national, international, 00 prefix)', () => {
  const cases: Array<[string, string | undefined, string | null | 'nocode']> = [
    ['0555 123 456', 'KG', '+996555123456'], ['+996 555 123 456', undefined, '+996555123456'], ['00996555123456', undefined, '+996555123456'],
    ['098765 43210', 'IN', '+919876543210'], ['+91 98765 43210', undefined, '+919876543210'], ['98765 43210', undefined, 'nocode'],
    ['(415) 555-2671', 'US', '+14155552671'], ['+1 415 555 2671', undefined, '+14155552671'],
    ['07400 123456', 'GB', '+447400123456'], ['+44 7400 123456', undefined, '+447400123456'],
    ['0555 12', 'KG', null], ['12345', 'IN', null], ['+91 12345', undefined, null], ['+999 123456789', undefined, null], ['+1 123', undefined, null], ['call me', 'US', null], ['', 'US', null],
  ];
  for (const [raw, region, want] of cases) { assert.equal(readPhone(raw, region), want, `server ${raw}/${region}`); same(raw, region); }
});
test('explicit region wins; the region is never inferred (no region means "nocode", never a guess)', () => {
  assert.equal(readPhone('9876543210'), 'nocode'); assert.equal(readPhone('9876543210', ''), 'nocode'); assert.equal(readPhone('9876543210', 'ZZ'), 'nocode');
  assert.equal(readPhone('2015550123', 'US'), 'ambiguous', 'two valid readings are not resolved by guessing');
  assert.equal(readPhone('2015550123', 'EG') === 'ambiguous' || typeof readPhone('2015550123', 'EG') === 'string', true);
  for (const [raw, region] of [['9876543210', undefined], ['9876543210', 'ZZ'], ['2015550123', 'US'], ['2015550123', 'EG']] as const) same(raw, region);
});
test('every supported country: its example mobile number, international and national, agrees server = browser and round-trips to E.164', () => {
  let n = 0;
  for (const c of getCountries()) {
    const ex = (examples as Record<string, string>)[c]; if (!ex) continue;
    const p = parsePhoneNumberFromString(ex, c)!; assert.ok(p.isValid(), c);
    for (const raw of [p.number, p.formatInternational(), p.formatNational(), '00' + p.number.slice(1)]) same(raw, c);
    assert.equal(readPhone(p.number), p.number, `${c} international`); assert.match(String(readPhone(p.number)), /^\+[1-9][0-9]{6,14}$/);
    assert.equal(readPhone(p.formatNational(), c) === p.number || readPhone(p.formatNational(), c) === 'ambiguous', true, `${c} national`);
    n++;
  }
  assert.ok(n > 200, `covered ${n} countries`);
});
test('garbage and edge inputs agree (no throw, same answer)', () => {
  for (const raw of ['+', '++1', '+0', '+1 (', 'abc123', '٠٩٨٧٦٥٤٣٢١٠', '+91 98765 43210 ext 5', '123', '0', '+9'.padEnd(30, '9'), '  +996 555‑123–456 ', null as unknown as string, undefined as unknown as string]) for (const region of [undefined, 'IN', 'KG', 'US', 'GB']) same(raw, region);
});
test('own phone (SMS / Telegram scope): India and Kyrgyzstan only, via the same parser', () => {
  assert.equal(normalizePhone('+91 98765 43210'), '+919876543210'); assert.equal(normalizePhone('+996 555 123 456'), '+996555123456');
  assert.equal(normalizePhone('+1 415 555 2671'), null, 'valid number, outside the verification product scope'); assert.equal(normalizePhone('+91 12345'), null); assert.equal(normalizePhone('98765 43210'), null, 'no region: not guessed');
  assert.equal(normalizePhone('+91 5876543210'), null, 'an Indian mobile must start 6-9 (the library, not a hand-written regex)');
});
