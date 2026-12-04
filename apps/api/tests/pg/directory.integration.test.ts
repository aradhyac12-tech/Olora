// The directory: everyone who is available is listed A to Z a page at a time, and a profile stays locked until the two people are connected.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, closeDb, world } from './trustHarness.ts';

after(closeDb);
const page = async (w: any, m: any, body: any = {}) => (await w.expect(200, m, 'POST', '/v1/discover/directory', body)).result;

test('directory: every available person is listed in order across pages, none twice, none missed; hidden, blocked and restricted people are not', { skip }, async () => {
  const w = await world(); const me = await w.member('Viewer');
  const names: string[] = [];
  for (let i = 0; i < 65; i++) { const m = await w.member(`Person ${String(i).padStart(2, '0')}`); names.push(m.username); }
  const hidden = await w.member('Hidden', { discoverable: false }), blocked = await w.member('Blocked'), restricted = await w.member('Restricted');
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [me.id, blocked.id]);
  await q(`UPDATE users SET account_status = 'suspended' WHERE id = $1`, [restricted.id]);
  const seen: string[] = []; let after: string | undefined, pages = 0;
  do { const r = await page(w, me, after ? { after } : {}); pages++; assert.ok(r.people.length <= 30, 'a page is at most 30'); seen.push(...r.people.map((p: any) => p.username)); after = r.next ?? undefined; } while (after && pages < 10);
  assert.equal(pages, 3, '65+ people need 3 pages of 30');
  assert.equal(new Set(seen).size, seen.length, 'nobody twice');
  for (const u of names) assert.ok(seen.includes(u), `${u} is listed`);
  assert.ok(!seen.includes(hidden.username), 'someone who chose not to be findable is not listed');
  assert.ok(!seen.includes(me.username), 'not yourself');
  assert.ok(!seen.includes(blocked.username), 'a blocked person is not listed'); assert.ok(!seen.includes(restricted.username), 'a suspended account is not listed');
});

test('directory: a profile is locked until connected; opening it or searching shows no details, and connecting unlocks them', { skip }, async () => {
  const w = await world(); const me = await w.member('Viewer'), other = await w.member('Dana Locked');
  await q(`UPDATE users SET headline = 'Marine biologist', location_text = 'Bishkek', distinguishing_note = 'wears a red scarf' WHERE id = $1`, [other.id]);
  const row = (await page(w, me, { q: 'dana' })).people.find((p: any) => p.username === other.username);
  assert.ok(row, 'found by name'); assert.equal(row.locked, true); assert.equal(row.headline, null); assert.equal(row.existing, 'none');
  const card = (await w.expect(200, me, 'POST', '/v1/discovery/profile', { username: other.username })).profile;
  assert.equal(card.locked, true); assert.equal(card.headline, null); assert.equal(card.location, null); assert.equal(card.distinguishingNote, null);
  assert.deepEqual(card.evidence.filter((e: any) => !['contact', 'identity'].includes(e.kind)), [], 'only the badges the owner chose to show');
  const text = JSON.stringify((await w.expect(200, me, 'POST', '/v1/discovery/search', { query: other.username })).search);
  assert.ok(!/Marine|Bishkek|scarf/.test(text), 'search leaks nothing either');
  await w.connect(me, other);
  const open = (await w.expect(200, me, 'POST', '/v1/discovery/profile', { username: other.username })).profile;
  assert.equal(open.locked, false); assert.equal(open.headline, 'Marine biologist'); assert.equal(open.location, 'Bishkek');
  const after = (await page(w, me, { q: 'dana' })).people[0];
  assert.equal(after.locked, false); assert.equal(after.existing, 'confirmed'); assert.equal(after.headline, 'Marine biologist');
});

test('directory: a bad cursor is refused, and the list is only for signed-in people', { skip }, async () => {
  const w = await world(); const me = await w.member('Viewer');
  await w.expect(400, me, 'POST', '/v1/discover/directory', { after: 'not-a-cursor' });
  await w.expect(401, null, 'POST', '/v1/discover/directory', {});
});
