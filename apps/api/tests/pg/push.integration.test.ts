// Phone push: tokens belong to their owner, and a new update becomes one short generic push, only for people allowed to see it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, num, closeDb, world } from './trustHarness.ts';
import { PushService } from '../../src/push/service.ts';
import type { PushMessage, PushResult, PushSender } from '../../src/push/fcm.ts';

after(closeDb);
const TOKEN = (c: string) => c.repeat(30);
const fake = (answer: PushResult = 'sent') => { const sent: PushMessage[] = []; const s: PushSender = { configured: true, send: async (m) => { sent.push(m); return answer; } }; return { sent, s }; };

test('push: a token is registered, moved to the next person who signs in on that phone, capped, and removed on sign-out', { skip }, async () => {
  const w = await world({ policy: true }); const a = await w.member('Ana'), b = await w.member('Ben');
  await w.expect(401, null, 'PUT', '/v1/devices/push', { token: TOKEN('a') });
  await w.refused(400, 'INVALID_INPUT', a, 'PUT', '/v1/devices/push', { token: 'short' });
  await w.expect(200, a, 'PUT', '/v1/devices/push', { token: TOKEN('a') });
  await w.expect(200, a, 'PUT', '/v1/devices/push', { token: TOKEN('a') });
  assert.equal(await num('SELECT count(*)::int AS n FROM device_tokens WHERE user_id = $1', [a.id]), 1);
  await w.expect(200, b, 'PUT', '/v1/devices/push', { token: TOKEN('a') });
  assert.equal(await num('SELECT count(*)::int AS n FROM device_tokens WHERE user_id = $1', [a.id]), 0, 'the phone now belongs to Ben');
  assert.equal((await w.expect(200, a, 'POST', '/v1/devices/push/remove', { token: TOKEN('a') })).push.removed, 0, 'nobody removes another person\'s token');
  assert.equal((await w.expect(200, b, 'POST', '/v1/devices/push/remove', { token: TOKEN('a') })).push.removed, 1);
  for (const c of 'abcdefg') await w.expect(200, a, 'PUT', '/v1/devices/push', { token: TOKEN(c) });
  assert.equal(await num('SELECT count(*)::int AS n FROM device_tokens WHERE user_id = $1', [a.id]), 5);
});

test('push: the right person gets one generic push per update; nothing for the hidden target, nothing twice, dead tokens are dropped', { skip }, async () => {
  const w = await world({ policy: true }); const ria = await w.member('Ria'), conn = await w.member('Colin'), tara = await w.member('Tara');
  await w.connect(ria, conn); await w.connect(conn, tara);
  for (const m of [conn, tara]) await w.expect(200, m, 'PUT', '/v1/devices/push', { token: TOKEN(m === conn ? 'c' : 't') });
  await q(`UPDATE notification_outbox SET pushed_at = now()`);
  const { sent, s } = fake(); const svc = new PushService(w.p, s);
  const created = (await w.expect(201, ria, 'POST', '/v1/introductions', { connectorId: conn.id, targetId: tara.id, message: 'PRIVATE-WORDS' })).introduction;
  assert.equal(await svc.dispatch(), 1, 'only the connector can see it yet');
  assert.deepEqual(sent.map((m) => m.token), [TOKEN('c')]);
  assert.equal(sent[0]!.body, 'Someone you know asked you for an introduction.'); assert.ok(!JSON.stringify(sent).includes('PRIVATE-WORDS') && !JSON.stringify(sent).includes('Ria'));
  assert.equal(await svc.dispatch(), 0, 'not sent twice');
  assert.equal(await num(`SELECT count(*)::int AS n FROM notification_outbox WHERE recipient_user_id = $1 AND push_outcome = 'sent'`, [conn.id]), 1, 'a delivered push is recorded as sent');
  await w.expect(200, conn, 'POST', `/v1/introductions/${created.id}/transitions`, { action: 'connector_accept' });
  assert.equal(await svc.dispatch(), 1); assert.equal(sent[1]!.token, TOKEN('t'));
  const dead = new PushService(w.p, fake('dead').s);
  await q(`UPDATE notification_outbox SET pushed_at = NULL, available_at = now() WHERE recipient_user_id = $1`, [tara.id]);
  await dead.dispatch();
  assert.equal(await num('SELECT count(*)::int AS n FROM device_tokens WHERE user_id = $1', [tara.id]), 0, 'a token FCM refuses is removed');
  assert.equal(await num(`SELECT count(*)::int AS n FROM notification_outbox WHERE recipient_user_id = $1 AND push_outcome = 'failed'`, [tara.id]), 1, 'a refused push is never recorded as delivered');
  // retry then give up
  await w.expect(200, tara, 'PUT', '/v1/devices/push', { token: TOKEN('r') });
  await q(`UPDATE notification_outbox SET pushed_at = NULL, attempts = 0 WHERE recipient_user_id = $1`, [tara.id]);
  const flaky = new PushService(w.p, fake('retry').s);
  await q(`UPDATE notification_outbox SET available_at = now() WHERE recipient_user_id = $1`, [tara.id]);
  await flaky.dispatch();
  assert.equal(await num('SELECT attempts::int AS n FROM notification_outbox WHERE recipient_user_id = $1 AND request_id IS NOT NULL ORDER BY id LIMIT 1', [tara.id]), 1);
});

test('push: with no FCM account configured nothing is attempted', { skip }, async () => {
  const w = await world({ policy: true }); const a = await w.member('Ana');
  assert.equal(await new PushService(w.p, { configured: false, send: async () => 'sent' }).dispatch(), 0); void a;
});

test('push: status counts only this person\'s devices, and a test notice reaches them now and says what happened', { skip }, async () => {
  const w = await world({ policy: true }); const a = await w.member('Asha'), b = await w.member('Bo');
  await w.expect(401, null, 'GET', '/v1/devices/push/status');
  await w.expect(401, null, 'POST', '/v1/devices/push/test', {});
  await w.expect(200, a, 'PUT', '/v1/devices/push', { token: TOKEN('a') });
  await w.expect(200, b, 'PUT', '/v1/devices/push', { token: TOKEN('b') });
  const { sent, s } = fake(); const svc = new PushService(w.p, s);
  assert.deepEqual((await svc.status(a.id)), { ok: true, value: { phone: true, browser: false, devices: 1 } });
  const r = await svc.test(a.id);
  assert.ok(r.ok); assert.deepEqual(r.ok && r.value, { phone: true, browser: false, devices: 1, sent: 1 });
  assert.deepEqual(sent.map((m) => m.token), [TOKEN('a')], 'only Asha\'s own phone');
  assert.ok(!/Asha|Bo/.test(sent[0]!.body), 'a fixed sentence, no names');
  const dead = new PushService(w.p, { configured: true, send: async () => 'dead' });
  const d = await dead.test(a.id); assert.ok(d.ok && d.value.sent === 0 && d.value.devices === 1);
  assert.equal(await num('SELECT count(*)::int AS n FROM device_tokens WHERE user_id = $1', [a.id]), 0, 'a phone Google calls gone is forgotten');
  const off = new PushService(w.p, { configured: false, send: async () => 'retry' });
  const o = await off.status(b.id); assert.ok(o.ok && o.value.phone === false && o.value.devices === 1, 'a server with no Firebase key says so');
  const ot = await off.test(b.id); assert.ok(ot.ok && ot.value.sent === 0);
});
