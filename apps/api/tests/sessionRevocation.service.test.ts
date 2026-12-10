import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AuthService } from '../src/auth/service.ts';
import { U1, U2, T, fakePool } from './support/fakeSessionPool.ts';

function mkApp() { const db = fakePool(); db.add(T(1), U1); db.add(T(2), U1); db.add(T(3), U1); db.add(T(9), U2); return { db }; }

// ---------- AuthService ----------
test('service logout: success revokes exactly that session', async () => {
  const { db } = mkApp(); const s = new AuthService(db.pool);
  await s.logout(T(1)); assert.equal(await s.authenticate(T(1)), null); assert.equal(await s.authenticate(T(2)), U1);
});
test('service logout: an unknown or already revoked session is a success (idempotent)', async () => {
  const { db } = mkApp(); const s = new AuthService(db.pool);
  await s.logout(T(1)); await s.logout(T(1)); await s.logout(T(77));
});
test('service logout: database unavailable is thrown, not swallowed, and the session stays valid', async () => {
  const { db } = mkApp(); const s = new AuthService(db.pool); db.state.fault = 'revoke-down';
  await assert.rejects(s.logout(T(1)), /auth_unavailable/); assert.equal(db.state.updateCalls, 2, 'retried once');
  db.state.fault = 'none'; assert.equal(await s.authenticate(T(1)), U1, 'the session was not revoked');
});
test('service logout: a connection terminated once during revocation is retried and succeeds', async () => {
  const { db } = mkApp(); const s = new AuthService(db.pool); db.state.fault = 'terminate-once';
  await s.logout(T(1)); assert.equal(db.state.updateCalls, 2); assert.equal(await s.authenticate(T(1)), null);
});
test('service logout: a connection that keeps terminating is thrown', async () => {
  const { db } = mkApp(); const s = new AuthService(db.pool); db.state.fault = 'terminate-always';
  await assert.rejects(s.logout(T(1)), /auth_unavailable/); db.state.fault = 'none'; assert.equal(await s.authenticate(T(1)), U1);
});
test('service logoutAll: success revokes every session of that person and no one else', async () => {
  const { db } = mkApp(); const s = new AuthService(db.pool);
  assert.equal(await s.logoutAll(U1), 3);
  for (const n of [1, 2, 3]) assert.equal(await s.authenticate(T(n)), null);
  assert.equal(await s.authenticate(T(9)), U2);
});
test('service logoutAll: database unavailable throws instead of returning 0, and every session stays valid', async () => {
  const { db } = mkApp(); const s = new AuthService(db.pool); db.state.fault = 'revoke-down';
  await assert.rejects(s.logoutAll(U1), /auth_unavailable/); db.state.fault = 'none';
  assert.equal(db.live(U1).length, 3);
});
test('service logoutAll: connection terminated during revocation throws (and a single termination is retried to success)', async () => {
  const a = mkApp(); const s1 = new AuthService(a.db.pool); a.db.state.fault = 'terminate-always';
  await assert.rejects(s1.logoutAll(U1), /auth_unavailable/); assert.equal(a.db.live(U1).length, 3);
  const b = mkApp(); const s2 = new AuthService(b.db.pool); b.db.state.fault = 'terminate-once';
  assert.equal(await s2.logoutAll(U1), 3); assert.equal(b.db.live(U1).length, 0);
});
test('service logoutAll: a partial revocation is never reported as success; repeating it finishes the job', async () => {
  const { db } = mkApp(); const s = new AuthService(db.pool); db.state.fault = 'partial-update';
  await assert.rejects(s.logoutAll(U1), /auth_unavailable/);
  assert.ok(db.live(U1).length <= 2 && db.live(U1).length >= 1, 'some sessions are still live, so success was refused');
  db.state.fault = 'none'; const n = await s.logoutAll(U1); assert.ok(n >= 1); assert.equal(db.live(U1).length, 0);
});
test('service logoutAll: a failure of the confirming query is not success either', async () => {
  const { db } = mkApp(); const s = new AuthService(db.pool); db.state.fault = 'verify-down';
  await assert.rejects(s.logoutAll(U1), /auth_unavailable/);
});


