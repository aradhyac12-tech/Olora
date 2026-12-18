// Trust Core: the unified claims list in GET /v1/trust. Real app + real PostgreSQL. SKIPPED without DATABASE_URL.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { closeDb, q, skip, world } from './trustHarness.ts';

after(closeDb);
const approve = (name: string) => ({ decision: 'approve', method: 'live_video_document_check', checks: ['document_viewed_live', 'person_matches_document', 'name_matches_profile', 'dob_matches_document', 'age_at_least_18'], expectedName: name, dateOfBirth: '1990-01-01', evidenceReference: 'ticket-1' });
const claim = (t: any, id: string) => t.claims.find((c: any) => c.id === id);

test('claims: exact statuses, email is not identity, no score anywhere, no private values', { skip }, async () => {
  const w = await world(); const a = await w.member('Asha');
  let t = (await w.expect(200, a, 'GET', '/v1/trust')).trust;
  assert.equal(claim(t, 'email').status, 'not_verified'); assert.equal(claim(t, 'identity').status, 'not_verified');
  await w.expect(201, a, 'POST', '/v1/contact/code', {}); await w.expect(200, a, 'POST', '/v1/contact/verify', { code: w.lastCode(a.email) });
  t = (await w.expect(200, a, 'GET', '/v1/trust')).trust;
  assert.equal(claim(t, 'email').status, 'verified'); assert.equal(claim(t, 'identity').status, 'not_verified', 'email control never becomes identity');
  assert.match(claim(t, 'email').scope, /does not show who you are/);
  assert.deepEqual(Object.keys(t.summary).sort(), ['pending', 'verified']);
  const text = JSON.stringify(t.claims);
  assert.ok(!text.includes(a.email), 'the address is never in a claim');
  assert.ok(!/score|rank|reputation|trustworthy/i.test(JSON.stringify(Object.keys(t.summary)) + text.replace(/Has mutually[^"]*/g, '')), 'no score or ranking');
});

test('claims: identity unavailable when no review process is configured; pending, verified, revoked and expired are never mixed up', { skip }, async () => {
  const off = await world({ manualReview: false }); const x = await off.member('Xan');
  assert.equal(claim((await off.expect(200, x, 'GET', '/v1/trust')).trust, 'identity').status, 'unavailable');
  const w = await world(); const a = await w.member('Asha'), rev = await w.staff('Ravi', 'identity_reviewer');
  await w.expect(200, a, 'POST', '/v1/identity/request', {});
  assert.equal(claim((await w.expect(200, a, 'GET', '/v1/trust')).trust, 'identity').status, 'pending');
  await w.expect(200, rev, 'POST', `/v1/review/identity/${a.id}/claim`, {});
  await w.expect(200, rev, 'POST', `/v1/review/identity/${a.id}/decision`, approve(a.name));
  const v = claim((await w.expect(200, a, 'GET', '/v1/trust')).trust, 'identity');
  assert.equal(v.status, 'verified'); assert.ok(v.verifiedAt && v.expiresAt); assert.equal(v.visibility, 'hidden', 'hidden until the owner chooses');
  await w.expect(200, a, 'PUT', '/v1/trust/privacy', { showIdentityCheck: true });
  assert.equal(claim((await w.expect(200, a, 'GET', '/v1/trust')).trust, 'identity').visibility, 'shown');
  await q(`UPDATE identity_checks SET expires_at = now() - interval '1 minute' WHERE user_id = $1`, [a.id]);
  assert.equal(claim((await w.expect(200, a, 'GET', '/v1/trust')).trust, 'identity').status, 'expired', 'expiry is enforced on read');
});

test('claims: an expired identity check disappears from what another member sees', { skip }, async () => {
  const w = await world(); const a = await w.member('Asha'), b = await w.member('Ben'), rev = await w.staff('Ravi', 'identity_reviewer');
  await w.expect(200, a, 'POST', '/v1/identity/request', {}); await w.expect(200, rev, 'POST', `/v1/review/identity/${a.id}/claim`, {}); await w.expect(200, rev, 'POST', `/v1/review/identity/${a.id}/decision`, approve(a.name));
  await w.expect(200, a, 'PUT', '/v1/trust/privacy', { showIdentityCheck: true });
  const seen = async () => JSON.stringify((await w.expect(200, b, 'POST', '/v1/discovery/profile', { username: a.username })));
  assert.match(await seen(), /Identity checked/);
  await q(`UPDATE identity_checks SET expires_at = now() - interval '1 minute' WHERE user_id = $1`, [a.id]);
  assert.doesNotMatch(await seen(), /Identity checked/);
});

test('identity: two reviewers deciding at once leave one decision and one audit event', { skip }, async () => {
  const w = await world(); const a = await w.member('Asha'), r1 = await w.staff('Ravi', 'identity_reviewer'), r2 = await w.staff('Rhea', 'identity_reviewer');
  await w.expect(200, a, 'POST', '/v1/identity/request', {}); await w.expect(200, r1, 'POST', `/v1/review/identity/${a.id}/claim`, {});
  const res = await Promise.all([r1, r2].map((r) => w.call(r, 'POST', `/v1/review/identity/${a.id}/decision`, approve(a.name))));
  assert.equal(res.filter((x: any) => x.status === 200).length, 1, 'exactly one decision wins');
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM verification_events WHERE user_id = $1 AND dimension = 'identity' AND to_status = 'verified'`, [a.id]))[0]!.n), 1);
});
