// Passport chips made by OpenSSL, then attacked. Not a real passport and not a phone: that still has to be tried by hand.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { cancelledList, chipPhoto, chipZone, masterList, verifyChip, type ChipFiles, type TrustStore } from '../src/trust/checks/chip.ts';
import { cancelledUrls, outside } from '../src/trust/checks/chipSources.ts';
import { sameState } from '../src/trust/checks/country.ts';
import { element } from '../src/trust/checks/der.ts';
import { printedAgrees } from '../src/trust/checks/printed.ts';
import { Country, der, lines, list, passport, zipOf, type Alg } from './support/chipMaker.ts';

const made: Country[] = [], country = (...a: ConstructorParameters<typeof Country>): Country => { const c = new Country(...a); made.push(c); return c; }; after(() => made.forEach((c) => c.done()));
const PHOTO = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(500, 7)]), CH = Buffer.from('0102030405060708', 'hex'), now = new Date(Date.now() + 60_000); // the certificates below are made a moment after this line
const store = (certs: Country[], more: Partial<TrustStore> = {}): TrustStore => ({ age: 1, issuers: async (l) => certs.filter((c) => c.code === l).map((c) => c.cert), cancelled: async () => ({ revoked: false, current: true }), ...more });
const why = async (f: ChipFiles, t: TrustStore, at = now): Promise<string> => { const v = await verifyChip(f, CH, t, at); return v.ok ? 'ok' : v.reason; };

