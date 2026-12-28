// Browser e2e: the Android app's update flow (web/update.js) against a stand-in for the native updater.
// Usage: node update.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import * as t from './support.mjs';
const [, , , base] = process.argv;
const OLD = 'a'.repeat(16), NEW = 'b'.repeat(16), BROKEN = 'c'.repeat(16), SUM = 'd'.repeat(64);
let running = OLD, upcoming = [], offered = { version: OLD, builtAt: '2026-01-01T00:00:00Z' };

await t.start();
const p = await t.person('phone');
await p.page.addInitScript(() => {
  const log = (...a) => localStorage.setItem('stub.log', JSON.stringify([...JSON.parse(localStorage.getItem('stub.log') || '[]'), a]));
  const ok = () => Promise.resolve();
  window.Capacitor = { isNativePlatform: () => true, isPluginAvailable: (n) => n !== 'NotInThisApk', Plugins: {
    CapacitorUpdater: { notifyAppReady: () => { log('ready'); return ok(); }, download: (o) => { log('download', o); return Promise.resolve({ id: 'id-' + o.version }); }, set: (o) => { log('set', o.id); setTimeout(() => location.reload(), 50); return ok(); } },
    App: { getInfo: () => Promise.resolve({ version: '1.0.0', build: '5' }), addListener: ok, getLaunchUrl: () => Promise.resolve(null) }, Haptics: { impact: ok, notification: ok, selectionStart: ok, selectionChanged: ok, selectionEnd: ok, vibrate: ok }, Browser: { open: ok, close: ok } } };
});
const calls = async (name) => (await p.page.evaluate(() => JSON.parse(localStorage.getItem('stub.log') || '[]'))).filter((c) => c[0] === name);
await p.page.route('**/config.js', async (route) => { const r = await route.fetch(); await route.fulfill({ response: r, body: (await r.text()).replace('"passwordSignup":true', '"passwordSignup":true,"otaUrl":"https://updates.test/ota/manifest.json"') }); });
await p.page.route('**/build.js', (route) => route.fulfill({ contentType: 'text/javascript', body: `window.APP_BUILD={"version":"${upcoming.length ? (running = upcoming.shift()) : running}","builtAt":"2026-01-01T00:00:00Z"};` }));
let needs = ['App'];
await p.page.route('https://updates.test/**', (route) => route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json',
  body: JSON.stringify({ schema: 1, files: undefined, ...offered, url: `${offered.version}.zip`, sha256: SUM, needs, apkUrl: 'https://updates.test/olora.apk' }) }));

