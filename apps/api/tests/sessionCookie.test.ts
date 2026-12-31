import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/server/app.ts';
import type { AuthPort, IntroService } from '../src/server/app.ts';
import { loadConfig } from '../src/server/config.ts';
import { csrfOf, parseCookieMode, readCookie, COOKIE } from '../src/server/sessionCookie.ts';

const U = '00000000-0000-4000-8000-000000000001', NOW = new Date('2026-12-04T12:00:00Z'), TOKEN = 'abcDEF0123456789abcDEF0123456789abcDEF01234';
const WEB = 'https://heyolora.com';
function mk(mode: 'off' | 'on' | 'only') {
  const calls: string[] = [];
  const service = { list: async () => ({ ok: true, value: [], replayed: false }), create: async () => { calls.push('create'); return { ok: false, code: 'INVALID_INPUT' }; } } as unknown as IntroService;
  const auth: AuthPort = {
    register: async () => ({ ok: true, value: { userId: U } }), loginWithOAuth: async () => ({ ok: false, code: 'INVALID_CREDENTIALS' }),
    login: async (_e, p) => (p === 'right-password' ? { ok: true, value: { token: TOKEN, userId: U, expiresAt: new Date(Date.now() + 3600_000) } } : { ok: false, code: 'INVALID_CREDENTIALS' }),
    authenticate: async (t) => (t === TOKEN ? U : null), logout: async (t) => { calls.push('logout:' + t); }, logoutAll: async () => 1,
  };
  return { app: buildApp({ service, auth, corsOrigins: [WEB, 'capacitor://localhost', 'https://localhost'], sessionCookie: mode }), calls };
}
const login = (app: ReturnType<typeof mk>['app'], origin?: string) => app.inject({ method: 'POST', url: '/v1/auth/login', headers: origin ? { origin } : {}, payload: { email: 'a@b.example', password: 'right-password' } });
const cookieOf = (setCookie: unknown) => String(setCookie).split(';')[0]!;

test('cookie mode off (default): no cookie, no csrf, a cookie is not a session', async () => {
  const { app } = mk('off'); const r = await login(app, WEB);
  assert.equal(r.headers['set-cookie'], undefined); assert.equal(r.json().csrf, undefined); assert.equal(r.json().token, TOKEN);
  assert.equal((await app.inject({ method: 'GET', url: '/v1/introductions', headers: { cookie: `${COOKIE}=${TOKEN}` } })).statusCode, 401);
});
test('on: a website origin gets an HttpOnly Secure SameSite cookie plus a csrf value; native origins and no origin get neither', async () => {
  const { app } = mk('on'); const r = await login(app, WEB); const sc = String(r.headers['set-cookie']);
  assert.match(sc, new RegExp(`^${COOKIE}=${TOKEN}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=\\d+$`)); assert.ok(!/Domain=/i.test(sc), 'host-only');
  assert.equal(r.json().csrf, csrfOf(TOKEN)); assert.equal(r.json().token, TOKEN, 'transition: token still returned');
  for (const o of ['capacitor://localhost', 'https://localhost', 'https://evil.example', undefined]) { const n = await login(app, o); assert.equal(n.headers['set-cookie'], undefined, String(o)); assert.equal(n.json().csrf, undefined); }
  assert.equal((await login(app, WEB)).headers['access-control-allow-credentials'], 'true');
  assert.equal((await login(app, 'capacitor://localhost')).headers['access-control-allow-credentials'], undefined, 'no credentials mode for the app');
});
test('only: website origins get no token in the body; the app still does', async () => {
  const { app } = mk('only'); const w = await login(app, WEB); assert.equal(w.json().token, undefined); assert.equal(w.json().userId, U);
  assert.equal((await login(app, 'capacitor://localhost')).json().token, TOKEN);
});
test('a cookie session reads freely, but changes need a listed origin AND the csrf header', async () => {
  const { app, calls } = mk('on'); const cookie = `${COOKIE}=${TOKEN}`;
  assert.equal((await app.inject({ method: 'GET', url: '/v1/introductions', headers: { cookie } })).statusCode, 200);
  const post = (h: Record<string, string>) => app.inject({ method: 'POST', url: '/v1/introductions', headers: { cookie, ...h }, payload: { connectorId: 'c', targetId: 't', message: 'hello' } });
  for (const h of ([{}, { origin: WEB }, { 'x-csrf': csrfOf(TOKEN) }, { origin: 'https://evil.example', 'x-csrf': csrfOf(TOKEN) }, { origin: WEB, 'x-csrf': 'wrong' }, { origin: 'capacitor://localhost', 'x-csrf': csrfOf(TOKEN) }] as Array<Record<string, string>>)) assert.equal((await post(h)).statusCode, 403, JSON.stringify(h));
  assert.deepEqual(calls, [], 'nothing reached the service');
  assert.notEqual((await post({ origin: WEB, 'x-csrf': csrfOf(TOKEN) })).statusCode, 403);
  assert.equal((await app.inject({ method: 'GET', url: '/v1/introductions', headers: { cookie: `${COOKIE}=${'x'.repeat(43)}` } })).statusCode, 401, 'a wrong cookie is no session');
});
test('bearer clients are unaffected by cookie mode; a bearer header wins over a cookie', async () => {
  const { app } = mk('on');
  assert.equal((await app.inject({ method: 'POST', url: '/v1/introductions', headers: { authorization: `Bearer ${TOKEN}` }, payload: { connectorId: 'c', targetId: 't', message: 'hello' } })).statusCode !== 403, true);
});
test('csrf endpoint answers only a cookie session; logout from a cookie session clears the cookie', async () => {
  const { app, calls } = mk('on'); const cookie = `${COOKIE}=${TOKEN}`;
  assert.equal((await app.inject({ method: 'GET', url: '/v1/auth/csrf', headers: { cookie } })).json().csrf, csrfOf(TOKEN));
  assert.equal((await app.inject({ method: 'GET', url: '/v1/auth/csrf', headers: { authorization: `Bearer ${TOKEN}` } })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: { cookie } })).statusCode, 403, 'logout also needs the csrf header');
  const out = await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: { cookie, origin: WEB, 'x-csrf': csrfOf(TOKEN) } });
  assert.equal(out.statusCode, 204); assert.match(String(out.headers['set-cookie']), /Max-Age=0/); assert.deepEqual(calls, ['logout:' + TOKEN]);
});
test('cookie parsing and config', () => {
  assert.equal(readCookie(`a=b; ${COOKIE}=${TOKEN}; c=d`), TOKEN); assert.equal(readCookie(`${COOKIE}=short`), null); assert.equal(readCookie(`x${COOKIE}=${TOKEN}`), null); assert.equal(readCookie(undefined), null);
  assert.deepEqual(['', '0', 'off', '1', 'on', 'only', 'bogus'].map(parseCookieMode), ['off', 'off', 'off', 'on', 'on', 'only', null]);
  assert.throws(() => loadConfig({ DATABASE_URL: 'postgres://x', SESSION_COOKIE: 'bogus' }), /SESSION_COOKIE/);
  assert.equal(loadConfig({ DATABASE_URL: 'postgres://x' }).sessionCookie, 'off'); assert.equal(loadConfig({ DATABASE_URL: 'postgres://x', SESSION_COOKIE: 'on' }).sessionCookie, 'on');
});
