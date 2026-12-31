// Profile photo upload: real app, real PostgreSQL.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, num, closeDb, world } from './trustHarness.ts';
import { jpeg, segment } from '../jpegFixture.ts';

after(closeDb);
const b64 = (b: Buffer) => b.toString('base64');

test('photo: upload strips metadata, is served without a token, is replaced, removed, exported and deleted with the account', { skip }, async () => {
  const w = await world(); const a = await w.member('Asha'), b = await w.member('Bina');
  const dirty = jpeg({ scan: 20_000, extra: [segment(0xe1, Buffer.from('Exif GPS-SECRET'))] });
  await w.expect(401, null, 'PUT', '/v1/profile/photo', { image: b64(dirty) });
  const first = (await w.expect(200, a, 'PUT', '/v1/profile/photo', { image: b64(dirty) })).profile.avatarUrl;
  assert.match(first, /^\/v1\/avatars\/[A-Za-z0-9_-]{43}$/);
  const served = await w.call(null, 'GET', first);
  assert.equal(served.status, 200); assert.equal(served.headers['content-type'], 'image/jpeg'); assert.equal(served.headers['x-content-type-options'], 'nosniff');
  assert.ok(!served.text.includes('SECRET'));
  assert.ok(!((await q(`SELECT image FROM user_avatars`))[0]!.image as Buffer).includes('SECRET'));
  assert.equal((await w.expect(200, a, 'GET', '/v1/account/export')).profilePhoto.length, 1);
  await w.expect(200, b, 'DELETE', '/v1/profile/photo'); // only ever the caller's own
  assert.equal((await w.call(null, 'GET', first)).status, 200);
  const second = (await w.expect(200, a, 'PUT', '/v1/profile/photo', { image: b64(jpeg()) })).profile.avatarUrl;
  assert.notEqual(second, first); assert.equal((await w.call(null, 'GET', first)).status, 404);
  assert.equal((await w.expect(200, a, 'DELETE', '/v1/profile/photo')).profile.avatarUrl, null);
  assert.equal((await w.call(null, 'GET', second)).status, 404);
  await w.expect(200, a, 'PUT', '/v1/profile/photo', { image: b64(jpeg()) });
  await w.expect(200, a, 'POST', '/v1/account/delete', { confirm: 'delete my account', password: 'correct horse battery' });
  assert.equal(await num(`SELECT count(*)::int AS n FROM user_avatars`), 0);
});

test('photo: refused input, size limits, no picture links, hidden while the profile is restricted', { skip }, async () => {
  const w = await world(); const a = await w.member('Asha'), staff = await w.staff('Ada', 'admin');
  for (const image of [b64(Buffer.alloc(500, 7)), 'https://cdn.example.com/a.png', b64(jpeg({ side: 2000 }))]) await w.refused(400, 'INVALID_INPUT', a, 'PUT', '/v1/profile/photo', { image });
  assert.equal((await w.call(a, 'PUT', '/v1/profile/photo', { image: 'A'.repeat(200_000) })).status, 413);
  assert.equal((await w.call(a, 'PATCH', '/v1/profile', { avatarUrl: 'https://cdn.example.com/a.png' })).status, 400);
  assert.equal((await w.call(a, 'PATCH', '/v1/profile', { displayName: 'x'.repeat(20_000) })).status, 413, 'other routes keep the small limit');
  const url = (await w.expect(200, a, 'PUT', '/v1/profile/photo', { image: b64(jpeg()) })).profile.avatarUrl;
  await q(`INSERT INTO moderation_actions (subject_user_id, actor_id, action, reason) VALUES ($1,$2,'restrict_profile','test restriction')`, [a.id, staff.id]);
  await q(`INSERT INTO account_restrictions (user_id, kind, action_id) SELECT $1, 'restrict_profile', id FROM moderation_actions WHERE subject_user_id = $1`, [a.id]);
  assert.equal((await w.call(null, 'GET', url)).status, 404);
  assert.equal((await w.call(null, 'GET', '/v1/avatars/nope')).status, 404);
});
