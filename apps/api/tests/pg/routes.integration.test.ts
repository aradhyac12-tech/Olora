// The relationship HTTP surface (route table -> services -> real PostgreSQL), through a node:http adapter. SKIPPED without DATABASE_URL.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { UsernameService } from '../../src/social/username.ts';
import { InstagramService, type InstagramProvider } from '../../src/social/instagram.ts';
import { ConnectionService } from '../../src/social/connections.ts';
import { ProfileService } from '../../src/social/profile.ts';
import { SafetyService } from '../../src/social/safety.ts';
import { AccountService } from '../../src/social/account.ts';
import { IntroductionService } from '../../src/introductions/service.ts';
import { SearchService, pgSearchDeps } from '../../src/search/service.ts';
import { hashPassword } from '../../src/auth/password.ts';
import { RateLimiter } from '../../src/social/rateLimit.ts';
import { startHttp } from '../support/httpAdapter.ts';
import type { SocialPool } from '../../src/social/db.ts';

const URL_ = process.env.DATABASE_URL;
const skip = URL_ ? false : 'DATABASE_URL not set — HTTP relationship tests NOT RUN';
let pool: (SocialPool & { end(): Promise<void> }) | null = null;
const closers: Array<() => Promise<void>> = [];
async function db() { if (pool) return pool; const m: string = 'pg'; const pg = await import(m); pool = new pg.default.Pool({ connectionString: URL_, max: 8 }); return pool!; }
const q = async (s: string, p: unknown[] = []) => (await (await db()).query(s, p)).rows;
async function mkUser(name: string, o: { discoverable?: boolean; accepts?: boolean } = {}) {
  const id = randomUUID(); await q(`INSERT INTO users (id,email,display_name,discoverable,accepts_introductions,username) VALUES ($1,$2,$3,$4,$5,$6)`, [id, `${id}@example.test`, name, o.discoverable ?? false, o.accepts ?? false, name.toLowerCase().replace(/[^a-z0-9]/g, '') + '_x']); return id;
}
const fakeIg: InstagramProvider = {
  authorizeUrl: (state) => `https://instagram.example/authorize?state=${state}`,
  async fetchAccount(code) { const m = /^ig:(\d+):([a-z0-9._]+)$/.exec(code); if (!m) throw new Error('bad'); return { id: m[1]!, username: m[2]! }; },
};
const igSvc = () => db().then((p) => new InstagramService(p, { provider: fakeIg, webReturnUrl: 'https://app.example/' }));
let kn = 0; const idem = () => `route-test-${process.pid}-${++kn}-${Math.random().toString(36).slice(2, 8)}`;

