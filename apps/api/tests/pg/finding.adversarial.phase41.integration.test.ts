// Phase 4.1: contact matching and nearby under adversarial use. Real routes, real PostgreSQL, no mocks.
// Honest scope: these controls limit what ONE account can learn and make scanning costly and visible; they do not stop many cooperating accounts (see docs/PHASE4_1_CONTACT_NEARBY_HARDENING.md).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { skip, q, num, closeDb, world, type Member, type World } from './trustHarness.ts';
import { MAX_HASHES, DAILY_HASHES, DAILY_MATCHES, MAX_CELL_MOVES_PER_DAY } from '../../src/discovery/finding.ts';
after(closeDb);
const sha = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex');
const opt = async (w: World, m: Member, patch: Record<string, boolean>) => { await w.verifyContact(m); await w.expect(200, m, 'PUT', '/v1/finding', patch); };
const match = (w: World, who: Member, hashes: string[], headers?: Record<string, string>) => w.call(who, 'POST', '/v1/finding/contacts', { hashes }, headers);
const names = (r: { json: any }) => (r.json?.result?.people ?? []).map((p: any) => p.username as string);

test('contact: payload cap, duplicates, and the reveal budget counts each PERSON once', { skip }, async () => {
  const w = await world({ policy: true }); const me = await w.member('Req Rita'), a = await w.member('Alice Ames'); await opt(w, me, {}); await opt(w, a, { byContacts: true });
  const h = sha(a.email.toLowerCase());
  assert.equal((await match(w, me, Array.from({ length: MAX_HASHES + 1 }, (_, i) => sha('x' + i)))).status, 400, 'oversized payload refused');
  const dup = await match(w, me, Array.from({ length: MAX_HASHES }, () => h)); assert.equal(dup.status, 200); assert.deepEqual(names(dup), [a.username], 'a duplicated hash reveals the person once');
  assert.equal(await num(`SELECT matched::int AS n FROM contact_match_usage WHERE user_id = $1 AND day = current_date`, [me.id]), 1, 'the reveal budget counted one person, not 100 copies');
  assert.equal((await match(w, me, ['not-hex', 'ZZ'])).status < 500, true, 'malformed hashes never crash');
  const text = dup.text; assert.ok(!text.includes(a.email) && !text.includes(h) && !/"token"/.test(text), 'no raw address, no submitted hash echoed, no token');
  const tok = (await q(`SELECT encode(token,'hex') AS t FROM contact_match_tokens WHERE user_id = $1`, [a.id]))[0]!.t as string; assert.ok(!text.includes(tok), 'no matching token in the response');
});

test('contact: throw-away accounts cannot enumerate, repeated and parallel requests cannot exceed the daily budget, and changing headers is no bypass', { skip }, async () => {
  const w = await world({ policy: true }); const target = await w.member('Target Tim'); await opt(w, target, { byContacts: true }); const h = sha(target.email.toLowerCase());
  const throwaway = await w.member('Throwaway Tom'); const r0 = await match(w, throwaway, [h]); assert.ok(r0.status >= 400 && r0.status < 500, `unverified requester refused: ${r0.status}`); assert.deepEqual(names(r0), []);
  const me = await w.member('Req Rob'); await opt(w, me, {});
  const burst = await Promise.all(Array.from({ length: 12 }, (_, i) => match(w, me, [h], { 'x-forwarded-for': `203.0.113.${i + 1}`, 'x-real-ip': `198.51.100.${i + 1}` }))); for (const r of burst) assert.ok(r.status < 500, `${r.status}`);
  const u = (await q(`SELECT hashes, matched FROM contact_match_usage WHERE user_id = $1 AND day = current_date`, [me.id]))[0]!; assert.equal(Number(u.hashes), burst.filter((r) => r.status === 200).length, 'every accepted request was counted; a race cannot skip the counter');
  assert.ok(Number(u.matched) <= DAILY_MATCHES);
  // exhaust the hash budget: the next request is refused, and nothing is revealed
  await q(`UPDATE contact_match_usage SET hashes = $2 WHERE user_id = $1 AND day = current_date`, [me.id, DAILY_HASHES]); const over = await match(w, me, [h]); assert.equal(over.status, 429, 'budget exhausted'); assert.deepEqual(names(over), []);
  assert.equal(Number((await q(`SELECT hashes FROM contact_match_usage WHERE user_id = $1 AND day = current_date`, [me.id]))[0]!.hashes), DAILY_HASHES, 'a refused request spends nothing further');
  // a second account of the same person starts from its own budget, but must be verified AND only ever sees people who opted in: it learns nothing the first could not
  const second = await w.member('Req Rob Two'); await opt(w, second, {}); assert.deepEqual(names(await match(w, second, [h])), [target.username]);
  const hidden = await w.member('Hidden Hal'); await opt(w, hidden, { byContacts: false }); assert.deepEqual(names(await match(w, second, [sha(hidden.email.toLowerCase())])), [], 'someone who did not opt in is indistinguishable from an unknown address');
});

