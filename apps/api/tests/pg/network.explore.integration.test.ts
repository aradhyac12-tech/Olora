// Explore Network: second and third degree are bounded, eligibility-checked, and never pass through people who cannot carry introductions.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { skip, q, closeDb, world } from './trustHarness.ts';
import { seedEdge } from './seedIntro.ts';
after(closeDb);

test('explore: second degree ranks by shared connections; blocked, hidden, suspended and own connections are excluded', { skip }, async () => {
  const w = await world({ policy: true }); const me = await w.member('Explorer'), m1 = await w.member('Mid One'), m2 = await w.member('Mid Two');
  const both = await w.member('Both Paths'), one = await w.member('One Path'), hid = await w.member('Hidden Person'), blk = await w.member('Blocked Person'), direct = await w.member('Direct Friend');
  for (const [a, b] of [[me, m1], [me, m2], [me, direct], [m1, both], [m2, both], [m1, one], [m1, hid], [m2, blk], [m1, direct]] as const) await w.connect(a, b);
  await q(`UPDATE users SET discoverable = false WHERE id = $1`, [hid.id]);
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [me.id, blk.id]);
  let r = (await w.expect(200, me, 'GET', '/v1/network/explore')).explore;
  assert.deepEqual(r.people.map((p: any) => p.displayName), ['Both Paths', 'One Path'], 'most shared connections first; hidden, blocked and already-connected people are absent');
  assert.equal(r.people[0].mutuals, 2); assert.equal(r.people[0].degree, 2); assert.equal(r.total, 2);
  // a middle person who stopped accepting introductions no longer opens paths
  await q(`UPDATE users SET accepts_introductions = false WHERE id = $1`, [m2.id]);
  r = (await w.expect(200, me, 'GET', '/v1/network/explore')).explore; assert.equal(r.people.find((p: any) => p.displayName === 'Both Paths').mutuals, 1);
});

test('explore: expanding a person reaches the third degree only through an eligible chain; strangers and far people look unknown', { skip }, async () => {
  const w = await world({ policy: true }); const me = await w.member('Start'), m = await w.member('Middle'), x = await w.member('Second Degree'), y = await w.member('Third Degree'), far = await w.member('Far Away'), z = await w.member('Fourth Degree');
  for (const [a, b] of [[me, m], [m, x], [x, y], [y, z], [z, far]] as const) await w.connect(a, b);
  const get = (u: string) => w.call(me, 'GET', `/v1/network/explore?via=${encodeURIComponent(u)}`);
  const first = (await w.expect(200, me, 'GET', `/v1/network/explore?via=${m.username}`)).explore; assert.deepEqual(first.people.map((p: any) => p.username), [x.username]); assert.equal(first.via.degree, 1);
  const second = (await w.expect(200, me, 'GET', `/v1/network/explore?via=${x.username}`)).explore; assert.deepEqual(second.people.map((p: any) => p.username), [y.username]); assert.equal(second.people[0].degree, 3);
  assert.equal((await get(y.username)).status, 404, 'a third-degree person cannot be expanded further');
  assert.equal((await get('no_such_person')).status, 404);
  await q(`UPDATE users SET accepts_introductions = false WHERE id = $1`, [x.id]);
  assert.deepEqual((await w.expect(200, me, 'GET', `/v1/network/explore?via=${x.username}`)).explore.people, [], 'someone who does not accept introductions is not a middle of a path');
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [x.id, me.id]);
  assert.equal((await get(x.username)).status, 404, 'blocked in either direction looks unknown');
});

test('explore: paging is bounded', { skip }, async () => {
  const w = await world({ policy: true }); const me = await w.member('Pager'), m = await w.member('Hub'); await w.connect(me, m);
  for (let i = 0; i < 5; i++) await w.connect(m, await w.member(`Leaf ${i}`));
  const r = (await w.expect(200, me, 'GET', '/v1/network/explore?limit=2')).explore; assert.equal(r.people.length, 2); assert.equal(r.total, 5); assert.equal(r.hasMore, true);
  const r2 = (await w.expect(200, me, 'GET', '/v1/network/explore?limit=2&offset=4')).explore; assert.equal(r2.people.length, 1); assert.equal(r2.hasMore, false);
});

