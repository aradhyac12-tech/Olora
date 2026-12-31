// Identity verification (legal name, date of birth, 18+): the whole server path against PostgreSQL with a locally generated provider key (a TEST key; no real provider exists here).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, randomBytes } from 'node:crypto';
import { skip, q, num, closeDb, world } from './trustHarness.ts';
import { canonical } from '../../src/trust/idv/signed.ts';
import type { IdvConfig } from '../../src/trust/idv/config.ts';

after(async () => { await closeDb(); });
const kp = generateKeyPairSync('ed25519'), pem = kp.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const cfg: IdvConfig = { fingerprintKey: randomBytes(32), indiaAssessed: false, providers: { passport: { id: 'testprov', publicKey: pem, startUrl: 'https://provider.example/start' } } };
const submit = (extra: Record<string, unknown> = {}) => ({ method: 'passport', given: 'Aisha', middle: '', family: 'Khan', dob: '1995-03-04', consent: true, consentVersion: 'v1', issuingCountry: 'IN', credentialNumber: 'K1234567', expiry: '2032-01-01', ...extra });
const result = (attempt: string, state: string, extra: Record<string, unknown> = {}) => {
  const b: Record<string, unknown> = { v: 1, provider: 'testprov', attempt, state, nonce: randomBytes(16).toString('base64url'), issuedAt: new Date().toISOString(), outcome: 'verified', credentialType: 'passport', credentialValid: true, given: 'AISHA', family: 'KHAN', dob: '1995-03-04', ...extra };
  return { ...b, signature: sign(null, Buffer.from(canonical(b)), kp.privateKey).toString('base64url') };
};
const start = async (w: any, m: any, extra = {}) => { const r = (await w.expect(200, m, 'POST', '/v1/idv/attempts', submit(extra))).idv; const u = new URL(r.view.redirectUrl); return { id: r.view.attemptId as string, state: u.searchParams.get('state') as string, view: r.view }; };

test('no provider configured: input is validated, identity stays UNVERIFIED, nothing like "verified" appears', { skip }, async () => {
  const w = await world(); const a = await w.member('Asel');
  const r = (await w.expect(200, a, 'POST', '/v1/idv/attempts', submit())).idv;
  assert.equal(r.accepted, true); assert.equal(r.view.status, 'format_validated_identity_unverified');
  assert.deepEqual(r.view.outcomes, { inputValidated: true, identityVerified: false, ageConfirmed: false });
  assert.equal(r.view.credentialMask, '****4567');
  assert.equal(await num(`SELECT count(*)::int AS n FROM identity_checks WHERE status = 'verified'`), 0);
  const m = (await w.expect(200, a, 'GET', '/v1/idv/me')).idv.methods; assert.deepEqual(m.map((x: any) => [x.id, x.available, x.mode]), [['passport', true, 'format_only'], ['aadhaar', false, 'unavailable'], ['pan', false, 'unavailable']]);
  const row = (await q(`SELECT * FROM idv_attempts`))[0]!; assert.equal(row.sealed_details, null); assert.ok(!JSON.stringify(row).includes('K1234567'), 'the number is never stored');
});

test('input rules: expired passport, bad number, bad dates, unsupported country, missing consent, India-only methods without a provider', { skip }, async () => {
  const w = await world({ idv: cfg }); const a = await w.member('Asel');
  const bad = async (extra: Record<string, unknown>) => (await w.expect(200, a, 'POST', '/v1/idv/attempts', submit(extra))).idv;
  assert.equal((await bad({ expiry: '2020-01-01' })).reason, 'expired');
  assert.equal((await bad({ credentialNumber: 'Q123' })).reason, 'invalid_number');
  assert.equal((await bad({ dob: '2001-02-30' })).reason, 'invalid_date');
  assert.equal((await bad({ dob: '2999-01-01' })).reason, 'future_date');
  assert.equal((await bad({ issuingCountry: 'XX' })).reason, 'unsupported_country');
  const c = await w.member('Chyngyz'), d = await w.member('Daniyar');
  assert.equal((await w.call(c, 'POST', '/v1/idv/attempts', submit({ given: '' }))).status, 400, 'schema refuses an empty name');
  assert.equal((await w.call(c, 'POST', '/v1/idv/attempts', submit({ consent: false }))).status, 400);
  assert.equal((await w.call(c, 'POST', '/v1/idv/attempts', submit({ verified: true }))).status, 400, 'a client-supplied verified flag is refused');
  assert.equal((await w.expect(200, d, 'POST', '/v1/idv/attempts', submit({ method: 'aadhaar' }))).idv.view.status, 'provider_unavailable');
  assert.equal(await num(`SELECT count(*)::int AS n FROM idv_attempts WHERE status = 'identity_verified'`), 0);
});

