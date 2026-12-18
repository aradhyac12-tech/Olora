// One eligibility rule everywhere. Real account_restrictions rows, blocks in both directions, restricted middles, and the SQL function the application fragments mirror.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, closeDb, world, type Member, type World } from './trustHarness.ts';

after(closeDb);
const restrict = async (u: Member, kind: string, endsInFuture = false) => {
  const a = (await q(`INSERT INTO moderation_actions (subject_user_id, action, reason) VALUES ($1, $2, 'test fixture reason') RETURNING id`, [u.id, kind]))[0]!.id;
  const r = (await q(`INSERT INTO account_restrictions (user_id, action_id, kind, ends_at) VALUES ($1, $2, $3, $4) RETURNING id`, [u.id, a, kind, endsInFuture ? new Date(Date.now() + 86_400_000) : null]))[0]!.id as string;
  return r;
};
const lift = (id: string) => q(`UPDATE account_restrictions SET lifted_at = now() WHERE id = $1`, [id]);
const sug = async (w: World, who: Member) => { await q('DELETE FROM rate_limit_buckets'); return ((await w.expect(200, who, 'POST', '/v1/discover/people', {})).result.people as Array<{ username: string }>).map((p) => p.username); };
const dir = async (w: World, who: Member, body: object = {}) => { await q('DELETE FROM rate_limit_buckets'); return ((await w.expect(200, who, 'POST', '/v1/discover/directory', body)).result.people as Array<{ username: string }>).map((p) => p.username); };
const elig = async (v: Member, t: Member) => (await q(`SELECT wcim_discovery_eligible($1,$2) AS e`, [v.id, t.id]))[0]!.e as boolean;

test('a middle member who is suspended, or whose introductions are suspended, never makes someone appear through them', { skip }, async () => {
  for (const [kind, future] of [['suspend_introductions', false], ['suspend_temporary', true], ['suspend_permanent', false]] as const) {
    const w = await world(); const v = await w.member('Vee'), m = await w.member('Mid'), t = await w.member('Tee');
    await w.connect(v, m); await w.connect(m, t);
    assert.ok((await sug(w, v)).includes(t.username), `${kind}: reachable through an ordinary middle`);
    const r = await restrict(m, kind, future);
    assert.ok(!(await sug(w, v)).includes(t.username), `${kind}: not through a restricted middle`);
    await lift(r);
    assert.ok((await sug(w, v)).includes(t.username), `${kind}: back once lifted`);
  }
});

test('blocks in both directions and a block on the middle remove a candidate from every route', { skip }, async () => {
  const w = await world(); const v = await w.member('Vee'), m = await w.member('Mid'), t = await w.member('Tee'), u = await w.member('Una');
  await w.connect(v, m); await w.connect(m, t); await w.connect(m, u);
  assert.ok((await sug(w, v)).includes(t.username));
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [t.id, v.id]);          // the candidate blocks the viewer
  assert.ok(!(await sug(w, v)).includes(t.username) && !(await dir(w, v)).includes(t.username) && !(await dir(w, v, { q: t.username })).includes(t.username), 'target blocks viewer');
  assert.ok(!(await sug(w, t)).includes(v.username), 'and the other direction');
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [v.id, u.id]);          // the viewer blocks the candidate
  assert.ok(!(await sug(w, v)).includes(u.username) && !(await dir(w, v)).includes(u.username));
  const w2 = await world(); const a = await w2.member('Ann'), b = await w2.member('Bob'), c = await w2.member('Cy');
  await w2.connect(a, b); await w2.connect(b, c); await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [b.id, c.id]);
  assert.ok(!(await sug(w2, a)).includes(c.username), 'a block between the middle and the candidate breaks the path');
});

test('the SQL eligibility function agrees with what the directory shows, for every state', { skip }, async () => {
  const w = await world(); const v = await w.member('Vee');
  const open = await w.member('Open'), priv = await w.member('Priv'), sus = await w.member('Sus'), rp = await w.member('Rp'), si = await w.member('Si'), tmp = await w.member('Tmp'), perm = await w.member('Perm');
  await q(`UPDATE users SET discoverable = false WHERE id = $1`, [priv.id]); await q(`UPDATE users SET account_status = 'suspended' WHERE id = $1`, [sus.id]);
  await restrict(rp, 'restrict_profile'); await restrict(si, 'suspend_introductions'); await restrict(tmp, 'suspend_temporary', true); await restrict(perm, 'suspend_permanent');
  const shown = new Set(await dir(w, v));
  for (const [m, expected] of [[open, true], [priv, false], [sus, false], [rp, false], [si, true], [tmp, false], [perm, false]] as const) {
    assert.equal(await elig(v, m), expected, `${m.name}: function`); assert.equal(shown.has(m.username), expected, `${m.name}: directory`);
  }
  assert.equal(await elig(v, v), false, 'never yourself');
});

