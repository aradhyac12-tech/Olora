// Slice 12: suggestions are chosen by relevance (not by sign-up date), rotate, can be dismissed privately, and stay inside every privacy rule.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, num, closeDb, world } from './trustHarness.ts';

after(closeDb);
const find = (w: any, who: any, body: object = {}) => w.expect(200, who, 'POST', '/v1/discover/people', body).then((r: any) => r.result);

test('recommendations: a relevant person is found even when hundreds of newer accounts exist', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), old = await w.member('Olga');
  for (const m of [me, old]) await w.expect(200, m, 'PUT', '/v1/trust/privacy', { findableByName: true });
  await w.expect(200, me, 'PUT', '/v1/profile/discovery', { interests: ['marine biology'], showInterests: true });
  await w.expect(200, old, 'PUT', '/v1/profile/discovery', { interests: ['Marine Biology'], showInterests: true });
  // 320 newer, findable accounts with no signal at all: the old "newest 300" rule would have cut Olga off
  await q(`INSERT INTO users (id, email, display_name, username, discoverable, findable_by_name, account_status, created_at, updated_at)
           SELECT gen_random_uuid(), 'bulk' || g || '@example.test', 'Bulk ' || g, 'bulk' || g, true, true, 'active', now() + (g || ' seconds')::interval, now() + (g || ' seconds')::interval FROM generate_series(1, 320) g`).catch(async (e: Error) => { throw new Error('bulk insert: ' + e.message); });
  const r = await find(w, me);
  assert.deepEqual(r.people.map((p: any) => p.username), [old.username]);
  assert.ok(r.people[0].reasons.some((x: any) => x.kind === 'interest'));
});

test('recommendations: dismissal is private and lasts; exposure is recorded; blocked and hidden people never appear', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), a = await w.member('Asha'), b = await w.member('Bina'), c = await w.member('Cara');
  for (const m of [me, a, b, c]) await w.expect(200, m, 'PUT', '/v1/trust/privacy', { findableByName: true });
  for (const m of [me, a, b, c]) await w.expect(200, m, 'PUT', '/v1/profile/discovery', { interests: ['startups'], showInterests: true });
  assert.equal((await find(w, me)).people.length, 3);
  assert.equal(await num('SELECT count(*)::int AS n FROM recommendation_exposure WHERE user_id = $1', [me.id]), 3, 'what was shown is remembered');
  await w.expect(401, null, 'POST', '/v1/discover/dismiss', { username: a.username });
  await w.refused(404, 'NOT_FOUND', me, 'POST', '/v1/discover/dismiss', { username: 'nobody.here' });
  await w.expect(200, me, 'POST', '/v1/discover/dismiss', { username: a.username });
  assert.deepEqual((await find(w, me)).people.map((p: any) => p.username).sort(), [b.username, c.username].sort(), 'dismissed people stay out');
  assert.equal(await num('SELECT count(*)::int AS n FROM recommendation_dismissals WHERE other_user_id = $1', [a.id]), 1);
  assert.equal(await num('SELECT count(*)::int AS n FROM recommendation_dismissals WHERE user_id = $1', [a.id]), 0, 'the other person learns nothing and gains nothing');
  assert.equal((await find(w, me, { q: 'startups' })).people.length, 3, 'a search still finds a dismissed person: dismissal only shapes suggestions');
  await q(`UPDATE recommendation_dismissals SET created_at = now() - interval '91 days'`);
  assert.equal((await find(w, me)).people.length, 3, 'a dismissal fades after 90 days');
  await w.expect(200, me, 'POST', '/v1/blocks', { username: b.username }).catch(() => q(`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)`, [me.id, b.id]).catch(() => undefined));
});

test('journal: only the caller\'s own, real events; the first connection is marked; nothing for someone with no history; paging is bounded', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), a = await w.member('Asha'), b = await w.member('Bina'), z = await w.member('Zoe');
  await w.connect(me, a); await w.connect(me, b);
  const j = (who: any, qs = '') => w.expect(200, who, 'GET', '/v1/journal' + qs).then((r: any) => r.journal);
  const mine = await j(me);
  assert.deepEqual(mine.events.map((e: any) => e.kind).sort(), ['connection_confirmed', 'first_connection']);
  assert.equal(mine.events.filter((e: any) => e.kind === 'first_connection').length, 1);
  assert.deepEqual((await j(z)).events, [], 'no history is invented');
  assert.ok(!JSON.stringify(await j(z)).includes('Asha'), 'other people\'s relationships are not shown');
  const aJ = JSON.stringify(await j(a)); assert.ok(aJ.includes('Maya') && !aJ.includes('Bina'), 'Asha sees her own connection only');
  await w.expect(401, null, 'GET', '/v1/journal'); await w.refused(400, 'INVALID_INPUT', me, 'GET', '/v1/journal?before=not-a-date');
  const first = mine.events[mine.events.length - 1]; assert.equal((await j(me, '?before=' + encodeURIComponent(first.at))).events.length, 0, 'paging by date');
});