for (const alg of ['rsa', 'pss', 'p256', 'brainpool'] as Alg[]) test(`a genuine chip is accepted: ${alg}`, async () => {
  const c = country('UT', alg), p = passport(c, c.signer(), lines('UTO'), PHOTO), v = await verifyChip(p, CH, store([c]), now); assert.deepEqual(v, { ok: true, country: 'UT', original: 'not_supported', cancelledChecked: true });
});
test('changed data, a home-made signer, another country\'s signer, an expired one and a missing or old list are never genuine', async () => {
  const c = country('UT'), evil = country('UT'), s = c.signer(), p = passport(c, s, lines('UTO'), PHOTO), t = store([c]); assert.equal(await why(p, t), 'ok');
  const dg1 = Buffer.from(p.dg1); dg1[40] = dg1[40]! ^ 1; assert.equal(await why({ ...p, dg1 }, t), 'hash_mismatch'); const dg2 = Buffer.from(p.dg2); dg2[300] = 9; assert.equal(await why({ ...p, dg2 }, t), 'hash_mismatch');
  const sod = Buffer.from(p.sod); sod[sod.length - 5] = sod[sod.length - 5]! ^ 1; assert.equal(await why({ ...p, sod }, t), 'signature_invalid');
  assert.equal(await why(passport(evil, evil.signer(), lines('UTO'), PHOTO), t), 'unknown_issuer', 'a perfect chip signed by a country certificate anyone can make');
  assert.equal(await why(passport(c, c.signer(0.5), lines('UTO'), PHOTO), t, new Date(now.getTime() + 2 * 86_400_000)), 'certificate_expired');
  assert.equal(await why(p, store([c], { age: null })), 'trust_list_missing'); assert.equal(await why(p, store([c], { age: 500 })), 'trust_list_outdated'); assert.equal(await why(p, store([])), 'unknown_issuer');
  for (const bad of [Buffer.alloc(0), Buffer.from('3080', 'hex'), Buffer.from('77840fffffff', 'hex'), p.sod.subarray(0, 900), Buffer.alloc(3000, 0x30)]) assert.equal(await why({ ...p, sod: bad }, t), 'chip_unreadable');
  assert.equal(await why({ ...p, dg1: Buffer.concat([p.dg1, Buffer.alloc(9)]) }, t), 'ok', 'bytes a reader left behind the file are not part of it');
});
test('a copied chip cannot sign our number; an original can', async () => {
  const c = country('UT'), s = c.signer();
  for (const kind of ['rsa', 'ec'] as const) {
    const p = passport(c, s, lines('UTO'), PHOTO, kind), t = store([c]), ask = async (answer: Buffer | null) => { const v = await verifyChip({ ...p, answer }, CH, t, now); return v.ok && v.original; };
    assert.equal(await ask(p.signs(CH)), 'yes', kind); assert.equal(await ask(p.signs(Buffer.from('ffffffffffffffff', 'hex'))), 'no', 'an answer to another number'); assert.equal(await ask(null), 'not_answered'); assert.equal(await why({ ...p, dg15: passport(c, s, lines('UTO'), PHOTO, kind).dg15 }, t), 'hash_mismatch', 'another key put in its place');
  }
});
test('a signer that was cancelled is refused; the list itself must be signed by the country', async () => {
  const c = country('UT'), other = country('UT'), a = c.signer(), b = c.signer(); c.cancel(a); const crl = c.crl(), l = (await cancelledList(crl, async () => [other.cert, c.cert]))!; assert.equal(l.country, 'UT'); assert.equal(l.serials.length, 1); assert.ok(l.nextAt! > now);
  assert.equal(await cancelledList(crl, async () => [other.cert]), null); assert.equal(await cancelledList(Buffer.from('nonsense'), async () => [c.cert]), null); const bent = Buffer.from(crl); bent[bent.length - 3] = bent[bent.length - 3]! ^ 1; assert.equal(await cancelledList(bent, async () => [c.cert]), null);
  const t = store([c], { cancelled: async (key, serial) => ({ revoked: key === l.key && l.serials.includes(serial), current: true }) }); assert.equal(await why(passport(c, a, lines('UTO'), PHOTO), t), 'certificate_revoked'); assert.equal(await why(passport(c, b, lines('UTO'), PHOTO), t), 'ok');
  assert.equal((await cancelledList((() => { const e = country('AA'); e.signer(); return e.crl(); })(), async () => made.map((x) => x.cert)))!.serials.length, 0, 'an empty list is a list');
});
test('the official list: signed, zipped or not; anything else is refused', async () => {
  const de = country('DE'), rest = ['UT', 'AA', 'BB', 'CC', 'DD'].map((x) => country(x)), s = de.signer(), certs = [de, ...rest].map((c) => c.cert), l = list(de, s, certs), m = masterList(l)!; assert.equal(m.signedBy, 'DE'); assert.equal(m.certs.length, 6); assert.deepEqual(m.certs.map((c) => c.country).sort(), ['AA', 'BB', 'CC', 'DD', 'DE', 'UT']);
  assert.equal(masterList(zipOf('DE_ML_2026.ml', l))!.certs.length, 6); assert.equal(masterList(zipOf('readme.txt', l)), null); assert.equal(masterList(list(de, s, rest.map((c) => c.cert))), null, 'its signer must belong to a country in the list'); const bent = Buffer.from(l); bent[600] = bent[600]! ^ 1; assert.equal(masterList(bent), null); assert.equal(masterList(Buffer.from('PK nothing')), null); assert.equal(masterList(de.crl()), null);
  assert.deepEqual(cancelledUrls(de.cert), ['http://crl.example.test/DE.crl']); assert.deepEqual(cancelledUrls(country('EE', 'rsa', 'https://pkddownload1.icao.int/CRLs/EE.crl').cert), []); assert.deepEqual(cancelledUrls(country('FF', 'rsa', 'ldap://x.example.test/a').cert), []); assert.deepEqual(cancelledUrls(Buffer.from('x')), []);
});
test('an address inside a certificate never leads into our own network', async () => {
  for (const h of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.1', '[::1]', '[fd00::1]', '::ffff:10.0.0.1', '0.0.0.0', '100.64.1.1']) assert.equal(await outside(h), false, h);
  assert.equal(await outside('x.test', async () => ['93.184.216.34', '10.0.0.1']), false, 'one inside address is enough'); assert.equal(await outside('x.test', async () => []), false); assert.equal(await outside('x.test', async () => ['93.184.216.34', '2606:2800::1']), true);
});
test('chip contents: lines and photo are found; the state on paper and in the certificate must be the same', () => {
  const c = country('DE'), p = passport(c, c.signer(), lines('D', { name: 'MUSTERMANN<<ERIKA' }), PHOTO), z = chipZone(p.dg1, now)!; assert.equal(z.surname, 'MUSTERMANN'); assert.equal(z.number, 'AC1234567'); assert.equal(z.country, 'D'); assert.equal(chipZone(p.dg2, now), null); assert.ok(chipPhoto(p.dg2)!.equals(PHOTO)); assert.equal(chipPhoto(Buffer.alloc(50)), null);
  const j2k = Buffer.from('0000000c6a5020200d0a870a0000', 'hex'); assert.ok(chipPhoto(Buffer.concat([Buffer.alloc(80), j2k]))!.equals(j2k));
  assert.ok(sameState('D', 'DE') && sameState('KGZ', 'KG') && sameState('IND', 'in') && sameState('GBR', 'GB') && sameState('RKS', 'KS') && sameState('RKS', 'XK')); assert.ok(!sameState('KGZ', 'KZ') && !sameState('ZZZ', '') && !sameState('', ''));
  assert.throws(() => element(der(0x30, Buffer.alloc(300)).subarray(0, 200)));
});
test('printed text: values are found in common spellings; the lines themselves do not count', () => {
  const z = { format: 'TD3' as const, code: 'P<', country: 'KGZ', number: 'AC1234567', dob: { y: 1990, m: 1, d: 5 }, expiry: { y: 2034, m: 10, d: 21 }, surname: 'MEMBER', given: 'ANN' }, L = lines('KGZ', { dob: '900105', exp: '341021' }), two = `${L.slice(0, 44)}\n${L.slice(44)}`;
  assert.deepEqual(printedAgrees(`Surname\nMémber\nAnn\nNo AC 1234567\n05 JAN / ЯНВ 1990\n21.10.2034\n${two}`, z), { dob: true, expiry: true, number: true, name: true });
  assert.deepEqual(printedAgrees(two, z), { dob: false, expiry: false, number: false, name: false }); assert.deepEqual(printedAgrees('OTHER\n15 JAN 1990\n21/10/2033\nAC1234568', z), { dob: false, expiry: false, number: false, name: false }); assert.equal(printedAgrees('5 05/01/1990', z).dob, true);
});
