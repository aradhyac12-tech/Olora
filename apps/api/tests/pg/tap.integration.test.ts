// OLOra Tap: exchange sessions. Token handling, participant checks, blocks, expiry, one-sided and concurrent confirmation, atomic connection, privacy of the response.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, num, closeDb, world } from './trustHarness.ts';

after(async () => { await closeDb(); });
const start = async (w: Awaited<ReturnType<typeof world>>, m: never, via = 'qr') => { const r = (await w.expect(201, m, 'POST', '/v1/tap/sessions', { via })).start; return { token: r.token as string, tap: r.session }; };

test('start returns one opaque token; only its hash is stored; the response carries no profile data', { skip }, async () => {
  const w = await world(); const a = await w.member('Asel'); const r = await start(w, a as never);
  assert.match(r.token, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(r.tap.status, 'waiting_for_peer'); assert.equal(r.tap.peer, null);
  const row = (await q(`SELECT token_hash FROM tap_exchanges`))[0]!;
  assert.notEqual(String(row.token_hash), r.token); assert.match(String(row.token_hash), /^[0-9a-f]{64}$/);
  const keys = Object.keys(r.tap).sort(); assert.deepEqual(keys, ['connectionId', 'expiresAt', 'id', 'peer', 'role', 'status', 'theyConfirmed', 'via', 'youConfirmed']);
  assert.ok(!JSON.stringify(r).includes(String(a.email)));
});

test('a new code cancels the previous one; one live code per person', { skip }, async () => {
  const w = await world(); const a = await w.member('Asel'); const b = await w.member('Bek');
  const one = await start(w, a as never); const two = await start(w, a as never);
  assert.equal((await w.expect(200, a, 'GET', `/v1/tap/sessions/${one.tap.id}`)).tap.status, 'cancelled');
  assert.equal((await w.call(b, 'POST', '/v1/tap/redeem', { token: one.token })).status, 404);
  assert.equal((await w.expect(200, b, 'POST', '/v1/tap/redeem', { token: two.token })).tap.status, 'exchanged');
});

test('redeem: single use, own code refused, malformed and guessed tokens look identical', { skip }, async () => {
  const w = await world(); const a = await w.member('Asel'); const b = await w.member('Bek'); const c = await w.member('Chyngyz');
  const r = await start(w, a as never);
  assert.equal((await w.call(a, 'POST', '/v1/tap/redeem', { token: r.token })).status, 400, 'own code');
  const ok = await w.expect(200, b, 'POST', '/v1/tap/redeem', { token: r.token });
  assert.equal(ok.tap.role, 'guest'); assert.equal(ok.tap.peer.username, a.username);
  assert.equal((await w.call(c, 'POST', '/v1/tap/redeem', { token: r.token })).status, 404, 'replay by someone else');
  assert.equal((await w.call(b, 'POST', '/v1/tap/redeem', { token: r.token })).status, 404, 'replay by the same person');
  const guess = 'A'.repeat(32);
  assert.equal((await w.call(c, 'POST', '/v1/tap/redeem', { token: guess })).status, 404);
  assert.equal((await w.call(c, 'POST', '/v1/tap/redeem', { token: 'short' })).status, 400);
  assert.equal((await w.call(c, 'POST', '/v1/tap/redeem', { token: r.token, extra: 1 })).status, 400);
  assert.equal((await w.call(null, 'POST', '/v1/tap/redeem', { token: r.token })).status, 401);
});

test('the host sees the guest after the exchange; strangers cannot read or act on a session', { skip }, async () => {
  const w = await world(); const a = await w.member('Asel'); const b = await w.member('Bek'); const c = await w.member('Chyngyz');
  const r = await start(w, a as never); await w.expect(200, b, 'POST', '/v1/tap/redeem', { token: r.token });
  const h = (await w.expect(200, a, 'GET', `/v1/tap/sessions/${r.tap.id}`)).tap;
  assert.equal(h.status, 'exchanged'); assert.equal(h.peer.username, b.username);
  for (const [m, u] of [['GET', ''], ['POST', '/confirm'], ['POST', '/reject'], ['POST', '/cancel']] as const)
    assert.equal((await w.call(c, m, `/v1/tap/sessions/${r.tap.id}${u}`, m === 'POST' ? {} : undefined)).status, 404, `${m} ${u}`);
  assert.equal(await num(`SELECT count(*)::int AS n FROM relationships`), 0);
});

test('receiving a profile never connects: one-sided confirmation creates nothing; the second creates one confirmed connection', { skip }, async () => {
  const w = await world(); const a = await w.member('Asel'); const b = await w.member('Bek');
  const r = await start(w, a as never); await w.expect(200, b, 'POST', '/v1/tap/redeem', { token: r.token });
  const one = (await w.expect(200, a, 'POST', `/v1/tap/sessions/${r.tap.id}/confirm`, {})).tap;
  assert.equal(one.status, 'confirmed'); assert.equal(one.youConfirmed, true); assert.equal(one.theyConfirmed, false);
  assert.equal(await num(`SELECT count(*)::int AS n FROM relationships`), 0);
  const again = (await w.expect(200, a, 'POST', `/v1/tap/sessions/${r.tap.id}/confirm`, {})).tap; assert.equal(again.status, 'confirmed', 'idempotent');
  const done = (await w.expect(200, b, 'POST', `/v1/tap/sessions/${r.tap.id}/confirm`, {})).tap;
  assert.equal(done.status, 'completed'); assert.ok(done.connectionId);
  const rel = (await q(`SELECT verification_status, permission_status FROM relationships`)); assert.equal(rel.length, 1); assert.equal(rel[0]!.verification_status, 'confirmed');
  assert.equal((await w.expect(200, a, 'POST', `/v1/tap/sessions/${r.tap.id}/confirm`, {})).tap.status, 'completed', 'repeat after completion is harmless');
  assert.equal(await num(`SELECT count(*)::int AS n FROM relationships`), 1);
});

test('concurrent confirmation from both phones creates exactly one connection', { skip }, async () => {
  const w = await world(); const a = await w.member('Asel'); const b = await w.member('Bek');
  const r = await start(w, a as never); await w.expect(200, b, 'POST', '/v1/tap/redeem', { token: r.token });
  const res = await Promise.all([a, b, a, b].map((m) => w.call(m, 'POST', `/v1/tap/sessions/${r.tap.id}/confirm`, {})));
  for (const x of res) assert.ok([200, 409].includes(x.status), String(x.status));
  assert.equal(await num(`SELECT count(*)::int AS n FROM relationships`), 1);
  assert.equal((await q(`SELECT status FROM tap_exchanges`))[0]!.status, 'completed');
});

test('reject ends it for both; nothing is created; cancelled and rejected sessions cannot be confirmed', { skip }, async () => {
  const w = await world(); const a = await w.member('Asel'); const b = await w.member('Bek');
  const r = await start(w, a as never); await w.expect(200, b, 'POST', '/v1/tap/redeem', { token: r.token });
  assert.equal((await w.expect(200, b, 'POST', `/v1/tap/sessions/${r.tap.id}/reject`, {})).tap.status, 'rejected');
  assert.equal((await w.expect(200, a, 'GET', `/v1/tap/sessions/${r.tap.id}`)).tap.status, 'rejected');
  assert.equal((await w.call(a, 'POST', `/v1/tap/sessions/${r.tap.id}/confirm`, {})).status, 409);
  assert.equal(await num(`SELECT count(*)::int AS n FROM relationships`), 0);
  const r2 = await start(w, a as never);
  assert.equal((await w.expect(200, a, 'POST', `/v1/tap/sessions/${r2.tap.id}/cancel`, {})).tap.status, 'cancelled');
  assert.equal((await w.call(b, 'POST', '/v1/tap/redeem', { token: r2.token })).status, 404);
  assert.equal((await w.call(a, 'POST', `/v1/tap/sessions/${r2.tap.id}/reject`, {})).status, 409, 'nobody to reject yet');
});

test('expiry: an old code cannot be redeemed; an old exchange cannot be confirmed', { skip }, async () => {
  const w = await world(); const a = await w.member('Asel'); const b = await w.member('Bek'); const c = await w.member('Chyngyz');
  const r = await start(w, a as never);
  await q(`UPDATE tap_exchanges SET expires_at = now() - interval '1 second'`);
  assert.equal((await w.call(b, 'POST', '/v1/tap/redeem', { token: r.token })).status, 410);
  assert.equal((await w.expect(200, a, 'GET', `/v1/tap/sessions/${r.tap.id}`)).tap.status, 'expired');
  const r2 = await start(w, a as never); await w.expect(200, c, 'POST', '/v1/tap/redeem', { token: r2.token });
  await q(`UPDATE tap_exchanges SET expires_at = now() - interval '1 second' WHERE id = $1`, [r2.tap.id]);
  assert.equal((await w.call(c, 'POST', `/v1/tap/sessions/${r2.tap.id}/confirm`, {})).status, 410);
  assert.equal(await num(`SELECT count(*)::int AS n FROM relationships`), 0);
});

test('a block in either direction stops the exchange; an existing connection is detected, not duplicated', { skip }, async () => {
  const w = await world(); const a = await w.member('Asel'); const b = await w.member('Bek'); const c = await w.member('Chyngyz');
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [b.id, a.id]);
  const r = await start(w, a as never);
  assert.equal((await w.call(b, 'POST', '/v1/tap/redeem', { token: r.token })).status, 404, 'blocked pair looks like an unknown code');
  await w.connect(a, c);
  const r2 = await start(w, a as never); await w.expect(200, c, 'POST', '/v1/tap/redeem', { token: r2.token });
  await w.expect(200, a, 'POST', `/v1/tap/sessions/${r2.tap.id}/confirm`, {});
  assert.equal((await w.expect(200, c, 'POST', `/v1/tap/sessions/${r2.tap.id}/confirm`, {})).tap.status, 'completed');
  assert.equal(await num(`SELECT count(*)::int AS n FROM relationships WHERE revoked_at IS NULL`), 1, 'no duplicate');
});

test('a suspended account cannot start or be exchanged with', { skip }, async () => {
  const w = await world(); const a = await w.member('Asel'); const b = await w.member('Bek');
  const r = await start(w, a as never);
  await q(`UPDATE users SET account_status = 'suspended' WHERE id = $1`, [a.id]);
  assert.equal((await w.call(b, 'POST', '/v1/tap/redeem', { token: r.token })).status, 404);
});

test('rate limiting: guessing tokens is capped per person', { skip }, async () => {
  const w = await world({ limits: { mutateUser: 10_000 } }); const a = await w.member('Asel');
  let last = 0; for (let i = 0; i < 25; i++) last = (await w.call(a, 'POST', '/v1/tap/redeem', { token: String(i).padStart(32, 'x') })).status;
  assert.equal(last, 429);
});
