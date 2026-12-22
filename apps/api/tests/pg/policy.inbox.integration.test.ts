// Terms acceptance, the sign-up switch and in-app notifications: real app, real PostgreSQL.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, num, closeDb, world, type World, type Member } from './trustHarness.ts';
import { buildApp } from '../../src/server/app.ts';
import { PolicyService, POLICY_VERSION } from '../../src/account/policy.ts';

after(closeDb);
const ACCEPT = { version: POLICY_VERSION, adult: true, terms: true };
const gated = () => world({ policy: true });

test('terms: nothing works until accepted; both confirmations and the current version are required; leaving stays possible', { skip }, async () => {
  const w = await gated(); const a = await w.member('Asha', { agree: false });
  assert.deepEqual(await w.expect(200, a, 'GET', '/v1/policy'), { version: POLICY_VERSION, accepted: false });
  for (const [method, url, body] of [['GET', '/v1/profile'], ['GET', '/v1/connections'], ['GET', '/v1/notifications'], ['PUT', '/v1/privacy', { discoverable: true }],
    ['POST', '/v1/connections/request', { username: 'nobody', relationshipType: 'colleague' }], ['PUT', '/v1/profile/username', { username: 'asha.new' }], ['POST', '/v1/invites', { kind: 'connect' }]] as const) {
    await w.refused(403, 'TERMS_REQUIRED', a, method, url, body);
  }
  assert.equal((await w.call(a, 'HEAD', '/v1/profile')).status, 403);
  assert.equal((await w.call(a, 'GET', '/%761/profile')).status, 403, 'an encoded path is the same path');
  for (const body of [{}, { ...ACCEPT, adult: false }, { ...ACCEPT, terms: false }, { version: POLICY_VERSION, terms: true }, { ...ACCEPT, extra: 1 }]) await w.refused(400, 'INVALID_INPUT', a, 'POST', '/v1/policy', body);
  await w.refused(409, 'INVALID_STATE', a, 'POST', '/v1/policy', { ...ACCEPT, version: '2020-01-01' });
  assert.equal(await num('SELECT count(*)::int AS n FROM policy_acceptances'), 0);
  await w.expect(200, a, 'GET', '/v1/account/export'); // data and exit are never held back
  await w.expect(401, null, 'POST', '/v1/policy', ACCEPT);
  assert.equal((await w.expect(200, a, 'POST', '/v1/policy', ACCEPT)).accepted, true);
  await w.expect(200, a, 'POST', '/v1/policy', ACCEPT); // a retry changes nothing
  assert.equal(await num('SELECT count(*)::int AS n FROM policy_acceptances WHERE user_id = $1 AND adult_confirmed', [a.id]), 1);
  await w.expect(200, a, 'GET', '/v1/profile');
  assert.equal((await w.expect(200, a, 'GET', '/v1/account/export')).termsAccepted.length, 1);

  const b = await w.member('Bina', { agree: false });
  await w.expect(200, b, 'POST', '/v1/account/delete', { confirm: 'delete my account', password: 'correct horse battery' });
  // a new version asks again
  const next = new PolicyService(w.p, { version: '2027-01-01' });
  assert.equal(await next.accepted(a.id), false);
});

test('terms: a suspended account can still read and accept them, and so reach its appeal', { skip }, async () => {
  const w = await gated(); const staff = await w.staff('Ada', 'admin'), a = await w.member('Asha', { agree: false });
  await q(`INSERT INTO moderation_actions (subject_user_id, actor_id, action, reason) VALUES ($1,$2,'suspend_temporary','test suspension')`, [a.id, staff.id]);
  await q(`INSERT INTO account_restrictions (user_id, kind, action_id, ends_at) SELECT $1, 'suspend_temporary', id, now() + interval '1 day' FROM moderation_actions WHERE subject_user_id = $1`, [a.id]);
  await w.refused(403, 'ACCOUNT_RESTRICTED', a, 'GET', '/v1/notifications');
  await w.expect(200, a, 'GET', '/v1/policy'); await w.expect(200, a, 'POST', '/v1/policy', ACCEPT); await w.expect(200, a, 'GET', '/v1/moderation/me');
});

test('sign-up switch: no new password accounts when closed, existing ones still sign in', { skip }, async () => {
  const w = await world(); const a = await w.member('Asha');
  const closed = buildApp({ service: w.intro, auth: w.auth, passwordSignup: false }); await closed.ready();
  const post = (url: string, body: unknown) => closed.inject({ method: 'POST', url, payload: body as object });
  const r = await post('/v1/auth/register', { email: 'new@people.test', password: 'correct horse battery', displayName: 'New' });
  assert.equal(r.statusCode, 403); assert.equal(r.json().error.code, 'SIGNUP_DISABLED');
  assert.equal(await num(`SELECT count(*)::int AS n FROM users WHERE email = 'new@people.test'`), 0);
  assert.equal((await post('/v1/auth/login', { email: a.email, password: 'correct horse battery' })).statusCode, 200);
  await closed.close();
});

