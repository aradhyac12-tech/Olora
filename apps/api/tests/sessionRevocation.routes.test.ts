import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/server/app.ts';
import type { IntroService } from '../src/server/app.ts';
import { AuthService } from '../src/auth/service.ts';
import { csrfOf, COOKIE } from '../src/server/sessionCookie.ts';
import { sha, U1, U2, T, WEB, fakePool } from './support/fakeSessionPool.ts';

function mkApp(mode: 'off' | 'on' = 'on') {
  const db = fakePool(); db.add(T(1), U1); db.add(T(2), U1); db.add(T(3), U1); db.add(T(9), U2);
  const service = { list: async () => ({ ok: true, value: [], replayed: false }) } as unknown as IntroService;
  const auth = new AuthService(db.pool);
  const app = buildApp({ service, auth, corsOrigins: [WEB], sessionCookie: mode });
  const bearer = (n: number) => ({ authorization: `Bearer ${T(n)}` });
  const cookie = (n: number) => ({ cookie: `${COOKIE}=${T(n)}`, origin: WEB, 'x-csrf': csrfOf(T(n)) });
  return { db, app, bearer, cookie };
}
const setCookieOf = (r: { headers: Record<string, unknown> }) => String(r.headers['set-cookie'] ?? '');


// ---------- HTTP routes ----------
test('route logout (bearer): success is 204 and the token stops working', async () => {
  const { app, bearer } = mkApp('off');
  assert.equal((await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: bearer(1) })).statusCode, 204);
  assert.equal((await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(1) })).statusCode, 401);
});
test('route logout (bearer): failed revocation is a retryable 503, not a 204, and re-authentication still works', async () => {
  const { app, bearer, db } = mkApp('off'); db.state.fault = 'revoke-down';
  const r = await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: bearer(1) });
  assert.equal(r.statusCode, 503); assert.deepEqual(r.json(), { error: { code: 'UNAVAILABLE' } }); assert.equal(r.headers['retry-after'], '2');
  db.state.fault = 'none';
  assert.equal((await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(1) })).statusCode, 200, 're-authentication after the failure');
  assert.equal((await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: bearer(1) })).statusCode, 204, 'the retry succeeds');
  assert.equal((await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(1) })).statusCode, 401, 'after successful revocation');
});
test('route logout-all (bearer): success reports the real count; failure is 503 and never {revoked:0}', async () => {
  const { app, bearer, db } = mkApp('off'); db.state.fault = 'terminate-always';
  const bad = await app.inject({ method: 'POST', url: '/v1/auth/logout-all', headers: bearer(1) });
  assert.equal(bad.statusCode, 503); assert.equal(bad.json().revoked, undefined); assert.equal(db.live(U1).length, 3);
  for (const n of [1, 2, 3]) assert.equal((await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(n) })).statusCode, 200);
  db.state.fault = 'none';
  const ok = await app.inject({ method: 'POST', url: '/v1/auth/logout-all', headers: bearer(1) });
  assert.equal(ok.statusCode, 200); assert.deepEqual(ok.json(), { revoked: 3 });
  for (const n of [1, 2, 3]) assert.equal((await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(n) })).statusCode, 401);
  assert.equal((await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(9) })).statusCode, 200, 'another person is untouched');
});
test('route logout-all: a partial revocation is a 503, not a success', async () => {
  const { app, bearer, db } = mkApp('off'); db.state.fault = 'partial-update';
  assert.equal((await app.inject({ method: 'POST', url: '/v1/auth/logout-all', headers: bearer(1) })).statusCode, 503);
});
test('route logout (cookie): successful revocation clears the cookie', async () => {
  const { app, cookie } = mkApp('on');
  const r = await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: cookie(1) });
  assert.equal(r.statusCode, 204); assert.match(setCookieOf(r), new RegExp(`^${COOKIE}=;.*Max-Age=0|Expires=Thu, 01 Jan 1970`, 'i'));
  assert.equal((await app.inject({ method: 'GET', url: '/v1/me', headers: { cookie: `${COOKIE}=${T(1)}` } })).statusCode, 401);
});
test('route logout (cookie): failed revocation answers 503 and does NOT clear the cookie; the same cookie still signs in', async () => {
  const { app, cookie, db } = mkApp('on'); db.state.fault = 'revoke-down';
  const r = await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: cookie(1) });
  assert.equal(r.statusCode, 503); assert.equal(setCookieOf(r), '', 'no Set-Cookie: the browser keeps its session');
  db.state.fault = 'none';
  assert.equal((await app.inject({ method: 'GET', url: '/v1/me', headers: { cookie: `${COOKIE}=${T(1)}` } })).statusCode, 200, 're-authentication after failure');
  const again = await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: cookie(1) });
  assert.equal(again.statusCode, 204); assert.ok(setCookieOf(again).includes(`${COOKIE}=`), 'cleared once revocation succeeded');
});
test('route logout (cookie): a total database outage (even authentication fails) keeps the cookie', async () => {
  const { app, cookie, db } = mkApp('on'); db.state.fault = 'all-down';
  const r = await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: cookie(1) });
  assert.equal(r.statusCode, 503); assert.equal(setCookieOf(r), '');
});
test('route logout-all (cookie): failure keeps the cookie, success clears it', async () => {
  const { app, cookie, db } = mkApp('on'); db.state.fault = 'terminate-always';
  const bad = await app.inject({ method: 'POST', url: '/v1/auth/logout-all', headers: cookie(1) });
  assert.equal(bad.statusCode, 503); assert.equal(setCookieOf(bad), '');
  db.state.fault = 'none';
  const ok = await app.inject({ method: 'POST', url: '/v1/auth/logout-all', headers: cookie(1) });
  assert.equal(ok.statusCode, 200); assert.ok(setCookieOf(ok).includes(`${COOKIE}=`)); assert.equal(db.live(U1).length, 0);
});
test('route logout (cookie): a session that is already dead (401) may clear the stale cookie', async () => {
  const { app, cookie, db } = mkApp('on'); db.sessions.forEach((s) => { s.revoked = new Date(); });
  const r = await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: cookie(1) });
  assert.equal(r.statusCode, 401); assert.ok(setCookieOf(r).includes(`${COOKIE}=`));
});
test('route logout (cookie): a missing CSRF value is 403 and never clears the cookie', async () => {
  const { app, db } = mkApp('on');
  const r = await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: { cookie: `${COOKIE}=${T(1)}`, origin: WEB } });
  assert.equal(r.statusCode, 403); assert.equal(setCookieOf(r), ''); assert.equal(db.live(U1).length, 3);
});