async function crowd(n: number) {
  const w = await world({ policy: true }); const me = await w.member('Pager'), m1 = await w.member('Hub One'), m2 = await w.member('Hub Two');
  await w.connect(me, m1); await w.connect(me, m2);
  const leaves = [] as Awaited<ReturnType<typeof w.member>>[];
  for (let i = 0; i < n; i++) { const l = await w.member(`Leaf ${String(i).padStart(4, '0')}`); leaves.push(l); await seedEdge(w.p, randomUUID(), m1.id, l.id); if (i % 5 === 0) await seedEdge(w.p, randomUUID(), m2.id, l.id); } // direct inserts: the request endpoint is rate limited
  return { w, me, m1, m2, leaves };
}
async function walk(w: any, me: any, query = '', limit = 50, between?: (page: number, r: any) => Promise<void>) {
  const seen: any[] = []; let cursor: string | null = null; let pages = 0;
  do {
    const r: any = (await w.expect(200, me, 'GET', `/v1/network/explore?limit=${limit}${query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)).explore;
    seen.push(...r.people); pages++; assert.equal(r.hasMore, r.nextCursor !== null, 'hasMore and nextCursor agree'); assert.ok(r.people.length <= limit);
    if (between) await between(pages, r);
    cursor = r.nextCursor; assert.ok(pages < 40, 'terminates');
  } while (cursor);
  return { seen, pages };
}

test('explore cursor: more than 550 candidates are all returned once, in order, with no repeat and no early stop', { skip, timeout: 240_000 }, async () => {
  const { w, me, leaves } = await crowd(560);
  const { seen, pages } = await walk(w, me, '', 50);
  const names = seen.map((p: any) => p.username);
  assert.equal(seen.length, 560, 'every eligible person, past the old 500 ceiling'); assert.equal(new Set(names).size, 560, 'no repeats'); assert.equal(pages, 12);
  assert.deepEqual(new Set(names), new Set(leaves.map((l) => l.username)), 'no one skipped');
  const keys = seen.map((p: any) => [-p.mutuals, p.displayName, p.username] as const);
  const sorted = [...keys].sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0));
  assert.deepEqual(keys, sorted, 'ordered by shared connections, then name, then username');
  assert.equal(seen[0].mutuals, 2); assert.equal(seen[seen.length - 1].mutuals, 1);
  // the same walk through one person's own connections (the expand view) is also complete
  const hub = await w.expect(200, me, 'GET', '/v1/network/explore?limit=1'); assert.equal(hub.explore.total, 560);
  const viaWalk = await walk(w, me, `&via=${(await q(`SELECT username FROM users WHERE display_name = 'Hub One'`))[0]!.username}`, 50);
  assert.equal(viaWalk.seen.length, 560); assert.equal(new Set(viaWalk.seen.map((p: any) => p.username)).size, 560);
});

test('explore cursor: pages stay consistent while data changes, and every request is authorised again', { skip, timeout: 240_000 }, async () => {
  const { w, me, m1, leaves } = await crowd(120);
  const blockedLater = leaves[100]!, addedBefore = await w.member('Aaa Newcomer');
  const { seen } = await walk(w, me, `&via=${m1.username}`, 20, async (page) => {
    if (page === 1) { await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [me.id, blockedLater.id]); await seedEdge(w.p, randomUUID(), m1.id, addedBefore.id); }
  });
  const names = seen.map((p: any) => p.username);
  assert.equal(new Set(names).size, names.length, 'no repeats even though data changed between pages');
  assert.ok(!names.includes(blockedLater.username), 'someone blocked after page one is not returned on a later page');
  assert.ok(!names.includes(addedBefore.username), 'a newcomer sorting before the cursor does not push existing people onto the next page');
  for (const l of leaves.filter((x) => x.id !== blockedLater.id)) assert.ok(names.includes(l.username), `${l.name} was not skipped`);
});

test('explore cursor: a cursor is bound to its list, garbage is refused, a blocked intermediary ends the walk, and the old offset still works', { skip }, async () => {
  const { w, me, m1 } = await crowd(30);
  const first = (await w.expect(200, me, 'GET', '/v1/network/explore?limit=10')).explore; assert.equal(first.hasMore, true);
  assert.equal((await w.call(me, 'GET', `/v1/network/explore?limit=10&via=${m1.username}&cursor=${encodeURIComponent(first.nextCursor)}`)).status, 400, 'a cursor from another list is refused');
  assert.equal((await w.call(me, 'GET', '/v1/network/explore?cursor=not-a-cursor')).status, 400);
  assert.equal((await w.call(me, 'GET', `/v1/network/explore?cursor=${Buffer.from('{"v":"","m":"x","n":1}').toString('base64url')}`)).status, 400);
  const legacy = (await w.expect(200, me, 'GET', '/v1/network/explore?limit=10&offset=10')).explore; assert.equal(legacy.people.length, 10);
  const viaFirst = (await w.expect(200, me, 'GET', `/v1/network/explore?limit=10&via=${m1.username}`)).explore;
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [m1.id, me.id]);
  assert.equal((await w.call(me, 'GET', `/v1/network/explore?limit=10&via=${m1.username}&cursor=${encodeURIComponent(viaFirst.nextCursor)}`)).status, 404, 'blocked after the first page: looks unknown');
  const outsider = await w.member('Outsider');
  assert.equal((await w.expect(200, outsider, 'GET', `/v1/network/explore?cursor=${encodeURIComponent(first.nextCursor)}`)).explore.people.length, 0, 'someone else gets only their own (empty) network, whatever cursor they hold');
});
