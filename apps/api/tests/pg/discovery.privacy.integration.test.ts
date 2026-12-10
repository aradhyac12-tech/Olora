// Final readiness, Phase 3: suggestions and search obey every privacy rule. Real routes, real PostgreSQL. No AI or popularity ranking is involved.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, num, closeDb, world } from './trustHarness.ts';

after(closeDb);
const find = (w: any, who: any, body: object = {}) => w.expect(200, who, 'POST', '/v1/discover/people', body).then((r: any) => r.result);
const names = async (w: any, who: any, body: object = {}) => (await find(w, who, body)).people.map((p: any) => p.username).sort();
const setup = async (w: any, ...ms: any[]) => { for (const m of ms) { await w.expect(200, m, 'PUT', '/v1/trust/privacy', { findableByName: true }); await w.expect(200, m, 'PUT', '/v1/profile/discovery', { interests: ['startups'], showInterests: true }); } };

test('suggestions never include people who turned discoverability off, are blocked (either direction), suspended or restricted', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), ok = await w.member('Olu'), hid = await w.member('Hana'), blk = await w.member('Bea'), blkBy = await w.member('Bruno'), susp = await w.member('Sue'), tmp = await w.member('Tam'), res = await w.member('Rex'), inact = await w.member('Ines');
  const all = [me, ok, hid, blk, blkBy, susp, tmp, res, inact]; await setup(w, ...all);
  assert.deepEqual(await names(w, me), [ok, hid, blk, blkBy, susp, tmp, res, inact].map((m) => m.username).sort(), 'baseline: everyone with a shared interest is suggested');
  await q(`UPDATE users SET discoverable = false WHERE id = $1`, [hid.id]);
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1, $2), ($3, $1)`, [me.id, blk.id, blkBy.id]);
  await q(`UPDATE users SET account_status = 'suspended' WHERE id = $1`, [inact.id]);
  const act = async (kind: string, user: string, ends: string | null) => { const a = (await q(`INSERT INTO moderation_actions (subject_user_id, action, reason) VALUES ($1, $2, 'test fixture reason') RETURNING id`, [user, kind]))[0]!.id; await q(`INSERT INTO account_restrictions (user_id, action_id, kind, ends_at) VALUES ($1, $2, $3, $4)`, [user, a, kind, ends]); };
  await act('suspend_permanent', susp.id, null); await act('suspend_temporary', tmp.id, "now() + interval '2 days'" as unknown as null).catch(async () => { await act('suspend_temporary', tmp.id, new Date(Date.now() + 2 * 86400e3).toISOString()); });
  await act('restrict_profile', res.id, null);
  assert.deepEqual(await names(w, me), [ok.username], 'only the ordinary person remains');
  assert.deepEqual(await names(w, me, { q: 'startups' }), [ok.username], 'a search obeys the same exclusions');
  // an expired temporary suspension no longer excludes
  await q(`UPDATE account_restrictions SET ends_at = now() - interval '1 minute' WHERE user_id = $1`, [tmp.id]);
  assert.ok((await names(w, me)).includes(tmp.username), 'a finished temporary suspension no longer hides the person');
  // the blocked person cannot see the blocker either
  assert.ok(!(await names(w, blk)).includes(me.username), 'a blocked member is not shown the blocker');
});

test('private skills and interests are never a recommendation signal; published ones are labelled self-declared', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), pub = await w.member('Pia'), priv = await w.member('Pru');
  for (const m of [me, pub, priv]) await w.expect(200, m, 'PUT', '/v1/trust/privacy', { findableByName: true });
  await w.expect(200, me, 'PUT', '/v1/profile/discovery', { interests: ['astronomy'], skills: ['welding'], showInterests: true, showSkills: true });
  await w.expect(200, pub, 'PUT', '/v1/profile/discovery', { interests: ['astronomy'], skills: ['welding'], showInterests: true, showSkills: true });
  await w.expect(200, priv, 'PUT', '/v1/profile/discovery', { interests: ['astronomy'], skills: ['welding'], showInterests: false, showSkills: false });
  const r = await find(w, me);
  assert.deepEqual(r.people.map((p: any) => p.username), [pub.username], 'the person who kept interests and skills private is not matched on them');
  const reasons = r.people[0].reasons as Array<{ kind: string; text: string; selfDeclared: boolean }>;
  assert.ok(reasons.some((x) => x.kind === 'interest'));
  for (const x of reasons) assert.equal(x.selfDeclared, true, `"${x.kind}" is labelled self-declared`);
  const bySkill = (await find(w, me, { q: 'welding' })).people.find((p: any) => p.username === pub.username);
  assert.ok(bySkill && bySkill.reasons.some((x: any) => x.kind === 'skill' && x.selfDeclared === true), 'a published skill matches, labelled self-declared');
  const searched = await find(w, me, { q: 'welding' });
  assert.ok(!searched.people.some((p: any) => p.username === priv.username), 'a search for a private skill does not find its owner');
  // turning the switch on later makes it count; turning it off removes it again at once
  await w.expect(200, priv, 'PUT', '/v1/profile/discovery', { interests: ['astronomy'], skills: ['welding'], showInterests: true, showSkills: true });
  assert.ok((await names(w, me)).includes(priv.username));
  await w.expect(200, priv, 'PUT', '/v1/profile/discovery', { interests: ['astronomy'], skills: ['welding'], showInterests: false, showSkills: false });
  assert.ok(!(await names(w, me)).includes(priv.username));
});

test('dismissal lasts 90 days, feedback expires, reset restores; exposure rotation does not depend on registration date', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'); const others = [] as any[];
  for (let i = 0; i < 14; i++) others.push(await w.member('Pal' + String.fromCharCode(65 + i)));
  await setup(w, me, ...others);
  // registration dates are scrambled so that neither "oldest" nor "newest" explains the order
  for (let i = 0; i < others.length; i++) await q(`UPDATE users SET created_at = now() - ($2 || ' days')::interval WHERE id = $1`, [others[i].id, String((i * 7) % 13 + 20)]);
  const first = await names(w, me); assert.equal(first.length, 12, 'at most 12 per page');
  const missed = others.map((o) => o.username).filter((u) => !first.includes(u)); assert.equal(missed.length, 2);
  const second = await names(w, me);
  for (const u of missed) assert.ok(second.includes(u), 'the people not yet shown come first the next time (least recently shown), whatever their sign-up date');
  // dismissal (private, 90 days)
  const d = others[0]; await w.expect(200, me, 'POST', '/v1/discover/dismiss', { username: d.username });
  assert.ok(!(await names(w, me)).includes(d.username)); await q(`UPDATE recommendation_dismissals SET created_at = now() - interval '89 days'`);
  assert.ok(!(await names(w, me)).includes(d.username), 'still hidden at 89 days');
  await q(`UPDATE recommendation_dismissals SET created_at = now() - interval '91 days'`);
  assert.ok((await names(w, me)).includes(d.username), 'back after 90 days');
  // feedback: hide expires after 90 days, reset restores at once
  const e = others[1]; await w.expect(200, me, 'POST', '/v1/discover/feedback', { username: e.username, kind: 'hide' });
  assert.ok(!(await names(w, me)).includes(e.username));
  await q(`UPDATE recommendation_feedback SET created_at = now() - interval '91 days' WHERE other_user_id = $1`, [e.id]);
  assert.ok((await names(w, me)).includes(e.username), 'expired feedback no longer affects selection');
  await w.expect(200, me, 'POST', '/v1/discover/feedback', { username: e.username, kind: 'hide' });
  await w.expect(200, me, 'DELETE', '/v1/discover/feedback');
  assert.ok((await names(w, me)).includes(e.username), 'reset restores the expected behaviour');
  assert.equal(await num('SELECT count(*)::int AS n FROM recommendation_feedback WHERE user_id = $1', [me.id]), 0);
});

test('search and suggestions never expose private contact information or hidden connections', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), t = await w.member('Tess'), mid = await w.member('Milo'), far = await w.member('Faye');
  await setup(w, me, t, mid, far);
  await w.connect(t, mid); await w.connect(mid, far);
  await q(`UPDATE users SET show_mutual_connections = false WHERE id = ANY($1)`, [[t.id, mid.id, far.id]]);
  await w.expect(200, t, 'PUT', '/v1/profile/discovery', { interests: ['startups'], showInterests: true, headline: 'Gardener' }).catch(() => undefined);
  const bodies: string[] = [];
  for (const body of [{}, { q: 'startups' }, { q: 'Tess' }]) { const r = await w.call(me, 'POST', '/v1/discover/people', body); assert.equal(r.status, 200); bodies.push(r.text); }
  for (const body of [{ query: 'Tess' }, { query: 'Milo' }]) { const r = await w.call(me, 'POST', '/v1/discovery/search', body); assert.equal(r.status, 200); bodies.push(r.text); }
  const dir = await w.call(me, 'POST', '/v1/discover/directory', {}); assert.equal(dir.status, 200); bodies.push(dir.text);
  for (const b of bodies) {
    for (const m of [t, mid, far]) { assert.ok(!b.includes(m.email), 'no email address'); assert.ok(!b.includes(m.id), 'no internal id of someone else'); }
    assert.ok(!/"(phone|telephone|contactNumber|instagram)"\s*:\s*"[^"]+/i.test(b), 'no phone or social handle');
  }
  for (const x of JSON.parse(bodies[0]!).result.people) for (const r of x.reasons) assert.ok(r.kind !== 'path' || r.text === 'Connected to you through two confirmed relationships', 'a path reason never names the people in between');
  // hidden connections: with the owner's switch off, a shared connection is not named; with it on, it is (and only then)
  await w.connect(me, mid);
  const seen = async () => (await w.expect(200, me, 'POST', '/v1/discovery/search', { query: 'Faye' })).search.results[0] as { mutuals: number; reasons: string[] };
  const hidden = await seen(); assert.equal(hidden.mutuals, 0, 'a connection the owner keeps hidden is not counted or revealed'); assert.ok(!hidden.reasons.some((r) => /connection in common/.test(r)));
  await q(`UPDATE users SET accepts_introductions = true WHERE id = $1`, [mid.id]); // the person in between must be open to introductions: the documented rule
  await q(`UPDATE users SET show_mutual_connections = true WHERE id = $1`, [far.id]);
  const shown = await seen(); assert.equal(shown.mutuals, 1, 'shown once the owner allows it'); assert.ok(!JSON.stringify(shown).includes('Milo'), 'only a count: the person in between is never named to a stranger');
  await q(`UPDATE users SET show_mutual_connections = false WHERE id = $1`, [far.id]);
  assert.equal((await seen()).mutuals, 0, 'switching it off hides it again at once');
});
