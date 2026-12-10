// Impersonation reports, moderation, appeals, restrictions, privacy rights, retention and shared rate limiting: real app, real PostgreSQL.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { PgRateLimiter } from '../../src/social/pgRateLimit.ts';
import { runRetention } from '../../src/growth/retention.ts';
import type { LimiterPort } from '../../src/social/rateLimit.ts';
import { skip, db, q, num, closeDb, world, type Member, type World } from './trustHarness.ts';

after(closeDb);
const report = (w: World, from: Member, about: Member, more: object = {}, key?: string) =>
  w.call(from, 'POST', '/v1/impersonation-reports', { subject: { username: about.username }, reason: 'impersonating_me', details: 'That is my photo and my name.', ...more }, key ? { 'idempotency-key': key } : {});
const act = (w: World, mod: Member, reportId: string, body: object) => w.call(mod, 'POST', `/v1/moderation/reports/${reportId}/actions`, body);
const mine = async (w: World, m: Member) => (await w.expect(200, m, 'GET', '/v1/moderation/me')).moderation;
async function setup() {
  const w = await world();
  return { w, real: await w.member('Rhea Real'), fake: await w.member('Rhea Copy'), mod: await w.staff('Mona', 'moderator'), mod2: await w.staff('Moses', 'moderator'), admin: await w.staff('Ada', 'admin') };
}
const filed = async (w: World, a: Member, b: Member) => { const r = await report(w, a, b); assert.equal(r.status, 201, r.text); return r.json.report.id as string; };

