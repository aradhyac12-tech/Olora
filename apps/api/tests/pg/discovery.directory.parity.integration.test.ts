// The directory endpoint obeys the same visibility rules as suggestions: hidden, not-findable, blocked, restricted and suspended people never appear, and entries carry no private contact data.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, closeDb, world } from './trustHarness.ts';

after(closeDb);
test('directory: hidden, not-findable, blocked, restricted and suspended people never appear; the same people are also absent from suggestions', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), ok = await w.member('Olu'), hid = await w.member('Hana'), nf = await w.member('Nina'), blk = await w.member('Bea'), res = await w.member('Rex'), sus = await w.member('Sue');
  for (const m of [me, ok, hid, nf, blk, res, sus]) { await w.expect(200, m, 'PUT', '/v1/trust/privacy', { findableByName: true }); await w.expect(200, m, 'PUT', '/v1/profile/discovery', { interests: ['startups'], showInterests: true }); }
  await q(`UPDATE users SET discoverable = false WHERE id = $1`, [hid.id]); await q(`UPDATE users SET discoverable = false WHERE id = $1`, [nf.id]);
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1, $2)`, [me.id, blk.id]); await q(`UPDATE users SET account_status = 'suspended' WHERE id = $1`, [sus.id]);
  const a = (await q(`INSERT INTO moderation_actions (subject_user_id, action, reason) VALUES ($1, 'restrict_profile', 'test fixture reason') RETURNING id`, [res.id]))[0]!.id;
  await q(`INSERT INTO account_restrictions (user_id, action_id, kind, ends_at) VALUES ($1, $2, 'restrict_profile', NULL)`, [res.id, a]);
  const hidden = [hid, nf, blk, res, sus];
  const dir = async (body: object) => { await q('DELETE FROM rate_limit_buckets'); const r = await w.expect(200, me, 'POST', '/v1/discover/directory', body); return r.result.people as Array<Record<string, unknown> & { username: string }>; };
  const all = await dir({});
  assert.ok(all.some((p) => p.username === ok.username), 'the ordinary person is listed');
  for (const h of hidden) assert.ok(!all.some((p) => p.username === h.username), `${h.name} must not be listed`);
  for (const h of hidden) assert.ok(!(await dir({ q: h.username })).some((p) => p.username === h.username), `${h.name} must not be found by exact username either`);
  const text = JSON.stringify(all); for (const m of [ok, hid, nf, blk]) assert.ok(!text.includes(m.email), 'no email addresses'); assert.ok(!/"(phone|email|contact)/i.test(text), 'no contact fields in directory entries');
  const sug = (await w.expect(200, me, 'POST', '/v1/discover/people', {})).result.people.map((p: any) => p.username);
  for (const h of hidden) assert.ok(!sug.includes(h.username), `${h.name} is absent from suggestions too`);
});