async function boot(limits: Record<string, number> = {}) {
  const p = await db();
  await p.query('TRUNCATE instagram_oauth_states, introduction_idempotency, audit_events, notification_outbox, introduction_requests, blocks, consents, relationship_confirmations, relationship_evidence, relationships, external_profiles, users CASCADE');
  const h = await startHttp({ usernames: new UsernameService(p), instagram: await igSvc(), connections: new ConnectionService(p), profile: new ProfileService(p), safety: new SafetyService(p), account: new AccountService(p),
    intro: new IntroductionService(p), search: new SearchService(pgSearchDeps(p)), limiter: new RateLimiter(), limits });
  closers.push(h.close);
  const call = async (as: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(h.url + path, { method, headers: { ...(as ? { authorization: `Bearer ${as}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text(); return { status: r.status, headers: r.headers, json: text ? JSON.parse(text) : null, text };
  };
  return { call, h };
}

test('HTTP: full journey username -> request -> confirm -> connections -> search by username -> introduction request', { skip }, async () => {
  const { call } = await boot();
  const rita = await mkUser('Rita'), cara = await mkUser('Cara', { accepts: true }), tom = await mkUser('Tom');
  // Tom is private by default: nobody can find him by username until he opts in
  assert.equal((await call(rita, 'GET', '/v1/users/by-username/tom_x')).status, 404);
  assert.equal((await call(tom, 'PUT', '/v1/privacy', { discoverable: true })).status, 200);
  const look = await call(rita, 'GET', '/v1/users/by-username/Tom_X'); // case-insensitive
  assert.equal(look.status, 200); assert.equal(look.json.user.displayName, 'Tom'); assert.equal(look.json.user.username, 'tom_x'); assert.equal(look.json.existing, 'none');
  assert.ok(!look.text.includes(tom), 'internal id never reaches the client');
  // Cara <-> Tom and Rita <-> Cara by username (targets must be findable)
  assert.equal((await call(cara, 'PUT', '/v1/privacy', { discoverable: true })).status, 200);
  for (const [a, b, bName] of [[cara, tom, 'tom_x'], [rita, cara, 'cara_x']] as const) {
    const req = await call(a, 'POST', '/v1/connections/request', { username: bName, relationshipType: 'colleague', note: 'work together' });
    assert.equal(req.status, 201, req.text); assert.equal(req.json.connection.status, 'pending'); assert.equal(req.json.connection.awaiting, 'them'); assert.equal(req.json.connection.note, 'work together');
    assert.equal((await call(a, 'POST', '/v1/connections/request', { username: bName, relationshipType: 'colleague' })).status, 409, 'duplicate request');
    const cid: string = req.json.connection.id;
    const waiting = await call(b, 'GET', '/v1/connections?status=pending'); assert.equal(waiting.json.connections[0].awaiting, 'you');
    assert.equal(waiting.json.connections[0].other.username, (await q(`SELECT username FROM users WHERE id=$1`, [a]))[0]!.username);
    assert.equal((await call(b, 'POST', `/v1/connections/${cid}/confirm`)).status, 200, 'empty-body POST works');
    assert.equal((await call(a, 'GET', `/v1/connections/${cid}`)).json.connection.status, 'confirmed');
  }
  const found = await call(rita, 'POST', '/v1/search/by-username', { username: 'tom_x' });
  assert.equal(found.status, 200); assert.equal(found.json.status, 'found'); assert.equal(found.json.target.displayName, 'Tom');
  assert.equal(found.json.routes[0].connector.displayName, 'Cara'); assert.equal(found.json.routes[0].canRequest, true);
  assert.ok(!found.text.includes(tom), 'target internal id never reaches the client');
  const intro = await call(rita, 'POST', '/v1/introductions', { connectorId: cara, targetUsername: 'tom_x', message: 'Hi Cara, could you introduce me?' }, { 'idempotency-key': idem() });
  assert.equal(intro.status, 201, intro.text);
  assert.equal((await call(rita, 'POST', '/v1/introductions', { connectorId: cara, message: 'x' }, { 'idempotency-key': idem() })).status, 400);
  assert.equal((await call(rita, 'POST', '/v1/introductions', { connectorId: cara, targetId: tom, targetUsername: 'tom_x', message: 'x' }, { 'idempotency-key': idem() })).status, 400);
  const dead = await call(rita, 'POST', '/v1/introductions', { connectorId: cara, targetUsername: 'nobody_here', message: 'x' }, { 'idempotency-key': idem() });
  assert.equal(dead.status, 422, 'an unknown username is indistinguishable from "no eligible path"');
  assert.equal((await call(rita, 'POST', '/v1/search/by-link', { token: 'A'.repeat(43) })).status, 404, 'the link system is gone');
  assert.equal((await call(rita, 'POST', '/v1/invitations', { purpose: 'introduce' })).status, 404, 'the link system is gone');
});

test('HTTP: username set / check / change rules', { skip }, async () => {
  const { call } = await boot(); const a = await mkUser('Ann'), b = await mkUser('Bob');
  await q(`UPDATE users SET username=NULL WHERE id=$1`, [a]);
  assert.equal((await call(a, 'GET', '/v1/profile')).json.profile.username, null);
  assert.deepEqual((await call(a, 'GET', '/v1/username/check?username=bob_x')).json, { available: false, reason: 'taken' });
  assert.deepEqual((await call(a, 'GET', '/v1/username/check?username=ab')).json, { available: false, reason: 'too_short' });
  assert.deepEqual((await call(a, 'GET', '/v1/username/check?username=admin')).json, { available: false, reason: 'reserved' });
  assert.deepEqual((await call(a, 'GET', '/v1/username/check?username=ann.new')).json, { available: true, reason: null });
  assert.equal((await call(a, 'PUT', '/v1/profile/username', { username: 'BOB_X' })).status, 409);
  assert.equal((await call(a, 'PUT', '/v1/profile/username', { username: 'a b' })).status, 400);
  assert.equal((await call(a, 'PUT', '/v1/profile/username', { username: 'ann.new', role: 'x' })).status, 400);
  const ok = await call(a, 'PUT', '/v1/profile/username', { username: 'Ann.New' }); assert.equal(ok.status, 200); assert.equal(ok.json.profile.username, 'ann.new');
  assert.equal((await call(a, 'PUT', '/v1/profile/username', { username: 'ann.other' })).status, 200, 'first change after setting');
  const cool = await call(a, 'PUT', '/v1/profile/username', { username: 'ann.third' }); assert.equal(cool.status, 429); assert.equal(cool.json.error.code, 'USERNAME_COOLDOWN');
  void b;
});

test('HTTP: username lookups are throttled (failed lookups lock the caller out; others unaffected)', { skip }, async () => {
  const { call } = await boot({ lookupFailUser: 3, lookupFailIp: 100, lookupUser: 100, lookupIp: 1000 });
  const u = await mkUser('Guesser'), z = await mkUser('Friend'), t = await mkUser('Target', { discoverable: true });
  for (let i = 0; i < 3; i++) assert.equal((await call(u, 'GET', `/v1/users/by-username/guess_${i}_name`)).status, 404);
  const locked = await call(u, 'GET', '/v1/users/by-username/target_x'); assert.equal(locked.status, 429); assert.ok(Number(locked.headers.get('retry-after')) >= 1);
  assert.equal((await call(z, 'GET', '/v1/users/by-username/target_x')).status, 200, 'other users unaffected');
  void t;
});

test('HTTP: every route requires a session; unknown routes 404; malformed JSON 400', { skip }, async () => {
  const { call, h } = await boot(); const u = await mkUser('U');
  for (const [m, p] of [['GET', '/v1/connections'], ['POST', '/v1/connections/request'], ['GET', '/v1/users/by-username/abc'], ['PUT', '/v1/profile/username'], ['POST', '/v1/identities/instagram/start'], ['GET', '/v1/profile'], ['PUT', '/v1/privacy'], ['POST', '/v1/blocks'], ['GET', '/v1/account/export']] as const) assert.equal((await call(null, m, p, m === 'GET' ? undefined : {})).status, 401, `${m} ${p}`);
  assert.equal((await call(u, 'GET', '/v1/nope')).status, 404);
  const bad = await fetch(h.url + '/v1/privacy', { method: 'PUT', headers: { authorization: `Bearer ${u}`, 'content-type': 'application/json' }, body: '{nope' }); assert.equal(bad.status, 400);
});

test('HTTP validation: unknown keys, wrong types, bad ids are 400/404 and never echo submitted values', { skip }, async () => {
  const { call } = await boot(); const u = await mkUser('U'); const secret = 'SuperSecretValue123';
  const cases: Array<[string, string, unknown, number]> = [
    ['PATCH', '/v1/profile', { displayName: secret, isAdmin: true }, 400], ['PATCH', '/v1/profile', {}, 400], ['PATCH', '/v1/profile', { avatarUrl: 'http://x.example/a.png' }, 400],
    ['PATCH', '/v1/profile', { avatarUrl: 'https://cdn.example.com/a.png' }, 400], ['PUT', '/v1/profile/photo', { image: 'javascript:alert(1)' }, 400],
    ['PUT', '/v1/privacy', { discoverable: 'yes' }, 400], ['PUT', '/v1/privacy', {}, 400],
    ['POST', '/v1/connections/request', { username: secret + ' x', relationshipType: 'colleague' }, 400], ['POST', '/v1/connections/request', { username: 'abc_def', relationshipType: 'spouse' }, 400],
    ['POST', '/v1/connections/request', { username: 'abc_def', relationshipType: 'family', extra: 1 }, 400], ['POST', '/v1/connections/request', { username: 'abc_def' }, 400],
    ['POST', '/v1/blocks', { subject: { userId: randomUUID() } }, 400], ['POST', '/v1/blocks', { subject: { invitationToken: 'A'.repeat(43) } }, 400],
    ['POST', '/v1/identities', { platform: 'instagram', username: 'abc' }, 400], ['POST', '/v1/identities', { platform: 'github', username: '<script>' }, 400],
    ['POST', '/v1/identities/instagram/start', { client: 'desktop' }, 400], ['PUT', '/v1/identities/not-a-uuid/visibility', { isPublic: true }, 404],
    ['GET', '/v1/connections?status=bogus', undefined, 400], ['GET', '/v1/connections/not-a-uuid', undefined, 404], ['POST', '/v1/connections/not-a-uuid/revoke', undefined, 404],
  ];
  for (const [m, p, b, st] of cases) { const r = await call(u, m, p, b, { 'idempotency-key': idem() }); assert.equal(r.status, st, `${m} ${p} ${JSON.stringify(b)} -> ${r.text}`); assert.ok(!r.text.includes(secret), 'submitted value echoed'); }
});

test('HTTP IDOR: another user cannot read, confirm, revoke or re-permission my connection; errors are identical to "not found"', { skip }, async () => {
  const { call } = await boot(); const a = await mkUser('Ann'), b = await mkUser('Bob', { discoverable: true }), x = await mkUser('Xavier');
  const req = await call(a, 'POST', '/v1/connections/request', { username: 'bob_x', relationshipType: 'acquaintance' }); const cid: string = req.json.connection.id;
  const missing = randomUUID();
  const probes: Array<[string, string, unknown?]> = [['GET', `/v1/connections/${cid}`], ['POST', `/v1/connections/${cid}/confirm`], ['POST', `/v1/connections/${cid}/revoke`], ['POST', `/v1/connections/${cid}/decline`], ['PUT', `/v1/connections/${cid}/permission`, { allowIntroductions: false }]];
  for (const [m, p, body] of probes) {
    const real = await call(x, m, p, body); const fake = await call(x, m, p.replace(cid, missing), body);
    assert.equal(real.status, 404, `${m} ${p}`); assert.deepEqual(real.json, fake.json, 'indistinguishable from a nonexistent id');
  }
  assert.equal((await call(a, 'GET', `/v1/connections/${cid}`)).json.connection.status, 'pending', 'nothing changed');
  assert.deepEqual((await call(x, 'GET', '/v1/connections')).json.connections, []);
  void b;
});

test('HTTP responses never contain other users\' ids/emails or internal reasons', { skip }, async () => {
  const { call } = await boot(); const a = await mkUser('Ann'), b = await mkUser('Bob', { discoverable: true });
  const req = await call(a, 'POST', '/v1/connections/request', { username: 'bob_x', relationshipType: 'colleague' }); const cid = req.json.connection.id;
  await call(b, 'POST', `/v1/connections/${cid}/confirm`); await call(b, 'POST', '/v1/blocks', { subject: { connectionId: cid } });
  const texts = [(await call(a, 'GET', '/v1/connections')).text, (await call(a, 'GET', `/v1/connections/${cid}`)).text, (await call(a, 'GET', '/v1/blocks')).text, (await call(a, 'GET', '/v1/profile')).text, (await call(b, 'GET', '/v1/connections')).text, (await call(b, 'GET', '/v1/blocks')).text, (await call(a, 'POST', '/v1/connections/request', { username: 'bob_x', relationshipType: 'colleague' })).text];
  for (const t of texts) for (const bad of [b, `${b}@example.test`, 'ended_reason', 'blocked_user']) assert.ok(!t.includes(bad), `leaked ${bad} in ${t}`);
  const aView = JSON.parse(texts[1]!).connection; assert.equal(aView.status, 'ended'); assert.equal(aView.endedByMe, false);
  assert.equal(JSON.parse(texts[2]!).blocks.length, 0, 'the blocked party sees nothing');
  assert.equal(JSON.parse(texts[6]!).error.code, 'NOT_FOUND', 'a blocked user cannot ask again and cannot tell why');
});

test('HTTP rate limits: per-user mutation cap and request cap, Retry-After set', { skip }, async () => {
  const { call } = await boot({ mutateUser: 5, requestUser: 2 });
  const w = await mkUser('Spammer'); let last = 0;
  for (let i = 0; i < 8; i++) last = (await call(w, 'POST', `/v1/connections/${randomUUID()}/revoke`)).status;
  assert.equal(last, 429);
  const { call: c2 } = await boot({ requestUser: 2 }); const s = await mkUser('Sender'); await mkUser('T1', { discoverable: true }); await mkUser('T2', { discoverable: true }); await mkUser('T3', { discoverable: true });
  assert.equal((await c2(s, 'POST', '/v1/connections/request', { username: 't1_x', relationshipType: 'family' })).status, 201);
  assert.equal((await c2(s, 'POST', '/v1/connections/request', { username: 't2_x', relationshipType: 'family' })).status, 201);
  const third = await c2(s, 'POST', '/v1/connections/request', { username: 't3_x', relationshipType: 'family' }); assert.equal(third.status, 429); assert.ok(Number(third.headers.get('retry-after')) >= 1);
});

test('HTTP: instagram start -> callback -> profile shows verified; visibility toggle; unlink', { skip }, async () => {
  const { call } = await boot(); const a = await mkUser('Ann'); const svc = await igSvc();
  const start = await call(a, 'POST', '/v1/identities/instagram/start', { client: 'web' }); assert.equal(start.status, 200);
  const state = new URL(start.json.authorizeUrl).searchParams.get('state')!;
  assert.deepEqual(await svc.complete({ code: 'ig:123456:ann_ig', state }), { status: 'verified', client: 'web' });
  const prof = (await call(a, 'GET', '/v1/profile')).json.profile; const idn = prof.identities[0];
  assert.deepEqual([idn.platform, idn.username, idn.verification, idn.isPublic], ['instagram', 'ann_ig', 'verified', false]);
  const pub = await call(a, 'PUT', `/v1/identities/${idn.id}/visibility`, { isPublic: true }); assert.equal(pub.status, 200); assert.equal(pub.json.profile.identities[0].isPublic, true);
  assert.equal((await call(await mkUser('Bob'), 'PUT', `/v1/identities/${idn.id}/visibility`, { isPublic: false })).status, 404, "cannot toggle someone else's identity");
  assert.equal((await call(a, 'DELETE', `/v1/identities/${idn.id}`)).json.profile.identities.length, 0);
});

test('HTTP: blocks, reports, privacy, identities, export and delete behave and are idempotent', { skip }, async () => {
  const { call } = await boot(); const a = await mkUser('Ann'), b = await mkUser('Bob', { discoverable: true });
  const req = await call(b, 'POST', '/v1/connections/request', { username: 'ann_x', relationshipType: 'classmate' }); assert.equal(req.status, 404, 'Ann is private, so Bob cannot ask her');
  await call(a, 'PUT', '/v1/privacy', { discoverable: true });
  const ok = await call(b, 'POST', '/v1/connections/request', { username: 'ann_x', relationshipType: 'classmate' }); assert.equal(ok.status, 201); const cid = ok.json.connection.id;
  const blk = await call(a, 'POST', '/v1/blocks', { subject: { connectionId: cid } }); assert.equal(blk.status, 201);
  assert.equal((await call(a, 'POST', '/v1/blocks', { subject: { connectionId: cid } })).json.block.id, blk.json.block.id);
  assert.equal((await call(b, 'POST', '/v1/connections/request', { username: 'ann_x', relationshipType: 'classmate' })).status, 404, 'cannot ask someone who blocked me');
  assert.equal((await call(a, 'DELETE', `/v1/blocks/${blk.json.block.id}`)).json.removed, true);
  assert.equal((await call(a, 'DELETE', `/v1/blocks/${blk.json.block.id}`)).json.removed, false);
  assert.equal((await call(b, 'DELETE', `/v1/blocks/${randomUUID()}`)).status, 200);
  const k = idem(); const rep = await call(a, 'POST', '/v1/reports', { subject: { connectionId: cid }, reason: 'spam' }, { 'idempotency-key': k });
  assert.equal(rep.status, 201); assert.equal((await call(a, 'POST', '/v1/reports', { subject: { connectionId: cid }, reason: 'spam' }, { 'idempotency-key': k })).json.report.id, rep.json.report.id);
  assert.equal((await call(a, 'POST', '/v1/reports', { subject: { connectionId: cid }, reason: 'spam' })).status, 400, 'report requires an idempotency key');
  const idn = await call(a, 'POST', '/v1/identities', { platform: 'github', username: '@ann.lee' }); assert.equal(idn.json.profile.identities[0].username, 'ann.lee'); assert.equal(idn.json.profile.identities[0].verification, 'unverified');
  const pr = await call(a, 'GET', '/v1/profile'); assert.equal(pr.json.profile.discoverable, true); assert.equal(pr.json.profile.acceptsIntroductions, false);
  const ex = await call(a, 'GET', '/v1/account/export'); assert.equal(ex.status, 200); assert.match(ex.headers.get('content-disposition') ?? '', /attachment/);
  assert.equal((await call(a, 'POST', '/v1/account/delete', { confirm: 'nope' })).status, 400);
  assert.equal((await call(a, 'POST', '/v1/account/delete', { confirm: 'delete my account' })).status, 200);
  assert.equal((await q(`SELECT count(*)::int AS n FROM users WHERE id=$1`, [a]))[0]!.n, 0);
});

test('HTTP: account delete with a password account — wrong/missing password is 403 INVALID_CREDENTIALS (NOT 401: the client signs out on 401), correct password deletes', { skip }, async () => {
  const { call } = await boot();
  const a = await mkUser('Pw User');
  await q(`INSERT INTO user_credentials (user_id, password_hash) VALUES ($1,$2)`, [a, await hashPassword('correct horse battery')]);
  const body = (password?: string) => ({ confirm: 'delete my account', ...(password === undefined ? {} : { password }) });
  for (const b of [body('wrong-password'), body()]) {
    const r = await call(a, 'POST', '/v1/account/delete', b);
    assert.equal(r.status, 403); assert.deepEqual(r.json, { error: { code: 'INVALID_CREDENTIALS' } });
  }
  assert.equal((await q(`SELECT count(*)::int AS n FROM users WHERE id=$1`, [a]))[0]!.n, 1, 'a failed attempt deletes nothing');
  const ok = await call(a, 'POST', '/v1/account/delete', body('correct horse battery'));
  assert.equal(ok.status, 200);
  assert.equal((await q(`SELECT count(*)::int AS n FROM users WHERE id=$1`, [a]))[0]!.n, 0);
});

after(async () => { for (const c of closers) await c(); if (pool) await pool.end(); });
