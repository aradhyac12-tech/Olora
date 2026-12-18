// Everyone is discoverable by default (profiles stay locked until connected), and the Introductions search finds real members: by part of a name, by username, and then the introduction goes through.
// Also migration 0055: old accounts that sit at "not discoverable" become findable, unless their own audit record shows they switched it off.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { skip, q, closeDb, world } from './trustHarness.ts';
after(closeDb);

test('a new account is findable by default, and an introduction through a shared connection works end to end', { skip }, async () => {
  const w = await world({ policy: true });
  const a = await w.member('Asker Ayla'), c = await w.member('Connector Cem'), t = await w.member('Zeynep Karimova');
  await q(`UPDATE users SET discoverable = DEFAULT WHERE id = $1`, [t.id]); // the column default, not a value set by the test helper
  assert.equal((await q(`SELECT discoverable FROM users WHERE id=$1`, [t.id]))[0]!.discoverable, true, 'default is findable');
  await w.connect(a, c); await w.connect(c, t);
  for (const query of ['Zeyn', 'karimova', t.username, `@${t.username}`]) {
    const r = await w.expect(200, a, 'POST', '/v1/discovery/search', { query });
    const hit = r.search.results.find((x: { username: string }) => x.username === t.username);
    assert.ok(hit, `"${query}" finds her`); assert.equal(hit.locked, true, 'profile stays locked until connected'); assert.equal(hit.route, 'available', 'an introduction route exists through the shared connection');
    assert.equal(hit.headline, null);
  }
  const intro = await w.expect(201, a, 'POST', '/v1/introductions', { connectorId: c.id, targetUsername: t.username, message: 'Hello, I would like to meet Zeynep.' });
  assert.ok(intro.introduction.id, 'the request is created');
});

test('migration 0055 makes old private defaults findable but never overrides a recorded opt-out', { skip }, async () => {
  const w = await world({ policy: true });
  const viewer = await w.member('Viewer Vic'), old = await w.member('Old Default Olga'), chose = await w.member('Chose Private Cho');
  await q(`UPDATE users SET discoverable = false, findable_by_name = false WHERE id = ANY($1)`, [[old.id, chose.id]]);
  await q(`INSERT INTO relationship_audit_events (event_type, actor_id, metadata) VALUES ('privacy_changed', $1, '{"discoverable":false}'::jsonb)`, [chose.id]);
  const before = await w.expect(200, viewer, 'POST', '/v1/discovery/search', { query: 'Olga' }); assert.equal(before.search.results.length, 0, 'hidden before');
  await q(readFileSync(new URL('../../../../database/migrations/0055_discoverable_by_default.sql', import.meta.url), 'utf8'));
  const after1 = await w.expect(200, viewer, 'POST', '/v1/discovery/search', { query: 'Olga' }); assert.equal(after1.search.results.length, 1, 'found after');
  const stay = await w.expect(200, viewer, 'POST', '/v1/discovery/search', { query: 'Chose Private' }); assert.equal(stay.search.results.length, 0, 'an explicit opt-out stays private');
});