test('under 18 never reaches a provider, even one day short', { skip }, async () => {
  const w = await world({ idv: cfg }); const a = await w.member('Asel'); const t = new Date(); t.setUTCFullYear(t.getUTCFullYear() - 18); t.setUTCDate(t.getUTCDate() + 1);
  const r = (await w.expect(200, a, 'POST', '/v1/idv/attempts', submit({ dob: t.toISOString().slice(0, 10) }))).idv;
  assert.equal(r.view.status, 'age_ineligible'); assert.equal(r.view.redirectUrl, undefined);
  assert.equal(await num(`SELECT count(*)::int AS n FROM idv_attempts WHERE sealed_details IS NOT NULL`), 0);
});

test('a signed matching result verifies: three separate outcomes, trust record written, sealed details wiped', { skip }, async () => {
  const w = await world({ idv: cfg }); const a = await w.member('Asel');
  const s = await start(w, a); assert.equal(s.view.status, 'provider_pending'); assert.equal(s.view.outcomes.identityVerified, false);
  assert.ok((await q(`SELECT sealed_details FROM idv_attempts`))[0]!.sealed_details, 'sealed while pending');
  assert.equal((await w.call(null, 'POST', '/v1/idv/callback', result(s.id, s.state))).status, 200);
  const me = (await w.expect(200, a, 'GET', '/v1/idv/me')).idv.status;
  assert.equal(me.status, 'identity_verified'); assert.deepEqual(me.outcomes, { inputValidated: true, identityVerified: true, ageConfirmed: true });
  const row = (await q(`SELECT * FROM idv_attempts`))[0]!; assert.equal(row.sealed_details, null); assert.equal(row.name_result, 'exact'); assert.equal(row.dob_matched, true);
  const ic = (await q(`SELECT status, method, provider, verified_name FROM identity_checks`))[0]!; assert.deepEqual([ic.status, ic.method, ic.provider, ic.verified_name], ['verified', 'external_provider', 'testprov', 'AISHA KHAN']);
  assert.ok(!JSON.stringify(row).includes('1995') && !JSON.stringify(row).includes('K1234567'), 'no date of birth or number retained');
  const events = await num(`SELECT count(*)::int AS n FROM verification_events WHERE dimension = 'identity' AND event LIKE 'idv_%'`); assert.ok(events >= 2);
});