await t.register(p, 'Pia Nair', 'pia.nair');
const open = async () => { await t.tab(p, 'Profile'); await p.page.click('button.rowlink:has-text("Settings")'); await p.page.click('button.rowlink:has-text("App updates")'); };
const check = async () => { await p.page.click('button[data-do=checkUpdate]'); };
await open(); await check(); await t.see(p, 'You have the latest version.');
assert.ok((await calls('ready')).length > 0, 'the native side is told this version started');
// older than what is running: ignored
offered = { version: NEW, builtAt: '2025-01-01T00:00:00Z' }; await check(); await t.see(p, 'You have the latest version.'); assert.equal((await calls('download')).length, 0);
// needs a plugin this APK does not have: offer the new app instead
offered = { version: NEW, builtAt: '2026-06-01T00:00:00Z' }; needs = ['NotInThisApk']; await check(); await t.see(p, 'needs the newest app');
assert.equal((await calls('download')).length, 0); await p.page.waitForSelector('button[data-do=installApk] >> nth=0');
// a good update: downloaded with its checksum, offered, applied on Restart
needs = ['App']; await check(); await t.see(p, 'A new version is ready.');
assert.deepEqual((await calls('download'))[0][1], { url: `https://updates.test/ota/${NEW}.zip`, version: NEW, checksum: SUM });
assert.equal((await calls('set')).length, 0, 'nothing switches by itself while the app is in use');
await t.shot(p, '1-update-ready'); await t.noSideScroll(p, 'update');
running = NEW; await Promise.all([p.page.waitForEvent('load'), p.page.click('button:has-text("Restart now")')]); await p.page.waitForSelector('.tabs');
assert.deepEqual((await calls('set')).map((c) => c[1]), [`id-${NEW}`]); await open(); await t.see(p, 'Version bbbbbbb');
// a version that will not start: the plugin rolls back (still running NEW), and it is not fetched again
offered = { version: BROKEN, builtAt: '2026-07-01T00:00:00Z' }; await check(); await t.see(p, 'A new version is ready.');
await Promise.all([p.page.waitForEvent('load'), p.page.click('button:has-text("Restart now")')]); await p.page.waitForSelector('.tabs');
await open(); await check(); await t.see(p, 'You have the latest version.');
assert.equal((await calls('download')).length, 2); assert.deepEqual(await p.page.evaluate(() => JSON.parse(localStorage.getItem('olora.update.bad'))), [BROKEN]);
// a downloaded update left waiting is applied at the next fresh start
offered = { version: 'e'.repeat(16), builtAt: '2026-08-01T00:00:00Z' }; await check(); await t.see(p, 'A new version is ready.');
const later = 'e'.repeat(16); upcoming = [NEW, later]; // this start is still the old build; the one after the switch is the new one
await p.page.reload(); await p.page.waitForFunction((id) => JSON.parse(localStorage.getItem('stub.log')).some((c) => c[0] === 'set' && c[1] === id), `id-${later}`);
await p.page.waitForFunction(() => window.APP_BUILD && window.APP_BUILD.version.startsWith('e')); await p.page.waitForSelector('.tabs');
assert.equal(await p.page.locator('.update-card').count(), 0); assert.deepEqual(await p.page.evaluate(() => JSON.parse(localStorage.getItem('olora.update.bad'))), [BROKEN]);
// the installed app (APK) is read from the phone; an update that needs a newer one is not downloaded, and the screen says which app is installed
const NEWER = 'f'.repeat(16); await open(); await t.see(p, 'Installed app 1.0.0 (build 5)');
offered = { version: NEWER, builtAt: '2026-10-01T00:00:00Z', minApkBuild: 9 }; needs = ['App']; const dl = (await calls('download')).length; await check(); await t.see(p, 'needs the newest app'); assert.equal((await calls('download')).length, dl, 'nothing is downloaded for an app that is too old');
// what's new is worked out by comparing files (no hand-written notes); the baseline is recorded while current
await p.page.evaluate(() => { localStorage.removeItem('olora.update.bad'); localStorage.removeItem('olora.update.staged'); });
const cur = (await p.page.evaluate(() => window.APP_BUILD.version)); offered = { version: cur, builtAt: '2026-01-01T00:00:00Z', files: { 'orb.js': '1', 'discover.js': '1' } }; await check(); await t.see(p, 'latest version');
offered = { version: NEWER, builtAt: '2026-10-02T00:00:00Z', minApkBuild: 0, files: { 'orb.js': '2', 'discover.js': '1' } }; await check(); await t.see(p, 'A new version is ready.'); await t.see(p, 'Updated: Connections.');
// a newer app file is offered only when its native part differs; web files arrive by themselves
{ const say = (version, installed) => p.page.evaluate(([v, i]) => new Promise((done) => { const real = window.fetch; window.APP_CONFIG.apiBase = 'https://api.test'; window.fetch = (u, o) => (String(u).endsWith('/v1/app/release') ? Promise.resolve(new Response(JSON.stringify({ result: { release: { build: 900, version: v, url: 'https://files.test/a.apk', sizeBytes: 5e6 } } }))) : real(u, o)); window.Capacitor.Plugins.App.getInfo = () => Promise.resolve({ version: i, build: '5' }); const C = document.createElement('script'); C.src = 'update.js?' + Math.random(); C.onload = () => { window.Olora.DO.checkUpdate(); setTimeout(() => { const n = window.Olora.updateNote(); window.fetch = real; done(n); }, 600); }; document.head.append(C); }), [version, installed]);
  offered = { version: cur, builtAt: '2026-01-01T00:00:00Z' }; await p.page.route('https://api.test/**', (r) => r.fulfill({ status: 404, body: '' }));
  await p.page.evaluate(() => { localStorage.removeItem('olora.update.later'); localStorage.removeItem('olora.update.staged'); });
  assert.match(await say('2026.12.29-aaaaaaaa', '1.0'), /newer version of the app|A newer app/); assert.doesNotMatch(await say('2026.12.29-aaaaaaaa', '2026.12.28-aaaaaaaa'), /newer version of the app/); assert.match(await say('2026.12.29-bbbbbbbb', '2026.12.28-aaaaaaaa'), /newer version of the app/); }
// the website itself has no updater
const web = await t.person('web'); await t.register(web, 'Wes Roy', 'wes.roy'); await t.tab(web, 'Profile'); await web.page.waitForSelector('button.rowlink:has-text("Privacy")');
assert.equal(await web.page.locator('button.rowlink:has-text("App updates")').count(), 0);
await t.stop();
t.done('E2E update');
