// The introduction tree on a real database: real branches only, each person once, ranking, privacy of longer paths, blocks, limits, and a large network.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, closeDb, world } from './trustHarness.ts';
after(closeDb);
type Tree = { me: { displayName: string }; introducers: Array<{ id: string; displayName: string; tie: { band: string; reasons: string[] }; reachable: number; shown: number }>;
  destinations: Array<{ username: string; displayName: string; introducerId: string; alsoVia: string[]; chance: { band: string } | null; request: { state: string } | null; routes: Array<{ introducerId: string; chance: { band: string } }>; latest: { id: string; state: string; introducerId: string } | null }>; privatePaths: Array<Record<string, unknown>>; more: boolean };

test('tree: your connections are the branches, each person you could meet appears once under one introducer', { skip }, async () => {
  const w = await world({ policy: true });
  const a = await w.member('Asker Ayla'), ben = await w.member('Ben Branch'), cleo = await w.member('Cleo Branch'), goal = await w.member('Goal Gita'), solo = await w.member('Solo Sol'), mine = await w.member('Mine Max');
  await w.connect(a, ben); await w.connect(a, cleo); await w.connect(ben, goal); await w.connect(cleo, goal); await w.connect(ben, solo); await w.connect(a, mine); await w.connect(ben, mine);
  const t = await w.expect(200, a, 'GET', '/v1/network/tree') as unknown as Tree;
  assert.equal(t.me.displayName, 'Asker Ayla');
  const names = t.introducers.map((i) => i.displayName).sort(); assert.deepEqual(names, ['Ben Branch', 'Cleo Branch', 'Mine Max']);
  assert.equal(t.destinations.filter((d) => d.displayName === 'Goal Gita').length, 1, 'known by two of your connections, drawn once');
  const g = t.destinations.find((d) => d.displayName === 'Goal Gita')!; assert.equal(g.alsoVia.length, 1, 'the other introducer is listed');
  assert.ok(t.destinations.some((d) => d.displayName === 'Solo Sol'));
  assert.ok(!t.destinations.some((d) => d.displayName === 'Mine Max'), 'someone you already know is not a destination');
  assert.ok(t.destinations.every((d) => d.chance && ['good', 'fair', 'low'].includes(d.chance.band)), 'every branch has a classified chance');
  assert.ok(t.introducers.every((i) => i.tie.band && Array.isArray(i.tie.reasons)));
  const text = JSON.stringify(t); for (const leak of ['"score"', 'mutuals', 'email', 'phone']) assert.ok(!text.includes(leak), `no ${leak}`);
});

test('tree: a longer path names nobody — not the person at the end, not the one in between', { skip }, async () => {
  const w = await world({ policy: true });
  const a = await w.member('Asker Ayla'), c = await w.member('Connector Cem'), mid = await w.member('Middle Mia'), far = await w.member('Faraway Fay');
  await w.connect(a, c); await w.connect(c, mid); await w.connect(mid, far);
  const t = await w.expect(200, a, 'GET', '/v1/network/tree') as unknown as Tree;
  assert.ok(t.destinations.some((d) => d.displayName === 'Middle Mia'), 'two steps away is a normal branch');
  assert.equal(t.privatePaths.length, 1, 'three steps away is one private branch');
  assert.deepEqual(Object.keys(t.privatePaths[0]!), ['introducerId'], 'only which introducer it continues from');
  const text = JSON.stringify(t); assert.ok(!text.includes('Faraway') && !text.includes(far.username) && !text.includes(far.id), 'the person at the end is not in the response');
});

test('tree: blocked, hidden, paused and suspended members are never drawn', { skip }, async () => {
  const w = await world({ policy: true });
  const a = await w.member('Asker Ayla'), c = await w.member('Connector Cem'), ok = await w.member('Okay Olu'), blocked = await w.member('Blocked Bo'), hid = await w.member('Hidden Hal'), paused = await w.member('Paused Pia');
  await w.connect(a, c); await w.connect(c, ok); await w.connect(c, blocked); await w.connect(c, hid); await w.connect(a, paused); await w.connect(paused, ok);
  await q(`UPDATE users SET discoverable = false WHERE id = $1`, [hid.id]); await q(`UPDATE users SET accepts_introductions = false WHERE id = $1`, [paused.id]);

  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [a.id, blocked.id]);
  const t = await w.expect(200, a, 'GET', '/v1/network/tree') as unknown as Tree;
  const all = t.destinations.map((d) => d.displayName);
  assert.ok(all.includes('Okay Olu')); assert.ok(!all.includes('Blocked Bo'), 'a blocked member is not shown'); assert.ok(!all.includes('Hidden Hal'), 'a member who is not findable is not shown');
  assert.ok(!t.introducers.some((i) => i.displayName === 'Paused Pia'), 'someone who paused introductions is not a branch');
});

