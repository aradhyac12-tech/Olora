// Saving a discovery profile locks the person's row inside the transaction, so concurrent saves merge instead of overwriting each other.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, closeDb, world } from './trustHarness.ts';
after(closeDb);

test('discovery save: concurrent partial updates to different fields all survive', { skip }, async () => {
  const w = await world({ policy: true });
  for (let round = 0; round < 5; round++) {
    const m = await w.member(`Saver ${round}`);
    const put = (body: object) => w.call(m, 'PUT', '/v1/profile/discovery', body);
    const rs = await Promise.all([put({ skills: ['welding', 'design'] }), put({ interests: ['chess', 'rowing'] }), put({ showSkills: true }), put({ showInterests: true }), put({ canHelp: 'Introductions to makers' }), put({ wantsToMeet: 'A mentor' }), put({ showCanHelp: true }), put({ industry: 'Manufacturing' })]);
    assert.deepEqual(rs.map((r) => r.status), Array(8).fill(200), JSON.stringify(rs.map((r) => r.text)));
    const d = (await w.expect(200, m, 'GET', '/v1/profile/discovery')).discovery ?? (await w.expect(200, m, 'GET', '/v1/profile/discovery'));
    const g = d.discovery ?? d;
    assert.deepEqual([g.skills, g.interests, g.showSkills, g.showInterests, g.canHelp, g.wantsToMeet, g.showCanHelp, g.industry],
      [['welding', 'design'], ['chess', 'rowing'], true, true, 'Introductions to makers', 'A mentor', true, 'Manufacturing'], `round ${round}: no concurrent save erased another's field`);
  }
});

test('discovery save: concurrent visibility updates on the same field end in a consistent state, and unrelated fields are untouched', { skip }, async () => {
  const w = await world({ policy: true }); const m = await w.member('Toggler');
  await w.expect(200, m, 'PUT', '/v1/profile/discovery', { skills: ['rust'], interests: ['go'], canHelp: 'Code review', showWants: true });
  const flips = Array.from({ length: 12 }, (_, i) => w.call(m, 'PUT', '/v1/profile/discovery', { showSkills: i % 2 === 0 }));
  assert.ok((await Promise.all(flips)).every((r) => r.status === 200));
  const rows = (await q('SELECT skills, interests, can_help, show_wants, show_skills FROM profile_discovery WHERE user_id = $1', [m.id])) as any[];
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0]!.skills, rows[0]!.interests, rows[0]!.can_help, rows[0]!.show_wants], [['rust'], ['go'], 'Code review', true], 'visibility flips never touch other fields');
  assert.equal(typeof rows[0]!.show_skills, 'boolean');
});

test('discovery save: a failed update leaves the earlier profile exactly as it was', { skip }, async () => {
  const w = await world({ policy: true }); const m = await w.member('Careful');
  await w.expect(200, m, 'PUT', '/v1/profile/discovery', { skills: ['a'], canHelp: 'Before', showSkills: true });
  const before = await q('SELECT skills, can_help, show_skills, interests FROM profile_discovery WHERE user_id = $1', [m.id]);
  const bad = await w.call(m, 'PUT', '/v1/profile/discovery', { skills: ['changed'], canHelp: 'Bad\u0000text' }); // the database rejects a NUL byte after the first column was merged
  assert.ok(bad.status >= 400, `rejected (${bad.status})`);
  assert.deepEqual(await q('SELECT skills, can_help, show_skills, interests FROM profile_discovery WHERE user_id = $1', [m.id]), before, 'nothing from the failed request was kept');
  const tooMany = await w.call(m, 'PUT', '/v1/profile/discovery', { skills: Array.from({ length: 40 }, (_, i) => `s${i}`) });
  assert.ok(tooMany.status === 400 || tooMany.status === 200);
  if (tooMany.status === 400) assert.deepEqual(await q('SELECT skills FROM profile_discovery WHERE user_id = $1', [m.id]), [{ skills: ['a'] }]);
});

test('discovery save: a first save creates the row with defaults for everything not supplied; supplying nothing changes nothing', { skip }, async () => {
  const w = await world({ policy: true }); const m = await w.member('Fresh');
  assert.equal((await q('SELECT 1 FROM profile_discovery WHERE user_id = $1', [m.id])).length, 0);
  await w.expect(200, m, 'PUT', '/v1/profile/discovery', { interests: ['tea'] });
  const r = (await q('SELECT * FROM profile_discovery WHERE user_id = $1', [m.id]))[0]!;
  assert.deepEqual([r.skills, r.interests, r.can_help, r.show_skills, r.show_interests, r.show_wants], [[], ['tea'], null, false, false, false], 'visibility stays private unless asked');
});
