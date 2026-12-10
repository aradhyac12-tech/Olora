import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { compareNames } from '../src/university/names.ts';
import { inspect, refusal, seal, open, sniff, signGrant, checkGrant, parseKey, GRANT_SECONDS } from '../src/university/evidence.ts';
import { checkAssertion } from '../src/university/provider.ts';
import { levelLabel } from '../src/university/service.ts';

import { pdf } from './universityFixtures.ts';

test('names: transliteration, order, patronymics and initials are tolerated; one shared word is not an identity', () => {
  assert.equal(compareNames('Азамат Асанов', 'Asanov Azamat'), 'match');
  assert.equal(compareNames('Yuliya Petrova', 'Юлия Петрова'), 'match');
  assert.equal(compareNames('Aigerim Toktogulova', 'Айгерим Токтогулова'), 'match');
  assert.equal(compareNames('Nursultan Kadyrov', 'Kadyrov Nursultan Bakirovich'), 'match', 'a patronymic on the document is fine');
  assert.equal(compareNames('Aida Sadykova', 'Aida Kalykova'), 'ambiguous', 'a changed surname is escalated, not rejected and not accepted');
  assert.equal(compareNames('Aida Sadykova', 'A. Sadykova'), 'ambiguous', 'initials are escalated');
  assert.equal(compareNames('Aida', 'Aida Sadykova'), 'ambiguous', 'one shared word is never a match');
  assert.equal(compareNames('Aida Sadykova', 'Bakyt Omurov'), 'mismatch');
  assert.equal(compareNames('Aida Sadykova', ''), 'unknown');
  assert.equal(compareNames(null, 'Aida Sadykova'), 'unknown');
});

test('evidence files: type by bytes, structure, active content, encryption and short-lived grants', () => {
  assert.equal(sniff(pdf()), 'application/pdf'); assert.equal(sniff(Buffer.from('hello world, not a document at all')), null);
  assert.equal(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), 'image/jpeg');
  const good = inspect(pdf(), 'application/pdf'); assert.equal(good.structurallyValid, true); assert.equal(refusal(good), null); assert.ok(good.indicators.includes('pdf_has_no_digital_signature'), 'an unsigned PDF is flagged, never trusted');
  assert.equal(refusal(inspect(Buffer.from('%PDF-1.4 truncated ' + 'x'.repeat(200)), 'application/pdf')), 'corrupt');
  assert.equal(refusal(inspect(pdf('/OpenAction << /S /JavaScript /JS (app.alert(1)) >>'), 'application/pdf')), 'active_content');
  assert.equal(refusal(inspect(pdf('/Encrypt 5 0 R'), 'application/pdf')), 'encrypted');
  const signed = inspect(pdf('/Type /Sig /ByteRange [0 10 20 30]'), 'application/pdf'); assert.equal(signed.pdf?.hasDigitalSignature, true);
  assert.ok(!signed.indicators.includes('pdf_has_no_digital_signature'));
  const img = inspect(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(200), Buffer.from([0xff, 0xd9])]), 'image/jpeg'); assert.ok(img.indicators.includes('image_cannot_be_verified'), 'an image can never be institution-confirmed');
  const key = Buffer.alloc(32, 9), s = seal(key, Buffer.from('secret'), 'u:e'); assert.notEqual(s.blob.toString(), 'secret');
  assert.equal(open(key, s, 'u:e').toString(), 'secret'); assert.throws(() => open(key, s, 'other:e'), 'ciphertext is bound to its owner and row');
  assert.throws(() => open(Buffer.alloc(32, 1), s, 'u:e'));
  const g = signGrant(key, 'ev1', 'actorA', 1_000_000_000_000); assert.ok(checkGrant(key, g.grant, 'ev1', 'actorA', 1_000_000_000_000 + 1000));
  assert.ok(!checkGrant(key, g.grant, 'ev1', 'actorB', 1_000_000_000_000), 'a grant is bound to its holder'); assert.ok(!checkGrant(key, g.grant, 'ev2', 'actorA', 1_000_000_000_000), 'and to its file');
  assert.ok(!checkGrant(key, g.grant, 'ev1', 'actorA', 1_000_000_000_000 + (GRANT_SECONDS + 5) * 1000), 'and it expires');
  assert.equal(parseKey('short').key, null); assert.ok(parseKey('short').problem); assert.equal(parseKey(undefined).problem, undefined); assert.equal(parseKey(Buffer.alloc(32, 1).toString('base64')).key?.length, 32);
});

test('labels: nothing below an institution-issued proof is ever called verified or confirmed', () => {
  for (const l of ['self_declared', 'rejected', 'expired', 'revoked', 'portal_evidence_submitted', 'document_review_pending'] as const) { assert.equal(levelLabel(l).badge, false); assert.ok(!/confirm|verif/i.test(levelLabel(l).label.replace('Evidence submitted, review pending', ''))); }
  assert.equal(levelLabel('document_reviewed').label, 'Document reviewed by OLOra'); assert.equal(levelLabel('institution_confirmed').label, 'Institution confirmed');
});

test('signed assertions (future): refused without a verifier; audience, expiry, replay and signature are each checked', async () => {
  const a = { issuer: 'oshsu', audience: 'olora', subject: 's', issuedAt: 1000, expiresAt: 2000, nonce: 'n1', signature: 'x' };
  const seen = new Set<string>(); const o = { audience: 'olora', now: 1_500_000, seenNonce: async (n: string) => seen.has(n), verifier: { verifySignature: async (x: { signature: string }) => x.signature === 'good' } };
  assert.equal(await checkAssertion(a, { ...o, verifier: null }), 'unsupported');
  assert.equal(await checkAssertion({ ...a, signature: 'good' }, { ...o, now: 3_000_000 }), 'expired');
  assert.equal(await checkAssertion({ ...a, audience: 'other', signature: 'good' }, o), 'wrong_audience');
  assert.equal(await checkAssertion(a, o), 'bad_signature'); seen.add('n1'); assert.equal(await checkAssertion({ ...a, signature: 'good' }, o), 'replayed');
  seen.clear(); assert.equal(await checkAssertion({ ...a, signature: 'good' }, o), 'ok');
});

test('MyEDU: the code never logs in to, scrapes or fetches anything, and never asks for or stores credentials', () => {
  const dir = new URL('../src/university/', import.meta.url);
  for (const f of readdirSync(dir)) {
    const src = readFileSync(new URL(f, dir), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/\bfetch\s*\(|node:https?|\bXMLHttpRequest|puppeteer|playwright|cheerio|axios|got\(|undici/.test(src), `${f} makes no outbound requests`);
    assert.ok(!/myedu2?\.oshsu/i.test(src), `${f} does not reference the portal (the URL lives only in the provider row)`);
  }
  const mig = readFileSync(new URL('../../../database/migrations/0038_university_connect.sql', import.meta.url), 'utf8');
  assert.ok(!/\b(password|passwd|cookie|access_token|refresh_token|session_token|username_myedu)\b/i.test(mig.replace(/--.*$/gm, '').replace(/'[^']*'/g, "''")), 'no column could hold a credential');
  assert.ok(/automated_scraping boolean NOT NULL DEFAULT false CHECK \(automated_scraping = false\)/.test(mig) && /credential_collection boolean NOT NULL DEFAULT false CHECK \(credential_collection = false\)/.test(mig));
});
