// Gate 4–6, Phase 4: application-level authorization on the REAL app + REAL PostgreSQL.
// RLS alone does not prove this: these go through the actual HTTP routes and query paths a client uses.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, closeDb, world } from './trustHarness.ts';

after(closeDb);
const DENIED = new Set([401, 403, 404]);
const denied = (r: { status: number; text: string }, what: string, secrets: string[] = []) => {
  assert.ok(DENIED.has(r.status), `${what}: expected 401/403/404, got ${r.status} ${r.text.slice(0, 160)}`);
  for (const s of secrets) assert.ok(!r.text.includes(s), `${what}: the refusal does not leak ${s.slice(0, 12)}…`);
};

test('authz: an outsider cannot read, list or move another member’s introduction', { skip }, async () => {
  const w = await world({ policy: true }); const a = await w.member('Ana'), c = await w.member('Carl'), t = await w.member('Tara'), x = await w.member('Xan');
  await w.connect(a, c); await w.connect(c, t);
  const intro = (await w.expect(201, a, 'POST', '/v1/introductions', { connectorId: c.id, targetId: t.id, message: 'PRIVATE-NOTE-7731' })).introduction;
  denied(await w.call(x, 'GET', `/v1/introductions/${intro.id}`), 'outsider reads by id', ['PRIVATE-NOTE-7731', a.email]);
  const list = await w.call(x, 'GET', '/v1/introductions'); assert.equal(list.status, 200); assert.ok(!list.text.includes(intro.id) && !list.text.includes('PRIVATE-NOTE-7731'), 'not in the outsider’s list');
  for (const action of ['connector_accept', 'connector_decline', 'target_accept', 'cancel', 'withdraw'])
    assert.notEqual((await w.call(x, 'POST', `/v1/introductions/${intro.id}/transitions`, { action })).status, 200, `outsider cannot ${action}`);
  // the target must not see or act before the connector has agreed, and the requester cannot accept for the connector
  assert.notEqual((await w.call(t, 'POST', `/v1/introductions/${intro.id}/transitions`, { action: 'target_accept' })).status, 200, 'target cannot jump the connector stage');
  assert.notEqual((await w.call(a, 'POST', `/v1/introductions/${intro.id}/transitions`, { action: 'connector_accept' })).status, 200, 'requester cannot accept as the connector');
  const row = (await q(`SELECT status, connector_accepted_at FROM introduction_requests WHERE id = $1`, [intro.id]))[0]!;
  assert.equal(row.connector_accepted_at, null, 'nothing an outsider or wrong party sent changed the row');
  denied(await w.call(null, 'GET', `/v1/introductions/${intro.id}`), 'anonymous read');
});

test('authz: a plain member is refused every staff, review, moderation and admin route — with real target ids', { skip }, async () => {
  const w = await world({ policy: true }); const a = await w.member('Ana'), b = await w.member('Ben');
  const victim = b.id;
  const routes: Array<[string, string, unknown?]> = [
    ['GET', `/v1/admin/members/${victim}`], ['GET', '/v1/admin/app/releases'], ['GET', '/v1/analytics'],
    ['GET', '/v1/review/identity'], ['GET', `/v1/review/identity/${victim}/evidence`], 
    ['GET', '/v1/moderation/appeals'], ['GET', `/v1/moderation/reports/${victim}`],
    ['GET', `/v1/institutions/${victim}/codes`], ['GET', `/v1/communities/${victim}/manage`],
  ];
  for (const [m, u, body] of routes) denied(await w.call(a, m, u, body), `member ${m} ${u}`, [b.email]);
  for (const [m, u] of routes) denied(await w.call(null, m, u), `anonymous ${m} ${u}`);
  // these two queues are open to every member by design and scoped in SQL to what the caller reviews: a plain member sees nothing of anyone
  for (const u of ['/v1/review/affiliations', '/v1/review/communities']) { const r = await w.call(a, 'GET', u); assert.ok(r.status === 200 || r.status === 404, `${u}: ${r.status}`); assert.ok(!r.text.includes(b.username) && !r.text.includes(b.email) && !r.text.includes(b.id), `${u} shows no other member`); denied(await w.call(null, 'GET', u), `anonymous ${u}`); }
  const st = (await q(`SELECT account_status FROM users WHERE id = $1`, [victim]))[0]!.account_status;
  assert.equal(st, 'active', 'the target account is untouched');
});

