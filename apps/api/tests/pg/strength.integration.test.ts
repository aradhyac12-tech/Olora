// Connection strength and introduction chance on a real database: own-tie reasons, route insight, privacy of the far side, sorting, and the stored estimate.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, closeDb, world } from './trustHarness.ts';
after(closeDb);

test('connections carry the strength of the person\'s OWN ties, with true reasons', { skip }, async () => {
  const w = await world({ policy: true });
  const a = await w.member('Ayla'), old = await w.member('Old Friend'), fresh = await w.member('Fresh Face'), common = await w.member('Common Cem');
  await w.connect(a, old); await w.connect(a, fresh); await w.connect(a, common); await w.connect(old, common); await w.connect(fresh, common);
  await q(`UPDATE relationships SET confirmed_at = now() - interval '900 days', created_at = now() - interval '901 days' WHERE id IN (
    SELECT r.id FROM relationships r WHERE (r.source_user_id = $1 AND r.target_user_id = $2) OR (r.source_user_id = $2 AND r.target_user_id = $1))`, [a.id, old.id]);
  const list = (await w.expect(200, a, 'GET', '/v1/connections?status=confirmed')).connections as Array<{ other: { displayName: string }; strength?: { band: string; reasons: string[] } }>;
  const by = (n: string) => list.find((c) => c.other.displayName === n)!;
  assert.ok(by('Old Friend').strength && by('Fresh Face').strength, 'confirmed ties are scored');
  const order = ['new', 'building', 'established', 'close'];
  assert.ok(order.indexOf(by('Old Friend').strength!.band) >= order.indexOf(by('Fresh Face').strength!.band), 'a long tie is not weaker than a brand-new one');
  const reasons = by('Old Friend').strength!.reasons.join(' | ');
  assert.match(reasons, /years ago|months ago/); assert.match(reasons, /1 person in common/);
  assert.ok(!/Tap|verified|introduction/i.test(reasons), 'no invented reasons');
  assert.ok(by('Fresh Face').strength!.reasons.join(' ').match(/recently|weeks/), 'the new tie says it is recent');
});

test('route insight: your own tie and an overall chance, never the far side\'s details; best requestable route first', { skip }, async () => {
  const w = await world({ policy: true });
  const a = await w.member('Asker Ayla'), strong = await w.member('Strong Sam'), weak = await w.member('Weak Wen'), t = await w.member('Target Tara');
  await w.connect(a, strong); await w.connect(a, weak); await w.connect(strong, t); await w.connect(weak, t);
  await q(`UPDATE relationships SET confirmed_at = now() - interval '800 days', created_at = now() - interval '801 days'
    WHERE (source_user_id = $1 AND target_user_id = $2) OR (source_user_id = $2 AND target_user_id = $1)`, [a.id, strong.id]);
  // Sam has a record of passing introductions on quickly.
  const old = await w.member('Earlier Ed');
  await w.connect(old, strong); await w.connect(old, t);
  await q(`INSERT INTO introduction_requests (requester_id, connector_id, target_id, status, message, created_at, connector_accepted_at, decided_at, expires_at, updated_at)
    VALUES ($1,$2,$3,'accepted','hello', now() - interval '5 days', now() - interval '5 days' + interval '2 hours', now() - interval '4 days', now() + interval '10 days', now())`, [old.id, strong.id, t.id]);
  const r = await w.expect(200, a, 'POST', '/v1/search/by-username', { username: t.username });
  assert.equal(r.status, 'found');
  const routes = r.routes as Array<{ connector: { displayName: string }; canRequest: boolean; insight?: { you: { band: string; reasons: string[] }; chance: { band: string } | null } }>;
  assert.equal(routes.length, 2); assert.ok(routes.every((x) => x.insight), 'every route has an insight');
  assert.equal(routes[0]!.connector.displayName, 'Strong Sam', 'the stronger route comes first');
  const s = routes[0]!.insight!, wk = routes[1]!.insight!;
  assert.ok(['good', 'fair', 'low'].includes(s.chance!.band));
  const rank = ['low', 'fair', 'good']; assert.ok(rank.indexOf(s.chance!.band) >= rank.indexOf(wk.chance!.band));
  assert.ok(!('connector' in s) && !('handles' in s), 'nothing about how the introducer behaves with other people is returned');
  const text = JSON.stringify(r);
  for (const leak of ['score', 'mutuals', 'connectorTarget', 'openness', 'accepted']) assert.ok(!text.includes(leak), `the response never carries "${leak}"`);
  // far side: nothing about Sam<->Target or Target's record appears in the reasons
  assert.ok(!s.you.reasons.join(' ').includes('Target Tara'));
});