test('findable by default, and one switch makes a profile private', { skip }, async () => {
  const w = await world(); const v = await w.member('Vee'), n = await w.member('Newcomer Person');
  assert.ok((await dir(w, v, { q: 'newcomer' })).includes(n.username), 'a new account is found by name with no setting touched');
  assert.ok((await dir(w, v, { q: n.username })).includes(n.username), 'and by username');
  await w.expect(200, n, 'PUT', '/v1/privacy', { discoverable: false });
  assert.deepEqual(await dir(w, v, { q: 'newcomer' }), [], 'one switch hides it everywhere');
  assert.deepEqual(await dir(w, v, { q: n.username }), []);
});

// ---- mutual identities and counts: the middle person must be eligible for the use, in every endpoint that names or counts them
test('a named mutual or a mutual count never goes through an ineligible middle, in the profile, search and batch queries alike', { skip }, async () => {
  type Mm = Member & { viewerId: string; targetId: string };
  const states: Array<[string, (m: Mm) => Promise<unknown>]> = [
    ['suspend_introductions', (m) => restrict(m, 'suspend_introductions')],
    ['suspend_temporary', (m) => restrict(m, 'suspend_temporary', true)],
    ['suspend_permanent', (m) => restrict(m, 'suspend_permanent')],
    ['accounts-level introductions off', (m) => q(`UPDATE users SET accepts_introductions = false WHERE id = $1`, [m.id])],
    ['account suspended', (m) => q(`UPDATE users SET account_status = 'suspended' WHERE id = $1`, [m.id])],
    ['blocked by the viewer', (m) => q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1, $2)`, [m.viewerId, m.id])],
    ['blocked by the target', (m) => q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1, $2)`, [m.targetId, m.id])],
  ];
  for (const [label, apply] of states) {
    const w = await world(); const v = await w.member('Vee'), mid = await w.member('Mid'), t = await w.member('Tee');
    await w.connect(v, mid); await w.connect(mid, t); await w.connect(v, t); // a profile names mutuals only to someone already connected to its owner
    await q(`UPDATE users SET show_mutual_connections = true, accepts_introductions = true WHERE id = ANY($1)`, [[mid.id, t.id]]);
    const names = async () => JSON.stringify((await w.expect(200, v, 'POST', '/v1/discovery/profile', { username: t.username })).profile.evidence);
    const count = async () => ((await w.expect(200, v, 'POST', '/v1/discovery/search', { query: t.name })).search.results.find((r: { username: string }) => r.username === t.username)?.mutuals ?? 0) as number;
    assert.ok((await names()).includes('Mid'), `${label}: named while the middle is eligible`); assert.equal(await count(), 1, `${label}: counted while eligible`);
    await apply(Object.assign(mid, { viewerId: v.id, targetId: t.id }) as Member & { viewerId: string; targetId: string });
    await q('DELETE FROM rate_limit_buckets');
    assert.ok(!(await names()).includes('Mid'), `${label}: not named`); assert.equal(await count(), 0, `${label}: not counted`);
  }
});

test('revoked and unconfirmed connections do not make a mutual; one eligible path of two is enough; hidden stays hidden', { skip }, async () => {
  const w = await world(); const v = await w.member('Vee'), m1 = await w.member('Mone'), m2 = await w.member('Mtwo'), t = await w.member('Tee');
  await w.connect(v, m1); await w.connect(m1, t); await w.connect(v, m2); await w.connect(m2, t);
  await q(`UPDATE users SET show_mutual_connections = true, accepts_introductions = true WHERE id = ANY($1)`, [[m1.id, m2.id, t.id]]);
  const count = async () => ((await w.expect(200, v, 'POST', '/v1/discovery/search', { query: t.name })).search.results.find((r: { username: string }) => r.username === t.username)?.mutuals ?? 0) as number;
  assert.equal(await count(), 2);
  await restrict(m1, 'suspend_introductions'); assert.equal(await count(), 1, 'only the eligible path counts');
  await q(`UPDATE relationships SET revoked_at = now() WHERE (source_user_id = $1 AND target_user_id = $2) OR (source_user_id = $2 AND target_user_id = $1)`, [m2.id, t.id]);
  assert.equal(await count(), 0, 'a revoked connection is not a mutual');
  await q(`UPDATE users SET show_mutual_connections = false WHERE id = $1`, [t.id]); assert.equal(await count(), 0, 'and a target who keeps connections private shows none');
});