test('authz: sessions are per account — one member’s sign-out, sign-out-everywhere or token never touches another', { skip }, async () => {
  const w = await world({ policy: true }); const a = await w.member('Ana'), b = await w.member('Ben');
  const me = await w.expect(200, a, 'GET', '/v1/me');
  assert.ok(!JSON.stringify(me).includes(a.token), '/v1/me never echoes the bearer token');
  assert.ok(!JSON.stringify(me).includes(b.email) && !JSON.stringify(me).includes(b.id), '/v1/me holds no other member');
  assert.ok([200, 204].includes((await w.call(a, 'POST', '/v1/auth/logout-all', {})).status));
  assert.equal((await w.call(a, 'GET', '/v1/me')).status, 401, 'Ana is signed out everywhere');
  assert.equal((await w.call(b, 'GET', '/v1/me')).status, 200, 'Ben is not');
  assert.ok([200, 204].includes((await w.call(b, 'POST', '/v1/auth/logout', {})).status));
  assert.equal((await w.call(b, 'GET', '/v1/me')).status, 401);
  // a token with one character changed is not some other session
  const forged = { ...b, token: b.token.slice(0, -1) + (b.token.endsWith('a') ? 'b' : 'a') };
  assert.equal((await w.call(forged, 'GET', '/v1/me')).status, 401);
});

test('logging: codes, tokens, passwords and contact values stay out of audit metadata and refusal bodies', { skip }, async () => {
  const w = await world({ policy: true }); const a = await w.member('Ana', { email: 'ana.private.7731@example.test' });
  const pw = 'Very-Secret-Password-9917!';
  const bad = await w.call(null, 'POST', '/v1/auth/login', { email: a.email, password: pw });
  assert.ok(!bad.text.includes(pw), 'a failed login does not echo the password');
  const badTok = await w.call({ ...a, token: 'zz_DEADBEEF_TOKEN_4471' }, 'GET', '/v1/me');
  assert.ok(!badTok.text.includes('zz_DEADBEEF_TOKEN_4471'), 'a refused token is not echoed');
  await w.verifyContact(a);
  const codes = w.outbox.map((m) => (m.text ?? '').match(/\b\d{6}\b/)?.[0]).filter(Boolean) as string[];
  const codes2 = [...new Set([...codes, ...w.outbox.map((m) => JSON.stringify(m).match(/\b\d{6}\b/)?.[0]).filter(Boolean) as string[]])];
  assert.ok(codes2.length >= 1, 'the verification code was captured, so the scan below is not vacuous');
  codes.splice(0, codes.length, ...codes2);
  const tables = ['trust_audit_events', 'audit_events', 'verification_events', 'relationship_audit_events', 'moderation_actions']; let scanned = 0;
  for (const t of tables) {
    const exists = (await q(`SELECT to_regclass($1) AS r`, [t]))[0]!.r; if (!exists) continue; scanned++;
    const dump = JSON.stringify(await q(`SELECT * FROM ${t}`));
    for (const s of [pw, a.token, ...codes]) assert.ok(!dump.includes(s), `${t} holds no secret (${s.slice(0, 4)}…)`);
    assert.ok(!dump.includes('ana.private.7731@example.test'), `${t} holds no raw email address`);
  }
  assert.ok(scanned >= 2, 'audit tables exist and were scanned');
  assert.ok(Number((await q(`SELECT (SELECT count(*) FROM verification_events) + (SELECT count(*) FROM trust_audit_events) AS n`))[0]!.n) >= 1, 'the verification left audit rows to inspect');
});

