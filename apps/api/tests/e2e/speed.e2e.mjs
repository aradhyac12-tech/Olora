// Browser e2e: opening from saved data, placeholders, offline launch, and touch feedback, through the real UI, app and PostgreSQL.
// Usage: node speed.e2e.mjs <webDir> <baseUrl> <shotsDir>   (config.js must have "offline":true and sw.js must be filled in)
import assert from 'node:assert/strict';
import * as t from './support.mjs';
const [, , , base] = process.argv;
const cache = (p) => p.page.evaluate(() => JSON.parse(localStorage.getItem('olora.cache') || 'null'));
/** Holds every API answer until released, like a server that is still waking up. */
async function hold(p) {
  let release; const gate = new Promise((r) => { release = r; });
  await p.page.route('**/v1/**', async (route) => { await gate; await route.continue(); });
  return async () => { release(); await p.page.unrouteAll({ behavior: 'wait' }); };
}
async function join(p, display, uname) {
  await t.register(p, display, uname); await t.confirmEmail(p);
  await t.tab(p, 'Profile'); await p.page.click('button.rowlink:has-text("Privacy")'); await t.toggle(p, 'discoverable', true);
}
/** Lets answers still on their way arrive, so none rewrites the saved data under the test's feet. */
const settle = (p) => p.page.waitForTimeout(800);
const text = (p) => p.page.locator('#app').innerText();

await t.start();
// A browser without a service worker, so the test can hold the API back; one with it, for offline launch.
const mira = await t.person('speedmira', t.PHONE, { serviceWorkers: 'block' });
await mira.page.addInitScript(() => { window.__buzz = []; Object.defineProperty(Navigator.prototype, 'vibrate', { configurable: true, value: (v) => { window.__buzz.push(JSON.stringify(v)); return true; } }); });
const dev = await t.person('speeddev'), noor = await t.person('speednoor', t.DESKTOP);
await join(mira, 'Mira Das', 'speed.mira'); await join(dev, 'Dev Menon', 'speed.dev'); await join(noor, 'Noor Ali', 'speed.noor');
for (const other of [dev, noor]) {
  await t.requestConnection(mira, other);
  await other.page.reload(); await t.tab(other, 'Connections'); await other.page.click('button[data-do=confirm]'); await t.see(other, 'Connected');
}
await mira.page.reload(); await t.tab(mira, 'Connections'); await t.see(mira, 'Noor Ali'); await t.tab(mira, 'Introduction'); await mira.page.waitForSelector('.constel'); await t.tab(mira, 'Profile'); await t.see(mira, 'Mira Das');
await mira.page.waitForFunction(() => { const c = JSON.parse(localStorage.getItem('olora.cache') || '{}'); return c.data && c.data.profile && c.data.conns; });
let saved = await cache(mira);
assert.deepEqual(Object.keys(saved.data).filter((k) => !['profile', 'conns'].includes(k)), [], 'only the profile and connections are written to the device: never introduction messages or updates');
assert.ok(!JSON.stringify(saved).includes((await mira.page.evaluate(() => JSON.parse(localStorage.getItem('wcim.session')).token))), 'the session token is not copied into the cache');

