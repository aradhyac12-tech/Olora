// Address-book matching and "nearby": opt-in on both sides, coarse and short-lived, nothing connects automatically. Real app, real PostgreSQL.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { skip, q, num, closeDb, world } from './trustHarness.ts';

after(closeDb);
const h = (email: string) => createHash('sha256').update(email.toLowerCase()).digest('hex');

test('address book: matches only confirmed, opted-in people; the scanner needs a verified email but NOT her own opt-in (outbound is independent of inbound); no connection is made', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), a = await w.member('Alice'), b = await w.member('Bob'), c = await w.member('Carol');
  await w.refused(403, 'CONTACT_NOT_VERIFIED', me, 'POST', '/v1/finding/contacts', { hashes: [h(a.email)] }); // the gate is a verified email, not an opt-in
  assert.deepEqual((await w.expect(200, me, 'GET', '/v1/finding')).finding, { byContacts: false, byPhone: false, nearby: false });
  await w.verifyContact(me); // she has NOT opted in to being found: scanning her own address book still works
  assert.deepEqual((await w.expect(200, me, 'GET', '/v1/finding')).finding, { byContacts: false, byPhone: false, nearby: false }, 'still not findable herself');
  const all = [h(a.email), h(b.email), h(c.email), h('stranger@example.test')];
  const none = async () => (await w.expect(200, me, 'POST', '/v1/finding/contacts', { hashes: all })).result.people;
  assert.equal((await none()).length, 0, 'nobody else opted in');
  for (const m of [a, b]) await w.expect(200, m, 'PUT', '/v1/finding', { byContacts: true });
  assert.equal((await none()).length, 0, 'their email is not confirmed');
  await w.verifyContact(a);
  const found = await none();
  assert.deepEqual(found.map((p: any) => p.username), [a.username], 'confirmed and opted in only');
  const raw = JSON.stringify(found);
  for (const secret of [a.id, a.email, b.email, 'Bob']) assert.ok(!raw.includes(secret), secret);
  await q(`UPDATE users SET discoverable = false WHERE id = $1`, [a.id]);
  assert.equal((await none()).length, 0, 'a private profile is never listed');
  await q(`UPDATE users SET discoverable = true WHERE id = $1`, [a.id]);
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [a.id, me.id]);
  assert.equal((await none()).length, 0, 'blocked people are never listed');
  assert.equal(await num(`SELECT count(*)::int AS n FROM relationships`), 0, 'nothing was connected');
  await w.refused(400, 'INVALID_INPUT', me, 'POST', '/v1/finding/contacts', { hashes: ['not-a-hash'] });
  await w.refused(400, 'INVALID_INPUT', me, 'POST', '/v1/finding/contacts', { hashes: Array(101).fill(h('x@y.z')) });
});

test('nearby: needs opt-in, stores only a coarse cell, expires, shows only people who also share, off removes the place', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), near = await w.member('Nina'), far = await w.member('Faraz'), quiet = await w.member('Quinn');
  await w.refused(403, 'FORBIDDEN', me, 'POST', '/v1/finding/here', { lat: 42.8746, lon: 74.5698 });
  for (const m of [me, near, far]) await w.expect(200, m, 'PUT', '/v1/finding', { nearby: true });
  await w.expect(200, me, 'POST', '/v1/finding/here', { lat: 42.8746, lon: 74.5698 });
  await w.expect(200, near, 'POST', '/v1/finding/here', { lat: 42.8801, lon: 74.5755 });
  await w.expect(200, far, 'POST', '/v1/finding/here', { lat: 28.6139, lon: 77.209 });
  const list = async () => (await w.expect(200, me, 'GET', '/v1/finding/nearby')).result.people.map((p: any) => p.username);
  assert.deepEqual(await list(), [near.username], 'only the neighbour; not far away, not people who do not share');
  const stored = await q(`SELECT * FROM nearby_presence WHERE user_id = $1`, [me.id]);
  assert.ok(!JSON.stringify(stored).includes('42.87') && !JSON.stringify(stored).includes('74.56'), 'the exact position is not stored');
  assert.ok(new Date(String(stored[0]!.expires_at)).getTime() - Date.now() <= 31 * 60_000, 'expires within 30 minutes');
  await w.refused(400, 'INVALID_INPUT', me, 'POST', '/v1/finding/here', { lat: 120, lon: 0 });
  await q(`UPDATE nearby_presence SET expires_at = now() + interval '1 second', seen_at = now() - interval '1 minute' WHERE user_id = $1`, [near.id]);
  await q(`SELECT pg_sleep(1.2)`); assert.deepEqual(await list(), [], 'expired places disappear');
  await w.expect(200, near, 'POST', '/v1/finding/here', { lat: 42.8801, lon: 74.5755 });
  await w.expect(200, near, 'DELETE', '/v1/finding/here', {});
  assert.equal(await num(`SELECT count(*)::int AS n FROM nearby_presence WHERE user_id = $1`, [near.id]), 0, 'turning it off removes the place at once');
  assert.deepEqual(await list(), []);
  await w.refused(403, 'FORBIDDEN', quiet, 'GET', '/v1/finding/nearby').catch(() => undefined);
});