test('tree: limits, ranking and focus on a large network', { skip }, async () => {
  const w = await world({ policy: true });
  const a = await w.member('Asker Ayla'); const hubs = [] as Awaited<ReturnType<typeof w.member>>[];
  for (let i = 0; i < 16; i++) { const h = await w.member('Hub ' + i); hubs.push(h); await w.connect(a, h); }
  for (let i = 0; i < 30; i++) { const p = await w.member('Person ' + i); await w.connect(hubs[i % 3]!, p); }
  const t = await w.expect(200, a, 'GET', '/v1/network/tree?introducers=100&perIntroducer=100') as unknown as Tree;
  assert.ok(t.introducers.length <= 14, 'at most 14 main branches'); assert.ok(t.destinations.length <= 14 * 12);
  const small = await w.expect(200, a, 'GET', '/v1/network/tree?introducers=3&perIntroducer=2') as unknown as Tree;
  assert.equal(small.introducers.length, 3); assert.ok(small.destinations.length <= 6); assert.equal(small.more, true, 'tells the page that there is more');
  const top = small.introducers.find((i) => i.reachable > 2)!;
  const f = await w.expect(200, a, 'GET', '/v1/network/tree?focus=' + top.id) as unknown as Tree;
  assert.equal(f.introducers.length, 1); assert.ok(f.destinations.length > 2 && f.destinations.every((d) => d.introducerId === top.id), 'focus shows more of one introducer only');
  const bad = await w.expect(400, a, 'GET', '/v1/network/tree?focus=not-an-id'); assert.ok(bad);
  const ranks = ['low', 'fair', 'good'], by = new Map<string, number[]>();
  for (const d of t.destinations) { const l = by.get(d.introducerId) ?? []; l.push(ranks.indexOf(d.chance!.band)); by.set(d.introducerId, l); }
  for (const l of by.values()) assert.deepEqual(l, [...l].sort((x, y) => y - x), 'best chances come first within each branch');
});

test('tree: a pending request shows on its branch and a duplicate is refused', { skip }, async () => {
  const w = await world({ policy: true });
  const a = await w.member('Asker Ayla'), c = await w.member('Connector Cem'), t0 = await w.member('Target Tara');
  await w.connect(a, c); await w.connect(c, t0);
  await w.expect(201, a, 'POST', '/v1/introductions', { connectorId: c.id, targetUsername: t0.username, message: 'Hello, I would like to meet Tara.' });
  const t = await w.expect(200, a, 'GET', '/v1/network/tree') as unknown as Tree;
  assert.equal(t.destinations.find((d) => d.displayName === 'Target Tara')!.request!.state, 'pending_connector');
  await w.expect(409, a, 'POST', '/v1/introductions', { connectorId: c.id, targetUsername: t0.username, message: 'Hello again, same request.' });
});

test('tree: every way to a person comes with its own estimate, best first, and only through people shown here', { skip }, async () => {
  const w = await world({ policy: true });
  const a = await w.member('Asker Ayla'), ben = await w.member('Ben Branch'), cleo = await w.member('Cleo Branch'), pia = await w.member('Paused Pia'), goal = await w.member('Goal Gita');
  for (const m of [ben, cleo, pia]) { await w.connect(a, m); await w.connect(m, goal); }
  await q(`UPDATE users SET accepts_introductions = false WHERE id = $1`, [pia.id]);
  const t = await w.expect(200, a, 'GET', '/v1/network/tree') as unknown as Tree, g = t.destinations.find((d) => d.displayName === 'Goal Gita')!;
  assert.deepEqual(g.routes.map((r) => r.introducerId).sort(), [ben.id, cleo.id].sort(), 'someone who paused introductions is not a way');
  assert.ok(g.routes.every((r) => ['good', 'fair', 'low'].includes(r.chance.band)));
  const rank = ['low', 'fair', 'good'], l = g.routes.map((r) => rank.indexOf(r.chance.band)); assert.deepEqual(l, [...l].sort((x, y) => y - x));
  assert.equal(t.more, false, 'everyone reachable is already here'); assert.ok(!JSON.stringify(t).includes('"score"'));
});

test('tree: the newest request is the viewer\'s own, with its real state; a cancelled one counts as none', { skip }, async () => {
  const w = await world({ policy: true });
  const a = await w.member('Asker Ayla'), other = await w.member('Other Ola'), c = await w.member('Connector Cem'), t0 = await w.member('Target Tara');
  await w.connect(a, c); await w.connect(other, c); await w.connect(c, t0);
  const see = async (m: typeof a) => (await w.expect(200, m, 'GET', '/v1/network/tree') as unknown as Tree).destinations.find((d) => d.displayName === 'Target Tara')!.latest;
  const ask = async () => (await w.expect(201, a, 'POST', '/v1/introductions', { connectorId: c.id, targetUsername: t0.username, message: 'I would like to meet Tara.' }) as { introduction: { id: string } }).introduction.id;
  const move = (m: typeof a, id: string, action: string) => w.expect(200, m, 'POST', `/v1/introductions/${id}/transitions`, { action });
  assert.equal(await see(a), null);
  let id = await ask(); assert.deepEqual(await see(a), { id, state: 'pending_connector', introducerId: c.id }); assert.equal(await see(other), null, 'nobody else learns of it');
  await move(a, id, 'requester_cancel'); assert.equal(await see(a), null);
  id = await ask(); await move(c, id, 'connector_accept'); assert.equal((await see(a))!.state, 'pending_target'); await move(t0, id, 'target_decline'); assert.equal((await see(a))!.state, 'declined');
  await q(`ALTER TABLE introduction_requests DISABLE TRIGGER USER`); try { await q(`UPDATE introduction_requests SET created_at = now() - interval '45 days', decided_at = now() - interval '40 days' WHERE id = $1`, [id]); } finally { await q(`ALTER TABLE introduction_requests ENABLE TRIGGER USER`); }
  assert.equal(await see(a), null, 'an old answer is history');
});