// ---- a slow server: saved content is on screen before any answer arrives
let release = await hold(mira);
let began = Date.now(); await mira.page.reload(); await mira.page.waitForSelector('.tabs'); await t.tab(mira, 'Connections'); await mira.page.waitForSelector('article.person', { state: 'attached' });
const withSaved = Date.now() - began;
assert.match(await text(mira), /Dev Menon/); assert.equal(await mira.page.locator('.skeleton').count(), 0);
await t.tab(mira, 'Introduction'); await mira.page.waitForSelector('.skeleton[role=status]'); // introduction content is never saved on the device, so it waits for the server
await release(); await mira.page.waitForSelector('.constel');
// ---- nothing saved yet: placeholder shapes, announced as loading
await settle(mira); await mira.page.evaluate(() => localStorage.removeItem('olora.cache'));
release = await hold(mira); await mira.page.reload(); await mira.page.waitForSelector('.skeleton[role=status]'); await mira.page.waitForTimeout(400); await t.shot(mira, '1-skeleton'); await t.noSideScroll(mira, 'skeleton');
// the header and tabs are already in place, and each tab has placeholders of its own shape
assert.equal(await mira.page.locator('.topbar .brand').count(), 1); assert.equal(await mira.page.locator('nav.tabs button.tab').count(), 4);
const slow = mira.page.locator('.sk-slow'); assert.equal(await slow.isVisible(), false, 'no waiting message at first');
for (const [label, shape] of [['Home', '.thread'], ['Connections', 'canvas.orb3d'], ['Introduction', '.constel canvas'], ['Profile', '.sk-face']]) {
  await t.tab(mira, label); await mira.page.waitForSelector(`[data-loading] ${shape}`); await mira.page.waitForTimeout(350);
  await mira.page.emulateMedia({ colorScheme: 'dark' }); await mira.page.waitForTimeout(300); await t.shot(mira, `3-skeleton-${label}`); await t.noSideScroll(mira, `${label} placeholders`); await mira.page.emulateMedia({ colorScheme: 'light' });
  await mira.page.setViewportSize({ width: 320, height: 700 }); await t.noSideScroll(mira, `${label} placeholders at 320`); await mira.page.setViewportSize(t.PHONE);
}
await mira.page.waitForTimeout(6500); await mira.page.waitForSelector('.sk-slow', { state: 'visible' });
await t.tab(mira, 'Connections');
await release(); await mira.page.waitForSelector('.tabs'); await t.tab(mira, 'Connections'); await mira.page.waitForSelector('article.person', { state: 'attached' });
// ---- saved data of someone else, or older than two weeks, is thrown away unseen
for (const [label, change] of [['another person', (c) => { c.userId = '00000000-0000-4000-8000-000000000000'; }], ['too old', (c) => { c.at -= 15 * 24 * 3600 * 1000; }], ['sign-in expired', null]]) {
  await settle(mira); await mira.page.waitForFunction(() => localStorage.getItem('olora.cache'));
  const c = await cache(mira); if (change) change(c);
  const session = await mira.page.evaluate(() => localStorage.getItem('wcim.session'));
  release = await hold(mira);
  await mira.page.evaluate((v) => localStorage.setItem('olora.cache', v), JSON.stringify(c));
  if (!change) await mira.page.evaluate((s) => localStorage.setItem('wcim.session', JSON.stringify({ ...JSON.parse(s), expiresAt: '2000-01-01T00:00:00.000Z' })), session);
  await mira.page.reload(); await mira.page.waitForSelector('.skeleton'); assert.doesNotMatch(await text(mira), /Mira Das|Dev Menon/, label); assert.equal(await cache(mira), null, label);
  if (!change) await mira.page.evaluate((s) => localStorage.setItem('wcim.session', s), session);
  await release(); await mira.page.waitForSelector('.tabs');
}

// ---- touch feedback in a browser that can vibrate
const buzz = () => mira.page.evaluate(() => window.__buzz.splice(0));
await t.tab(mira, 'Profile'); await buzz();
await t.tab(mira, 'Connections'); assert.deepEqual(await buzz(), ['8'], 'a light tick when the section changes');
await t.tab(mira, 'Connections'); assert.deepEqual(await buzz(), [], 'nothing when already there');
await t.tab(mira, 'Discover'); await buzz(); await mira.page.click('.fchips .chip:has-text("By university")'); assert.deepEqual(await buzz(), ['8'], 'a light tick on a chip'); await t.tab(mira, 'Connections'); await mira.page.waitForSelector('article.person', { state: 'attached' }); await buzz();
await mira.page.locator('article.person', { hasText: 'Noor Ali' }).locator('button[data-do=connMore]').click(); await buzz();
// ---- something just changed is not kept on the device until the server has confirmed the new state
let releaseList; const listGate = new Promise((r) => { releaseList = r; });
await mira.page.route('**/v1/connections', async (route) => { await listGate; await route.continue(); });
await mira.page.click('button[data-do=blockConn]'); await t.yes(mira); await t.see(mira, 'Blocked');
const felt = await buzz(); assert.equal(felt[0], '18', 'a firmer pulse before the question'); assert.ok(felt.includes('[10,60,14]'), 'success pattern');
assert.ok(!(await cache(mira))?.data.conns, 'the old list, with the blocked person, is gone from the device');
releaseList(); await mira.page.unrouteAll({ behavior: 'wait' });
await mira.page.waitForFunction(() => JSON.parse(localStorage.getItem('olora.cache') || '{}').data?.conns);
assert.ok(!JSON.stringify((await cache(mira)).data.conns.filter((c) => c.status === 'confirmed')).includes('Noor Ali'));
await t.tab(mira, 'Profile'); await mira.page.click('button.rowlink:has-text("Settings")'); await mira.page.waitForSelector('#themeSelect'); assert.doesNotMatch(await text(mira), /haptic|vibrat/i, 'there is no switch for haptics');
// ---- signing out removes what was saved
await t.tab(mira, 'Profile'); await mira.page.click('button.signout'); await mira.page.waitForSelector('#authForm'); assert.equal(await cache(mira), null);

