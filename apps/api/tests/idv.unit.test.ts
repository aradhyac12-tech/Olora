import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { checkDob, completedYears, parseYmd } from '../src/trust/idv/age.ts';
import { matchLegalName, tokens } from '../src/trust/idv/names.ts';
import { checkDigit, checkPassport, isIsoCountry, maskCredential, parseMrzTd3 } from '../src/trust/idv/passport.ts';
import { canonical, verifyResult } from '../src/trust/idv/signed.ts';

const at = (s: string) => new Date(s + 'T12:00:00Z');
test('dates: real calendar dates only', () => {
  for (const bad of ['2024-02-30', '2023-02-29', '2024-13-01', '2024-00-10', '24-01-01', '2024-1-1', '1899-12-31', 5, null, '']) assert.equal(parseYmd(bad as never), null, String(bad));
  assert.deepEqual(parseYmd('2024-02-29'), { y: 2024, m: 2, d: 29 });
});
test('18+: completed years on the server date; the day before the birthday is not enough', () => {
  const now = at('2026-12-16');
  assert.equal(checkDob('2008-12-16', now).ok, true);            // exactly 18 today
  assert.deepEqual(checkDob('2008-12-17', now), { ok: false, reason: 'under_18' }); // turns 18 tomorrow
  assert.deepEqual(checkDob('2027-01-01', now), { ok: false, reason: 'future_date' });
  assert.deepEqual(checkDob('2010-02-30', now), { ok: false, reason: 'invalid_date' });
  assert.equal(checkDob('1990-05-05', now).ok, true);
});
test('18+: a 29 February birthday counts on 1 March in a common year, on 29 February in a leap year', () => {
  assert.equal(completedYears({ y: 2008, m: 2, d: 29 }, { y: 2026, m: 2, d: 28 }), 17);
  assert.equal(completedYears({ y: 2008, m: 2, d: 29 }, { y: 2026, m: 3, d: 1 }), 18);
  assert.equal(completedYears({ y: 2004, m: 2, d: 29 }, { y: 2028, m: 2, d: 29 }), 24);
  assert.equal(checkDob('2008-02-29', at('2026-02-28')).ok, false);
  assert.equal(checkDob('2008-02-29', at('2026-03-01')).ok, true);
});
test('names: harmless differences match exactly', () => {
  const e = (g: string, f: string, m?: string) => ({ given: g, family: f, middle: m });
  assert.equal(matchLegalName(e('  JOSÉ ', "o'brien"), { given: 'Jose', family: 'OBrien' }), 'exact');
  assert.equal(matchLegalName(e('Anne', 'Smith-Jones'), { given: 'ANNE', family: 'Jones Smith' }), 'exact');
  assert.equal(matchLegalName(e('Aradhya', 'Chavan', ''), { given: 'Aradhya Kumar', family: 'Chavan' }), 'exact', 'a middle name left blank');
  assert.equal(matchLegalName(e('Айбек', 'Токтогулов'), { given: 'AIBEK', family: 'TOKTOGULOV' }), 'exact', 'transliteration');
  assert.equal(matchLegalName(e('Wei', 'Zhang'), { given: 'Zhang', family: 'Wei' }, 'CN'), 'exact', 'family-first convention');
  assert.deepEqual(tokens('Mary-Ann  D’Souza'), ['mary', 'ann', 'dsouza']);
});
test('names: a different legal identity is never approved by fuzzy matching', () => {
  const e = (g: string, f: string) => ({ given: g, family: f });
  assert.equal(matchLegalName(e('Aisha', 'Khan'), { given: 'Rohan', family: 'Mehta' }), 'mismatch');
  assert.equal(matchLegalName(e('Wei', 'Zhang'), { given: 'Zhang', family: 'Wei' }, 'US'), 'potential', 'swapped outside a family-first country needs review');
  assert.equal(matchLegalName(e('Jonathan', 'Petrovsky'), { given: 'Jonathan', family: 'Petrovski' }), 'potential', 'one letter apart needs review');
  assert.equal(matchLegalName(e('Maria', 'Lopez'), { given: 'Maria Elena', family: 'Lopez' }), 'potential', 'extra given name on the document, middle not stated as empty');
  assert.equal(matchLegalName(e('', 'Lopez'), { given: 'Maria', family: 'Lopez' }), 'mismatch');
});
test('passport numbers: country formats, normalisation, expiry', () => {
  const now = at('2026-12-16');
  assert.equal(checkPassport('IN', ' k-1234567 ', '2030-01-01', now).ok, true);
  assert.deepEqual(checkPassport('IN', 'Q1234567', '2030-01-01', now), { ok: false, reason: 'invalid_number' }); // Q is not issued
  assert.deepEqual(checkPassport('US', '12345', '2030-01-01', now), { ok: false, reason: 'invalid_number' });
  assert.deepEqual(checkPassport('XX', 'A1234567', '2030-01-01', now), { ok: false, reason: 'unsupported_country' });
  assert.deepEqual(checkPassport('in', 'K1234567', '2030-01-01', now), { ok: false, reason: 'unsupported_country' });
  assert.deepEqual(checkPassport('IN', 'K1234567', '2026-12-15', now), { ok: false, reason: 'expired' });
  assert.equal(checkPassport('IN', 'K1234567', '2026-12-16', now).ok, true, 'valid through its expiry day');
  assert.deepEqual(checkPassport('IN', 'K1234567', '2030-02-31', now), { ok: false, reason: 'invalid_expiry' });
  const g = checkPassport('NO', 'ab1234567', '2030-01-01', now); assert.ok(g.ok && g.format === 'generic' && g.number === 'AB1234567');
  assert.equal(isIsoCountry('KG'), true); assert.equal(isIsoCountry('ZZ'), false);
  assert.equal(maskCredential('K1234567'), '****4567');
});
test('MRZ: the ICAO specimen passes, a single changed digit fails', () => {
  assert.equal(checkDigit('520727'), 3); assert.equal(checkDigit('L898902C3'), 6);
  const l1 = 'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<', l2 = 'L898902C36UTO7408122F1204159ZE184226B<<<<<10';
  const r = parseMrzTd3(l1, l2, at('2010-01-01')); assert.ok(r.ok); if (r.ok) { assert.equal(r.mrz.surname, 'ERIKSSON'); assert.equal(r.mrz.given, 'ANNA MARIA'); assert.deepEqual(r.mrz.dob, { y: 1974, m: 8, d: 12 }); }
  assert.deepEqual(parseMrzTd3(l1, l2.replace('L898902C36', 'L898902C37')), { ok: false, reason: 'mrz_check_digit' });
  assert.deepEqual(parseMrzTd3(l1, 'short'), { ok: false, reason: 'mrz_format' });
});
test('provider results: valid signature, fresh, well formed; everything else refused', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519'), other = generateKeyPairSync('ed25519');
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString(), now = new Date('2026-12-16T10:00:00Z');
  const body = { v: 1, provider: 'p1', attempt: 'a', state: 's', nonce: 'n'.repeat(20), issuedAt: '2026-12-16T09:58:00Z', outcome: 'verified', credentialType: 'passport', given: 'A', family: 'B', dob: '1990-01-01' };
  const sig = (k = privateKey, o: Record<string, unknown> = body) => sign(null, Buffer.from(canonical(o)), k).toString('base64url');
  assert.equal(verifyResult({ ...body, signature: sig() }, pem, now).ok, true);
  assert.deepEqual(verifyResult({ ...body, signature: sig(other.privateKey) }, pem, now), { ok: false, reason: 'bad_signature' });
  assert.deepEqual(verifyResult({ ...body, family: 'C', signature: sig() }, pem, now), { ok: false, reason: 'bad_signature' }, 'tampered');
  const old = { ...body, issuedAt: '2026-12-16T09:00:00Z' }; assert.deepEqual(verifyResult({ ...old, signature: sig(privateKey, old) }, pem, now), { ok: false, reason: 'expired' });
  assert.deepEqual(verifyResult({ ...body }, pem, now), { ok: false, reason: 'malformed' });
  assert.deepEqual(verifyResult(null, pem, now), { ok: false, reason: 'malformed' });
});