async function trio(w: World): Promise<[Member, Member, Member]> {
  const ria = await w.member('Ria'), conn = await w.member('Colin'), tara = await w.member('Tara');
  await w.connect(ria, conn); await w.connect(conn, tara);
  return [ria, conn, tara];
}
const inbox = (w: World, m: Member) => w.expect(200, m, 'GET', '/v1/notifications');
const events = (j: any) => j.items.map((x: any) => x.event);

test('notifications: each step reaches the right person once, counts what waits for an answer, and carries no names or message', { skip }, async () => {
  const w = await world({ policy: true }); const [ria, conn, tara] = await trio(w);
  const asker = await w.member('Zed'); await w.expect(201, asker, 'POST', '/v1/connections/request', { username: tara.username, relationshipType: 'colleague' });
  assert.deepEqual((await inbox(w, tara)).waiting, { introductions: 0, introductionIds: [], connections: 1 });
  assert.deepEqual((await inbox(w, asker)).waiting, { introductions: 0, introductionIds: [], connections: 0 }, 'the sender is not waiting on themselves');

  const created = (await w.expect(201, ria, 'POST', '/v1/introductions', { connectorId: conn.id, targetId: tara.id, message: 'PRIVATE-WORDS' })).introduction;
  const c1 = await inbox(w, conn);
  assert.deepEqual(events(c1), ['introduction_requested']); assert.equal(c1.unread, 1); assert.equal(c1.waiting.introductions, 1);
  assert.deepEqual(Object.keys(c1.items[0]).sort(), ['createdAt', 'event', 'id', 'read', 'requestId']);
  assert.ok(!JSON.stringify(c1).includes('PRIVATE-WORDS'));
  assert.deepEqual(events(await inbox(w, tara)), [], 'the target learns nothing before the connector accepts');

  await w.expect(200, conn, 'POST', `/v1/introductions/${created.id}/transitions`, { action: 'connector_accept' });
  const t1 = await inbox(w, tara);
  assert.deepEqual(events(t1), ['introduction_consent_needed']); assert.equal(t1.waiting.introductions, 1);
  assert.equal((await inbox(w, conn)).waiting.introductions, 0);

  // only your own, only up to what you were shown
  await w.expect(200, ria, 'POST', '/v1/notifications/read', { upTo: t1.items[0].id });
  assert.equal((await inbox(w, tara)).unread, 1, 'someone else cannot mark them');
  await w.refused(400, 'INVALID_INPUT', tara, 'POST', '/v1/notifications/read', { upTo: '-1' });
  await w.expect(200, tara, 'POST', '/v1/notifications/read', { upTo: t1.items[0].id });
  const t2 = await inbox(w, tara); assert.equal(t2.unread, 0); assert.equal(t2.items[0].read, true);
  assert.equal(await num('SELECT count(*)::int AS n FROM notification_outbox WHERE recipient_user_id = $1 AND processed_at IS NOT NULL', [tara.id]), 1);

  await w.expect(200, tara, 'POST', `/v1/introductions/${created.id}/transitions`, { action: 'target_accept' });
  assert.deepEqual(events(await inbox(w, ria)), ['introduction_accepted']);
  assert.equal((await w.expect(200, tara, 'GET', '/v1/account/export')).notifications.filter((n: { event_type: string }) => n.event_type !== 'welcome' && !n.event_type.startsWith('connection_')).length, 1);
  await w.expect(401, null, 'GET', '/v1/notifications');
});

test('notifications: a block hides them, old ones age out, and they go with the account', { skip }, async () => {
  const w = await world({ policy: true }); const [ria, conn, tara] = await trio(w);
  await w.expect(201, ria, 'POST', '/v1/introductions', { connectorId: conn.id, targetId: tara.id, message: 'hello' });
  assert.equal((await inbox(w, conn)).unread, 1);
  await q(`UPDATE notification_outbox SET created_at = now() - interval '91 days'`);
  assert.equal((await inbox(w, conn)).items.length, 0);
  await q(`UPDATE notification_outbox SET created_at = now()`);
  await q('INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)', [conn.id, ria.id]);
  const hidden = await inbox(w, conn); assert.equal(hidden.items.length, 0); assert.equal(hidden.unread, 0);
  await w.expect(200, conn, 'POST', '/v1/account/delete', { confirm: 'delete my account', password: 'correct horse battery' });
  assert.equal(await num('SELECT count(*)::int AS n FROM notification_outbox WHERE request_id IS NOT NULL'), 0);
});
