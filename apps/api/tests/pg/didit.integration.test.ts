// Didit as the passport provider. Didit's HTTP answers are SIMULATED by a test double built from its published v3 documentation: this proves OUR handling
// (signature, authoritative decision fetch, matching, privacy), not that Didit's live service behaves this way. Verify against Didit's sandbox before relying on it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { skip, q, closeDb, world } from './trustHarness.ts';
import { canonicalJson, mapDecision, verifyDiditSignature, type Http } from '../../src/trust/idv/didit.ts';
import type { IdvConfig } from '../../src/trust/idv/config.ts';

after(async () => { await closeDb(); });
const SECRET = 'whsec_test_' + randomBytes(8).toString('hex');
const cfg: IdvConfig = { fingerprintKey: randomBytes(32), indiaAssessed: false, providers: { passport: { id: 'didit', publicKey: '', startUrl: 'https://verification.didit.me' } },
  didit: { apiKey: 'test-key', workflowId: 'wf_1', webhookSecret: SECRET, returnUrl: null, baseUrl: 'https://verification.didit.me' } };
let decision: Record<string, unknown> | null = null, sessions = 0, created: any = null;
const http: Http = async (url, init) => {
  if (url.endsWith('/v3/session/') && init.method === 'POST') { sessions++; created = { headers: init.headers, body: JSON.parse(init.body ?? '{}') }; return { status: 201, json: async () => ({ session_id: 'sess_' + sessions, url: 'https://verify.didit.me/s/abc' + sessions, status: 'Not Started' }) }; }
  if (/\/decision\/$/.test(url)) return decision ? { status: 200, json: async () => decision } : { status: 404, json: async () => ({}) };
  return { status: 404, json: async () => ({}) };
};
const sign = (body: unknown, ts = Math.floor(Date.now() / 1000), secret = SECRET) => ({ 'x-timestamp': String(ts), 'x-signature-v2': createHmac('sha256', secret).update(canonicalJson(body)).digest('hex') });
const passport = (extra: Record<string, unknown> = {}) => ({ status: 'Approved', document_type: 'Passport', first_name: 'Aisha', last_name: 'Khan', date_of_birth: '1995-03-04', document_number: 'k 1234567', issuing_state: 'IND', ...extra });
const dec = (sid: string, over: Record<string, unknown> = {}, idv: Record<string, unknown> = {}) => ({ session_id: sid, status: 'Approved', id_verifications: [passport(idv)], liveness_checks: [{ status: 'Approved' }], face_matches: [{ status: 'Approved' }], ...over });
const hook = (sid: string, status = 'Approved', ev = randomBytes(6).toString('hex')) => ({ event_id: ev, webhook_type: 'status.updated', session_id: sid, status, timestamp: Math.floor(Date.now() / 1000) });
const me = async (w: any, m: any) => (await w.expect(200, m, 'GET', '/v1/idv/me')).idv;
const begin = async (w: any, m: any, extra: Record<string, unknown> = {}) => (await w.expect(200, m, 'POST', '/v1/idv/attempts', { method: 'passport', given: 'Aisha', family: 'Khan', dob: '1995-03-04', consent: true, consentVersion: 'v1', ...extra })).idv.view;

test('pure: signature rules and decision mapping fail closed', () => {
  const b = hook('s1'), now = new Date();
  assert.equal(verifyDiditSignature(b, sign(b), SECRET, now), true);
  assert.equal(verifyDiditSignature({ ...b, status: 'Declined' }, sign(b), SECRET, now), false, 'edited body');
  assert.equal(verifyDiditSignature(b, sign(b, 1), SECRET, now), false, 'stale timestamp');
  assert.equal(verifyDiditSignature(b, sign(b, undefined, 'other'), SECRET, now), false, 'wrong secret');
  assert.equal(verifyDiditSignature(b, {}, SECRET, now), false, 'no headers');
  assert.equal(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: 'é' } }), '{"a":{"c":"é","d":[2,{"x":2,"y":1}]},"b":1}');
  assert.equal(mapDecision(dec('s1'), 's1').outcome, 'verified');
  assert.equal(mapDecision(dec('s1'), 'other').outcome, 'rejected', 'wrong session');
  assert.equal(mapDecision(dec('s1', { status: 'Declined' }), 's1').outcome, 'rejected');
  assert.equal(mapDecision(dec('s1', {}, { document_type: 'Identity Card' }), 's1').outcome, 'rejected', 'only passports');
  assert.equal(mapDecision(dec('s1', { face_matches: [{ status: 'Declined' }] }), 's1').outcome, 'rejected', 'face match must pass');
  assert.equal(mapDecision(dec('s1', { status: 'In Review' }), 's1').outcome, 'pending');
  assert.equal(mapDecision(dec('s1', {}, { date_of_birth: '' }), 's1').outcome, 'rejected', 'incomplete');
});

