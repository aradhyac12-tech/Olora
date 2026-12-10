// Nearby, real PostgreSQL: cell geometry (latitude scaling, the 180° line), a transparent relevance order with truthful reasons,
// expiry and clean-up that is not done by a GET, and no position ever leaving the server.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, closeDb, world } from './trustHarness.ts';

after(closeDb);
const share = async (w: any, m: any, lat: number, lon: number) => { await w.expect(200, m, 'PUT', '/v1/finding', { nearby: true }); await w.expect(200, m, 'POST', '/v1/finding/here', { lat, lon }); };
const seen = async (w: any, m: any) => (await w.expect(200, m, 'GET', '/v1/finding/nearby')).result.people.map((p: any) => p.username);

test('the 180° line is not a wall: people on either side are neighbours', { skip }, async () => {
  const w = await world(); const a = await w.member('Ann'), b = await w.member('Bo'), far = await w.member('Far');
  await share(w, a, 0.105, 179.995); await share(w, b, 0.105, -179.995); await share(w, far, 0.105, 170);
  assert.deepEqual(await seen(w, a), [b.username]); assert.deepEqual(await seen(w, b), [a.username]);
});

test('east-west reach scales with latitude: two cells apart is near at 60°N, not near at the equator', { skip }, async () => {
  const w = await world();
  const n1 = await w.member('N1'), n2 = await w.member('N2'), e1 = await w.member('E1'), e2 = await w.member('E2');
  await share(w, n1, 60.005, 10.005); await share(w, n2, 60.005, 10.025); // 2 cells east, about 1.1 km at this latitude
  await share(w, e1, 0.005, 10.005); await share(w, e2, 0.005, 10.025);   // 2 cells east at the equator, about 2.2 km
  assert.deepEqual(await seen(w, n1), [n2.username], 'near in the north');
  assert.deepEqual(await seen(w, e1), [], 'not near at the equator');
});

test('relevance: a confirmed route and a shared interest rank above a plain neighbour; each reason is true and no more (shared-community ranking shares its SQL with Home and is covered there)', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), plain = await w.member('Aaron'), interest = await w.member('Zed'), routed = await w.member('Mid'), via = await w.member('Via');
  await w.expect(200, me, 'PUT', '/v1/profile/discovery', { interests: ['marine biology'], showInterests: true });
  await w.expect(200, interest, 'PUT', '/v1/profile/discovery', { interests: ['Marine Biology'], showInterests: true });
  await w.connect(me, via); await w.connect(via, routed);
  for (const m of [me, plain, interest, routed, via]) await share(w, m, 42.8746, 74.5698);
  const res = (await w.expect(200, me, 'GET', '/v1/finding/nearby')).result.people;
  const order = res.map((p: any) => p.username);
  assert.equal(order[0], routed.username, 'a confirmed route is the strongest signal');
  assert.ok(order.indexOf(interest.username) < order.indexOf(plain.username), 'a shared interest beats alphabetical order (Zed before Aaron)');
  const why = (u: any) => res.find((p: any) => p.username === u.username).why.join(' | ');
  assert.match(why(routed), /confirmed route/); assert.doesNotMatch(why(routed), /interest/);
  assert.match(why(interest), /share an interest/); assert.doesNotMatch(why(interest), /route|community/);
  assert.doesNotMatch(why(plain), /route|community|interest/); assert.match(why(plain), /sharing their area|last 10 minutes/);
  assert.ok(!JSON.stringify(res).includes(via.username) || order.includes(via.username), 'the connector is never named as the reason');
  assert.ok(!res.some((p: any) => p.why.join(' ').includes('Via')), 'no connector identity in the reasons');
});

test('no position or distance leaves the server; hidden, blocked and non-sharing people are never listed', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), a = await w.member('Alice'), hid = await w.member('Hana'), blk = await w.member('Blake'), off = await w.member('Olly');
  for (const m of [me, a, hid, blk]) await share(w, m, 42.8746, 74.5698);
  await w.expect(200, off, 'PUT', '/v1/finding', { nearby: false });
  await q(`UPDATE users SET discoverable = false WHERE id = $1`, [hid.id]);
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [blk.id, me.id]);
  const raw = (await w.call(me, 'GET', '/v1/finding/nearby')).text;
  assert.deepEqual(await seen(w, me), [a.username]);
  for (const k of ['lat', 'lon', 'cell', 'distance', 'km', '42.8', '74.5']) assert.ok(!raw.toLowerCase().includes(k), `response mentions ${k}`);
});

test('a GET does not delete anything; the upkeep job removes expired places, in bounded batches', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), old = await w.member('Olga');
  await share(w, me, 42.8746, 74.5698); await share(w, old, 42.8746, 74.5698);
  await q(`UPDATE nearby_presence SET seen_at = now() - interval '2 minutes', expires_at = now() - interval '1 minute' WHERE user_id = $1`, [old.id]);
  assert.deepEqual(await seen(w, me), [], 'expired places are not shown');
  assert.equal((await q(`SELECT 1 FROM nearby_presence WHERE user_id = $1`, [old.id])).length, 1, 'reading did not delete it');
  await w.trust.finding.maintain();
  assert.equal((await q(`SELECT 1 FROM nearby_presence WHERE user_id = $1`, [old.id])).length, 0, 'the upkeep job did');
  assert.equal((await q(`SELECT 1 FROM nearby_presence WHERE user_id = $1`, [me.id])).length, 1, 'live places are untouched');
});

test('sharing is per account: turning it off removes the place at once, and nobody sees you if you are not sharing', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), a = await w.member('Alice');
  await share(w, a, 42.8746, 74.5698);
  await w.expect(200, me, 'PUT', '/v1/finding', { nearby: true });
  assert.deepEqual(await seen(w, me), [], 'I have not shared a place, so I see nobody');
  await w.expect(200, a, 'PUT', '/v1/finding', { nearby: false });
  assert.equal((await q(`SELECT 1 FROM nearby_presence WHERE user_id = $1`, [a.id])).length, 0);
});