test('a longer path has no chance figure, and a created request stores the estimate for later calibration', { skip }, async () => {
  const w = await world({ policy: true });
  const a = await w.member('Asker Ayla'), c = await w.member('Connector Cem'), mid = await w.member('Middle Mia'), t = await w.member('Target Tara');
  await w.connect(a, c); await w.connect(c, mid); await w.connect(mid, t);
  const far = await w.expect(200, a, 'POST', '/v1/search/by-username', { username: t.username });
  const longRoute = (far.routes as Array<{ hops: number; canRequest: boolean; insight?: { chance: unknown } }>).find((x) => x.hops > 2);
  if (longRoute) { assert.equal(longRoute.canRequest, false); assert.equal(longRoute.insight?.chance, null, 'no chance is claimed for a path that cannot be requested'); }
  await w.connect(c, t);
  const made = await w.expect(201, a, 'POST', '/v1/introductions', { connectorId: c.id, targetUsername: t.username, message: 'Hello, I would like to meet Tara.' });
  const rows = await q(`SELECT band, score FROM route_estimates WHERE request_id = $1`, [made.introduction.id]);
  assert.equal(rows.length, 1, 'the estimate was kept'); assert.ok(['good', 'fair', 'low'].includes(String(rows[0]!.band)));
});

test('connection path: the route response carries only first-step people, their photo, and nothing about anyone deeper', { skip }, async () => {
  const w = await world({ policy: true });
  const a = await w.member('Asker Ayla'), first = await w.member('First Fay'), mid = await w.member('Middle Mia'), t = await w.member('Target Tara');
  await w.connect(a, first); await w.connect(first, mid); await w.connect(mid, t);
  await q(`UPDATE users SET avatar_url = 'https://photos.example.test/fay.png' WHERE id = $1`, [first.id]);
  const r = await w.expect(200, a, 'POST', '/v1/search/by-username', { username: t.username });
  const longRoute = (r.routes as Array<{ hops: number; canRequest: boolean; connector: { id: string; displayName: string; avatarUrl: string | null }; insight?: { chance: unknown } }>).find((x) => x.hops > 2)!;
  assert.ok(longRoute, 'a longer path is found'); assert.equal(longRoute.connector.displayName, 'First Fay'); assert.equal(longRoute.connector.avatarUrl, 'https://photos.example.test/fay.png', 'the first introducer\'s real photo is sent');
  assert.equal(longRoute.canRequest, false); assert.equal(longRoute.insight?.chance, null, 'no chance for a private path');
  const text = JSON.stringify(r);
  for (const hidden of [mid.id, 'Middle Mia', mid.username]) assert.ok(!text.includes(hidden), 'the person beyond the first step appears nowhere in the response');
});

test('connection path: asking twice through the same person is refused, so a double tap cannot create two requests', { skip }, async () => {
  const w = await world({ policy: true });
  const a = await w.member('Asker Ayla'), c = await w.member('Connector Cem'), t = await w.member('Target Tara');
  await w.connect(a, c); await w.connect(c, t);
  const body = { connectorId: c.id, targetUsername: t.username, message: 'Hello, I would like to meet Tara.' };
  await w.expect(201, a, 'POST', '/v1/introductions', body);
  const again = await w.expect(409, a, 'POST', '/v1/introductions', body, { 'Idempotency-Key': 'second-different-key-0001' });
  assert.ok(again.error?.code, 'a clear refusal, not a second request');
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM introduction_requests WHERE requester_id = $1`, [a.id]))[0]!.n), 1);
});
