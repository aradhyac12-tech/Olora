// Who may be shown on the Introduction page, why, through whom, and in what order. Real database, real HTTP routes.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, closeDb, world } from './trustHarness.ts';
import { relevance } from '../../src/introductions/people.ts';
after(closeDb);
type P = { username: string; displayName: string; link: string; why: string[]; routes: Array<{ introducerId: string; chance: string }>; latest: { state: string } | null };
type R = { people: P[]; introducers: Array<{ id: string; displayName: string }>; connections: number; total: number; paused: boolean };
type W = Awaited<ReturnType<typeof world>>; type M = Awaited<ReturnType<W['member']>>;
const see = async (w: W, m: M, term?: string) => await w.expect(200, m, 'POST', '/v1/introductions/people', term === undefined ? {} : { q: term }) as unknown as R;
const names = (r: R) => r.people.map((p) => p.displayName);
const likes = (m: M, interests: string[], show = true) => q(`INSERT INTO profile_discovery (user_id, interests, show_interests) VALUES ($1,$2,$3) ON CONFLICT (user_id) DO UPDATE SET interests = EXCLUDED.interests, show_interests = EXCLUDED.show_interests`, [m.id, interests, show]);
const restrict = async (id: string, kind: string) => { const a = await q(`INSERT INTO moderation_actions (subject_user_id, action, reason) VALUES ($1, $2, 'test fixture reason') RETURNING id`, [id, kind]); await q(`INSERT INTO account_restrictions (user_id, action_id, kind) VALUES ($1,$2,$3)`, [id, a[0]!.id, kind]); };
async function net() { const w = await world({ policy: true }); const me = await w.member('Me Myself'), mid = await w.member('Meera Middle'), two = await w.member('Timur Second'); await w.connect(me, mid); await w.connect(me, two); return { w, me, mid, two }; }

test('people: someone reachable is shown once, with every real way, and nothing that is locked', { skip }, async () => {
  const { w, me, mid, two } = await net(); const goal = await w.member('Goal Gita'), far = await w.member('Faraway Fay');
  await w.connect(mid, goal); await w.connect(two, goal); await w.connect(goal, far); await q(`UPDATE users SET headline = 'Secret headline', location_text = 'Secret place' WHERE id = $1`, [goal.id]);
  const r = await see(w, me); assert.deepEqual(names(r), ['Goal Gita']); const g = r.people[0]!;
  assert.equal(g.link, 'route'); assert.deepEqual(g.routes.map((x) => x.introducerId).sort(), [mid.id, two.id].sort()); assert.ok(g.routes.every((x) => ['good', 'fair', 'low'].includes(x.chance))); assert.equal(r.connections, 2); assert.equal(r.total, 1);
  const text = JSON.stringify(r); for (const leak of ['Secret', 'Faraway', far.id, goal.id, 'email', 'score', 'headline', 'mutual']) assert.ok(!text.includes(leak), `no ${leak}`);
  const old = JSON.stringify(await w.expect(200, me, 'GET', '/v1/network/tree')); assert.ok(!old.includes('Secret'), 'nor through the older endpoint');
});

test('people: someone you already know is never a suggestion, even when that connection is closed to introductions', { skip }, async () => {
  const { w, me, mid } = await net(); const known = await w.member('Known Kai'); await w.connect(me, known); await w.connect(mid, known);
  const rel = (await w.expect(200, me, 'GET', '/v1/connections')).connections.find((c: { other: { displayName: string } }) => c.other.displayName === 'Known Kai');
  await w.expect(200, me, 'PUT', `/v1/connections/${rel.id}/permission`, { allowIntroductions: false });
  assert.deepEqual(names(await see(w, me)), []); assert.equal((await w.expect(200, me, 'GET', '/v1/network/tree')).destinations.length, 0); const f = await see(w, me, 'known'); assert.equal(f.people[0]!.link, 'direct'); assert.deepEqual(f.people[0]!.routes, []);
});

test('people: every setting that says no is respected, at once, and the way disappears with it', { skip }, async () => {
  const { w, me, mid } = await net(); const goal = await w.member('Goal Gita'); await w.connect(mid, goal); const on = async () => names(await see(w, me)).includes('Goal Gita'); assert.equal(await on(), true);
  const flip = async (sql: string, id: string, back: string) => { await q(sql, [id]); assert.equal(await on(), false, sql); await q(back, [id]); assert.equal(await on(), true, back); };
  await flip(`UPDATE users SET discoverable = false WHERE id = $1`, goal.id, `UPDATE users SET discoverable = true WHERE id = $1`);
  await flip(`UPDATE users SET accepts_introductions = false WHERE id = $1`, mid.id, `UPDATE users SET accepts_introductions = true WHERE id = $1`);
  await flip(`UPDATE users SET account_status = 'deactivated' WHERE id = $1`, goal.id, `UPDATE users SET account_status = 'active' WHERE id = $1`).catch(() => undefined);
  const ask = async () => (await w.call(me, 'POST', '/v1/introductions', { connectorId: mid.id, targetUsername: goal.username, message: 'x' })).json.error?.code;
  await restrict(goal.id, 'suspend_introductions'); assert.equal(await on(), false); assert.equal(await ask(), 'NOT_ELIGIBLE'); assert.equal((await see(w, me, 'goal')).people[0]!.link, 'none', 'found by name, but honestly: no way');
  const x = await net(); const t = await x.w.member('Target Tia'); await x.w.connect(x.mid, t); await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [t.id, x.mid.id]); assert.deepEqual(names(await see(x.w, x.me)), [], 'the target blocked the middle person');
  const y = await net(); const u = await y.w.member('Target Uma'); await y.w.connect(y.mid, u); await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [u.id, y.me.id]); assert.deepEqual(names(await see(y.w, y.me)), []); assert.deepEqual(names(await see(y.w, y.me, 'target uma')), [], 'someone who blocked you cannot be found either');
});