test('replayed, tampered, wrong-state, wrong-key, stale and unknown results are refused; a repeat of the same result is harmless', { skip }, async () => {
  const w = await world({ idv: cfg }); const a = await w.member('Asel'); const s = await start(w, a);
  const good = result(s.id, s.state);
  assert.equal((await w.call(null, 'POST', '/v1/idv/callback', { ...good, family: 'MEHTA' })).status, 400, 'tampered');
  assert.equal((await w.call(null, 'POST', '/v1/idv/callback', result(s.id, 'x'.repeat(32)))).status, 404, 'wrong state');
  const other = generateKeyPairSync('ed25519'); const forged = { ...good }; delete (forged as any).signature; (forged as any).signature = sign(null, Buffer.from(canonical(forged)), other.privateKey).toString('base64url');
  assert.equal((await w.call(null, 'POST', '/v1/idv/callback', forged)).status, 400, 'wrong key');
  const stale = result(s.id, s.state, { issuedAt: new Date(Date.now() - 3600_000).toISOString() }); assert.equal((await w.call(null, 'POST', '/v1/idv/callback', stale)).status, 400, 'stale');
  assert.equal((await w.call(null, 'POST', '/v1/idv/callback', result('00000000-0000-4000-8000-000000000000', s.state))).status, 404, 'unknown attempt');
  assert.equal((await w.call(null, 'POST', '/v1/idv/callback', { nonsense: 1 })).status, 400);
  assert.equal(await num(`SELECT count(*)::int AS n FROM identity_checks`), 0, 'nothing verified so far');
  assert.equal((await w.call(null, 'POST', '/v1/idv/callback', good)).status, 200);
  assert.equal((await w.call(null, 'POST', '/v1/idv/callback', good)).status, 200, 'same result again: idempotent');
  assert.equal(await num(`SELECT count(*)::int AS n FROM idv_attempts WHERE status = 'identity_verified'`), 1);
  const second = await w.member('Bek'); const s2 = await start(w, second, { credentialNumber: 'K7654321' });
  assert.equal((await w.call(null, 'POST', '/v1/idv/callback', { ...good, attempt: s2.id })).status, 400, 'a result cannot be moved to another attempt');
});

test('mismatches: date of birth, name, provider age, provider rejection, invalid credential', { skip }, async () => {
  const w = await world({ idv: cfg }); const a = await w.member('Asel');
  const run = async (extra: Record<string, unknown>, expect: string, reason?: string, enter: Record<string, unknown> = {}) => {
    const s = await start(w, a, { ...enter, credentialNumber: 'K' + String(1000000 + Math.floor(Math.random() * 8999999)) });
    assert.equal((await w.call(null, 'POST', '/v1/idv/callback', result(s.id, s.state, extra))).status, 200);
    const v = (await w.expect(200, a, 'GET', '/v1/idv/me')).idv.status; assert.equal(v.status, expect); if (reason) assert.equal(v.reason, reason); assert.equal(v.outcomes.identityVerified, false);
  };
  await run({ dob: '1995-03-05' }, 'identity_mismatch', 'dob_mismatch');
  await run({ given: 'ROHAN', family: 'MEHTA' }, 'identity_mismatch', 'name_mismatch');
  await run({ family: 'PETROVSKI' }, 'needs_review', 'name_needs_review', { family: 'Petrovsky' });
  await run({ outcome: 'rejected' }, 'verification_failed', 'provider_rejected');
  await run({ credentialValid: false }, 'verification_failed', 'credential_invalid');
  assert.equal(await num(`SELECT count(*)::int AS n FROM identity_checks`), 0);
  assert.equal(await num(`SELECT count(*)::int AS n FROM idv_attempts WHERE sealed_details IS NOT NULL`), 0, 'details wiped after every outcome');
});

test('the same credential cannot be verified for two people; concurrent attempts are refused; cancel wipes', { skip }, async () => {
  const w = await world({ idv: cfg }); const a = await w.member('Asel'); const b = await w.member('Bek');
  const s = await start(w, a); assert.equal((await w.expect(200, a, 'POST', '/v1/idv/attempts', submit({ credentialNumber: 'K9999999' }))).idv.reason, 'attempt_in_progress');
  await w.call(null, 'POST', '/v1/idv/callback', result(s.id, s.state));
  assert.equal((await w.call(b, 'POST', '/v1/idv/attempts', submit())).status, 409, 'duplicate credential at submit');
  const s3 = await start(w, b, { credentialNumber: 'K7777777' }); assert.equal((await w.expect(200, b, 'POST', `/v1/idv/attempts/${s3.id}/cancel`, {})).idv.status, 'cancelled');
  assert.equal(await num(`SELECT count(*)::int AS n FROM idv_attempts WHERE sealed_details IS NOT NULL`), 0);
  assert.equal((await w.call(a, 'POST', `/v1/idv/attempts/${s3.id}/cancel`, {})).status, 404, 'not someone else\'s attempt');
});