test('authz: only an administrator passes admin routes — moderator, identity reviewer and analyst are each refused with VALID bodies (admin positive control)', { skip }, async () => {
  const w = await world({ policy: true });
  const admin = await w.staff('Ada', 'admin'), mod = await w.staff('Mo', 'moderator'), rev = await w.staff('Rev', 'identity_reviewer'), ana = await w.staff('Ann', 'analyst');
  const victim = await w.member('Vic');
  const calls = (id: string): Array<[string, string, unknown?]> => [
    ['POST', '/v1/admin/members/search', {}], ['GET', `/v1/admin/members/${id}`],
    ['POST', `/v1/admin/members/${id}/block`, { reason: 'role matrix test block', days: 1 }], ['POST', `/v1/admin/members/${id}/unblock`, { reason: 'role matrix test' }],
    ['GET', '/v1/admin/app/releases'], ['POST', '/v1/admin/app/ticket', { build: 9 }], ['POST', '/v1/admin/app/publish', { build: 9, version: '9.0.0', notes: '' }],
  ];
  const before = { r: Number((await q(`SELECT count(*)::int AS n FROM account_restrictions WHERE user_id = $1`, [victim.id]))[0]!.n), roles: JSON.stringify(await q(`SELECT user_id, role FROM staff_roles ORDER BY 1, 2`)) };
  for (const who of [mod, rev, ana]) for (const [m, u, b] of calls(victim.id)) {
    const r = await w.call(who, m, u, b);
    assert.ok(r.status === 404 || r.status === 403, `${who.name} ${m} ${u}: ${r.status} ${r.text.slice(0, 120)}`);
    assert.ok(!r.text.includes(victim.email), 'nothing of the member leaks');
  }
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM account_restrictions WHERE user_id = $1`, [victim.id]))[0]!.n), before.r, 'no restriction was created by non-admin staff');
  assert.equal(JSON.stringify(await q(`SELECT user_id, role FROM staff_roles ORDER BY 1, 2`)), before.roles, 'no role changed');
  // positive control: the SAME bodies are accepted for an administrator, so the refusals above are authorization, not validation
  assert.equal((await w.call(admin, 'POST', '/v1/admin/members/search', {})).status, 200);
  assert.equal((await w.call(admin, 'GET', `/v1/admin/members/${victim.id}`)).status, 200);
  assert.equal((await w.call(admin, 'POST', `/v1/admin/members/${victim.id}/block`, { reason: 'role matrix test block', days: 1 })).status, 200);
  assert.ok(Number((await q(`SELECT count(*)::int AS n FROM account_restrictions WHERE user_id = $1 AND lifted_at IS NULL`, [victim.id]))[0]!.n) >= 1, 'the admin block took effect');
  // cross-role: a moderator is not an identity reviewer, a reviewer is not an analyst
  for (const [who, u] of [[mod, '/v1/review/identity'], [ana, '/v1/review/identity'], [rev, '/v1/analytics'], [mod, '/v1/analytics']] as const) {
    const r = await w.call(who, 'GET', u); assert.ok(r.status === 404 || r.status === 403, `${who.name} ${u}: ${r.status}`);
  }
  assert.equal((await w.call(rev, 'GET', '/v1/review/identity')).status, 200, 'the reviewer reaches their own queue');
  assert.equal((await w.call(ana, 'GET', '/v1/analytics')).status, 200, 'the analyst reaches analytics');
});

test('logging: the real request log carries no OAuth code/state, bearer token, password or verification code', { skip }, async () => {
  const lines: string[] = [];
  const stream = { write: (l: string) => { lines.push(l); } };
  // the production logger configuration (main.ts): level info, authorization header redacted
  const w = await world({ policy: true, logger: { level: 'info', redact: ['req.headers.authorization'], stream } });
  const a = await w.member('Logan', { email: 'logan.private.5512@example.test' });
  const secrets = { code: 'IGCODE_SECRET_8841', state: 'IGSTATE_SECRET_2290', pw: 'Logged-Password-7713!' };
  await w.call(null, 'GET', `/v1/identities/instagram/callback?code=${secrets.code}&state=${secrets.state}`);
  await w.call(null, 'POST', '/v1/auth/login', { email: a.email, password: secrets.pw });
  await w.call(a, 'GET', '/v1/me');
  await w.verifyContact(a);
  const codes = w.outbox.map((m) => JSON.stringify(m).match(/\b\d{6}\b/)?.[0]).filter(Boolean) as string[];
  assert.ok(lines.length >= 4 && lines.some((l) => l.includes('instagram/callback')), 'requests were logged, so the scan is not vacuous');
  const log = lines.join('\n');
  for (const s of [secrets.code, secrets.state, secrets.pw, a.token, ...codes]) assert.ok(!log.includes(s), `the log contains a secret: ${s.slice(0, 8)}…`);
  assert.ok(!log.includes('logan.private.5512@example.test'), 'no raw email address in the log');
});
