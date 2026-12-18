// Phase 4: nearby discovery is queried through a tight per-user ceiling, never returns coordinates, and honours opt-out and expiry immediately.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, closeDb, world } from './trustHarness.ts';
after(closeDb);

test('nearby: repeated queries hit a ceiling (429); results carry no coordinates or distances; opt-out and expiry take effect on the very next query', { skip }, async () => {
  const w = await world({ policy: true, findable: true }); const a = await w.member('Near Ana'), b = await w.member('Near Boris');
  for (const m of [a, b]) { await w.expect(200, m, 'PUT', '/v1/finding', { nearby: true }); await w.expect(200, m, 'POST', '/v1/finding/here', { lat: 42.8746, lon: 74.5698 }); }
  const first = await w.expect(200, a, 'GET', '/v1/finding/nearby'); const text = JSON.stringify(first);
  assert.ok(text.includes('Near Boris'), 'sanity: the other sharer is shown'); assert.ok(!/lat|lon|distance|km|42\.87|74\.56/i.test(text.replace('Near Boris', '')), 'no coordinates, no distance: ' + text.slice(0, 200));
  // opt-out is effective on the next query, in both directions
  await w.expect(200, b, 'PUT', '/v1/finding', { nearby: false });
  assert.ok(!(JSON.stringify(await w.expect(200, a, 'GET', '/v1/finding/nearby')).includes('Near Boris')), 'opted-out person disappears immediately');
  await w.expect(200, b, 'PUT', '/v1/finding', { nearby: true }); await w.expect(200, b, 'POST', '/v1/finding/here', { lat: 42.8746, lon: 74.5698 });
  await q(`UPDATE nearby_presence SET seen_at = now() - interval '31 minutes', expires_at = now() - interval '1 second' WHERE user_id = $1`, [b.id]);
  assert.ok(!(JSON.stringify(await w.expect(200, a, 'GET', '/v1/finding/nearby')).includes('Near Boris')), 'an expired location record is never returned');
  // the ceiling: the 60th query in an hour is the last (3 were used above)
  let last = 200; for (let i = 0; i < 70 && last === 200; i++) last = (await w.call(a, 'GET', '/v1/finding/nearby')).status;
  assert.equal(last, 429, 'a tight ceiling stops probing');
  assert.equal((await w.call(b, 'GET', '/v1/finding/nearby')).status, 200, 'another account is not affected by the first one\'s ceiling');
  // location without consent: refused, nothing stored
  const c = await w.member('Near Cem'); const r = await w.call(c, 'POST', '/v1/finding/here', { lat: 1, lon: 1 }); assert.ok(r.status >= 400 || (await q(`SELECT 1 FROM nearby_presence WHERE user_id = $1`, [c.id])).length === 0, 'no consent, no stored location');
  assert.equal((await q(`SELECT 1 FROM nearby_presence WHERE user_id = $1`, [c.id])).length, 0);
});
