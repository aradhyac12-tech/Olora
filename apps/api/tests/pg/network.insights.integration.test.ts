// Network insights are counts of the viewer's own confirmed relationships. Nobody else's data leaks, and blocked or revoked people are not counted.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, closeDb, world } from './trustHarness.ts';
after(closeDb);

test('insights: totals, growth windows, types and months come from real relationships; blocked and revoked people are not counted', { skip }, async () => {
  const w = await world({ policy: true }); const me = await w.member('Insightful'); const a = await w.member('Ann'), b = await w.member('Bob'), c = await w.member('Cy'), d = await w.member('Dee');
  for (const o of [a, b, c, d]) await w.connect(me, o);
  const j = async () => (await w.expect(200, me, 'GET', '/v1/insights/network')).network;
  let n = await j(); assert.equal(n.total, 4); assert.equal(n.last30, 4); assert.equal(n.last90, 4);
  assert.equal(n.byType.reduce((s: number, x: any) => s + x.count, 0), 4, 'every counted relationship has a type');
  assert.equal(n.byMonth.reduce((s: number, x: any) => s + x.count, 0), 4);
  // age one relationship by four months: it leaves the 30-day window but stays in the total and the 6-month timeline
  await q(`UPDATE relationships SET confirmed_at = now() - interval '4 months' WHERE id = (SELECT id FROM relationships WHERE (source_user_id = $1 AND target_user_id = $2) OR (source_user_id = $2 AND target_user_id = $1) LIMIT 1)`, [me.id, a.id]);
  n = await j(); assert.equal(n.total, 4); assert.equal(n.last30, 3); assert.equal(n.last90, 3);
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [me.id, b.id]);
  await q(`UPDATE relationships SET revoked_at = now() WHERE (source_user_id = $1 AND target_user_id = $2) OR (source_user_id = $2 AND target_user_id = $1)`, [me.id, c.id]);
  n = await j(); assert.equal(n.total, 2, 'a blocked person and a revoked relationship are not counted');
  // a stranger sees only their own (zero) numbers
  const z = await w.member('Nobody'); assert.equal((await w.expect(200, z, 'GET', '/v1/insights/network')).network.total, 0);
});

test('insights: a community count includes only connections who chose to show that membership', { skip }, async () => {
  const w = await world({ policy: true }); const me = await w.member('Owner'), shown = await w.member('Shown'), hidden = await w.member('Hidden');
  await w.connect(me, shown); await w.connect(me, hidden);
  const cid = (await q(`INSERT INTO communities (name, type, description, status, join_method, created_by) VALUES ('Insight Club','local_community','A club used by the insights test','approved','open',$1) RETURNING id`, [me.id]))[0]!.id;
  for (const [m, show] of [[me, false], [shown, true], [hidden, false]] as const) await q(`INSERT INTO community_members (community_id, user_id, status, show_membership, joined_at) VALUES ($1,$2,'active',$3, now())`, [cid, m.id, show]);
  const n = (await w.expect(200, me, 'GET', '/v1/insights/network')).network;
  assert.deepEqual(n.communities, [{ name: 'Insight Club', connections: 1 }], 'the hidden member is not counted');
});