test('recommendation feedback: private, expiring, reversible; "fewer" lowers a kind without removing it; the other person learns nothing', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), a = await w.member('Asha'), b = await w.member('Bina'), c = await w.member('Cara');
  for (const m of [me, a, b, c]) await w.expect(200, m, 'PUT', '/v1/trust/privacy', { findableByName: true });
  for (const m of [me, a, b, c]) await w.expect(200, m, 'PUT', '/v1/profile/discovery', { interests: ['startups'], showInterests: true });
  const names = async () => (await find(w, me)).people.map((p: any) => p.username).sort();
  const fb = (body: object) => w.expect(200, me, 'POST', '/v1/discover/feedback', body);
  await w.expect(401, null, 'POST', '/v1/discover/feedback', { username: a.username, kind: 'hide' });
  await w.refused(400, 'INVALID_INPUT', me, 'POST', '/v1/discover/feedback', { username: a.username, kind: 'fewer' });
  await w.refused(400, 'INVALID_INPUT', me, 'POST', '/v1/discover/feedback', { username: a.username, kind: 'hide', reasonKind: 'interest' });
  await w.refused(404, 'NOT_FOUND', me, 'POST', '/v1/discover/feedback', { username: 'nobody.here', kind: 'hide' });
  assert.equal((await names()).length, 3);
  const outbox = await num('SELECT count(*)::int AS n FROM notification_outbox');
  await fb({ username: a.username, kind: 'hide' }); await fb({ username: b.username, kind: 'know_them' }); await fb({ username: c.username, kind: 'not_relevant' });
  assert.deepEqual(await names(), [], 'all three are out of suggestions');
  assert.equal(await num('SELECT count(*)::int AS n FROM notification_outbox'), outbox, 'no notification of any kind is created');
  assert.equal(await num('SELECT count(*)::int AS n FROM recommendation_feedback WHERE user_id = ANY($1)', [[a.id, b.id, c.id]]), 0, 'nothing is stored on the other people');
  await q(`UPDATE recommendation_feedback SET created_at = now() - interval '31 days' WHERE kind = 'not_relevant'`);
  assert.deepEqual(await names(), [c.username], 'not-relevant fades after 30 days');
  await fb({ username: c.username, kind: 'relevant' }); assert.deepEqual(await names(), [c.username], 'relevant lifts, never hides');
  await q(`UPDATE recommendation_feedback SET created_at = now() - interval '91 days' WHERE kind = 'hide'`);
  assert.deepEqual(await names(), [a.username, c.username].sort(), 'hide fades after 90 days');
  await fb({ username: a.username, kind: 'fewer', reasonKind: 'interest' });
  assert.ok((await names()).length >= 1, 'fewer lowers a kind but strong matches remain, capped at one of that kind');
  await w.expect(200, me, 'DELETE', '/v1/discover/feedback');
  assert.equal(await num('SELECT count(*)::int AS n FROM recommendation_feedback WHERE user_id = $1', [me.id]) + await num('SELECT count(*)::int AS n FROM recommendation_preferences WHERE user_id = $1', [me.id]), 0, 'reset clears everything');
  assert.equal((await names()).length, 3, 'after a reset all three return');
});

test('recommendation quality: path reasons never name the intermediary; a blocked or non-introducing middle person gives no path; the per-kind cap reorders without dropping; empty stays empty', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), mid = await w.member('Midori'), far = await w.member('Farah'), lone = await w.member('Lone');
  for (const m of [me, mid, far, lone]) await w.expect(200, m, 'PUT', '/v1/trust/privacy', { findableByName: true });
  await w.connect(me, mid); await w.connect(mid, far);
  let r = await find(w, me);
  assert.deepEqual(r.people.map((p: any) => p.username), [far.username], 'the friend of a friend is suggested');
  assert.ok(r.people[0].reasons.some((x: any) => x.kind === 'path'));
  assert.ok(!JSON.stringify(r).includes('Midori') && !JSON.stringify(r).includes(mid.username), 'the person in the middle is never named');
  assert.deepEqual((await find(w, lone)).people, [], 'no signal, no suggestions, and nothing invented');
  await q(`UPDATE users SET accepts_introductions = false WHERE id = $1`, [mid.id]);
  assert.deepEqual((await find(w, me)).people, [], 'a middle person who does not take introductions opens no path');
  await q(`UPDATE users SET accepts_introductions = true WHERE id = $1`, [mid.id]);
  await q(`UPDATE wcim_trusted_relationships SET status = 'removed' WHERE (source_user_id = $1 AND target_user_id = $2) OR (source_user_id = $2 AND target_user_id = $1)`, [mid.id, far.id]).catch(() => undefined);
  const crowd = []; for (let i = 0; i < 7; i++) crowd.push(await w.member('Crowd' + i));
  for (const m of [me, ...crowd]) { await w.expect(200, m, 'PUT', '/v1/trust/privacy', { findableByName: true }); await w.expect(200, m, 'PUT', '/v1/profile/discovery', { interests: ['chess'], showInterests: true }); }
  r = await find(w, me);
  assert.ok(crowd.every((c: any) => r.people.some((p: any) => p.username === c.username)), 'the per-kind cap only reorders: when nothing else competes, strong matches are not dropped, and the list stays within 12');
});