test('didit: session is created with our key, the number is never asked, the webhook triggers a fetched decision, and the person is verified', { skip }, async () => {
  const w = await world({ idv: cfg, idvHttp: http }); const a = await w.member('Asel'); sessions = 0;
  const v = await begin(w, a); assert.equal(v.status, 'provider_pending'); assert.equal(v.redirectUrl, 'https://verify.didit.me/s/abc1');
  assert.equal(created.headers['x-api-key'], 'test-key'); assert.equal(created.body.workflow_id, 'wf_1'); assert.equal(created.body.vendor_data, v.attemptId);
  assert.ok(!JSON.stringify(created.body).includes('Khan') && !JSON.stringify(created.body).includes('1995'), 'no personal details sent when creating the session');
  assert.equal((await q(`SELECT credential_fp FROM idv_attempts`))[0]!.credential_fp, null, 'nothing about the passport is known before Didit answers');
  decision = dec('sess_1'); const b = hook('sess_1');
  assert.equal((await w.call(null, 'POST', '/v1/idv/didit', b, sign(b))).status, 200);
  const s = (await me(w, a)).status; assert.equal(s.status, 'identity_verified'); assert.deepEqual(s.outcomes, { inputValidated: true, identityVerified: true, ageConfirmed: true });
  const row = (await q(`SELECT * FROM idv_attempts`))[0]!; assert.equal(row.credential_mask, '****4567'); assert.equal(row.sealed_details, null); assert.equal(String(row.credential_fp).length, 64);
  assert.ok(!JSON.stringify(row).includes('K1234567') && !JSON.stringify(row).includes('1995'), 'no passport number or birth date retained');
  const tr = (await w.expect(200, a, 'GET', '/v1/trust')); const t = tr.trust ?? tr; const ids = (t.claims as any[]).filter((c) => c.id.startsWith('idv-')).map((c) => c.status); assert.deepEqual(ids, ['verified', 'verified', 'verified']);
  assert.equal((await w.call(null, 'POST', '/v1/idv/didit', b, sign(b))).status, 200, 'the same event again is harmless');
});

test('didit: forged, stale, unknown and undecided webhooks never verify; an edited body cannot beat the fetched decision', { skip }, async () => {
  const w = await world({ idv: cfg, idvHttp: http }); const a = await w.member('Asel'); sessions = 0; await begin(w, a); decision = dec('sess_1');
  const b = hook('sess_1');
  assert.equal((await w.call(null, 'POST', '/v1/idv/didit', b, sign(b, undefined, 'wrong'))).status, 400, 'wrong secret');
  assert.equal((await w.call(null, 'POST', '/v1/idv/didit', b, sign(b, 5))).status, 400, 'old timestamp');
  const u = hook('sess_99'); { const r = await w.call(null, 'POST', '/v1/idv/didit', u, sign(u)); assert.equal(r.status, 404, 'unknown session ' + r.text); }
  assert.equal((await me(w, a)).status.status, 'provider_pending');
  decision = null; const n = hook('sess_1'); assert.equal((await w.call(null, 'POST', '/v1/idv/didit', n, sign(n))).status, 503, 'no decision available: Didit may retry, nothing is decided');
  assert.equal((await me(w, a)).status.status, 'provider_pending');
  decision = dec('sess_1', { status: 'Declined' }); const d2 = hook('sess_1'); await w.call(null, 'POST', '/v1/idv/didit', d2, sign(d2));
  assert.equal((await me(w, a)).status.status, 'verification_failed', 'the fetched decision wins over a webhook that said Approved');
});

test('didit: name and date-of-birth rules still apply, and one passport cannot verify two accounts', { skip }, async () => {
  const w = await world({ idv: cfg, idvHttp: http }); const a = await w.member('Asel'), b2 = await w.member('Bakyt'); sessions = 0;
  await begin(w, a, { dob: '1990-01-01' }); decision = dec('sess_1'); let h = hook('sess_1'); await w.call(null, 'POST', '/v1/idv/didit', h, sign(h));
  assert.equal((await me(w, a)).status.status, 'identity_mismatch', 'entered birth date differs from the passport');
  await w.expect(200, a, 'POST', '/v1/idv/attempts/' + (await me(w, a)).status.attemptId + '/cancel', {}).catch(() => 0);
  const c = await w.member('Chyngyz'); await begin(w, c, { given: 'Marat', family: 'Ismailov' }); decision = dec('sess_2'); h = hook('sess_2'); await w.call(null, 'POST', '/v1/idv/didit', h, sign(h));
  assert.equal((await me(w, c)).status.status, 'identity_mismatch', 'name differs');
  await begin(w, a); decision = dec('sess_3'); h = hook('sess_3'); await w.call(null, 'POST', '/v1/idv/didit', h, sign(h)); assert.equal((await me(w, a)).status.status, 'identity_verified');
  await begin(w, b2); decision = dec('sess_4'); h = hook('sess_4'); await w.call(null, 'POST', '/v1/idv/didit', h, sign(h));
  assert.equal((await me(w, b2)).status.status, 'verification_failed', 'same passport on a second account is refused');
});

test('didit: if Didit cannot be reached the attempt ends honestly as unavailable', { skip }, async () => {
  const down: Http = async () => ({ status: 503, json: async () => ({}) });
  const w = await world({ idv: cfg, idvHttp: down }); const a = await w.member('Asel'); const v = await begin(w, a);
  assert.equal(v.status, 'provider_unavailable'); assert.ok(!v.redirectUrl); assert.equal((await q(`SELECT sealed_details FROM idv_attempts`))[0]!.sealed_details, null);
});
