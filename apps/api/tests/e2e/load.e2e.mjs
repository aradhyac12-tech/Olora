// Script loading: deferred scripts run in order and initialise once; the phone library is not fetched at start and is fetched exactly once when phone features need it.
// Usage: node load.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import * as t from './support.mjs';

await t.start();
const p = await t.person('loader'); const seen = [];
p.page.on('request', (r) => { if (/\.js(\?|$)/.test(r.url())) seen.push(r.url().split('/').pop().split('?')[0]); });
await p.page.goto(t.base); await p.page.waitForSelector('h1, h2, button');
// order: the loader added every script in dependency order, and nothing was requested twice
const order = ['boot.js', 'load.js', 'config.js', 'build.js', 'health.js', 'app.js', 'signin.js', 'contacts.js', 'network.js', 'discover.js', 'orb.js', 'thread.js', 'constellation.js', 'orb3d.js', 'tap.js', 'idv.js', 'university.js', 'trust.js', 'staff.js', 'webpush.js', 'update.js', 'feedback.js', 'gestures.js'];
const firsts = order.map((f) => seen.indexOf(f)); assert.ok(firsts.every((i) => i >= 0), `all scripts requested: ${seen}`);
assert.deepEqual(seen.filter((f, i) => seen.indexOf(f) !== i), [], 'no script is fetched twice');
assert.ok(!seen.includes('phone-lib.js'), 'the phone library is not fetched at start');
const state = await p.page.evaluate(() => ({ app: typeof window.Olora, scan: typeof window.OloraScan, lib: typeof window.libphonenumber, scripts: [...document.scripts].map((s) => s.src.split('/').pop()).join(',') }));
assert.deepEqual(state, { app: 'object', scan: 'object', lib: 'undefined', scripts: ['boot.js', ...order.slice(2), 'load.js'].join(',') }, 'scripts were added in dependency order, each once');
// concurrent requests share one fetch, and a failed fetch can be retried
await p.page.route('**/phone-lib.js', (r) => r.abort());
const failed = await p.page.evaluate(() => Promise.all([window.OloraScan.ready().then(() => 'ok', () => 'fail'), window.OloraScan.ready().then(() => 'ok', () => 'fail')]));
assert.deepEqual(failed, ['fail', 'fail']); assert.equal(seen.filter((f) => f === 'phone-lib.js').length, 1, 'two concurrent callers, one attempt');
await p.page.unroute('**/phone-lib.js');
const good = await p.page.evaluate(async () => { await Promise.all([window.OloraScan.ready(), window.OloraScan.ready()]); return { norm: window.OloraScan.normPhone('+996555123456'), cc: window.OloraScan.REGIONS.KG.cc }; });
assert.deepEqual(good, { norm: '+996555123456', cc: '996' }); assert.equal(seen.filter((f) => f === 'phone-lib.js').length, 2, 'retry made exactly one more attempt');

// A core script that cannot be fetched: the page says so and offers Try again; nothing after it runs; no false ready. The retry then completes without running anything twice.
const q = await t.person('loader2'); const seen2 = []; let blocked = true;
q.page.on('request', (r) => { if (/\.js(\?|$)/.test(r.url())) seen2.push(r.url().split('/').pop().split('?')[0]); });
await q.page.addInitScript(() => { window.__events = []; document.addEventListener('olora:ready', () => window.__events.push('ready')); document.addEventListener('olora:loaderror', (e) => window.__events.push('error:' + e.detail.script)); });
await q.page.route('**/network.js', (r) => (blocked ? r.abort() : r.continue()));
await q.page.goto(t.base, { waitUntil: 'domcontentloaded' }); await q.page.waitForSelector('#loadError button');
const failedState = await q.page.evaluate(() => ({ ev: window.__events, status: window.__oloraLoader.status(), app: typeof window.Olora, dataDo: document.querySelectorAll('[data-do]').length, ready: window.__oloraReady }));
assert.deepEqual(failedState.ev, ['error:network.js'], 'one error, no ready');
assert.equal(failedState.ready, false); assert.equal(failedState.dataDo, 0, 'the application did not start half-loaded');
assert.deepEqual(Object.entries(failedState.status).filter(([, v]) => v === 'ok').map(([k]) => k), ['config.js', 'build.js', 'health.js', 'app.js', 'signin.js', 'contacts.js'], 'everything before the failure ran; nothing after it');
assert.equal(await q.page.locator('#loadError').getAttribute('role'), 'alert');
await t.shot(q, 'load-failed');
blocked = false; const before = seen2.length;
await q.page.click('#loadError button'); await q.page.waitForSelector('[data-do]');
const okState = await q.page.evaluate(() => ({ ev: window.__events, all: Object.values(window.__oloraLoader.status()).every((v) => v === 'ok'), box: document.getElementById('loadError') !== null }));
assert.deepEqual(okState, { ev: ['error:network.js', 'ready'], all: true, box: false }, 'ready exactly once, after the retry');
const afterRetry = seen2.slice(before);
assert.ok(!afterRetry.some((f) => ['config.js', 'build.js', 'app.js', 'signin.js', 'contacts.js'].includes(f)), `scripts that had run were not fetched again: ${afterRetry}`);
// the failures above were deliberate: drop only those expected network errors from the page-error list
for (let i = t.errors.length - 1; i >= 0; i--) if (/network\.js|ERR_FAILED|Failed to load resource/.test(String(t.errors[i]))) t.errors.splice(i, 1);
await t.stop(); t.done('E2E load');