test('re-verification and removal stop the old result counting; the legal name is dropped on removal', { skip }, async () => {
  const w = await world({ idv: cfg }); const a = await w.member('Asel'); const s = await start(w, a); await w.call(null, 'POST', '/v1/idv/callback', result(s.id, s.state));
  assert.equal((await w.expect(200, a, 'POST', '/v1/idv/reverify', {})).idv.status, 're_verification_required');
  assert.equal((await q(`SELECT status FROM identity_checks`))[0]!.status, 'expired');
  const s2 = await start(w, a); await w.call(null, 'POST', '/v1/idv/callback', result(s2.id, s2.state)); 
  assert.equal((await w.expect(200, a, 'POST', '/v1/idv/revoke', {})).idv.status, 'revoked');
  const ic = (await q(`SELECT status, verified_name FROM identity_checks`))[0]!; assert.deepEqual([ic.status, ic.verified_name], ['withdrawn', null]);
});

test('identity details never reach other members', { skip }, async () => {
  const w = await world({ idv: cfg, findable: true }); const a = await w.member('Asel'); const b = await w.member('Bek'); const s = await start(w, a); await w.call(null, 'POST', '/v1/idv/callback', result(s.id, s.state));
  const out = JSON.stringify([(await w.call(b, 'POST', '/v1/discovery/profile', { username: a.username })).json, (await w.call(b, 'GET', '/v1/discovery/people')).json]);
  for (const secret of ['AISHA KHAN', '1995', 'K1234567', '4567', 'testprov']) assert.ok(!out.includes(secret), secret);
});

test('trust overview: three separate signals from backend evidence only; expiry and outside revocation switch them off; university stays separate', { skip }, async () => {
  const w = await world({ idv: cfg }); const a = await w.member('Asel');
  const sig = async () => (await w.expect(200, a, 'GET', '/v1/trust')).trust ?? (await w.expect(200, a, 'GET', '/v1/trust'));
  const ids = (t: any) => (t.claims as any[]).filter((c) => c.id.startsWith('idv-')).map((c) => [c.id, c.status]);
  assert.deepEqual(ids(await sig()), [], 'nothing before a verified result');
  const s = await start(w, a);
  assert.deepEqual(ids(await sig()), [], 'a pending attempt shows no signals');
  await w.call(null, 'POST', '/v1/idv/callback', result(s.id, s.state));
  let t = await sig(); assert.deepEqual(ids(t), [['idv-name', 'verified'], ['idv-dob', 'verified'], ['idv-age', 'verified']]);
  const txt = JSON.stringify(t); assert.ok(!txt.includes('AISHA') && !txt.includes('1995') && !txt.includes('K1234567'), 'no legal name, date of birth or number in the overview');
  assert.ok((t.claims as any[]).filter((c) => c.id.startsWith('idv-')).every((c) => c.visibility === 'never_public'));
  assert.ok(!(t.claims as any[]).some((c) => c.type === 'affiliation'), 'no university claim appears from identity evidence');
  // expiry: the evidence ends, the name goes with it, and no signal survives
  await q(`UPDATE identity_checks SET expires_at = now() - interval '1 day'`);
  t = await sig(); assert.deepEqual(ids(t), []);
  assert.equal((await q(`SELECT status FROM idv_attempts`))[0]!.status, 're_verification_required');
  const ic = (await q(`SELECT status, verified_name FROM identity_checks`))[0]!; assert.deepEqual([ic.status, ic.verified_name], ['expired', null]);
  // an outside revoke (moderation) also ends it
  const s2 = await start(w, a); await w.call(null, 'POST', '/v1/idv/callback', result(s2.id, s2.state)); assert.equal(ids(await sig()).length, 3);
  await q(`UPDATE identity_checks SET status = 'revoked'`);
  assert.deepEqual(ids(await sig()), []); assert.equal((await w.expect(200, a, 'GET', '/v1/idv/me')).idv.status.status, 'revoked');
});