// ---------- sign-out with push removal (one transaction) ----------
const PT = (n: number) => `fcm-device-token-${n}-aaaaaaaaaaaaaaaaaaaa`, EP = (n: number) => `https://fcm.googleapis.com/fcm/send/endpoint-${n}`;
function withPush() {
  const { db } = mkApp();
  db.addDevice(U1, PT(1)); db.addDevice(U1, PT(2)); db.addDevice(U2, PT(9)); db.addWeb(U1, EP(1)); db.addWeb(U1, EP(2)); db.addWeb(U2, EP(9));
  return db;
}
test('logout with push: the session and this device’s push registrations go together; other devices and other people are untouched', async () => {
  const db = withPush(); const s = new AuthService(db.pool);
  await s.logout(T(1), { deviceToken: PT(1), webEndpoint: EP(1) });
  assert.equal(await s.authenticate(T(1)), null);
  assert.deepEqual(db.devices.map((d) => d.value).sort(), [PT(2), PT(9)].sort()); assert.deepEqual(db.webs.map((d) => d.value).sort(), [EP(2), EP(9)].sort());
  assert.equal(await s.authenticate(T(2)), U1, 'the person’s other session is still live');
});
test('logout with push: a token that belongs to someone else cannot be removed by naming it', async () => {
  const db = withPush(); const s = new AuthService(db.pool);
  await s.logout(T(1), { deviceToken: PT(9), webEndpoint: EP(9) });
  assert.ok(db.devices.some((d) => d.user === U2 && d.value === PT(9))); assert.ok(db.webs.some((d) => d.user === U2 && d.value === EP(9)));
  assert.equal(await s.authenticate(T(1)), null);
});
test('logout with push: if push removal fails the session is NOT revoked and nothing changed (retryable)', async () => {
  const db = withPush(); const s = new AuthService(db.pool); db.state.fault = 'push-delete-down';
  await assert.rejects(s.logout(T(1), { deviceToken: PT(1) }), /auth_unavailable/);
  db.state.fault = 'none'; assert.equal(await s.authenticate(T(1)), U1); assert.equal(db.devices.length, 3);
  await s.logout(T(1), { deviceToken: PT(1) }); assert.equal(await s.authenticate(T(1)), null); assert.equal(db.devices.length, 2);
});
test('logout with push: if revocation fails the push registration is kept (never half done)', async () => {
  const db = withPush(); const s = new AuthService(db.pool); db.state.fault = 'revoke-down';
  await assert.rejects(s.logout(T(1), { deviceToken: PT(1), webEndpoint: EP(1) }), /auth_unavailable/);
  db.state.fault = 'none'; assert.equal(await s.authenticate(T(1)), U1); assert.equal(db.devices.length, 3); assert.equal(db.webs.length, 3);
});
test('logout with push: a failed COMMIT rolls everything back; a retry succeeds', async () => {
  const db = withPush(); const s = new AuthService(db.pool); db.state.fault = 'commit-fail';
  await assert.rejects(s.logout(T(1), { deviceToken: PT(1) }), /auth_unavailable/);
  db.state.fault = 'none'; assert.equal(await s.authenticate(T(1)), U1); assert.equal(db.devices.length, 3);
  await s.logout(T(1), { deviceToken: PT(1) }); assert.equal(await s.authenticate(T(1)), null);
});
test('logout with push: commit applied but the reply was lost (ambiguous commit): the automatic retry is a safe no-op and the end state is consistent', async () => {
  const db = withPush(); const s = new AuthService(db.pool); db.state.fault = 'commit-lost';
  await s.logout(T(1), { deviceToken: PT(1), webEndpoint: EP(1) }); // first attempt threw after committing; the retry found the session already revoked
  assert.equal(await s.authenticate(T(1)), null); assert.ok(!db.devices.some((d) => d.value === PT(1))); assert.ok(!db.webs.some((d) => d.value === EP(1)));
  assert.equal(db.devices.length, 2);
});
test('logout with push: repeated logout and an unknown session are successes', async () => {
  const db = withPush(); const s = new AuthService(db.pool);
  await s.logout(T(1), { deviceToken: PT(1) }); await s.logout(T(1), { deviceToken: PT(1) }); await s.logout(T(77), { deviceToken: PT(2) });
  assert.equal(db.devices.length, 2, 'an unknown session removes nothing');
});
test('logoutAll: every session and every device/web-push registration of that person go; another person’s stay', async () => {
  const db = withPush(); const s = new AuthService(db.pool);
  assert.equal(await s.logoutAll(U1), 3);
  assert.deepEqual(db.devices.map((d) => d.user), [U2]); assert.deepEqual(db.webs.map((d) => d.user), [U2]);
  assert.equal(await s.authenticate(T(9)), U2);
});
test('logoutAll: a failure leaves sessions AND push registrations intact (one transaction); repeating it later succeeds', async () => {
  const db = withPush(); const s = new AuthService(db.pool); db.state.fault = 'commit-fail';
  await assert.rejects(s.logoutAll(U1), /auth_unavailable/);
  db.state.fault = 'none'; assert.equal(db.live(U1).length, 3); assert.equal(db.devices.length, 3);
  assert.equal(await s.logoutAll(U1), 3); assert.equal(db.devices.length, 1);
});
test('logoutAll: commit applied but reply lost: the retry reports 0 revoked and the state is consistent', async () => {
  const db = withPush(); const s = new AuthService(db.pool); db.state.fault = 'commit-lost';
  assert.equal(await s.logoutAll(U1), 0, 'the retry found nothing left to revoke'); assert.equal(db.live(U1).length, 0); assert.equal(db.devices.length, 1);
});
