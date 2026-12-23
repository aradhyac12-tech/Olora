// Browser push: subscriptions belong to their owner, one generic push per update, quiet hours hold (not drop) updates.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { skip, q, num, closeDb, world } from './trustHarness.ts';
import { PushService } from '../../src/push/service.ts';
import type { WebPushSender, WebSub, WebResult } from '../../src/push/webpush.ts';

after(closeDb);
const keys = () => { const e = createECDH('prime256v1'); e.generateKeys(); return { p256dh: e.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') }; };
const sub = (n: string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n.repeat(20)}`, ...keys() });
const fakeWeb = (answer: WebResult = 'sent') => { const sent: Array<{ s: WebSub; body: string }> = []; const w: WebPushSender = { configured: true, publicKey: 'k', send: async (s, p) => { sent.push({ s, body: String(p) }); return answer; } }; return { sent, w }; };
const noFcm = { configured: false, send: async () => 'retry' as const };

test('web push: register, move, cap, remove; refused endpoints and a disabled sender are rejected', { skip }, async () => {
  const w = await world({ policy: true }); const a = await w.member('Ana'), b = await w.member('Ben');
  const svc = new PushService(w.p, noFcm, undefined, fakeWeb().w);
  assert.equal((await svc.registerWeb(a.id, { ...sub('a') })).ok, true);
  assert.equal((await svc.registerWeb(a.id, { ...sub('a'), endpoint: 'https://evil.example/x' })).ok, false);
  assert.equal((await svc.registerWeb(a.id, { ...sub('a'), endpoint: 'http://fcm.googleapis.com/x' })).ok, false);
  assert.equal((await svc.registerWeb(b.id, { ...sub('a') })).ok, true);
  assert.equal(await num('SELECT count(*)::int AS n FROM web_push_subscriptions WHERE user_id = $1', [a.id]), 0, 'the browser now belongs to Ben');
  const r = await svc.unregisterWeb(a.id, sub('a').endpoint); assert.equal(r.ok && r.value.removed, 0, 'nobody removes another person\'s subscription');
  for (const c of 'bcdefgh') await svc.registerWeb(a.id, sub(c));
  assert.equal(await num('SELECT count(*)::int AS n FROM web_push_subscriptions WHERE user_id = $1', [a.id]), 5);
  assert.equal((await new PushService(w.p, noFcm).registerWeb(a.id, sub('z'))).ok, false, 'no VAPID keys = no browser push');
});

test('web push: one generic message per update, dead subscriptions are dropped, no names or text', { skip }, async () => {
  const w = await world({ policy: true }); const ria = await w.member('Ria'), conn = await w.member('Colin'), tara = await w.member('Tara');
  await w.connect(ria, conn); await w.connect(conn, tara);
  const { sent, w: web } = fakeWeb(); const svc = new PushService(w.p, noFcm, undefined, web);
  await svc.registerWeb(conn.id, sub('c')); await q(`UPDATE notification_outbox SET pushed_at = now()`);
  const made = (await w.expect(201, ria, 'POST', '/v1/introductions', { connectorId: conn.id, targetId: tara.id, message: 'PRIVATE-WORDS' })).introduction;
  assert.equal(await svc.dispatch(), 1); assert.equal(await svc.dispatch(), 0, 'not sent twice');
  const body = JSON.parse(sent[0]!.body); assert.equal(body.body, 'Someone you know asked you for an introduction.'); assert.equal(body.open, 'introductions');
  assert.ok(!sent[0]!.body.includes('PRIVATE-WORDS') && !sent[0]!.body.includes('Ria'));
  assert.equal(await num(`SELECT count(*)::int AS n FROM notification_outbox WHERE recipient_user_id = $1 AND push_outcome = 'sent'`, [conn.id]), 1);
  await svc.registerWeb(tara.id, sub('t')); await w.expect(200, conn, 'POST', `/v1/introductions/${made.id}/transitions`, { action: 'connector_accept' }); await q(`UPDATE notification_outbox SET pushed_at = NULL WHERE recipient_user_id = $1`, [tara.id]);
  await q(`UPDATE notification_outbox SET pushed_at = now() WHERE recipient_user_id <> $1`, [tara.id]);
  await new PushService(w.p, noFcm, undefined, fakeWeb('dead').w).dispatch();
  assert.equal(await num('SELECT count(*)::int AS n FROM web_push_subscriptions WHERE user_id = $1', [tara.id]), 0, 'a subscription the push service refuses is removed');
});

test('quiet hours: updates wait (are not dropped) and go out afterwards; preferences validate', { skip }, async () => {
  const w = await world({ policy: true }); const ria = await w.member('Ria'), conn = await w.member('Colin'), tara = await w.member('Tara');
  await w.connect(ria, conn); await w.connect(conn, tara);
  const { sent, w: web } = fakeWeb(); const svc = new PushService(w.p, noFcm, undefined, web); await svc.registerWeb(conn.id, sub('c'));
  await q(`UPDATE notification_outbox SET pushed_at = now()`);
  await w.refused(400, 'INVALID_INPUT', conn, 'PUT', '/v1/notifications/preferences', { quietHours: { start: 1500, end: 10, offset: 0 } });
  await w.refused(400, 'INVALID_INPUT', conn, 'PUT', '/v1/notifications/preferences', {});
  // a window that contains "now" in the person's own clock, whichever hour the test runs
  const nowMin = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
  const inWin = { start: (nowMin + 1440 - 30) % 1440, end: (nowMin + 30) % 1440, offset: 0 };
  const res = await w.expect(200, conn, 'PUT', '/v1/notifications/preferences', { quietHours: inWin }); assert.deepEqual(res.preferences.quietHours, inWin); assert.equal(res.preferences.progressUpdates, true);
  await w.expect(201, ria, 'POST', '/v1/introductions', { connectorId: conn.id, targetId: tara.id, message: 'x' });
  assert.equal(await svc.dispatch(), 0, 'inside quiet hours: nothing is sent'); assert.equal(sent.length, 0);
  assert.equal(await num(`SELECT count(*)::int AS n FROM notification_outbox WHERE recipient_user_id = $1 AND pushed_at IS NULL`, [conn.id]), 1, 'but it is still waiting');
  await w.expect(200, conn, 'PUT', '/v1/notifications/preferences', { quietHours: { start: (nowMin + 60) % 1440, end: (nowMin + 120) % 1440, offset: 0 } });
  assert.equal(await svc.dispatch(), 1, 'outside the window it goes out');
  await w.expect(200, conn, 'PUT', '/v1/notifications/preferences', { progressUpdates: false });
  const after = await w.expect(200, conn, 'GET', '/v1/notifications/preferences'); assert.equal(after.preferences.progressUpdates, false); assert.ok(after.preferences.quietHours, 'changing one setting keeps the other');
  const off = await w.expect(200, conn, 'PUT', '/v1/notifications/preferences', { quietHours: null }); assert.equal(off.preferences.quietHours, null);
});
