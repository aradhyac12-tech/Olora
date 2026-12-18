// Cookie sessions in a real browser: after sign-in the page keeps no session token anywhere a script can read it, yet the app works,
// survives a reload and a second tab, and signing out ends it. (Same-site hosting is a deployment step; here app and API share an origin.)
import assert from 'node:assert/strict';
import * as t from './support.mjs';

await t.start();
const ana = await t.person('cookieana', t.PHONE);
await t.register(ana, 'Ana Cookie', 'ana.cookie'); await t.finishSetup(ana, false).catch(() => {});
await ana.page.waitForSelector('.tabs');
const scan = () => ana.page.evaluate(() => { const all = JSON.stringify(Object.entries(localStorage)) + JSON.stringify(Object.entries(sessionStorage)); return { all, cookie: document.cookie, sess: JSON.parse(localStorage.getItem('wcim.session') || 'null') }; });
let s = await scan(); 
assert.equal(s.sess && s.sess.cookie, true, 'session marker says cookie'); assert.equal(s.sess.token, undefined, 'no token in localStorage');
assert.ok(!/[A-Za-z0-9_-]{43}/.test(JSON.stringify(s.sess)), 'nothing token-shaped in the saved session');
assert.equal(s.cookie.includes('olora_session'), false, 'the cookie is HttpOnly: invisible to document.cookie');
const jar = await ana.page.context().cookies(); const c = jar.find((x) => x.name === '__Host-olora_session');
assert.ok(c, 'the browser holds the session cookie'); assert.equal(c.httpOnly, true); assert.equal(c.secure, true); assert.equal(c.sameSite, 'Lax');
assert.ok(!s.all.includes(c.value), 'the cookie value appears in no web storage');
// works after a reload, and in a second tab (which has to fetch its own CSRF value for a change)
await ana.page.reload(); await ana.page.waitForSelector('.tabs');
await t.tab(ana, 'Profile'); await t.see(ana, 'Ana Cookie');
const other = await ana.page.context().newPage(); await other.goto(t.base); await other.waitForSelector('.tabs');
await other.click('nav.tabs button.tab:has-text("Profile")'); await other.click('button.rowlink:has-text("Settings")'); await other.waitForSelector('input[data-do=progressPref]');
await other.locator('input[data-do=progressPref]').uncheck(); await other.waitForTimeout(800); await other.reload(); await other.click('nav.tabs button.tab:has-text("Profile")'); await other.click('button.rowlink:has-text("Settings")');
await other.waitForSelector('input[data-do=progressPref]'); assert.equal(await other.locator('input[data-do=progressPref]').isChecked(), false, 'a change from a second tab (own CSRF fetch) was saved');
// a forged change without the CSRF header is refused even with the cookie
const status = await other.evaluate(async () => (await fetch('/v1/notifications/preferences', { method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ progressUpdates: true }) })).status);
assert.equal(status, 403, 'no CSRF header, no change');
// sign out ends it
await ana.page.click('button:has-text("Sign out")').catch(() => {}); await ana.page.waitForTimeout(800);
const after = (await ana.page.context().cookies()).find((x) => x.name === '__Host-olora_session'); assert.ok(!after || after.value === '', 'the cookie is cleared on sign-out');
assert.deepEqual(t.errors, [], 'no console or page errors');
await t.stop(); console.log('cookie e2e: PASSED');