// ---- the Android app: the system's haptic effects are used
const app = await t.person('speedapp', t.PHONE, { serviceWorkers: 'block' });
await app.page.addInitScript(() => {
  window.__native = [];
  const note = (kind) => (o) => { window.__native.push(`${kind}:${o.style || o.type}`); return Promise.resolve(); };
  window.Capacitor = { isNativePlatform: () => true, Plugins: { Haptics: { impact: note('impact'), notification: note('notification') }, Geolocation: { requestPermissions: async () => ({ location: 'granted' }), getCurrentPosition: async () => ({ coords: { latitude: -33.87, longitude: 151.21 } }) } } };
});
await app.page.goto(base); await app.page.fill('#em', mira.email); await app.page.fill('#pw', t.PASSWORD); await app.page.click('#authForm button[type=submit]'); await app.page.waitForSelector('.tabs, [data-step=access]'); await t.passAccess(app); await app.page.waitForSelector('.tabs'); // the phone app asks for Nearby once per account
await app.page.evaluate(() => window.__native.splice(0));
await t.tab(app, 'Connections'); await app.page.waitForSelector('article.person', { state: 'attached' });
assert.deepEqual(await app.page.evaluate(() => window.__native.splice(0)), ['impact:LIGHT']);
await app.page.locator('article.person', { hasText: 'Dev Menon' }).locator('button[data-do=connMore]').click(); await app.page.click('button[data-do=revoke]'); await t.yes(app); await t.see(app, 'Removed');
const effects = await app.page.evaluate(() => window.__native.splice(0)); assert.ok(effects.includes('impact:MEDIUM') && effects.includes('notification:SUCCESS'), effects.join());

// ---- an app that carries Olora's own effects uses those, and only those
const own = await t.person('speedown', t.PHONE, { serviceWorkers: 'block' });
await own.page.addInitScript(() => {
  window.__native = [];
  window.Capacitor = { isNativePlatform: () => true, Plugins: { OloraTouch: { play: (o) => { window.__native.push(o.kind); return Promise.resolve({ played: true }); } }, Haptics: { impact: () => { window.__native.push('old'); return Promise.resolve(); }, notification: () => { window.__native.push('old'); return Promise.resolve(); } } } };
});
await own.page.goto(base); await own.page.fill('#em', mira.email); await own.page.fill('#pw', t.PASSWORD); await own.page.click('#authForm button[type=submit]'); await own.page.waitForSelector('.tabs, [data-step=access]'); await t.passAccess(own); await own.page.waitForSelector('.tabs');
await own.page.evaluate(() => window.__native.splice(0));
await t.tab(own, 'Connections'); await own.page.waitForSelector('article.person', { state: 'attached' });
assert.deepEqual(await own.page.evaluate(() => window.__native.splice(0)), ['tick']);

// ---- offline launch
await dev.page.reload(); await dev.page.waitForSelector('.tabs'); await dev.page.waitForFunction(() => navigator.serviceWorker.controller);
await t.tab(dev, 'Connections'); await dev.page.waitForSelector('article.person', { state: 'attached' }); await dev.page.waitForFunction(() => JSON.parse(localStorage.getItem('olora.cache') || '{}').data?.conns);
const kept = await dev.page.evaluate(async () => (await Promise.all((await caches.keys()).map(async (n) => (await (await caches.open(n)).keys()).map((r) => new URL(r.url).pathname)))).flat());
assert.ok(kept.includes('/index.html') && kept.includes('/app.js'), kept.join()); assert.deepEqual(kept.filter((k) => k.startsWith('/v1') || k === '/healthz'), [], 'nothing from the API is kept');
await dev.ctx.setOffline(true);
began = Date.now(); await dev.page.reload(); await dev.page.waitForSelector('.tabs'); await t.tab(dev, 'Connections'); await dev.page.waitForSelector('article.person', { state: 'attached' });
const offlineMs = Date.now() - began;
await t.see(dev, 'Cannot reach the server. Showing what was last loaded.'); await dev.page.click('summary:has-text("Past connections")').catch(() => {}); assert.match(await text(dev), /Mira Das/); await t.shot(dev, '2-offline'); await t.noSideScroll(dev, 'offline');
await dev.page.goto(`${base}/terms.html`); await dev.page.waitForSelector('h1'); await dev.page.goto(base); await dev.page.waitForSelector('.tabs');
await t.tab(dev, 'Connections'); await dev.page.waitForSelector('.offline');
await dev.ctx.setOffline(false); await dev.page.click('button[data-do=refresh]').catch(() => {}); // coming back online may already have refreshed
await dev.page.waitForSelector('.offline', { state: 'detached' });

console.log(`reload to connections list: ${withSaved} ms with the API held back, ${offlineMs} ms with no network (local test machine)`);
await t.stop(); t.done('E2E speed');