test('contact: opt-out, block and account deletion take effect for the very next request, and a request racing them never fails or half-shows', { skip }, async () => {
  const w = await world({ policy: true }); const me = await w.member('Req Rae'); await opt(w, me, {});
  const mk = async (n: string) => { const m = await w.member(n); await opt(w, m, { byContacts: true }); return { m, h: sha(m.email.toLowerCase()) }; };
  const a = await mk('Optout Olga'), b = await mk('Blocked Boris'), c = await mk('Deleted Dina');
  assert.deepEqual(names(await match(w, me, [a.h, b.h, c.h])).sort(), [a.m.username, b.m.username, c.m.username].sort(), 'sanity: all three are matchable first');
  const racing = Promise.all(Array.from({ length: 6 }, () => match(w, me, [a.h, b.h, c.h])));
  await w.expect(200, a.m, 'PUT', '/v1/finding', { byContacts: false });
  const conn = await w.connect(me, b.m); const blk = await w.call(me, 'POST', '/v1/blocks', { subject: { connectionId: conn } }); assert.equal(blk.status, 201, blk.text);
  await q(`DELETE FROM users WHERE id = $1`, [c.m.id]);
  for (const r of await racing) assert.ok(r.status < 500, `a racing request failed: ${r.status} ${r.text.slice(0, 100)}`);
  const after = await match(w, me, [a.h, b.h, c.h]); assert.equal(after.status, 200); assert.deepEqual(names(after), [], 'after opt-out, block and deletion nobody is returned');
  assert.equal(await num(`SELECT count(*)::int AS n FROM contact_match_tokens WHERE user_id = $1`, [c.m.id]), 0, 'a deleted account leaves no matching token');
});