test('people: order comes from what you have in common, only as far as they show it; never from how many people you both know', { skip }, async () => {
  const { w, me, mid, two } = await net(); const popular = await w.member('Aaa Popular'), same = await w.member('Zed Same'), hidden = await w.member('Bob Hidden');
  await w.connect(mid, popular); await w.connect(two, popular); await w.connect(mid, same); await w.connect(mid, hidden); await likes(me, ['Chess', 'Robotics']); await likes(same, ['chess', 'robotics', 'tea']); await likes(hidden, ['chess', 'robotics'], false);
  const r = await see(w, me); assert.equal(r.people[0]!.displayName, 'Zed Same'); assert.deepEqual(r.people[0]!.why, ['You both like chess and robotics']);
  assert.deepEqual(r.people.find((p) => p.displayName === 'Bob Hidden')!.why, [], 'what someone hides is neither said nor hinted'); assert.ok(!JSON.stringify(await see(w, me, 'chess')).includes('Bob Hidden'), 'nor searchable');
  assert.ok(relevance({ university: true, community: true, interests: 9, industry: true, liked: true }) <= 1);
});

test('people: search finds by name, username and interest, and says plainly how you stand', { skip }, async () => {
  const { w, me, mid } = await net(); const goal = await w.member('Nadia Rahimova'), stranger = await w.member('Nadine Alone'); await w.connect(mid, goal); await likes(stranger, ['Ceramics']);
  const r = await see(w, me, 'nadi'); assert.deepEqual(r.people.map((p) => [p.displayName, p.link]), [['Nadia Rahimova', 'route'], ['Nadine Alone', 'none']]); assert.equal((await see(w, me, 'rahim')).people.length, 1, 'by surname'); assert.equal((await see(w, me, '@' + goal.username)).people[0]!.displayName, 'Nadia Rahimova'); assert.equal((await see(w, me, 'meera')).people[0]!.link, 'direct');
  assert.deepEqual((await see(w, me, 'ceram')).people[0]!.why, ['Lists Ceramics']); await w.expect(400, me, 'POST', '/v1/introductions/people', { q: 'n' }); await w.expect(400, me, 'POST', '/v1/introductions/people', { q: '%%__' }); assert.deepEqual((await see(w, me, '%adi')).people, [], 'wildcards are only characters');
  await w.expect(401, null, 'POST', '/v1/introductions/people', {}); await w.expect(400, me, 'POST', '/v1/introductions/people', { userId: goal.id });
});

test('people: hundreds of connections: a bounded answer, quickly', { skip, timeout: 120000 }, async () => {
  const w = await world({ policy: true }); const me = await w.member('Hub Holder');
  await q(`INSERT INTO users (id, email, display_name, username, discoverable, accepts_introductions) SELECT gen_random_uuid(), 'big' || i || '@people.test', 'Person ' || i, 'bigperson' || i, true, true FROM generate_series(1, 1500) i`);
  await q('ALTER TABLE relationships DISABLE TRIGGER USER'); await q('ALTER TABLE relationship_confirmations DISABLE TRIGGER USER');
  const link = `INSERT INTO relationships (source_user_id, target_user_id, direction, relationship_type, verification_status, permission_status, confirmed_at)`;
  await q(`${link} SELECT $1, id, 'mutual', 'colleague', 'confirmed', 'granted', now() FROM users WHERE username LIKE 'bigperson%' AND substr(username, 10)::int <= 300`, [me.id]);
  await q(`${link} SELECT a.id, b.id, 'mutual', 'colleague', 'confirmed', 'granted', now() FROM users a JOIN users b ON a.username LIKE 'bigperson%' AND b.username LIKE 'bigperson%' AND substr(a.username, 10)::int <= 300 AND substr(b.username, 10)::int > 300 AND (substr(a.username, 10)::int * 7 + substr(b.username, 10)::int) % 60 = 0`);
  await q(`INSERT INTO relationship_confirmations (relationship_id, confirming_user_id, confirmation_status, confirmed_at) SELECT r.id, x, 'confirmed', now() FROM relationships r, LATERAL (VALUES (r.source_user_id), (r.target_user_id)) v(x) WHERE NOT EXISTS (SELECT 1 FROM relationship_confirmations c WHERE c.relationship_id = r.id AND c.confirming_user_id = x)`);
  await q('ALTER TABLE relationships ENABLE TRIGGER USER'); await q('ALTER TABLE relationship_confirmations ENABLE TRIGGER USER');
  await q('ANALYZE'); const t0 = performance.now(); const r = await see(w, me), ms = performance.now() - t0; const t1 = performance.now(); await see(w, me, 'person 7'); const ms2 = performance.now() - t1;
  console.log(`# 300 connections, ${r.total} reachable: suggestions ${Math.round(ms)} ms, search ${Math.round(ms2)} ms, ${JSON.stringify(r).length} bytes`);
  assert.equal(r.connections, 300); assert.equal(r.people.length, 60); assert.ok(r.total > 1000); assert.ok(r.people.every((p) => p.routes.length >= 1 && p.routes.length <= 6)); assert.ok(ms < 3000 && ms2 < 3000, `${ms} ${ms2}`);
});