// ---------- sign-out carries this device's push registration ----------
const PTOK = 'fcm-device-token-1-aaaaaaaaaaaaaaaaaaaa', PEP = 'https://fcm.googleapis.com/fcm/send/endpoint-1';
test('route logout (Android bearer + push token): 204, the session is revoked and that device token is gone, another person’s is not', async () => {
  const { app, bearer, db } = mkApp('off'); db.addDevice(U1, PTOK); db.addDevice(U2, 'other-persons-token-aaaaaaaaaaaaaaaa');
  const r = await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: { ...bearer(1), 'content-type': 'application/json' }, payload: { pushToken: PTOK } });
  assert.equal(r.statusCode, 204); assert.deepEqual(db.devices.map((d) => d.user), [U2]);
  assert.equal((await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(1) })).statusCode, 401);
});
test('route logout (browser cookie + web-push endpoint): 204 and the cookie is cleared only after the transaction committed', async () => {
  const { app, cookie, db } = mkApp('on'); db.addWeb(U1, PEP);
  const r = await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: { ...cookie(1), 'content-type': 'application/json' }, payload: { webPushEndpoint: PEP } });
  assert.equal(r.statusCode, 204); assert.equal(db.webs.length, 0); assert.match(setCookieOf(r), /Max-Age=0|Expires=/i);
});
test('route logout with push: a failed transaction is a retryable 503, the cookie stays, push registration and session are intact', async () => {
  const { app, cookie, db } = mkApp('on'); db.addDevice(U1, PTOK); db.state.fault = 'push-delete-down';
  const r = await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: { ...cookie(1), 'content-type': 'application/json' }, payload: { pushToken: PTOK } });
  assert.equal(r.statusCode, 503); assert.ok(!/Max-Age=0/i.test(setCookieOf(r))); assert.equal(db.devices.length, 1);
  db.state.fault = 'none'; assert.equal((await app.inject({ method: 'GET', url: '/v1/me', headers: cookie(1) })).statusCode, 200);
});
test('route logout with push: repeating the request after success is a clean 401 (session gone) and changes nothing else', async () => {
  const { app, bearer, db } = mkApp('off'); db.addDevice(U1, PTOK);
  const send = () => app.inject({ method: 'POST', url: '/v1/auth/logout', headers: { ...bearer(1), 'content-type': 'application/json' }, payload: { pushToken: PTOK } });
  assert.equal((await send()).statusCode, 204); assert.equal((await send()).statusCode, 401); assert.equal(db.live(U1).length, 2);
});
test('route logout: malformed push fields are ignored, not trusted (the session is still revoked)', async () => {
  const { app, bearer, db } = mkApp('off'); db.addDevice(U1, PTOK);
  const r = await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: { ...bearer(1), 'content-type': 'application/json' }, payload: { pushToken: 123, webPushEndpoint: { x: 1 } } });
  assert.equal(r.statusCode, 204); assert.equal(db.devices.length, 1);
});
test('route logout-all: removes every push registration of the person and reports how many sessions were revoked', async () => {
  const { app, bearer, db } = mkApp('off'); db.addDevice(U1, PTOK); db.addDevice(U1, 'second-device-token-aaaaaaaaaaaaaaaa'); db.addDevice(U2, 'other-persons-token-aaaaaaaaaaaaaaaa'); db.addWeb(U1, PEP);
  const r = await app.inject({ method: 'POST', url: '/v1/auth/logout-all', headers: bearer(1) });
  assert.equal(r.statusCode, 200); assert.deepEqual(r.json(), { revoked: 3 }); assert.deepEqual(db.devices.map((d) => d.user), [U2]); assert.equal(db.webs.length, 0);
});