test('nearby: an account may look from only a few distinct areas per day; staying put is free; refusals store and spend nothing', { skip }, async () => {
  const w = await world({ policy: true, findable: true }); const a = await w.member('Near Ana'); const lat = (i: number) => 42 + i * 0.02;
  const noOpt = await w.call(a, 'POST', '/v1/finding/here', { lat: 42, lon: 74 }); assert.equal(noOpt.status, 403); assert.equal(await num(`SELECT count(*)::int AS n FROM rate_limit_buckets WHERE key = $1`, [createHash('sha256').update(`nearmove:${a.id}`).digest('hex')]), 0, 'no budget spent without consent');
  await w.expect(200, a, 'PUT', '/v1/finding', { nearby: true });
  for (let i = 0; i < 3; i++) await w.expect(200, a, 'POST', '/v1/finding/here', { lat: 42, lon: 74 }); // same cell: a refresh, not a move
  for (let i = 1; i < MAX_CELL_MOVES_PER_DAY; i++) await w.expect(200, a, 'POST', '/v1/finding/here', { lat: lat(i), lon: 74 });
  const over = await w.call(a, 'POST', '/v1/finding/here', { lat: lat(MAX_CELL_MOVES_PER_DAY + 1), lon: 75 }); assert.equal(over.status, 429, 'the next distinct area is refused');
  const row = (await q(`SELECT cell_lat FROM nearby_presence WHERE user_id = $1`, [a.id]))[0]!; assert.equal(Number(row.cell_lat), Math.floor((lat(MAX_CELL_MOVES_PER_DAY - 1) + 90) * 100) - 9000, 'a refused move did not change the stored area');
  assert.equal((await w.call(a, 'POST', '/v1/finding/here', { lat: lat(MAX_CELL_MOVES_PER_DAY - 1), lon: 74 })).status, 200, 'refreshing the current area still works');
  // a burst of rapid updates cannot exceed the budget and cannot corrupt state
  const b = await w.member('Near Boris'); await w.expect(200, b, 'PUT', '/v1/finding', { nearby: true });
  const res = await Promise.all(Array.from({ length: 25 }, (_, i) => w.call(b, 'POST', '/v1/finding/here', { lat: 10 + i * 0.02, lon: 20 }))); for (const r of res) assert.ok(r.status < 500);
  assert.ok(res.filter((r) => r.status === 200).length <= MAX_CELL_MOVES_PER_DAY, 'at most the budget succeeded'); assert.equal(await num(`SELECT count(*)::int AS n FROM nearby_presence WHERE user_id = $1`, [b.id]), 1);
  // another account is unaffected by the first one's budget (each account has its own: this is per-account, not a defence against cooperating accounts)
  const c = await w.member('Near Cem'); await w.expect(200, c, 'PUT', '/v1/finding', { nearby: true }); await w.expect(200, c, 'POST', '/v1/finding/here', { lat: 5, lon: 5 });
});

test('nearby: blocked, hidden, expired and opted-out people never appear; results carry no coordinates, distances or numbers; a query racing an opt-out never fails', { skip }, async () => {
  const w = await world({ policy: true, findable: true }); const me = await w.member('Near Mia'); const mk = async (n: string) => { const m = await w.member(n); await w.expect(200, m, 'PUT', '/v1/finding', { nearby: true }); await w.expect(200, m, 'POST', '/v1/finding/here', { lat: 42.8746, lon: 74.5698 }); return m; };
  await w.expect(200, me, 'PUT', '/v1/finding', { nearby: true }); await w.expect(200, me, 'POST', '/v1/finding/here', { lat: 42.8746, lon: 74.5698 });
  const ok = await mk('Visible Vik'), blocked = await mk('Blocked Bea'), hiddenP = await mk('Hidden Hana'), expired = await mk('Expired Eli'), optout = await mk('Optout Oz');
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [me.id, blocked.id]); await q(`UPDATE users SET discoverable = false WHERE id = $1`, [hiddenP.id]);
  await q(`UPDATE nearby_presence SET seen_at = now() - interval '31 minutes', expires_at = now() - interval '1 second' WHERE user_id = $1`, [expired.id]);
  const racing = Promise.all(Array.from({ length: 6 }, () => w.call(me, 'GET', '/v1/finding/nearby'))); await w.expect(200, optout, 'PUT', '/v1/finding', { nearby: false }); for (const r of await racing) assert.ok(r.status < 500, `${r.status}`);
  const r = await w.expect(200, me, 'GET', '/v1/finding/nearby'); const got = r.result.people.map((p: any) => p.username); assert.deepEqual(got, [ok.username], `only the eligible, opted-in, fresh person: ${JSON.stringify(got)}`);
  for (const p of r.result.people) { assert.deepEqual(Object.keys(p).filter((k) => !['displayName', 'avatarUrl', 'username', 'headline', 'why'].includes(k)), [], 'only the allowed fields'); for (const why of p.why as string[]) assert.ok(!/\d+\.\d{2,}|\bkm\b|mile|metre|meter|distance|away/i.test(why), `an explanation must carry no coordinate or distance: ${why}`); }
  assert.ok(!/lat|lon|cell|distance/i.test(JSON.stringify(r)), 'no coordinate, cell or distance field anywhere');
});
