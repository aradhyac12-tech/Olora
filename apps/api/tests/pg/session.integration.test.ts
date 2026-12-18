// Real PostgreSQL: sign-out and sign-out-everywhere under concurrency, interrupted connections and ambiguous commits.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { skip, q, num, db, closeDb, world } from './trustHarness.ts';
import { AuthService } from '../../src/auth/service.ts';
import type { AuthPool } from '../../src/auth/service.ts';

after(closeDb);
const sha = (t: string) => createHash('sha256').update(t).digest('hex');
let seq = 0; const tok = () => `pgsessiontoken${String(++seq).padStart(6, '0')}${'x'.repeat(30)}`;
async function session(userId: string, opts: { expired?: boolean; revoked?: boolean } = {}): Promise<string> {
  const t = tok();
  await q(`INSERT INTO auth_sessions (user_id, token_hash, created_at, expires_at, revoked_at) VALUES ($1,$2, now() - interval '2 hours', now() + ($3 || ' hours')::interval, CASE WHEN $4::boolean THEN now() - interval '1 hour' END)`, [userId, sha(t), opts.expired ? '-1' : '48', !!opts.revoked]);
  return t;
}
const live = (uid: string) => num('SELECT count(*)::int AS n FROM auth_sessions WHERE user_id = $1 AND revoked_at IS NULL', [uid]);
const TOK = (c: string) => c.repeat(30);
const EP = (n: string) => `https://fcm.googleapis.com/fcm/send/pg-endpoint-${n}-${'e'.repeat(30)}`;
async function register(uid: string, device: string, endpoint?: string) {
  await q(`INSERT INTO device_tokens (user_id, token) VALUES ($1,$2)`, [uid, device]);
  if (endpoint) await q(`INSERT INTO web_push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1,$2,$3,$4)`, [uid, endpoint, 'p'.repeat(87), 'a'.repeat(22)]);
}
const svc = async (wrap?: (p: AuthPool) => AuthPool) => { const p = (await db()) as unknown as AuthPool; return new AuthService(wrap ? wrap(p) : p); };
/** Wraps the real pool so a test can break one specific step on a real connection. */
function faulty(hook: { onSql?: (sql: string, run: () => Promise<any>) => Promise<any> }) {
  return (p: AuthPool): AuthPool => ({
    query: (sql: string, params?: unknown[]) => (hook.onSql ? hook.onSql(sql, () => (p as any).query(sql, params)) : (p as any).query(sql, params)),
    connect: async () => {
      const c = await (p as any).connect(); c.on('error', () => { /* the backend is killed on purpose */ });
      return { query: (sql: string, params?: unknown[]) => (hook.onSql ? hook.onSql(sql, () => c.query(sql, params)) : c.query(sql, params)), release: (e?: unknown) => c.release(e) };
    },
  }) as unknown as AuthPool;
}
const killOwnBackend = async (c: any) => { const pid = Number((await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid); await q('SELECT pg_terminate_backend($1)', [pid]); };

test('pg session: logout revokes only that session; expired and already-revoked sessions never authenticate; repeating is safe', { skip }, async () => {
  const w = await world(); const a = await w.member('Ana'); const s = await svc();
  const t1 = await session(a.id), t2 = await session(a.id), exp = await session(a.id, { expired: true }), rev = await session(a.id, { revoked: true });
  assert.equal(await s.authenticate(exp), null); assert.equal(await s.authenticate(rev), null);
  await s.logout(t1); await s.logout(t1); await s.logout(rev); await s.logout(exp);
  assert.equal(await s.authenticate(t1), null); assert.equal(await s.authenticate(t2), a.id);
});

test('pg session: user isolation — logout and logout-all never touch another person’s sessions or push registrations', { skip }, async () => {
  const w = await world(); const a = await w.member('Ana'), b = await w.member('Ben'); const s = await svc();
  const ta = await session(a.id), tb = await session(b.id); await register(a.id, TOK('a'), EP('a')); await register(b.id, TOK('b'), EP('b'));
  await s.logout(ta, { deviceToken: TOK('b'), webEndpoint: EP('b') }); // naming Ben's registrations from Ana's session
  assert.equal(await num('SELECT count(*)::int AS n FROM device_tokens WHERE user_id = $1', [b.id]), 1);
  assert.equal(await num('SELECT count(*)::int AS n FROM web_push_subscriptions WHERE user_id = $1', [b.id]), 1);
  assert.equal(await s.authenticate(tb), b.id);
  assert.equal(await s.authenticate(ta), null);
  const ta2 = await session(a.id); await session(a.id); const had = await live(a.id); assert.equal(await s.logoutAll(a.id), had); // includes the member's own sign-in session
  assert.equal(await s.authenticate(tb), b.id); assert.equal(await num('SELECT count(*)::int AS n FROM device_tokens WHERE user_id = $1', [b.id]), 1); void ta2;
});

test('pg session: single sign-out removes this device’s token and web-push endpoint atomically; the person’s other device stays registered', { skip }, async () => {
  const w = await world(); const a = await w.member('Ana'); const s = await svc();
  const t1 = await session(a.id), t2 = await session(a.id); await register(a.id, TOK('1'), EP('1')); await register(a.id, TOK('2'), EP('2'));
  await s.logout(t1, { deviceToken: TOK('1'), webEndpoint: EP('1') });
  assert.deepEqual((await q('SELECT token FROM device_tokens WHERE user_id = $1', [a.id])).map((r) => r.token), [TOK('2')]);
  assert.deepEqual((await q('SELECT endpoint FROM web_push_subscriptions WHERE user_id = $1', [a.id])).map((r) => r.endpoint), [EP('2')]);
  assert.equal(await s.authenticate(t2), a.id);
});

test('pg session: logout-all with several devices removes every session and every registration of that person', { skip }, async () => {
  const w = await world(); const a = await w.member('Ana'); const s = await svc();
  for (let i = 0; i < 4; i++) await session(a.id); await register(a.id, TOK('1'), EP('1')); await register(a.id, TOK('2'), EP('2'));
  const had = await live(a.id); assert.equal(had, 5, '4 added plus the member’s own sign-in'); assert.equal(await s.logoutAll(a.id), had); assert.equal(await live(a.id), 0);
  assert.equal(await num('SELECT count(*)::int AS n FROM device_tokens WHERE user_id = $1', [a.id]), 0);
  assert.equal(await num('SELECT count(*)::int AS n FROM web_push_subscriptions WHERE user_id = $1', [a.id]), 0);
});

test('pg session: concurrent authentication and logout never leave the session valid afterwards and never throw', { skip }, async () => {
  const w = await world(); const a = await w.member('Ana'); const s = await svc();
  for (let round = 0; round < 15; round++) {
    const t = await session(a.id);
    const out = await Promise.all([s.authenticate(t), s.authenticate(t), s.logout(t), s.authenticate(t), s.logout(t), s.authenticate(t)]);
    for (const r of [out[0], out[1], out[3], out[5]]) assert.ok(r === a.id || r === null, 'only valid or invalid, never an error');
    assert.equal(await s.authenticate(t), null);
  }
});

test('pg session: concurrent logout-all calls revoke every session exactly once between them', { skip }, async () => {
  const w = await world(); const a = await w.member('Ana'); const s = await svc();
  for (let i = 0; i < 8; i++) await session(a.id);
  const had = await live(a.id);
  const counts = await Promise.all([1, 2, 3, 4, 5].map(() => s.logoutAll(a.id)));
  assert.equal(counts.reduce((x, y) => x + y, 0), had, 'each session is revoked by exactly one of the callers'); assert.equal(await live(a.id), 0);
});

test('pg session: login racing logout-all — nothing that existed before the revocation survives; a sign-in that starts later is a new session', { skip }, async () => {
  const w = await world(); const a = await w.member('Ana'); const s = await svc();
  for (let round = 0; round < 10; round++) {
    await q('UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [a.id]);
    const before = [await session(a.id), await session(a.id)];
    const [, born] = await Promise.all([s.logoutAll(a.id), (async () => { const t = tok(); await q(`INSERT INTO auth_sessions (user_id, token_hash, expires_at) VALUES ($1,$2, now() + interval '48 hours')`, [a.id, sha(t)]); return t; })()]);
    for (const t of before) assert.equal(await s.authenticate(t), null, 'an older session was left alive');
    assert.ok([a.id, null].includes((await s.authenticate(born)) as string | null)); // either order is legitimate; both outcomes are consistent
  }
});

test('pg session: a connection killed in the middle of the transaction rolls back everything; the retry succeeds', { skip }, async () => {
  const w = await world(); const a = await w.member('Ana'); await register(a.id, TOK('1'), EP('1'));
  const t = await session(a.id); let killed = false;
  // kill the backend that holds the transaction, between the push deletes and the revoke
  const s2 = await svc((p) => ({ query: (x: string, y?: unknown[]) => (p as any).query(x, y), connect: async () => { const c = await (p as any).connect(); c.on('error', () => { /* the backend is killed on purpose */ }); return { query: async (sql: string, params?: unknown[]) => { if (!killed && /^\s*UPDATE auth_sessions/.test(sql)) { killed = true; await killOwnBackend(c); } return c.query(sql, params); }, release: (e?: unknown) => c.release(e) }; } }) as unknown as AuthPool);
  await s2.logout(t, { deviceToken: TOK('1'), webEndpoint: EP('1') }); // first attempt dies mid-transaction, the automatic retry completes
  assert.equal(await s2.authenticate(t), null); assert.equal(await num('SELECT count(*)::int AS n FROM device_tokens WHERE user_id = $1', [a.id]), 0);
  assert.equal(await num('SELECT count(*)::int AS n FROM web_push_subscriptions WHERE user_id = $1', [a.id]), 0);
});

test('pg session: a connection that keeps dying leaves session AND push registrations untouched, and the error is retryable', { skip }, async () => {
  const w = await world(); const a = await w.member('Ana'); await register(a.id, TOK('1'), EP('1')); const t = await session(a.id);
  const s = await svc((p) => ({ query: (x: string, y?: unknown[]) => (p as any).query(x, y), connect: async () => { const c = await (p as any).connect(); c.on('error', () => { /* the backend is killed on purpose */ }); return { query: async (sql: string, params?: unknown[]) => { if (/^\s*UPDATE auth_sessions/.test(sql)) await killOwnBackend(c); return c.query(sql, params); }, release: (e?: unknown) => c.release(e) }; } }) as unknown as AuthPool);
  await assert.rejects(s.logout(t, { deviceToken: TOK('1'), webEndpoint: EP('1') }), /auth_unavailable/);
  const clean = await svc(); assert.equal(await clean.authenticate(t), a.id);
  assert.equal(await num('SELECT count(*)::int AS n FROM device_tokens WHERE user_id = $1', [a.id]), 1); assert.equal(await num('SELECT count(*)::int AS n FROM web_push_subscriptions WHERE user_id = $1', [a.id]), 1);
  await clean.logout(t, { deviceToken: TOK('1'), webEndpoint: EP('1') }); assert.equal(await clean.authenticate(t), null);
});

test('pg session: ambiguous commit — COMMIT succeeded but the reply was lost — the retry is a safe no-op and the final state is consistent', { skip }, async () => {
  const w = await world(); const a = await w.member('Ana'); const b = await w.member('Ben'); await register(a.id, TOK('1'), EP('1')); await register(b.id, TOK('9'), EP('9')); const t = await session(a.id);
  let lost = false;
  const s = await svc((p) => ({ query: (x: string, y?: unknown[]) => (p as any).query(x, y), connect: async () => { const c = await (p as any).connect(); c.on('error', () => { /* the backend is killed on purpose */ }); return { query: async (sql: string, params?: unknown[]) => { const r = await c.query(sql, params); if (!lost && /^COMMIT/.test(sql)) { lost = true; throw Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' }); } return r; }, release: (e?: unknown) => c.release(e) }; } }) as unknown as AuthPool);
  await s.logout(t, { deviceToken: TOK('1'), webEndpoint: EP('1') });
  assert.equal(lost, true); assert.equal(await s.authenticate(t), null);
  assert.equal(await num('SELECT count(*)::int AS n FROM device_tokens WHERE user_id = $1', [a.id]), 0);
  assert.equal(await num('SELECT count(*)::int AS n FROM device_tokens WHERE user_id = $1', [b.id]), 1);
});

test('pg session: logout-all verification query failing is reported as an error (never a silent success) and the repeat succeeds', { skip }, async () => {
  const w = await world(); const a = await w.member('Ana'); for (let i = 0; i < 3; i++) await session(a.id);
  const s = await svc(faulty({ onSql: async (sql, run) => { if (/SELECT count\(\*\)/.test(sql)) throw Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' }); return run(); } }));
  await assert.rejects(s.logoutAll(a.id), /auth_unavailable/);
  const clean = await svc(); assert.equal(await clean.logoutAll(a.id), 0, 'the revocation had committed; the repeat finds nothing left and verifies'); assert.equal(await live(a.id), 0);
});
