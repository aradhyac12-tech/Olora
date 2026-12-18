// (Hosts end in .localhost because this sandbox resets TLS for other made-up names; Chromium resolves *.localhost itself.)
// Cookie sessions in the SAME-SITE, CROSS-ORIGIN layout the production design needs: the website on https://app.olora.localhost and the API on https://api.olora.localhost
// (one registrable domain, two hosts), over real TLS, with the site built by scripts/build-web.mjs (API_BASE_URL + WEB_SESSION_COOKIE=1) and the API running SESSION_COOKIE=on.
// What this proves: the cookie is host-only on the API host, HttpOnly, Secure, SameSite=Lax; it is sent for the website's credentialed calls; changes need the CSRF header
// (missing and wrong values are refused with 403); a listed Origin is required; no token reaches web storage; reload, a second tab, logout and logout-everywhere behave.
// What it cannot prove: Google sign-in (needs a real Supabase project), real passkeys on a real domain, Safari/Firefox, the real DNS and CA chain. Those are listed in docs/STAGING_RELEASE_CHECKLIST.md.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname, normalize } from 'node:path';
import https from 'node:https';
import http from 'node:http';
import * as t from './support.mjs';

const backend = new URL(t.base); const SPLIT = Number(process.env.E2E_SPLIT_PORT ?? 8443);
const APP = `https://app.olora.localhost:${SPLIT}`, API = `https://api.olora.localhost:${SPLIT}`;
const tmp = mkdtempSync(join(tmpdir(), 'split-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(tmp, 'k.pem'), '-out', join(tmp, 'c.pem'), '-subj', '/CN=olora.localhost', '-days', '2', '-addext', 'subjectAltName=DNS:app.olora.localhost,DNS:api.olora.localhost,DNS:evil.localhost'], { stdio: 'ignore' });
// The real production build, pointed at the API host, with cookie sessions on. Output: ./dist
execFileSync(process.execPath, ['scripts/build-web.mjs'], { env: { ...process.env, API_BASE_URL: API, WEB_SESSION_COOKIE: '1', PASSWORD_SIGNUP: 'true', SUPABASE_URL: '', SUPABASE_ANON_KEY: '', OTA_URL: '', OFFLINE: 'false', PUBLIC_APP_URL: APP + '/' }, stdio: 'ignore' });
const dist = 'dist', MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };
// TLS front: api.* is forwarded to the real API server; every other host serves the built website.
const front = https.createServer({ key: readFileSync(join(tmp, 'k.pem')), cert: readFileSync(join(tmp, 'c.pem')) }, (req, res) => {
  const host = String(req.headers.host ?? '').split(':')[0];
  if (host.startsWith('api.')) {
    const up = http.request({ host: backend.hostname, port: backend.port, path: req.url, method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on('error', () => { res.writeHead(502); res.end(); }); req.pipe(up); return;
  }
  let f = join(dist, normalize(decodeURIComponent((req.url ?? '/').split('?')[0])).replace(/^(\.\.[/\\])+/, '')); if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html'); if (!existsSync(f)) f = join(dist, 'index.html');
  res.writeHead(200, { 'Content-Type': MIME[extname(f)] ?? 'application/octet-stream' }); res.end(readFileSync(f));
});
await new Promise((ok) => front.listen(SPLIT, '127.0.0.1', ok));

await t.start(['--no-proxy-server']);
t.setBase(APP + '/'); t.setMailBase(backend.origin); // the test mailbox is read straight from the API server
const ana = await t.person('splitana', t.PHONE, { ignoreHTTPSErrors: true });
await t.register(ana, 'Ana Split', 'ana.split'); await t.finishSetup(ana, false).catch(() => {}); await ana.page.waitForSelector('.tabs');
const ctx = ana.page.context();
const cookieName = '__Host-olora_session';
const find = async (url) => (await ctx.cookies(url)).find((x) => x.name === cookieName);

// 1. Cookie attributes: held for the API host only (host-only), HttpOnly, Secure, SameSite=Lax; not visible to page script; not sent to the website host.
const c = await find(API + '/');
assert.ok(c, 'the browser holds the session cookie for the API host');
assert.equal(c.domain, 'api.olora.localhost', 'host-only: no Domain attribute, so no leading dot and no sibling hosts'); assert.equal(c.httpOnly, true); assert.equal(c.secure, true); assert.equal(c.sameSite, 'Lax'); assert.equal(c.path, '/');
assert.equal(await find(APP + '/'), undefined, 'the website host does not receive the cookie');
// 2. No bearer token in web storage; cookie value nowhere page script can read it.
const store = await ana.page.evaluate(() => ({ all: JSON.stringify(Object.entries(localStorage)) + JSON.stringify(Object.entries(sessionStorage)), cookie: document.cookie, sess: JSON.parse(localStorage.getItem('wcim.session') || 'null'), cfg: window.APP_CONFIG }));
assert.equal(store.cfg.cookieSession, true, 'the build carried WEB_SESSION_COOKIE=1'); assert.equal(store.cfg.apiBase, API, 'the build carried API_BASE_URL');
assert.equal(store.sess?.cookie, true); assert.equal(store.sess.token, undefined, 'no token in localStorage'); assert.ok(!store.all.includes(c.value), 'cookie value in no web storage'); assert.equal(store.cookie.includes('olora_session'), false);
// 3. The page really talks to the API host, with the cookie, and not through a bearer header.
const seen = []; ana.page.on('request', (r) => { if (r.url().startsWith(API + '/v1/')) seen.push({ url: r.url(), auth: r.headers().authorization ?? null }); });
await ana.page.reload(); await ana.page.waitForSelector('.tabs'); await t.tab(ana, 'Profile'); await t.see(ana, 'Ana Split');
assert.ok(seen.length > 0 && seen.every((r) => r.auth === null), 'after a reload the page is signed in with the cookie only: ' + JSON.stringify(seen.slice(0, 2)));
// 4. CSRF and Origin, against the live API with the real cookie.
const csrf = await ana.page.evaluate(async (api) => (await (await fetch(api + '/v1/auth/csrf', { credentials: 'include' })).json()).csrf, API);
assert.match(csrf, /^[0-9a-f]{64}$/);
// Forged-header checks go straight to the API server (Node cannot resolve *.localhost) carrying the REAL cookie value from the browser: the server's Origin/CSRF logic does not depend on the Host name.
const RAW = backend.origin, jar = `${cookieName}=${c.value}`;
const put = (origin, headers) => ctx.request.put(RAW + '/v1/notifications/preferences', { headers: { 'Content-Type': 'application/json', Cookie: jar, ...(origin ? { Origin: origin } : {}), ...headers }, data: { progressUpdates: true } });
assert.equal((await put(APP, {})).status(), 403, 'missing CSRF header is refused');
assert.equal((await put(APP, { 'X-CSRF': 'x'.repeat(64) })).status(), 403, 'wrong CSRF value is refused');
assert.equal((await put(APP, { 'X-CSRF': csrf.slice(0, 63) })).status(), 403, 'truncated CSRF value is refused');
assert.equal((await put('https://evil.localhost:' + SPLIT, { 'X-CSRF': csrf })).status(), 403, 'a correct CSRF value from an unlisted Origin is refused');
assert.equal((await put(null, { 'X-CSRF': csrf })).status(), 403, 'no Origin at all is refused');
assert.equal((await put(APP, { 'X-CSRF': csrf })).status(), 200, 'the right Origin and CSRF value is accepted');
// CORS is not widened: an unlisted origin gets no allow-origin header and no credentials.
const pre = await ctx.request.fetch(RAW + '/v1/profile', { method: 'OPTIONS', headers: { Origin: 'https://evil.localhost:' + SPLIT, 'Access-Control-Request-Method': 'GET' } });
assert.equal(pre.headers()['access-control-allow-origin'], undefined); assert.equal(pre.headers()['access-control-allow-credentials'], undefined);
// A page on another site cannot use the cookie: the browser does not send it (SameSite) and CORS would stop the read anyway.
const evil = await ctx.newPage(); await evil.goto(`https://evil.localhost:${SPLIT}/`);
const crossSite = await evil.evaluate(async (api) => { try { const r = await fetch(api + '/v1/profile', { credentials: 'include' }); return { status: r.status }; } catch (e) { return { blocked: true }; } }, API);
assert.ok(crossSite.blocked, 'a cross-site page cannot read an authenticated response: ' + JSON.stringify(crossSite)); await evil.close();
// 5. Second tab shares the session and fetches its own CSRF value.
const other = await ctx.newPage(); await other.goto(APP + '/'); await other.waitForSelector('.tabs');
await other.click('nav.tabs button.tab:has-text("Profile")'); await t.see({ page: other }, 'Ana Split');
// 6. Sign out here clears the cookie; the old cookie value no longer authenticates.
const oldValue = c.value; await other.close();
await ana.page.click('button:has-text("Sign out")').catch(() => {}); await ana.page.waitForTimeout(800);
const gone = await find(API + '/'); assert.ok(!gone || gone.value === '', 'cookie cleared on sign-out');
const stale = await ana.page.context().request.get(RAW + '/v1/profile', { headers: { Cookie: `${cookieName}=${oldValue}`, Origin: APP } }); assert.equal(stale.status(), 401, 'a signed-out session is dead server-side too, not only in the browser');
// 7. Sign in again (email + password) and use "Sign out everywhere": every session, including a second browser, ends.
const email = ana.email;
const second = await t.person('splitana2', t.PHONE, { ignoreHTTPSErrors: true });
for (const p of [ana, second]) { await p.page.goto(APP + '/'); await p.page.fill('#em', email); await p.page.fill('#pw', t.PASSWORD); await p.page.click('#authForm button[type=submit]'); await p.page.waitForSelector('.tabs, [data-step=access]'); }
await t.passAccess(ana).catch(() => {}); await t.passAccess(second).catch(() => {}); await ana.page.waitForSelector('.tabs'); await second.page.waitForSelector('.tabs');
const secondCookie = (await second.page.context().cookies(API + '/')).find((x) => x.name === cookieName); assert.ok(secondCookie, 'second browser signed in with its own cookie');
await t.tab(ana, 'Profile'); await ana.page.click('button.rowlink:has-text("Settings")'); await ana.page.click('button.rowlink:has-text("Account & Security")'); await ana.page.click('button[data-do=outAll]'); await ana.page.waitForSelector('dialog.sheet[open]'); await ana.page.click('dialog.sheet[open] button:has-text("Sign out everywhere")'); await ana.page.waitForSelector('#authForm');
const afterAll = await second.page.context().request.get(RAW + '/v1/profile', { headers: { Cookie: `${cookieName}=${secondCookie.value}`, Origin: APP } }); assert.equal(afterAll.status(), 401, 'logout-everywhere also ended the other browser\'s session');
assert.deepEqual(t.errors, [], 'no console or page errors');
front.close(); await t.stop(); console.log('cookiesplit e2e: PASSED');