test('impersonation: a report changes nothing by itself; duplicates and retries collapse; bad input and self-reports are refused', { skip }, async () => {
  const { w, real, fake } = await setup();
  const first = await report(w, real, fake, { evidenceUrl: 'https://example.org/original' }, 'report-key-00000001'); assert.equal(first.status, 201, first.text);
  const retry = await report(w, real, fake, { evidenceUrl: 'https://example.org/original' }, 'report-key-00000001');
  assert.deepEqual(retry.json, first.json);
  assert.equal((await report(w, real, fake, { reason: 'stolen_photo' }, 'report-key-00000001')).json.error.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal((await report(w, real, fake)).json.report.duplicate, true);
  assert.equal(await num(`SELECT count(*)::int AS n FROM reports`), 1);
  assert.equal(await num(`SELECT count(*)::int AS n FROM account_restrictions`), 0, 'no automatic suspension');
  for (let i = 0; i < 5; i++) await report(w, await w.member(`Piler${i}`), fake);
  assert.equal(await num(`SELECT count(*)::int AS n FROM account_restrictions`), 0, 'however many accounts report');
  await w.expect(200, fake, 'GET', '/v1/trust');
  assert.equal((await report(w, real, real)).status, 404);
  assert.equal((await report(w, real, fake, { evidenceUrl: 'http://example.org/x' })).status, 400);
  assert.equal((await report(w, real, await w.member('Zed'), { reason: 'deception', evidenceUrl: 'https://example.org/x' })).status, 400, 'a link only where it can show something');
  assert.equal((await mine(w, fake)).decisions.length, 0);
  assert.ok(!(await w.call(fake, 'GET', '/v1/account/export')).text.includes(real.id));
});

test('moderation: staff only, no party to a report may review it, notes stay internal, views are audited, reporter stays hidden from the reported', { skip }, async () => {
  const { w, real, fake, mod, mod2 } = await setup();
  const id = await filed(w, real, fake);
  for (const who of [real, fake]) {
    await w.refused(404, 'NOT_FOUND', who, 'GET', '/v1/moderation/reports');
    await w.refused(404, 'NOT_FOUND', who, 'GET', `/v1/moderation/reports/${id}`);
    assert.equal((await act(w, who, id, { action: 'dismiss', reason: 'nothing here' })).status, 404);
  }
  const mods = await filed(w, mod, fake);
  assert.equal((await w.expect(200, mod, 'GET', '/v1/moderation/reports')).reports.some((r: any) => r.id === mods), false);
  await w.refused(403, 'CONFLICT_OF_INTEREST', mod, 'GET', `/v1/moderation/reports/${mods}`);
  await w.expect(201, mod, 'POST', `/v1/moderation/reports/${id}/notes`, { note: 'INTERNAL-NOTE compare join dates' });
  const detail = (await w.expect(200, mod2, 'GET', `/v1/moderation/reports/${id}`)).report;
  assert.equal(detail.notes[0].note, 'INTERNAL-NOTE compare join dates');
  assert.ok(!JSON.stringify(detail).includes(real.id) && !JSON.stringify(detail).includes(real.email));
  assert.equal(await num(`SELECT count(*)::int AS n FROM trust_audit_events WHERE event_type='report_viewed'`), 1);
  for (const who of [real, fake]) for (const url of ['/v1/reports/mine', '/v1/moderation/me', '/v1/account/export', '/v1/trust/history']) assert.ok(!(await w.call(who, 'GET', url)).text.includes('INTERNAL-NOTE'), url);
  await assert.rejects(q(`UPDATE moderation_actions SET reason = 'rewritten'`).then(async () => {
    await q(`INSERT INTO moderation_actions (subject_user_id, actor_id, action, reason) VALUES ($1,$2,'dismiss','abc')`, [fake.id, mod.id]); await q(`UPDATE moderation_actions SET reason = 'rewritten'`);
  }), /append|immutable|not allowed|cannot/i);
});

test('moderation: ask for more information, reply, then dismiss', { skip }, async () => {
  const { w, real, fake, mod } = await setup();
  const id = await filed(w, real, fake);
  await w.refused(409, 'INVALID_STATE', real, 'POST', `/v1/reports/${id}/reply`, { text: 'early' });
  assert.equal((await act(w, mod, id, { action: 'request_info', reason: 'Which photo is yours?' })).status, 201);
  const [m] = (await w.expect(200, real, 'GET', '/v1/reports/mine')).reports;
  assert.deepEqual([m.status, m.infoRequest], ['needs_info', 'Which photo is yours?']);
  await w.refused(404, 'NOT_FOUND', fake, 'POST', `/v1/reports/${id}/reply`, { text: 'not my report' });
  await w.expect(200, real, 'POST', `/v1/reports/${id}/reply`, { text: 'The one on the beach.' });
  assert.equal((await act(w, mod, id, { action: 'dismiss', reason: 'Different people, same name.' })).status, 201);
  assert.equal((await w.expect(200, real, 'GET', '/v1/reports/mine')).reports[0].status, 'dismissed');
  assert.equal((await act(w, mod, id, { action: 'restrict_profile', reason: 'after closing' })).status, 409);
});

test('moderation: restricting a profile hides it from search and discovery; appeal goes to someone else; upholding restores', { skip }, async () => {
  const { w, real, fake, mod, mod2 } = await setup(); const viewer = await w.member('Vik');
  const id = await filed(w, real, fake);
  const visible = async () => (await w.call(viewer, 'POST', '/v1/discovery/profile', { username: fake.username })).status;
  assert.equal(await visible(), 200);
  const a = await act(w, mod, id, { action: 'restrict_profile', reason: 'Copied photo and name.' }); assert.equal(a.status, 201, a.text);
  assert.equal(await visible(), 404);
  assert.equal((await w.call(viewer, 'GET', `/v1/users/by-username/${fake.username}`)).status, 404);
  const [d] = (await mine(w, fake)).decisions;
  assert.deepEqual([d.action, d.canAppeal], ['restrict_profile', true]);
  await w.refused(404, 'NOT_FOUND', real, 'POST', '/v1/appeals', { actionId: d.actionId, reason: 'not mine to appeal, surely' });
  await w.expect(201, fake, 'POST', '/v1/appeals', { actionId: d.actionId, reason: 'We share a name; the photo is mine.' });
  await w.refused(409, 'ALREADY_EXISTS', fake, 'POST', '/v1/appeals', { actionId: d.actionId, reason: 'We share a name; the photo is mine.' });
  assert.equal((await w.expect(200, mod, 'GET', '/v1/moderation/appeals')).appeals.length, 0);
  const [item] = (await w.expect(200, mod2, 'GET', '/v1/moderation/appeals')).appeals;
  await w.refused(403, 'CONFLICT_OF_INTEREST', mod, 'POST', `/v1/moderation/appeals/${item.id}/decision`, { decision: 'upheld', note: 'self review' });
  const done = await w.expect(200, mod2, 'POST', `/v1/moderation/appeals/${item.id}/decision`, { decision: 'upheld', note: 'Photo confirmed as theirs.' });
  assert.equal(done.appeal.effect, 'restriction_lifted'); assert.equal(await visible(), 200);
  assert.equal((await mine(w, fake)).decisions[0].appeal.status, 'upheld');
});

test('moderation: introduction suspension blocks outreach and acceptance but not declining or cancelling; temporary suspension allows only the way out', { skip }, async () => {
  const { w, real, fake, mod } = await setup(); const c = await w.member('Cora'), t = await w.member('Tom');
  await w.connect(fake, c); await w.connect(c, t);
  const sent = await w.expect(201, fake, 'POST', '/v1/introductions', { connectorId: c.id, targetId: t.id, message: 'Hello there' });
  const inviteBefore = (await w.expect(201, fake, 'POST', '/v1/invites', {})).invite;
  const id = await filed(w, real, fake);
  assert.equal((await act(w, mod, id, { action: 'suspend_introductions', reason: 'Using a false name in requests.' })).status, 201);
  assert.equal((await w.call(null, 'POST', '/v1/invites/preview', { token: inviteBefore.token })).status, 404, 'outstanding invitations die');
  for (const [url, body] of [['/v1/introductions', { connectorId: c.id, targetId: t.id, message: 'again' }], ['/v1/invites', {}], ['/v1/connections/request', { username: real.username, relationshipType: 'friend' }]] as const)
    await w.refused(403, 'ACCOUNT_RESTRICTED', fake, 'POST', url, body);
  const introId = (await q(`SELECT id FROM introduction_requests`))[0]!.id as string;
  assert.ok(sent);
  assert.notEqual((await w.call(c, 'POST', `/v1/introductions/${introId}/transitions`, { action: 'connector_accept' })).status, 200, 'nobody can advance it');
  await w.expect(200, fake, 'POST', `/v1/introductions/${introId}/transitions`, { action: 'requester_cancel' });

  assert.equal((await act(w, mod, id, { action: 'suspend_temporary', reason: 'Repeated impersonation.' })).status, 400, 'needs a duration');
  assert.equal((await act(w, mod, id, { action: 'suspend_temporary', days: 7, reason: 'Repeated impersonation.' })).status, 201);
  for (const url of ['/v1/connections', '/v1/introductions', '/v1/communities']) await w.refused(403, 'ACCOUNT_RESTRICTED', fake, 'GET', url);
  for (const url of ['/v1/me', '/v1/profile', '/v1/moderation/me', '/v1/account/export', '/v1/trust']) await w.expect(200, fake, 'GET', url);
  assert.equal((await w.call(c, 'GET', `/v1/users/by-username/${fake.username}`)).status, 404);
  await q(`UPDATE account_restrictions SET created_at = now() - interval '8 days', ends_at = now() - interval '1 minute' WHERE kind = 'suspend_temporary'`);
  await w.expect(200, fake, 'GET', '/v1/connections');
});

test('moderation: permanent suspension is admin-only; staff accounts are protected; a deleted banned account cannot re-register', { skip }, async () => {
  const { w, real, fake, mod, admin } = await setup();
  await q(`UPDATE users SET discoverable = true WHERE id = $1`, [admin.id]);
  const id = await filed(w, real, fake), againstStaff = await filed(w, real, admin);
  const ban = { action: 'suspend_permanent', reason: 'Confirmed repeated impersonation of a real person.' };
  assert.equal((await act(w, mod, id, ban)).status, 403);
  assert.equal((await act(w, mod, againstStaff, { action: 'restrict_profile', reason: 'moderator vs admin' })).status, 403);
  assert.equal((await act(w, admin, id, { ...ban, reason: 'too short' })).status, 400);
  const done = await act(w, admin, id, ban); assert.equal(done.status, 201, done.text);
  const [r] = await q(`SELECT id FROM account_restrictions`);
  await w.refused(403, 'FORBIDDEN', mod, 'POST', `/v1/moderation/restrictions/${r!.id}/lift`, { reason: 'moderator lift' });
  await w.expect(200, fake, 'POST', '/v1/account/delete', { confirm: 'delete my account', password: 'correct horse battery' });
  const again = await w.call(null, 'POST', '/v1/auth/register', { email: fake.email, password: 'correct horse battery', displayName: 'Back Again' });
  assert.notEqual(again.status, 201, again.text);
  assert.equal(await num(`SELECT count(*)::int AS n FROM users WHERE email = $1`, [fake.email]), 0);
  assert.ok(!JSON.stringify(await q(`SELECT * FROM banned_identifiers`)).includes(fake.email));
});

test('moderation: removing an affiliation and revoking an identity check, both reversible on appeal', { skip }, async () => {
  const { w, real, fake, mod, mod2, admin } = await setup();
  const rev = await w.staff('Ravi', 'identity_reviewer');
  const inst = (await w.expect(201, admin, 'POST', '/v1/institutions', { name: 'North University', type: 'university', domains: ['north.edu'] })).institution.id;
  await w.expect(201, fake, 'POST', '/v1/affiliations/email/start', { institutionId: inst, email: 'copy@north.edu' });
  await w.expect(200, fake, 'POST', '/v1/affiliations/email/verify', { code: w.lastCode('copy@north.edu') });
  await w.expect(200, fake, 'POST', '/v1/identity/request', {}); await w.expect(200, rev, 'POST', `/v1/review/identity/${fake.id}/claim`, {});
  await w.expect(200, rev, 'POST', `/v1/review/identity/${fake.id}/decision`, { decision: 'approve', method: 'in_person_document_check', checks: ['document_viewed_live', 'person_matches_document', 'name_matches_profile'], expectedName: fake.name }).catch(async (e) => { throw e; });
  const id = await filed(w, real, fake);
  const aff = (await w.expect(200, mod, 'GET', `/v1/moderation/reports/${id}`)).report.affiliations[0].id;
  assert.equal((await act(w, mod, id, { action: 'remove_affiliation', reason: 'Not a member.' })).status, 400);
  assert.equal((await act(w, mod, id, { action: 'remove_affiliation', targetId: aff, reason: 'Not a member.' })).status, 201);
  assert.equal((await act(w, mod, id, { action: 'revoke_identity', reason: 'Check obtained deceptively.' })).status, 201);
  const state = async () => { const t = (await w.expect(200, fake, 'GET', '/v1/trust')).trust; return [t.affiliations[0].status, t.identity.status]; };
  assert.deepEqual(await state(), ['revoked', 'revoked']);
  for (const d of (await mine(w, fake)).decisions) await w.expect(201, fake, 'POST', '/v1/appeals', { actionId: d.actionId, reason: 'These were genuine; please check again.' });
  for (const a of (await w.expect(200, mod2, 'GET', '/v1/moderation/appeals')).appeals) await w.expect(200, mod2, 'POST', `/v1/moderation/appeals/${a.id}/decision`, { decision: 'upheld', note: 'Records confirmed.' });
  assert.deepEqual(await state(), ['verified', 'verified']);
});

// ------------------------------------------------------------------------------------------------ privacy rights and retention
test('export contains the caller\'s own Slice 5.3 data and nobody else\'s secrets; deletion removes it', { skip }, async () => {
  const { w, real, fake, mod } = await setup(); const c = await w.member('Cora');
  const rel = await w.connect(real, c); await w.verifyContact(real);
  const inv = (await w.expect(201, real, 'POST', '/v1/invites', {})).invite;
  await w.expect(201, real, 'POST', '/v1/offnet', { connectionId: rel, targetName: 'Sam Outside', message: 'Could you introduce me?' });
  await filed(w, real, fake);
  const x = await w.expect(200, real, 'GET', '/v1/account/export'); const raw = JSON.stringify(x);
  for (const k of ['contactVerification', 'invitationLinks', 'offNetworkRequests', 'reportReplies', 'verificationHistory']) assert.ok(x[k].length > 0, k);
  for (const secret of [inv.token, c.id, fake.id, mod.id, c.email, fake.email]) assert.ok(!raw.includes(secret), secret);
  await w.expect(200, real, 'POST', '/v1/account/delete', { confirm: 'delete my account', password: 'correct horse battery' });
  for (const t of ['contact_verifications', 'verification_codes', 'invite_links', 'offnet_requests', 'verification_events'])
    assert.equal(await num(`SELECT count(*)::int AS n FROM ${t}`), 0, t);
  assert.equal(await num(`SELECT count(*)::int AS n FROM reports WHERE reporter_id = $1`, [real.id]), 0);
  assert.equal((await w.call(null, 'POST', '/v1/invites/preview', { token: inv.token })).status, 404);
});

test('retention: removes what is past its period, keeps what is in force, and is safe to run twice', { skip }, async () => {
  const { w, real, fake, mod } = await setup(); const c = await w.member('Cora');
  const rel = await w.connect(real, c); await w.verifyContact(real);
  await w.expect(201, real, 'POST', '/v1/offnet', { connectionId: rel, targetName: 'Sam Outside', message: 'Could you introduce me?' });
  const id = await filed(w, real, fake);
  await act(w, mod, id, { action: 'restrict_profile', reason: 'Copied photo.' });
  const pool = await db();
  await runRetention(pool);
  assert.equal(await num(`SELECT count(*)::int AS n FROM reports`), 1, 'nothing fresh is removed');
  await q(`UPDATE verification_codes SET created_at = now() - interval '9 days', expires_at = now() - interval '9 days' + interval '10 minutes'`);
  for (const t of ['offnet_requests', 'moderation_actions', 'reports']) await q(`ALTER TABLE ${t} DISABLE TRIGGER USER`);
  await q(`UPDATE offnet_requests SET status='cancelled', created_at = now() - interval '70 days', expires_at = now() - interval '40 days', closed_at = now() - interval '40 days'`);
  await q(`UPDATE reports SET created_at = now() - interval '800 days', resolved_at = now() - interval '400 days'`);
  await q(`UPDATE moderation_actions SET created_at = now() - interval '800 days'`);
  for (const t of ['offnet_requests', 'moderation_actions', 'reports']) await q(`ALTER TABLE ${t} ENABLE TRIGGER USER`);
  const first = await runRetention(pool);
  assert.equal(first.codes, 1); assert.equal(first.offnetRedacted, 1); assert.equal(first.reports, 1);
  assert.deepEqual(await q(`SELECT target_name, message FROM offnet_requests`), [{ target_name: null, message: null }]);
  assert.equal(await num(`SELECT count(*)::int AS n FROM account_restrictions WHERE lifted_at IS NULL`), 1, 'a restriction in force stays, with its decision');
  assert.equal(await num(`SELECT count(*)::int AS n FROM moderation_actions`), 1);
  const second = await runRetention(pool);
  assert.deepEqual([second.codes, second.offnetRedacted, second.reports], [0, 0, 0]);
});

// ------------------------------------------------------------------------------------------------ shared rate limiting
test('rate limits are shared across instances, atomic under concurrency, expire, and store no raw keys', { skip }, async () => {
  await world(); const pool = await db();
  const a = new PgRateLimiter(pool), b = new PgRateLimiter(pool);
  const hits = await Promise.all(Array.from({ length: 40 }, (_, i) => (i % 2 ? a : b).hit('login:person@x.test', 10, 60_000)));
  assert.equal(hits.filter((h) => h.ok).length, 10);
  assert.equal(await b.blocked('login:person@x.test', 10), true);
  assert.ok(hits.some((h) => !h.ok && h.retryAfterMs > 0));
  assert.ok(!JSON.stringify(await q(`SELECT key FROM rate_limit_buckets`)).includes('person@x.test'));
  await q(`UPDATE rate_limit_buckets SET reset_at = now() - interval '1 second'`);
  assert.equal((await a.hit('login:person@x.test', 10, 60_000)).ok, true);
});

test('route limits: public invitation preview and name search are throttled; unauthenticated calls to new routes are refused', { skip }, async () => {
  const w = await world(); const a = await w.member('Asha');
  const codes: number[] = [];
  for (let i = 0; i < 32; i++) codes.push((await w.call(null, 'POST', '/v1/invites/preview', { token: 'B'.repeat(43) })).status);
  assert.deepEqual([codes.filter((c) => c === 404).length, codes.filter((c) => c === 429).length], [30, 2]);
  const s: number[] = [];
  for (let i = 0; i < 22; i++) s.push((await w.call(a, 'POST', '/v1/discovery/search', { query: 'nobody here' })).status);
  assert.equal(s.filter((c) => c === 429).length, 2);
  for (const [m, url] of [['GET', '/v1/trust'], ['GET', '/v1/invites'], ['GET', '/v1/offnet'], ['GET', '/v1/communities'], ['GET', '/v1/analytics'], ['GET', '/v1/moderation/reports'], ['GET', '/v1/review/identity'], ['POST', '/v1/impersonation-reports'], ['POST', '/v1/invites/redeem'], ['POST', '/v1/appeals']] as const)
    assert.equal((await w.call(null, m, url, m === 'POST' ? {} : undefined)).status, 401, url);
  await w.refused(400, 'INVALID_INPUT', a, 'PUT', '/v1/trust/privacy', { findableByName: true, role: 'admin' });
});

test('routing: percent-encoded paths cannot slip past sign-in, restrictions or the shared rate limit', { skip }, async () => {
  const w = await world({ limits: {} }); const ann = await w.member('Ann'), bo = await w.member('Bo');
  for (const url of ['/%761/me', '/v%31/me', '/%76%31/trust']) assert.equal((await w.call(null, 'GET', url)).status, 401, url);
  await q(`WITH a AS (INSERT INTO moderation_actions (subject_user_id, action, reason) VALUES ($1,'suspend_introductions','test restriction') RETURNING id)
           INSERT INTO account_restrictions (user_id, kind, action_id) SELECT $1, 'suspend_introductions', id FROM a`, [ann.id]);
  for (const url of ['/v1/invites', '/v1/%69nvites', '/%761/invites']) {
    const r = await w.call(ann, 'POST', url, {});
    assert.deepEqual([r.status, r.json?.error.code], [403, 'ACCOUNT_RESTRICTED'], url);
  }
  assert.equal((await w.call(bo, 'POST', '/v1/%69nvites', {})).status, 201, 'the encoded form is the same route');
  await q(`UPDATE account_restrictions SET kind = 'suspend_temporary', ends_at = now() + interval '1 day' WHERE user_id = $1`, [ann.id]);
  for (const url of ['/v1/communities', '/%761/communities']) assert.equal((await w.call(ann, 'GET', url)).status, 403, url);
  assert.equal((await w.call(ann, 'GET', '/v%31/me')).status, 200, 'what a suspended account keeps also works encoded');
  const seen: string[] = [];
  const limited = await world({ sharedLimiter: { hit: async (key) => { seen.push(key.slice(0, key.lastIndexOf(':'))); return { ok: false, retryAfterMs: 60_000 }; }, blocked: () => false } as LimiterPort });
  assert.equal((await limited.call(null, 'POST', '/v1/auth/%6cogin', { email: 'a@people.test', password: 'correct horse battery' })).status, 429);
  assert.ok(seen.some((k) => k.startsWith('POST /v1/auth/login')), seen.join());
});
