// Master upgrade, Phase 1: eligible members with no personal signal still appear, honestly labelled, in a separate section; every privacy rule holds for that section too.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, num, closeDb, world } from './trustHarness.ts';

after(closeDb);
const find = (w: any, who: any, body: object = {}) => w.expect(200, who, 'POST', '/v1/discover/people', body).then((r: any) => r.result);
const open = (w: any, ...ms: any[]) => Promise.all(ms.map((m) => w.expect(200, m, 'PUT', '/v1/trust/privacy', { findableByName: true })));

test('fallback: a member with no signal sees eligible members, labelled "Discoverable on OLOra", separate from personalized', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), a = await w.member('Asha'), b = await w.member('Bina');
  await open(w, me, a, b);
  const r = await find(w, me);
  assert.deepEqual(r.people, [], 'nothing personal is invented');
  assert.deepEqual(r.discoverable.map((p: any) => p.username).sort(), [a.username, b.username].sort());
  for (const p of r.discoverable) { assert.equal(p.tier, 'discoverable'); assert.deepEqual(p.reasons.map((x: any) => x.text), ['Discoverable on OLOra']); }
  assert.ok(!r.discoverable.some((p: any) => p.username === me.username), 'never the viewer');
  const raw = JSON.stringify(r); assert.ok(!/@example\.test|phone/i.test(raw), 'no email or phone');
});

test('fallback privacy matrix: private, suspended, blocked, connected, pending, dismissed and feedback-hidden members never appear', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya');
  const ok = await w.member('Okay'), priv = await w.member('Priv'), susp = await w.member('Susp'), blk = await w.member('Blk'), blk2 = await w.member('Blk2'), conn = await w.member('Conn'), pend = await w.member('Pend'), dis = await w.member('Dis'), hid = await w.member('Hid');
  await open(w, me, ok, priv, susp, blk, blk2, conn, pend, dis, hid);
  await q(`UPDATE users SET account_status = 'suspended' WHERE id = $1`, [susp.id]);
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1, $2), ($3, $1)`, [me.id, blk.id, blk2.id]);
  await q(`UPDATE users SET discoverable = false WHERE id = $1`, [priv.id]);
  await w.connect(me, conn);
  await w.expect(200, me, 'POST', '/v1/discover/dismiss', { username: dis.username });
  await w.expect(200, me, 'POST', '/v1/discover/feedback', { username: hid.username, kind: 'hide' });
  await q(`INSERT INTO relationships (id, source_user_id, target_user_id, direction, relationship_type, verification_status, permission_status, created_at, updated_at)
           VALUES (gen_random_uuid(), $1, $2, 'directed', 'acquaintance', 'unverified', 'pending', now(), now())`, [me.id, pend.id]);
  const names = (await find(w, me)).discoverable.map((p: any) => p.username);
  assert.ok(names.includes(ok.username), 'the eligible member appears');
  for (const x of [priv, susp, blk, blk2, conn, dis, hid]) assert.ok(!names.includes(x.username), 'excluded: ' + [priv, susp, blk, blk2, conn, dis, hid].indexOf(x));
  const pendingRows = await num(`SELECT count(*)::int AS n FROM relationships WHERE verification_status = 'unverified' AND source_user_id = $1`, [me.id]);
  assert.equal(pendingRows, 1); assert.ok(!names.includes(pend.username), 'a pending request is not suggested again');
});

test('fallback: personalized people are not repeated; paging with exclude has no duplicates; limit is bounded; searches do not add the section', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), p1 = await w.member('Pers');
  await open(w, me, p1);
  for (const m of [me, p1]) await w.expect(200, m, 'PUT', '/v1/profile/discovery', { interests: ['chess'], showInterests: true });
  const others = []; for (let i = 0; i < 9; i++) others.push(await w.member('Fill' + i));
  await open(w, ...others);
  const first = await find(w, me, { limit: 4 });
  assert.deepEqual(first.people.map((p: any) => p.username), [p1.username]);
  assert.equal(first.discoverable.length, 4);
  assert.ok(!first.discoverable.some((p: any) => p.username === p1.username), 'no person in both sections');
  const seen = first.discoverable.map((p: any) => p.username);
  const second = await find(w, me, { limit: 24, exclude: seen });
  assert.equal(second.discoverable.length, 5, 'the rest, without repeats');
  assert.equal(new Set([...seen, ...second.discoverable.map((p: any) => p.username)]).size, 9);
  await w.refused(400, 'INVALID_INPUT', me, 'POST', '/v1/discover/people', { limit: 99 });
  assert.deepEqual((await find(w, me, { q: 'fill' })).discoverable, [], 'a search shows only matches');
});

test('fallback fairness: least-shown members come first, and what is shown is remembered', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'); const ms = []; for (let i = 0; i < 6; i++) ms.push(await w.member('Mem' + i));
  await open(w, me, ...ms);
  const a = (await find(w, me, { limit: 3 })).discoverable.map((p: any) => p.username);
  const b = (await find(w, me, { limit: 3 })).discoverable.map((p: any) => p.username);
  assert.equal(new Set([...a, ...b]).size, 6, 'the second look shows the three not yet shown');
  assert.equal(await num('SELECT count(*)::int AS n FROM recommendation_exposure WHERE user_id = $1', [me.id]), 6);
});

test('block from a suggestion: only someone the viewer may see; they vanish and cannot see the viewer; unblock restores', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), a = await w.member('Asha'), hid = await w.member('Hidden');
  await open(w, me, a, hid); await q(`UPDATE users SET discoverable = false WHERE id = $1`, [hid.id]);
  await w.expect(200, me, 'POST', '/v1/discover/block', { username: a.username });
  assert.ok(!(await find(w, me)).discoverable.some((p: any) => p.username === a.username));
  assert.ok(!(await find(w, a)).discoverable.some((p: any) => p.username === me.username), 'the block is mutual in visibility');
  await w.refused(404, 'NOT_FOUND', me, 'POST', '/v1/discover/block', { username: hid.username }); // no probing of private members
  const list = await w.expect(200, me, 'GET', '/v1/blocks'); assert.equal(list.blocks.length, 1);
  await w.expect(200, me, 'DELETE', '/v1/blocks/' + list.blocks[0].id);
  assert.ok((await find(w, me)).discoverable.some((p: any) => p.username === a.username));
});
